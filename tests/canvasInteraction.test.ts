import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createApp, type App } from 'vue'
import { createPinia, setActivePinia } from 'pinia'
import MapCanvas from '@/components/MapCanvas.vue'
import { useEditorStore } from '@/stores/editor'
import { parseTmx } from '@/tmx/parse'

describe('画布操作保护', () => {
  let app: App
  let host: HTMLDivElement
  let store: ReturnType<typeof useEditorStore>
  let canvas: HTMLCanvasElement

  beforeEach(() => {
    const pinia = createPinia()
    setActivePinia(pinia)
    store = useEditorStore()
    store.mapRef = parseTmx('<map orientation="orthogonal" width="2" height="1"><layer name="Ground" width="2" height="1"><data encoding="csv">1,1</data></layer></map>')
    store.pickDefaultLayers()
    store.showMinimap = false
    vi.stubGlobal('requestAnimationFrame', vi.fn(() => 1))
    vi.stubGlobal('cancelAnimationFrame', vi.fn())
    vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} })
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 200, 100))
    host = document.createElement('div')
    document.body.appendChild(host)
    app = createApp(MapCanvas).use(pinia)
    app.mount(host)
    canvas = host.querySelector('canvas')!
  })

  afterEach(() => {
    app.unmount()
    host.remove()
    document.querySelectorAll('.dialog-mask').forEach((el) => el.remove())
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
  })

  function key(code: string, init: KeyboardEventInit = {}, target: EventTarget = window) {
    const event = new KeyboardEvent('keydown', { code, bubbles: true, cancelable: true, ...init })
    target.dispatchEvent(event)
    return event
  }

  function click(button = 0) {
    canvas.dispatchEvent(new MouseEvent('mousedown', { button, clientX: 50, clientY: 50, bubbles: true }))
    window.dispatchEvent(new MouseEvent('mouseup', { button, clientX: 50, clientY: 50 }))
  }

  it.each(['fill', 'rect'] as const)('没有图章时左键 %s 不得擦除，右键仍可擦除和撤销', (tool) => {
    store.tool = tool
    click()
    expect(Array.from(store.activeLayer!.data)).toEqual([1, 1])
    expect(store.canUndo).toBe(false)
    expect(store.statusMessage).toContain('选择地块')
    click(2)
    expect(store.activeLayer!.data[0]).toBe(0)
    store.undo()
    expect(Array.from(store.activeLayer!.data)).toEqual([1, 1])
  })

  it('Ctrl/Meta/Alt 组合键不误切工具或对象显隐', () => {
    for (const modifier of [{ ctrlKey: true }, { metaKey: true }, { altKey: true }]) {
      key('KeyF', modifier)
      key('KeyH', modifier)
      expect(store.tool).toBe('brush')
      expect(store.showObjects).toBe(true)
    }
  })

  it('Cmd+Z 与 Cmd+Shift+Z 支持撤销和重做', () => {
    store.setTile(0, 0, 0, 2)
    store.commitStroke('绘制')
    expect(key('KeyZ', { metaKey: true }).defaultPrevented).toBe(true)
    expect(store.activeLayer!.data[0]).toBe(1)
    key('KeyZ', { metaKey: true, shiftKey: true })
    expect(store.activeLayer!.data[0]).toBe(2)
  })

  it('弹窗与可编辑文本中不触发画布快捷键', () => {
    const dialog = document.createElement('div')
    dialog.className = 'dialog-mask'
    document.body.appendChild(dialog)
    key('KeyE')
    expect(store.tool).toBe('brush')
    dialog.remove()
    const editable = document.createElement('div')
    editable.setAttribute('contenteditable', 'true')
    host.appendChild(editable)
    key('KeyE', {}, editable)
    expect(store.tool).toBe('brush')
    key('KeyE', { isComposing: true })
    expect(store.tool).toBe('brush')
  })
})
