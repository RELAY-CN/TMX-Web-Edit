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

  it('批量填充裁剪后仍按原点平铺，交叠笔画按逆序撤销', () => {
    const store = editor()
    const stamp = { w: 2, h: 1, gids: [1, 0x80000002] }
    store.fillRect(0, 2, 0, -1, 0, stamp)
    expect(store.rev).toBe(1)
    expect([...store.activeLayer!.data]).toEqual([0x80000002, 1])
    store.applyStamp(0, 1, 0, { ...stamp, gids: [3, 4] })
    store.commitStroke('笔画')
    stamp.gids[1] = 7
    store.undo()
    expect([...store.activeLayer!.data]).toEqual([0, 0])
    store.redo()
    expect([...store.activeLayer!.data]).toEqual([0x80000002, 3])
  })

  it('油漆桶只填连通区域，图章含原色也能跨行，重复填充不写历史', () => {
    const store = editor()
    store.resizeMap(10, 10)
    const data = store.activeLayer!.data
    for (let i = 4; i < 100; i += 10) data[i] = 7
    const before = data.slice()
    const rev = store.rev
    store.bucketFill(0, 0, 0, { w: 2, h: 1, gids: [0, 2] })
    store.commitStroke('油漆桶')
    expect(store.rev).toBe(rev + 1)
    expect([...data.slice(90)]).toEqual([0, 2, 0, 2, 7, 0, 0, 0, 0, 0])
    store.fillRect(0, 0, 0, 3, 9, { w: 2, h: 1, gids: [0, 2] })
    store.commitStroke('重复')
    store.undo()
    expect(data).toEqual(before)
    store.redo()
    expect(data[93]).toBe(2)
  })

  it('调整尺寸和地图属性合为一步，保留原本与地图不同宽的图层', () => {
    const store = editor()
    const layer = store.activeLayer!
    layer.width = 1
    layer.height = 2
    layer.data.set([5, 8])
    store.resizeMap(10, 10, { weather: 'snow' })
    expect(layer.data[10]).toBe(8)
    expect(store.map!.properties.weather).toBe('snow')
    store.toggleLayerVisible(0)
    store.undo()
    expect(layer.visible).toBe(true)
    store.undo()
    expect([layer.width, layer.height, ...layer.data]).toEqual([1, 2, 5, 8])
    expect(store.map!.properties).toEqual({})
    store.redo()
    expect(layer.data[10]).toBe(8)
    expect(store.map!.properties.weather).toBe('snow')
  })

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
