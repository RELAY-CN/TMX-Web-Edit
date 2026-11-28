/** 编辑器独立使用官方单位图集，不向地图添加地块集或虚构 gid。 */
import { onMounted, shallowRef } from 'vue'
import { builtinImageUrl, resolveTsx } from './builtin'
import type { TmxObject, TmxProperties, TmxTileset } from '@/tmx/types'
import { BUILTIN_UNITS } from './units'

interface UnitSprite {
  tileset: TmxTileset
  localId: number
  team: string
  variant: string
}

export interface UnitPreview extends UnitSprite {
  /** 官方图集只提供部分队伍的变体；其他队伍共用同类型示意图。 */
  teamMatches: boolean
}

const atlases = ['units.tsx', 'misc.tsx'].map((source): TmxTileset => ({
  ...resolveTsx(source)!, firstgid: 1,
}))
const sprites = new Map<string, UnitSprite[]>()
const normalizeTeam = (team: string) => team.toLowerCase() === 'none' ? '-1' : team
// 游戏 ar 枚举通过 turret.a_(type) 构造这些升级单位，别名仅用于预览匹配。
const turretVariants: Record<string, string> = {
  turrett2: 'gunT2',
  turrett3: 'gunT3',
  turret_artillery: 'artillery',
  turret_flamethrower: 'flamethrower',
}

for (const tileset of atlases) {
  for (const [id, props] of Object.entries(tileset.tileProperties)) {
    if (!props.unit || props.customUnit) continue
    const name = props.unit.toLowerCase()
    const variants = sprites.get(name) ?? []
    variants.push({ tileset, localId: Number(id), team: normalizeTeam(props.team ?? ''), variant: props.type ?? '' })
    sprites.set(name, variants)
  }
}

export function getUnitPreview(properties: TmxProperties): UnitPreview | null {
  // 游戏优先读取 customUnit，不能用同名原版单位冒充模组图像。
  if ('customUnit' in properties || !properties.unit) return null
  const name = properties.unit.toLowerCase()
  const aliasType = Object.hasOwn(turretVariants, name) ? turretVariants[name] : undefined
  const type = properties.type ?? aliasType ?? ''
  // 先匹配形态再匹配队伍，不能为了颜色把升级炮塔或树变体替换成默认形态。
  const variants = sprites.get(aliasType ? 'turret' : name)?.filter((sprite) => sprite.variant === type)
  if (!variants?.length) return null
  const team = normalizeTeam(properties.team ?? '')
  const exact = variants.find((sprite) => sprite.team === team)
  return { ...(exact ?? variants[0]), teamMatches: !!exact }
}

/** 没有官方预览时，只使用能证明同名同形态的显式图块，防止旧 gid 冒充新单位。 */
export function unitTileMatches(unit: TmxProperties, tile: TmxProperties): boolean {
  if ('customUnit' in unit) {
    return tile.customUnit === unit.customUnit || (!('unit' in tile) && !('customUnit' in tile))
  }
  if ('customUnit' in tile || !unit.unit || !tile.unit) return false
  return unit.unit.toLowerCase() === tile.unit.toLowerCase() && (unit.type ?? '') === (tile.type ?? '') &&
    normalizeTeam(unit.team ?? '') === normalizeTeam(tile.team ?? '')
}

const mobileUnits = new Set(BUILTIN_UNITS.filter(u => !['建筑', '其他'].includes(u.category)).map(u => u.name.toLowerCase()))

/** 官方移动单位图标朝上；游戏缺省朝向为右，有 rotation 时减90度。随机方向无法静态预测。 */
export function unitPreviewRotation(obj: TmxObject): number {
  if ('customUnit' in obj.properties || 'randomRotate' in obj.properties ||
      !mobileUnits.has((obj.properties.unit ?? '').toLowerCase())) return 0
  return obj.rotation ?? 90
}

const images = shallowRef<Record<string, HTMLImageElement>>({})
const failedImages = shallowRef<string[]>([])
const requested = new Set<string>()

function requestImage(filename: string) {
  if (requested.has(filename)) return
  requested.add(filename)
  const img = new Image()
  img.onload = () => { images.value = { ...images.value, [filename]: img } }
  img.onerror = () => { failedImages.value = [...failedImages.value, filename] }
  img.src = builtinImageUrl(filename)
}

function retryFailedImages() {
  const failed = failedImages.value
  failedImages.value = []
  for (const filename of failed) {
    requested.delete(filename)
    requestImage(filename)
  }
}

/** 列表和画布共享图片加载；异步完成后由响应式状态触发重绘。 */
export function useUnitPreviewImages() {
  onMounted(() => {
    for (const atlas of atlases) {
      const filename = atlas.image
      requestImage(filename)
    }
  })
  return { images, failedImages, retryFailedImages }
}
