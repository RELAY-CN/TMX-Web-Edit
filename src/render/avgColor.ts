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

const textures = new WeakMap<TmxMap, { canvas: HTMLCanvasElement; rev: number; active: number }>()

/** 小地图和缩小的主视图共用同一张纹理，视口移动时只需重新采样。 */
export function averageTexture(map: TmxMap, rev: number, active: number) {
  const cached = textures.get(map)
  if (cached?.rev === rev && cached.active === active) return cached.canvas
  const canvas = cached?.canvas ?? document.createElement('canvas')
  if (canvas.width !== map.width) canvas.width = map.width
  if (canvas.height !== map.height) canvas.height = map.height
  const ctx = canvas.getContext('2d')!
  const img = ctx.createImageData(map.width, map.height)
  const buf = new Uint32Array(img.data.buffer)
  buf.fill(0xff080d0b)
  const colors = new Map<number, number>()
  for (const [index, layer] of map.layers.entries()) {
    if (!isTileLayer(layer) || !layer.visible || layer.opacity <= 0) continue
    const opacity = layer.opacity * (active >= 0 && active !== index ? 0.35 : 1)
    const width = Math.min(map.width, layer.width)
    const height = Math.min(map.height, layer.height)
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const g = rawGid(layer.data[y * layer.width + x])
        if (!g) continue
        let c = colors.get(g)
        if (c === undefined) {
          c = gidColor(map, g)
          colors.set(g, c)
        }
        const i = y * map.width + x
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
  ctx.putImageData(img, 0, 0)
  textures.set(map, { canvas, rev, active })
  return canvas
}
