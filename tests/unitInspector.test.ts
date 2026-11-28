import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { createApp, nextTick, type App } from 'vue'
import { createPinia, setActivePinia } from 'pinia'
import ObjectInspector from '@/components/ObjectInspector.vue'
import { useEditorStore } from '@/stores/editor'
import { parseTmx } from '@/tmx/parse'

describe('单位属性面板', () => {
  let app: App
  let host: HTMLDivElement
  let store: ReturnType<typeof useEditorStore>

  beforeEach(() => {
    const pinia = createPinia()
    setActivePinia(pinia)
    store = useEditorStore()
    store.mapRef = parseTmx('<map orientation="orthogonal" width="2" height="2"><objectgroup name="UnitObjects"><object id="1" width="20" height="20"><properties><property name="unit" value="tank"/><property name="team" value="0"/><property name="randomRotate" value="false"/></properties></object></objectgroup></map>')
    store.activeObjectGroupIndex = 0
    store.selectedObjectId = 1
    host = document.createElement('div')
    document.body.appendChild(host)
    app = createApp(ObjectInspector).use(pinia)
    app.mount(host)
  })

  afterEach(() => {
    app.unmount()
    host.remove()
  })

  async function change(selector: string, value: string) {
    const input = host.querySelector<HTMLInputElement>(selector)!
    input.value = value
    input.dispatchEvent(new Event('change'))
    await nextTick()
    return input
  }

  it('游戏导出的无 type 单位能编辑队伍和朝向，撤销恢复缺省', async () => {
    await change('#object-field-team', '1')
    expect(store.selectedObject!.properties.team).toBe('1')
    await change('#unit-rotation', '0')
    expect(store.selectedObject!.rotation).toBe(0)
    store.undo()
    await nextTick()
    expect(store.selectedObject!.rotation).toBeUndefined()
    expect(host.querySelector<HTMLInputElement>('#unit-rotation')!.value).toBe('')
    store.redo()
    await change('#unit-rotation', '')
    expect(store.selectedObject!.rotation).toBeUndefined()
    store.undo()
    expect(store.selectedObject!.rotation).toBe(0)
  })

  it('randomRotate 按属性存在性显示，并可关闭及撤销', async () => {
    const input = host.querySelector<HTMLInputElement>('#object-field-randomRotate')!
    expect(input.checked).toBe(true)
    expect(input.parentElement!.textContent).toContain('已启用')
    input.click()
    await nextTick()
    expect('randomRotate' in store.selectedObject!.properties).toBe(false)
    store.undo()
    await nextTick()
    expect(input.checked).toBe(true)
    expect(store.selectedObject!.properties.randomRotate).toBe('false')
  })

  it('拒绝负宽高及空坐标，恢复输入框且不生成历史', async () => {
    expect((await change('[aria-label="宽"]', '-5')).value).toBe('20')
    expect((await change('[aria-label="X"]', '')).value).toBe('0')
    expect(store.selectedObject).toMatchObject({ x: 0, width: 20 })
    expect(store.canUndo).toBe(false)
    expect(store.statusMessage).toContain('有效数字')
  })

  it('隐藏单位可通过属性面板恢复，且显隐可撤销', async () => {
    const input = host.querySelector<HTMLInputElement>('.section > .check input')!
    input.click()
    await nextTick()
    expect(store.selectedObject!.visible).toBe(false)
    store.undo()
    await nextTick()
    expect(input.checked).toBe(true)
  })

  it('unit 属性优先于误填的触发器 type，队伍字段不重复', async () => {
    store.updateObject(0, 1, o => { o.type = 'unitAdd' })
    await nextTick()
    expect(host.querySelectorAll('#object-field-team')).toHaveLength(1)
    expect(host.querySelector('#object-field-spawnUnits')).toBeNull()
  })
})
