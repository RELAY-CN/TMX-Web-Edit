import { afterEach, describe, expect, it, vi } from 'vitest'
import { createApp, h, nextTick, type App } from 'vue'
import { createPinia, setActivePinia } from 'pinia'
import MapCanvas from '@/components/MapCanvas.vue'
import UnitPanel from '@/components/UnitPanel.vue'
import { useEditorStore } from '@/stores/editor'
import { parseTmx } from '@/tmx/parse'
import { getUnitPreview } from '@/game/unitPreview'
import { resolveTsx } from '@/game/builtin'
import { tileSourceRect } from '@/tmx/images'

describe('单位图片交互', () => {
  let app: App
  let host: HTMLDivElement

  afterEach(() => {
    app?.unmount()
    host?.remove()
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
  })

  it('图片异步加载后刷新列表和画布；切队伍刷新悬停图；放置位置一致；失败明确显示', async () => {
    const requested: HTMLImageElement[] = []
    vi.stubGlobal('Image', function () {
      const image = document.createElement('img')
      image.width = 200
      image.height = 665
      requested.push(image)
      return image
    })
    let frame: FrameRequestCallback
    vi.stubGlobal('requestAnimationFrame', vi.fn((cb: FrameRequestCallback) => { frame = cb; return 1 }))
    vi.stubGlobal('cancelAnimationFrame', vi.fn())
    vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} })
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 200, 100))
    const drawImage = vi.fn()
    const fillText = vi.fn()
    const ctx = new Proxy({ drawImage, fillText, measureText: () => ({ width: 30 }) }, {
      get: (target, key) => key in target ? target[key as keyof typeof target] : vi.fn(),
    })
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(ctx as unknown as CanvasRenderingContext2D)
    const pinia = createPinia()
    setActivePinia(pinia)
    const store = useEditorStore()
    store.mapRef = parseTmx('<map orientation="orthogonal" width="2" height="1" tilewidth="20" tileheight="20"/>')
    store.showMinimap = false
    host = document.createElement('div')
    document.body.appendChild(host)
    app = createApp({ render: () => h('div', [h(UnitPanel), h(MapCanvas)]) }).use(pinia)
    app.mount(host)
    const tank = host.querySelector<HTMLButtonElement>('.unit-item[title="tank"]')!
    const canvas = host.querySelector('canvas')!
    tank.click()
    canvas.dispatchEvent(new MouseEvent('mousemove', { clientX: 150, clientY: 50 }))
    await nextTick()
    frame!(0)
    expect(tank.textContent).toContain('图片加载中')
    expect(drawImage).not.toHaveBeenCalled()
    // 同时挂载列表中几十个缩略图与画布，也只加载两张共享图集。
    expect(requested).toHaveLength(2)
    const unitsImage = requested.find((img) => img.src.endsWith('/units.png'))!
    unitsImage.dispatchEvent(new Event('load'))
    await nextTick()
    frame!(1)
    expect(tank.querySelector('.sprite')).not.toBeNull()
    expect(drawImage).toHaveBeenLastCalledWith(unitsImage, 43, 1, 20, 20, 100, expect.closeTo(2.5), 95, 95)

    // 鼠标保持原地，切换队伍仍需要重绘。
    const select = host.querySelector('select')!
    select.value = '1'
    select.dispatchEvent(new Event('change'))
    await nextTick()
    frame!(2)
    const red = getUnitPreview({ unit: 'tank', team: '1' })!
    const redRect = tileSourceRect(red.tileset, red.localId)
    expect(drawImage).toHaveBeenLastCalledWith(unitsImage, redRect.x, redRect.y, 20, 20, 100, expect.closeTo(2.5), 95, 95)
    expect(store.unitPreset).toEqual({ unit: 'tank', team: '1' })

    store.placeUnitAt(0, 0)
    store.selectedObjectId = null
    drawImage.mockClear()
    fillText.mockClear()
    await nextTick()
    frame!(3)
    expect(drawImage.mock.calls).toContainEqual([unitsImage, redRect.x, redRect.y, 20, 20, expect.closeTo(5), expect.closeTo(2.5), 95, 95])
    expect(fillText).not.toHaveBeenCalled()
    expect(store.map!.tilesets).toHaveLength(0)

    // 即使地图已包含单位图集，点选面板也不能注入改变锚点语义的 gid。
    store.map!.tilesets.push({ ...resolveTsx('units.tsx')!, firstgid: 1 })
    store.structRev++
    tank.click()
    expect(store.unitPreset).toEqual({ unit: 'tank', team: '1' })

    requested.find((img) => img.src.endsWith('/misc.png'))!.dispatchEvent(new Event('error'))
    await nextTick()
    expect(host.querySelector('.unit-item[title="tree"]')!.textContent).toContain('图片加载失败')
    expect(host.querySelector('.unit-item[title="megaTank"]')!.textContent).toContain('无预览')
    host.querySelector<HTMLButtonElement>('.image-error button')!.click()
    await nextTick()
    expect(requested).toHaveLength(3)
    expect(requested[2].src).toContain('/misc.png')
    expect(host.querySelector('.unit-item[title="tree"]')!.textContent).toContain('图片加载中')
    requested[2].dispatchEvent(new Event('load'))
    await nextTick()
    expect(host.querySelector('.unit-item[title="tree"] .sprite')).not.toBeNull()
    expect(host.querySelector('.image-error')).toBeNull()
  })
})
