import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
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
  afterEach(() => vi.unstubAllGlobals())

  it('补图和导入解码失败时保留原地图、外部引用和历史', async () => {
    const store = editor()
    const ts = store.map!.tilesets[0]
    ts.source = 'missing.tsx'
    ts.missing = true
    const before = store.exportTmxText()
    vi.stubGlobal('createImageBitmap', vi.fn().mockRejectedValue(new Error('bad png')))
    const bad = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10])
    await expect(store.attachImageToTileset(0, bad)).rejects.toThrow(/PNG/)
    await expect(store.importCustomTileset('bad', bad)).rejects.toThrow(/PNG/)
    expect(store.exportTmxText()).toBe(before)
    expect(store.canUndo).toBe(false)
    expect(store.dirty).toBe(false)
  })

  it('补图撤销恢复来源和完整几何，重做立即复用已解码位图', async () => {
    const store = editor()
    const ts = store.map!.tilesets[0]
    Object.assign(ts, { source: 'missing.tsx', missing: true, tilecount: 0, columns: 0 })
    const original = { ...ts, properties: { ...ts.properties } }
    const bitmap = { width: 40, height: 20 }
    const decode = vi.fn().mockResolvedValue(bitmap)
    vi.stubGlobal('createImageBitmap', decode)
    const png = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10])
    await store.attachImageToTileset(0, png)
    expect(ts.source).toBeUndefined()
    expect(ts.bitmap).toBe(bitmap)
    expect(ts.tilecount).toBe(2)
    expect(store.exportTmxText()).toContain('embedded_png')
    store.undo()
    expect(ts).toEqual(original)
    store.redo()
    expect(ts.bitmap).toBe(bitmap)
    expect([ts.columns, ts.imagewidth, ts.imageheight]).toEqual([2, 40, 20])
    expect(decode).toHaveBeenCalledTimes(1)
  })

  it('导入校验图块尺寸，解码等待期间切换地图不会写入新地图历史', async () => {
    const store = editor()
    vi.stubGlobal('createImageBitmap', vi.fn().mockResolvedValue({ width: 40, height: 20 }))
    const png = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10])
    await expect(store.importCustomTileset('bad', png, 0)).rejects.toThrow(/尺寸/)
    await expect(store.importCustomTileset('bad', png, 20, -1)).rejects.toThrow(/间距/)
    await expect(store.importCustomTileset('bad', png, 50)).rejects.toThrow(/尺寸/)
    const pending = store.importCustomTileset('old', png)
    store.mapRef = parseTmx(xml)
    await expect(pending).rejects.toThrow(/地图/)
    expect(store.map!.tilesets).toHaveLength(1)
    expect(store.canUndo).toBe(false)
  })

  it('多行矩形撤销同时覆盖单色、只有末行异色和局部裁剪', () => {
    const store = editor()
    store.resizeMap(10, 10)
    const data = store.activeLayer!.data
    data.fill(0x80000001)
    data[98] = 3
    const before = data.slice()
    store.fillRect(0, 1, 2, 8, 12, null)
    store.fillRect(0, 1, 2, 8, 9, { w: 1, h: 1, gids: [5] })
    store.commitStroke('重叠矩形')
    expect([...data.slice(90)]).toEqual([0x80000001, 5, 5, 5, 5, 5, 5, 5, 5, 0x80000001])
    store.undo()
    expect(data).toEqual(before)
    store.redo()
    expect(data[98]).toBe(5)
  })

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
