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

  beforeEach(() => {
    const pinia = createPinia()
    setActivePinia(pinia)
    store = useEditorStore()
    store.showMinimap = false
    vi.stubGlobal('requestAnimationFrame', vi.fn((cb: FrameRequestCallback) => { frame = cb; return 1 }))
    vi.stubGlobal('cancelAnimationFrame', vi.fn())
    vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} })
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 200, 100))
    const ctx = new Proxy({ drawImage, measureText: () => ({ width: 30 }) }, {
      get: (target, key) => key in target ? target[key as keyof typeof target] : vi.fn(),
    })
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(ctx as unknown as CanvasRenderingContext2D)
    host = document.createElement('div')
    document.body.appendChild(host)
    app = createApp(MapCanvas).use(pinia)
    drawImage.mockClear()
  })

  afterEach(() => {
    app.unmount()
    host.remove()
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
  })

  async function render(properties: string, gid = '3') {
    store.mapRef = parseTmx(`<map orientation="orthogonal" width="2" height="1" tilewidth="20" tileheight="20">
      <tileset firstgid="1" source="units.tsx"/>
      <objectgroup name="UnitObjects"><object id="1" gid="${gid}" x="0" y="0" width="20" height="20">
        <properties>${properties}</properties></object></objectgroup></map>`, resolveTsx)
    store.map!.tilesets[0].bitmap = document.createElement('canvas')
    app.mount(host)
    await nextTick()
    frame(0)
    return drawImage.mock.calls[0]
  }

  it('游戏单位以矩形中心显示，并按属性队伍选择图片而非旧 gid 颜色', async () => {
    const call = await render('<property name="unit" value="tank"/><property name="team" value="1"/>')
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

  it('模组单位保留显式图块图片，并使用游戏矩形位置', async () => {
    const call = await render('<property name="customUnit" value="modTank"/><property name="team" value="0"/>')
    expect(call[0]).toBe(store.map!.tilesets[0].bitmap)
    expect(call.slice(5)).toEqual([expect.closeTo(5), expect.closeTo(2.5), 95, 95])
  })
})
