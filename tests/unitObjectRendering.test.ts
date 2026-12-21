import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createApp, nextTick, shallowRef, type App } from 'vue'
import { createPinia, setActivePinia } from 'pinia'
import MapCanvas from '@/components/MapCanvas.vue'
import { useEditorStore } from '@/stores/editor'
import { parseTmx } from '@/tmx/parse'
import { resolveTsx } from '@/game/builtin'

vi.mock('@/game/unitPreview', async (importOriginal) => ({
  ...await importOriginal<typeof import('@/game/unitPreview')>(),
  useUnitPreviewImages: () => ({ images: shallowRef({ 'units.png': document.createElement('img') }) }),
}))

describe('导入单位对象的渲染坐标', () => {
  let app: App
  let host: HTMLDivElement
  let store: ReturnType<typeof useEditorStore>
  let frame: FrameRequestCallback
  const drawImage = vi.fn()
  const rotate = vi.fn()
  const translate = vi.fn()

  beforeEach(() => {
    const pinia = createPinia()
    setActivePinia(pinia)
    store = useEditorStore()
    store.showMinimap = false
    vi.stubGlobal('requestAnimationFrame', vi.fn((cb: FrameRequestCallback) => { frame = cb; return 1 }))
    vi.stubGlobal('cancelAnimationFrame', vi.fn())
    vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} })
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 200, 100))
    const ctx = new Proxy({ drawImage, rotate, translate, measureText: () => ({ width: 30 }) }, {
      get: (target, key) => key in target ? target[key as keyof typeof target] : vi.fn(),
    })
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(ctx as unknown as CanvasRenderingContext2D)
    host = document.createElement('div')
    document.body.appendChild(host)
    app = createApp(MapCanvas).use(pinia)
    drawImage.mockClear()
    rotate.mockClear()
    translate.mockClear()
  })

  afterEach(() => {
    app.unmount()
    host.remove()
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
  })

  async function render(properties: string, gid = '3', attrs = '', groupAttrs = '', custom = false) {
    store.mapRef = parseTmx(`<map orientation="orthogonal" width="2" height="1" tilewidth="20" tileheight="20">
      <tileset firstgid="1" source="units.tsx"/>
      <objectgroup name="UnitObjects" ${groupAttrs}><object id="1" gid="${gid}" x="0" y="0" width="20" height="20" ${attrs}>
        <properties>${properties}</properties></object></objectgroup></map>`, resolveTsx)
    store.map!.tilesets[0].bitmap = document.createElement('canvas')
    if (custom) store.map!.tilesets[0].tileProperties = { 2: { customUnit: 'modTank' } }
    app.mount(host)
    await nextTick()
    frame(0)
    return drawImage.mock.calls[0]
  }

  it('游戏单位以矩形中心显示，并按属性队伍选择图片而非旧 gid 颜色', async () => {
    const call = await render('<property name="unit" value="tank"/><property name="team" value="1"/>', '3', 'rotation="0"')
    // 红队坦克是局部id47；gid3却指向绿队坦克，游戏按unit/team生成。
    expect(call.slice(1, 5)).toEqual([43, 106, 20, 20])
    expect(call.slice(5)).toEqual([expect.closeTo(5), expect.closeTo(2.5), 95, 95])
    expect(store.map!.layers[0]).toMatchObject({ objects: [expect.objectContaining({ x: 0, y: 0, gid: 3 })] })
  })

  it('没有单位属性的普通 TMX 图块对象保留左下锚点', async () => {
    const call = await render('')
    expect(call.slice(1, 5)).toEqual([43, 1, 20, 20])
    expect(call.slice(5)).toEqual([expect.closeTo(5), expect.closeTo(-92.5), 95, 95])
  })

  it('绘制完成后不再循环申请帧，多个变化合并成一帧', async () => {
    await render('')
    expect(requestAnimationFrame).toHaveBeenCalledTimes(1)
    store.activeLayerIndex = 1
    store.showGrid = false
    await nextTick()
    expect(requestAnimationFrame).toHaveBeenCalledTimes(2)
    frame(1)
    expect(requestAnimationFrame).toHaveBeenCalledTimes(2)
  })

  it('模组单位保留显式图块图片，并使用游戏矩形位置', async () => {
    const call = await render('<property name="customUnit" value="modTank"/><property name="team" value="0"/>', '3', '', '', true)
    expect(call[0]).toBe(store.map!.tilesets[0].bitmap)
    expect(call.slice(5)).toEqual([expect.closeTo(5), expect.closeTo(2.5), 95, 95])
  })

  it.each([
    '<property name="customUnit" value="modTank"/>',
    '<property name="unit" value="turret"/><property name="type" value="gunT3"/>',
  ])('不使用不匹配的旧 gid 冒充缺失图片：%s', async properties => {
    await render(properties)
    expect(drawImage).not.toHaveBeenCalled()
  })

  it.each([['', 90], ['rotation="0"', 0], ['rotation="180"', 180]])('移动单位按游戏朝向绘制：%s', async (attrs, degrees) => {
    await render('<property name="unit" value="tank"/>', '3', attrs)
    if (degrees === 0) expect(rotate).not.toHaveBeenCalled()
    else {
      expect(rotate).toHaveBeenCalledWith(degrees * Math.PI / 180)
      expect(translate).toHaveBeenCalledWith(expect.closeTo(52.5), expect.closeTo(50))
    }
  })

  it.each([
    '<property name="unit" value="turret"/>',
    '<property name="unit" value="tank"/><property name="randomRotate" value="false"/>',
  ])('建筑与随机朝向单位不伪装为确定的旋转图', async properties => {
    await render(properties, '3', 'rotation="90"')
    expect(rotate).not.toHaveBeenCalled()
  })

  it('不绘制隐藏单位', async () => {
    await render('<property name="unit" value="tank"/>', '3', 'visible="0"')
    expect(drawImage).not.toHaveBeenCalled()
  })

  it('不绘制完全透明的对象组', async () => {
    await render('<property name="unit" value="tank"/>', '3', '', 'opacity="0"')
    expect(drawImage).not.toHaveBeenCalled()
  })
})
