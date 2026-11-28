import type { TmxMap, TmxObject } from '@/tmx/types'

export const isUnitObject = (obj: TmxObject) => 'unit' in obj.properties || 'customUnit' in obj.properties

/** 图片、选择框与命中使用同一边界，区分游戏单位中心和普通 TMX 图块的左下锚点。 */
export function objectBounds(obj: TmxObject, map: Pick<TmxMap, 'tilewidth' | 'tileheight'>) {
  const unit = isUnitObject(obj)
  const w = unit || obj.gid ? obj.width || map.tilewidth : obj.width
  const h = unit || obj.gid ? obj.height || map.tileheight : obj.height
  return {
    x: obj.x + (unit ? (obj.width - w) / 2 : 0),
    y: obj.y + (unit ? (obj.height - h) / 2 : obj.gid ? -h : 0),
    w, h,
  }
}
