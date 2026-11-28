import { beforeEach, describe, expect, it } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'
import { getUnitPreview } from '@/game/unitPreview'
import { resolveTsx } from '@/game/builtin'
import { useEditorStore } from '@/stores/editor'
import { parseTmx } from '@/tmx/parse'
import { serializeTmx } from '@/tmx/serialize'
import { isObjectGroup } from '@/tmx/types'
import { tileSourceRect } from '@/tmx/images'

describe('独立单位图集预览', () => {
  it('没有地图地块集时也能解析坦克图像，包含图块间距', () => {
    const preview = getUnitPreview({ unit: 'tank', team: '0' })!
    expect(preview.tileset.image).toBe('units.png')
    expect(tileSourceRect(preview.tileset, preview.localId)).toEqual({ x: 43, y: 1, w: 20, h: 20 })
    expect(preview.teamMatches).toBe(true)
  })

  it('优先匹配队伍，缺少队伍变体时明确标记为示意图', () => {
    const green = getUnitPreview({ unit: 'tank', team: '0' })!
    const red = getUnitPreview({ unit: 'tank', team: '1' })!
    expect(red.localId).not.toBe(green.localId)
    expect(red.tileset.tileProperties[red.localId].team).toBe('1')
    expect(red.teamMatches).toBe(true)
    expect(getUnitPreview({ unit: 'tank', team: '9' })!.teamMatches).toBe(false)
  })

  it('名称大小写与两种中立队伍写法兼容', () => {
    expect(getUnitPreview({ unit: 'NukeLaucher', team: '0' })).not.toBeNull()
    expect(getUnitPreview({ unit: 'ladybug', team: '0' })).not.toBeNull()
    const tree = getUnitPreview({ unit: 'tree', team: '-1' })!
    expect(tree.tileset.image).toBe('misc.png')
    expect(tree.teamMatches).toBe(true)
    expect(getUnitPreview({ unit: 'tank', team: 'none' })!.teamMatches).toBe(true)
  })

  it('缺失类型和 customUnit 不冒充原版图像，触发器也不误匹配', () => {
    expect(getUnitPreview({ unit: 'unknown', team: '0' })).toBeNull()
    expect(getUnitPreview({ unit: 'megaTank', team: '0' })).toBeNull()
    expect(getUnitPreview({ customUnit: 'tank', team: '0' })).toBeNull()
    expect(getUnitPreview({ unit: 'tank', customUnit: 'modTank', team: '0' })).toBeNull()
    expect(getUnitPreview({ unit: 'tank', customUnit: '', team: '0' })).toBeNull()
    expect(getUnitPreview({ spawnUnits: 'tank', team: '0' })).toBeNull()
  })

  it('区分炮塔形态和树的变体，缺失形态不冒充默认图片', () => {
    const artillery = getUnitPreview({ unit: 'turret', type: 'artillery', team: '1' })!
    expect(artillery.localId).toBe(253)
    expect(getUnitPreview({ unit: 'tree', type: '1.3', team: 'none' })!.localId).toBe(13)
    expect(getUnitPreview({ unit: 'turret', type: 'gunT3', team: '0' })).toBeNull()
    expect(getUnitPreview({ unit: 'turret', team: '1' })!.localId).toBe(52)
  })

  it.each([
    ['turretT2', 'gunT2', 256],
    ['turret_artillery', 'artillery', 257],
    ['turret_flamethrower', 'flamethrower', 258],
  ])('按游戏定义解析炮塔别名 %s', (unit, type, id) => {
    expect(getUnitPreview({ unit, team: '0' })!.localId).toBe(id)
    expect(getUnitPreview({ unit, team: '0' })).toEqual(getUnitPreview({ unit: 'turret', type, team: '0' }))
  })
})

describe('单位保存与重开', () => {
  beforeEach(() => setActivePinia(createPinia()))

  it('按名称放置无需额外地块集或 gid，重开仍能解析相同预览', () => {
    const store = useEditorStore()
    store.mapRef = parseTmx('<map orientation="orthogonal" width="10" height="10" tilewidth="20" tileheight="20"/>')
    store.setUnitPreset({ unit: 'tank', team: '1' })
    store.placeUnitAt(45, 65)
    const reopened = parseTmx(serializeTmx(store.map!), resolveTsx)
    expect(reopened.tilesets).toHaveLength(0)
    const group = reopened.layers.find(isObjectGroup)!
    const unit = group.objects[0]
    expect(unit.gid).toBeUndefined()
    expect([unit.x, unit.y, unit.width, unit.height]).toEqual([40, 60, 20, 20])
    expect(unit.properties).toEqual({ unit: 'tank', team: '1' })
    expect(getUnitPreview(unit.properties)?.teamMatches).toBe(true)
  })
})
