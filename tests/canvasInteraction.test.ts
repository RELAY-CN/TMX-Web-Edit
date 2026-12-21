import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createApp, nextTick, type App } from 'vue'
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

  it('快速拖动补齐两次事件之间的格子，整笔可撤销', async () => {
    store.mapRef = parseTmx('<map orientation="orthogonal" width="10" height="1"><layer name="Ground" width="10" height="1"><data encoding="csv">1,1,1,1,1,1,1,1,1,1</data></layer></map>')
    store.tool = 'erase'
    await nextTick()
    canvas.dispatchEvent(new MouseEvent('mousedown', { clientX: 10, clientY: 50 }))
    canvas.dispatchEvent(new MouseEvent('mousemove', { clientX: 190, clientY: 50 }))
    window.dispatchEvent(new MouseEvent('mouseup'))
    expect([...store.activeLayer!.data]).toEqual(Array(10).fill(0))
    store.undo()
    expect([...store.activeLayer!.data]).toEqual(Array(10).fill(1))
  })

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

  function unit(visible = true) {
    store.mapRef = parseTmx(`<map orientation="orthogonal" width="2" height="1" tilewidth="20" tileheight="20"><objectgroup name="UnitObjects"><object id="1" x="3" y="0" width="20" height="20" visible="${visible ? 1 : 0}"><properties><property name="unit" value="tank"/><property name="team" value="0"/></properties></object></objectgroup></map>`)
    store.tool = 'object'
  }

  it('隐藏对象和关闭对象显示时不能点击选中', async () => {
    unit(false)
    await nextTick()
    click()
    expect(store.selectedObjectId).toBe(-1)
    unit()
    store.showObjects = false
    await nextTick()
    click()
    expect(store.selectedObjectId).toBe(-1)
  })

  it('右键不拖动对象，左键微小抖动不吸附或污染历史', async () => {
    unit()
    await nextTick()
    const move = () => canvas.dispatchEvent(new MouseEvent('mousemove', { clientX: 51, clientY: 50 }))
    canvas.dispatchEvent(new MouseEvent('mousedown', { button: 2, clientX: 50, clientY: 50 }))
    move()
    window.dispatchEvent(new MouseEvent('mouseup', { button: 2 }))
    expect(store.canUndo).toBe(false)
    store.dirty = false
    canvas.dispatchEvent(new MouseEvent('mousedown', { button: 0, clientX: 50, clientY: 50 }))
    move()
    window.dispatchEvent(new MouseEvent('mouseup'))
    expect(store.selectedObject?.x).toBe(3)
    expect(store.canUndo).toBe(false)
    expect(store.dirty).toBe(false)
  })

  it('拖动途中撤销提交本次拖动，松手不重写历史', async () => {
    unit()
    await nextTick()
    canvas.dispatchEvent(new MouseEvent('mousedown', { button: 0, clientX: 50, clientY: 50 }))
    canvas.dispatchEvent(new MouseEvent('mousemove', { clientX: 100, clientY: 50 }))
    expect(store.selectedObject!.x).not.toBe(3)
    key('KeyZ', { ctrlKey: true })
    expect(store.selectedObject!.x).toBe(3)
    window.dispatchEvent(new MouseEvent('mouseup'))
    expect(store.canRedo).toBe(true)
    store.redo()
    expect(store.selectedObject!.x).toBe(10)
  })

  it('拖动途中按 Ctrl 仍能切换到像素吸附，不提前结束拖动', async () => {
    unit()
    await nextTick()
    canvas.dispatchEvent(new MouseEvent('mousedown', { button: 0, clientX: 50, clientY: 50 }))
    key('ControlLeft', { ctrlKey: true })
    canvas.dispatchEvent(new MouseEvent('mousemove', { clientX: 69, clientY: 50, ctrlKey: true }))
    window.dispatchEvent(new MouseEvent('mouseup'))
    expect(store.selectedObject!.x).toBe(7)
    store.undo()
    expect(store.selectedObject!.x).toBe(3)
  })

  it('普通图块按图片位置命中，缩放右下角保持左上角不动', async () => {
    store.mapRef = parseTmx('<map orientation="orthogonal" width="2" height="1" tilewidth="20" tileheight="20"><objectgroup name="Objects"><object id="1" gid="1" x="0" y="10" width="10" height="10"/></objectgroup></map>')
    store.tool = 'object'
    await nextTick()
    canvas.dispatchEvent(new MouseEvent('mousedown', { button: 0, clientX: 30, clientY: 25 }))
    window.dispatchEvent(new MouseEvent('mouseup'))
    expect(store.selectedObjectId).toBe(1)
    canvas.dispatchEvent(new MouseEvent('mousedown', { button: 0, clientX: 52.5, clientY: 50 }))
    canvas.dispatchEvent(new MouseEvent('mousemove', { clientX: 100, clientY: 97.5 }))
    window.dispatchEvent(new MouseEvent('mouseup'))
    expect(store.selectedObject).toMatchObject({ x: 0, y: 20, width: 20, height: 20 })
    store.undo()
    expect(store.selectedObject).toMatchObject({ x: 0, y: 10, width: 10, height: 10 })
  })

  it('点状单位按完整预览范围命中', async () => {
    store.mapRef = parseTmx('<map orientation="orthogonal" width="2" height="1" tilewidth="20" tileheight="20"><objectgroup name="UnitObjects"><object id="1" x="20" y="10"><point/><properties><property name="unit" value="tank"/></properties></object></objectgroup></map>')
    store.tool = 'object'
    await nextTick()
    canvas.dispatchEvent(new MouseEvent('mousedown', { button: 0, clientX: 65, clientY: 25 }))
    window.dispatchEvent(new MouseEvent('mouseup'))
    expect(store.selectedObjectId).toBe(1)
  })
})
