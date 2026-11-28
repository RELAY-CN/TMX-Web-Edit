import { beforeEach, describe, expect, it } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'
import { useEditorStore } from '@/stores/editor'
import { parseTmx } from '@/tmx/parse'

const xml = `<map orientation="orthogonal" width="2" height="1" tilewidth="20" tileheight="20">
 <tileset firstgid="1" name="units" tilewidth="20" tileheight="20" tilecount="2" columns="2"/>
 <layer name="Ground" width="2" height="1"><data encoding="csv">0,0</data></layer>
 <layer name="Items" width="2" height="1"><data encoding="csv">0,0</data></layer>
 <objectgroup name="UnitObjects"><object id="1" gid="2147483649" name="tank" x="20" y="20"/></objectgroup>
</map>`

function editor() {
  const store = useEditorStore()
  store.mapRef = parseTmx(xml)
  store.pickDefaultLayers()
  return store
}

describe('编辑历史与当前选择', () => {
  beforeEach(() => setActivePinia(createPinia()))

  it('移动图层并撤销/重做后，当前图层仍是同一个对象', () => {
    const store = editor()
    const ground = store.activeLayer
    store.moveLayer(0, 1)
    expect(store.activeLayer).toBe(ground)
    store.undo()
    expect(store.activeLayerIndex).toBe(0)
    expect(store.activeLayer).toBe(ground)
    store.redo()
    expect(store.activeLayerIndex).toBe(1)
    expect(store.activeLayer).toBe(ground)
  })

  it('删除前面的图层再撤销，不把当前图层切换到别处', () => {
    const store = editor()
    store.activeLayerIndex = 1
    const items = store.activeLayer
    store.removeLayer(0)
    expect(store.activeLayer).toBe(items)
    store.undo()
    expect(store.activeLayerIndex).toBe(1)
    expect(store.activeLayer).toBe(items)
    store.redo()
    expect(store.activeLayerIndex).toBe(0)
    expect(store.activeLayer).toBe(items)
  })

  it('缓存过的对象选择会随添加撤销/重做更新', () => {
    const store = editor()
    store.activeObjectGroupIndex = 2
    const obj = store.addObject(2, { name: 'new', type: '', x: 0, y: 0, width: 20, height: 20, rotation: 0, visible: true, properties: {}, extraAttrs: {} })!
    expect(store.selectedObject).toBe(obj)
    store.undo()
    expect(store.selectedObject).toBeNull()
    store.redo()
    store.selectedObjectId = obj.id
    expect(store.selectedObject).toBe(obj)
  })

  it('对象引用的地块集不能被删除，包括带翻转位的 GID', () => {
    const store = editor()
    store.removeTileset(0)
    expect(store.map!.tilesets).toHaveLength(1)
    expect(store.statusMessage).toContain('对象')
    store.removeObject(2, 1)
    store.removeTileset(0)
    expect(store.map!.tilesets).toHaveLength(0)
    store.undo()
    expect(store.map!.tilesets).toHaveLength(1)
  })

  it('打开另一张地图清除旧 GID 与未提交笔画', async () => {
    const store = editor()
    store.stamp = { w: 1, h: 1, gids: [123] }
    store.clipboard = { kind: 'tiles', w: 1, h: 1, gids: [123] }
    store.unitPreset = { unit: 'tank', team: '0', gid: 123 }
    store.setTile(0, 0, 0, 123)
    await store.openTmxText(xml, 'other.tmx')
    expect(store.stamp).toBeNull()
    expect(store.clipboard).toBeNull()
    expect(store.unitPreset).toBeNull()
    store.commitStroke('绘制')
    expect(store.canUndo).toBe(false)
  })

  it('导入失败保持原地图及待保存内容', async () => {
    const store = editor()
    store.setTile(0, 0, 0, 1)
    const original = store.map
    await expect(store.openTmxText(xml.replace('0,0', 'bad,0'), 'broken.tmx')).rejects.toThrow()
    expect(store.map).toBe(original)
    expect(store.dirty).toBe(true)
    expect(store.loading).toBe(false)
  })
})
