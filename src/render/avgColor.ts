/**
 * 每个地块的平均颜色缓存 —— 用于低缩放级别的快速渲染（1 tile = 1 像素纹理）。
 */
import type { TmxMap, TmxTileset } from '@/tmx/types'
import { findTilesetForGid, isTileLayer, rawGid } from '@/tmx/types'

const cache = new WeakMap<TmxTileset, { bitmap: TmxTileset['bitmap']; colors: Uint32Array }>()

/** 计算地块集中每个 tile 的平均颜色（ABGR packed，直接写入 ImageData 缓冲区） */
export function tilesetAvgColors(ts: TmxTileset): Uint32Array | null {
  if (!ts.bitmap) return null
  const cached = cache.get(ts)
  if (cached?.bitmap === ts.bitmap) return cached.colors

  const cols = ts.columns || 1
  const rows = Math.max(1, Math.ceil(Math.max(ts.tilecount, 1) / cols))
  const canvas = document.createElement('canvas')
  canvas.width = cols
  canvas.height = rows
  const ctx = canvas.getContext('2d', { willReadFrequently: true })!
  ctx.imageSmoothingEnabled = true

  // 把每个 tile 中心区域缩到 1px：直接整图缩放近似（margin/spacing 小时误差可忽略）
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      const sx = ts.margin + c * (ts.tilewidth + ts.spacing)
      const sy = ts.margin + r * (ts.tileheight + ts.spacing)
      ctx.drawImage(ts.bitmap, sx, sy, ts.tilewidth, ts.tileheight, c, r, 1, 1)
    }
  }
  const img = ctx.getImageData(0, 0, cols, rows)
  const colors = new Uint32Array(img.data.buffer)
  cache.set(ts, { bitmap: ts.bitmap, colors })
  return colors
}

/** gid -> ABGR 颜色（0 表示透明/无） */
function gidColor(map: TmxMap, g: number): number {
  const best = findTilesetForGid(map, g)
  if (!best) return 0
  const colors = tilesetAvgColors(best)
  if (!colors) return 0xff404040
  const local = g - best.firstgid
  if (local < 0 || local >= colors.length) return 0xff404040
  return colors[local]
}

export type TileArea = { left: number; top: number; right: number; bottom: number }

/** 范围按格计算，右、下边界不包含在内。 */
export function unionArea(a: TileArea | undefined, b: TileArea): TileArea {
  return a ? {
    left: Math.min(a.left, b.left), top: Math.min(a.top, b.top),
    right: Math.max(a.right, b.right), bottom: Math.max(a.bottom, b.bottom),
  } : b
}

const textures = new WeakMap<TmxMap, {
  canvas: HTMLCanvasElement; rev: number; active: number; dirty?: TileArea
}>()

/** 只接续已知修订。中间漏过结构变化时保留版本差，下一帧会完整重建。 */
export function advanceTexture(map: TmxMap, rev: number, area: TileArea | null) {
  const cached = textures.get(map)
  if (!cached || cached.rev !== rev) return
  if (area) cached.dirty = unionArea(cached.dirty, area)
  cached.rev++
}

/** 小地图和缩小的主视图共用同一张纹理，视口移动时只需重新采样。 */
export function averageTexture(map: TmxMap, rev: number, active: number) {
  const cached = textures.get(map)
  const canvas = cached?.canvas ?? document.createElement('canvas')
  const current = cached?.rev === rev && cached.active === active &&
    canvas.width === map.width && canvas.height === map.height
  if (current && !cached.dirty) return canvas
  const area = current ? cached.dirty : undefined
  const left = Math.max(0, area?.left ?? 0)
  const top = Math.max(0, area?.top ?? 0)
  const right = Math.min(map.width, area?.right ?? map.width)
  const bottom = Math.min(map.height, area?.bottom ?? map.height)
  if (right <= left || bottom <= top) {
    if (cached) cached.dirty = undefined
    return canvas
  }
  if (canvas.width !== map.width) canvas.width = map.width
  if (canvas.height !== map.height) canvas.height = map.height
  const ctx = canvas.getContext('2d')!
  // 从底色重算变动区域的所有可见层，擦除和半透明叠加都不会留下旧像素。
  const stride = right - left
  const img = ctx.createImageData(stride, bottom - top)
  const buf = new Uint32Array(img.data.buffer)
  buf.fill(0xff080d0b)
  const colors = new Map<number, number>()
  for (const [index, layer] of map.layers.entries()) {
    if (!isTileLayer(layer) || !layer.visible || layer.opacity <= 0) continue
    const opacity = layer.opacity * (active >= 0 && active !== index ? 0.35 : 1)
    const width = Math.min(right, layer.width)
    const height = Math.min(bottom, layer.height)
    const { data } = layer
    for (let y = top; y < height; y++) {
      const src = y * layer.width
      let i = (y - top) * stride
      for (let x = left; x < width; x++, i++) {
        const g = rawGid(data[src + x])
        if (!g) continue
        let c = colors.get(g)
        if (c === undefined) {
          c = gidColor(map, g)
          colors.set(g, c)
        }
        const alpha = (c >>> 24) * opacity / 255
        if (alpha >= 1) buf[i] = c
        else if (alpha > 0) {
          for (let k = 0; k < 3; k++) {
            const a = i * 4 + k
            img.data[a] += (((c >>> (8 * k)) & 255) - img.data[a]) * alpha
          }
        }
      }
    }
  }
  ctx.putImageData(img, left, top)
  textures.set(map, { canvas, rev, active })
  return canvas
}
