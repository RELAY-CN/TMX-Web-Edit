import { tileSourceRect } from '@/tmx/images'
import { findTilesetForGid, FLIP_D, FLIP_H, FLIP_V, rawGid, type TmxMap, type TmxObject, type TmxProperties, type TmxTileset } from '@/tmx/types'
import { getUnitPreview, unitPreviewRotation, unitTileMatches } from '@/game/unitPreview'
import { isUnitObject } from './objectGeometry'

const variants = new Map([['shallowwater.png', 5], ['deepwater.png', 2], ['water.png', 2],
  ['longgrass.png', 3], ['mountain.png', 3], ['snow.png', 2]])

function tileInfo(ts: TmxTileset, local: number) {
  const props = ts.tileProperties[local] ?? {}
  const stone = local === 7 && ts.image === 'stone.png'
  const count = Number(props.randomTileBy ?? (stone ? 4 : local === 0 ? variants.get(ts.image) ?? 0 : 0))
  const offset = Number((props.randomTileBy !== undefined ? props.randomTileFixedOffset : undefined) ?? (stone ? 23 : 0))
  return { ts, local, props, count, offset, src: tileSourceRect(ts, local) }
}

export type Tile = ReturnType<typeof tileInfo>

/** 按游戏坐标稳定选择变体，图章和对象不传坐标时使用原始图块。 */
export function tileVariant(tile: Tile, x: number, y: number) {
  return tile.count > 0 ? (x * 13 + y * 1313) % (tile.count + 1) : 0
}

/** 一个图层可能反复绘制数百万次同一个 GID，翻转位不影响图集归属。 */
export function tileLookup(map: TmxMap) {
  const cache = new Map<number, Tile | null>()
  return (gid: number) => {
    const g = rawGid(gid)
    let tile = cache.get(g)
    if (tile === undefined) {
      const ts = findTilesetForGid(map, g)
      tile = ts ? tileInfo(ts, g - ts.firstgid) : null
      cache.set(g, tile)
    }
    return tile
  }
}

export function drawTile(ctx: CanvasRenderingContext2D, tile: Tile | null, gid: number,
  dx: number, dy: number, dw: number, dh: number, tx = 0, ty = 0) {
  if (!tile?.ts.bitmap) return false
  const { ts, local, offset } = tile
  const variant = tileVariant(tile, tx, ty)
  const id = variant ? local + variant + offset : local
  if (!Number.isInteger(id) || id < 0 || id >= ts.tilecount) return false
  const src = variant ? tileSourceRect(ts, id) : tile.src
  const bitmap = tile.ts.bitmap
  if (!(gid & (FLIP_H | FLIP_V | FLIP_D))) {
    ctx.drawImage(bitmap, src.x, src.y, src.w, src.h, dx, dy, dw, dh)
  } else {
    ctx.save()
    ctx.translate(dx + dw / 2, dy + dh / 2)
    // 对角线互换在局部坐标中先执行，再按目标画布的水平、垂直方向翻转。
    ctx.scale(gid & FLIP_H ? -1 : 1, gid & FLIP_V ? -1 : 1)
    if (gid & FLIP_D) {
      ctx.rotate(Math.PI / 2)
      ctx.scale(1, -1)
      ;[dw, dh] = [dh, dw]
    }
    ctx.drawImage(bitmap, src.x, src.y, src.w, src.h, -dw / 2, -dh / 2, dw, dh)
    ctx.restore()
  }
  return true
}

type UnitImages = Record<string, HTMLImageElement>

export function drawUnitImage(ctx: CanvasRenderingContext2D, images: UnitImages, properties: TmxProperties,
  x: number, y: number, w: number, h: number, rotation = 0) {
  const preview = getUnitPreview(properties)
  const bitmap = preview && images[preview.tileset.image]
  if (!preview || !bitmap) return false
  const src = tileSourceRect(preview.tileset, preview.localId)
  // 保持原图宽高比，并让旋转后的图像仍落在对象边界内。
  const angle = rotation * Math.PI / 180
  const c = Math.abs(Math.cos(angle))
  const s = Math.abs(Math.sin(angle))
  const scale = Math.min(w / (src.w * c + src.h * s), h / (src.w * s + src.h * c))
  const iw = src.w * scale
  const ih = src.h * scale
  if (rotation % 360 === 0) {
    ctx.drawImage(bitmap, src.x, src.y, src.w, src.h, x + (w - iw) / 2, y + (h - ih) / 2, iw, ih)
  } else {
    ctx.save()
    ctx.translate(x + w / 2, y + h / 2)
    ctx.rotate(angle)
    ctx.drawImage(bitmap, src.x, src.y, src.w, src.h, -iw / 2, -ih / 2, iw, ih)
    ctx.restore()
  }
  return true
}

export function drawObjectImage(ctx: CanvasRenderingContext2D, images: UnitImages, lookup: ReturnType<typeof tileLookup>,
  obj: TmxObject, x: number, y: number, w: number, h: number) {
  const unit = isUnitObject(obj)
  if (unit && drawUnitImage(ctx, images, obj.properties, x, y, w, h, unitPreviewRotation(obj))) return true
  if (!obj.gid) return false
  const tile = lookup(obj.gid)
  if (unit && (!tile || !unitTileMatches(obj.properties, tile.props))) return false
  return drawTile(ctx, tile, obj.gid, x, y, w, h)
}
