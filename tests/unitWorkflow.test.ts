import { beforeEach, describe, expect, it } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'
import { useEditorStore } from '@/stores/editor'
import { parseTmx } from '@/tmx/parse'
import { serializeTmx } from '@/tmx/serialize'
import { isObjectGroup } from '@/tmx/types'

const unitXml = (rotation: string) => `<map orientation="orthogonal" width="4" height="3" tilewidth="20" tileheight="30"><objectgroup name="UnitObjects"><object id="1" x="20" y="30" width="20" height="30" ${rotation}><properties><property name="unit" value="tank"/><property name="team" value="0"/></properties></object></objectgroup></map>`

describe('单位数据往返与编辑', () => {
  beforeEach(() => setActivePinia(createPinia()))

  it.each(['', 'rotation="0"', 'rotation="90"', 'rotation="-45"'])('保存保留朝向属性的存在性和值：%s', (rotation) => {
    const map = parseTmx(unitXml(rotation))
    const output = serializeTmx(map)
    const node = new DOMParser().parseFromString(output, 'application/xml').querySelector('object')!
    if (rotation) expect(node.getAttribute('rotation')).toBe(rotation.split('"')[1])
    else expect(node.hasAttribute('rotation')).toBe(false)
  })

  it('撤销删除新增的可选字段，重做恢复；撤销后保存不改变缺省朝向', () => {
    const store = useEditorStore()
    store.mapRef = parseTmx(unitXml(''))
    store.updateObject(0, 1, o => { o.rotation = 0; o.point = true; o.gid = 5 })
    store.undo()
    const obj = store.map!.layers.filter(isObjectGroup)[0].objects[0]
    expect(obj.rotation).toBeUndefined()
    expect(obj.point).toBeUndefined()
    expect(obj.gid).toBeUndefined()
    expect(serializeTmx(store.map!)).not.toContain('rotation=')
    store.redo()
    expect(obj).toMatchObject({ rotation: 0, point: true, gid: 5 })
  })

  it.each([[-1, 0], [0, -1], [80, 0], [0, 90], [NaN, 0], [0, Infinity]])('非法位置不创建对象组或历史：%s,%s', (x, y) => {
    const store = useEditorStore()
    store.mapRef = parseTmx('<map orientation="orthogonal" width="4" height="3" tilewidth="20" tileheight="30"/>')
    store.setUnitPreset({ unit: 'tank', team: '0' })
    store.placeUnitAt(x, y)
    expect(store.map!.layers).toHaveLength(0)
    expect(store.canUndo).toBe(false)
  })

  it('已有单位组放置后能直接选中编辑，并且对象中心正确', () => {
    const store = useEditorStore()
    store.mapRef = parseTmx(unitXml(''))
    store.pickDefaultLayers()
    store.setUnitPreset({ unit: 'tank', team: '1' })
    store.placeUnitAt(79, 89)
    expect(store.activeObjectGroupIndex).toBe(0)
    expect(store.selectedObject).toMatchObject({ x: 60, y: 60, width: 20, height: 30, properties: { unit: 'tank', team: '1' } })
  })

  it('隐藏的单位组禁止无提示放置', () => {
    const store = useEditorStore()
    store.mapRef = parseTmx(unitXml(''))
    store.map!.layers[0].visible = false
    store.setUnitPreset({ unit: 'tank', team: '1' })
    store.placeUnitAt(0, 0)
    expect(store.map!.layers.filter(isObjectGroup)[0].objects).toHaveLength(1)
    expect(store.statusMessage).toContain('隐藏')
    expect(store.canUndo).toBe(false)
  })

  it.each(['x="NaN"', 'y="Infinity"', 'width="-1"', 'height="oops"', 'rotation=""', 'gid="4294967296"', 'gid="-1"', 'gid="1.5"'])('损坏对象字段明确拒绝导入：%s', attrs => {
    expect(() => parseTmx(`<map orientation="orthogonal" width="2" height="2"><objectgroup><object id="1" ${attrs}/></objectgroup></map>`)).toThrow()
  })
})
