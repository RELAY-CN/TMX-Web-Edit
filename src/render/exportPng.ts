import { isTileLayer, type TmxMap, type TmxProperties } from '@/tmx/types'
import { isUnitObject, objectBounds } from './objectGeometry'
import { drawObjectImage, drawTile, tileLookup, tileVariant, type Tile } from './tiles'

/** 分配画布之前限制到 64 MiB RGBA 像素，避免先创建原尺寸的超大图。 */
export function pngDimensions(map: TmxMap) {
  const w = map.width * map.tilewidth
  const h = map.height * map.tileheight
  const scale = Math.min(1, 8192 / Math.max(w, h), 4096 / Math.sqrt(w * h))
  return { width: Math.max(1, Math.floor(w * scale)), height: Math.max(1, Math.floor(h * scale)) }
}

type Point = { x: number; y: number }

// 每个条带最多约 1 MiB，避免整图再分配一份像素。
const STRIP_PIXELS = 256 * 1024

/** 仅首个不带透明度的图层可以直接覆盖画布。 */
function baseStrip(ctx: CanvasRenderingContext2D, width: number, tw: number, th: number) {
  const tileCanvas = document.createElement('canvas')
  tileCanvas.width = Math.ceil(tw)
  tileCanvas.height = Math.ceil(th)
  const scratch = tileCanvas.getContext('2d', { willReadFrequently: true })
  if (!scratch) throw new Error('浏览器无法分配 PNG 图块缓冲区')
  scratch.imageSmoothingEnabled = ctx.imageSmoothingEnabled
  scratch.imageSmoothingQuality = 'high'
  const rows = Math.max(1, Math.floor(STRIP_PIXELS / (width * tileCanvas.height)))
  const strip = ctx.createImageData(width, rows * tileCanvas.height)
  const dst = new Uint32Array(strip.data.buffer)
  const cache = new Map<number, Map<number, Uint32Array>>()
  let entries = 0
  return {
    rows,
    paint(tile: Tile, gid: number, left: number, top: number, dw: number, dh: number, x: number, y: number) {
      // 舍入后的宽高各有两种取值，原始 GID 保留三个翻转位。
      const key = tileVariant(tile, x, y) * 4 + (dw & 1) * 2 + (dh & 1)
      let sizes = cache.get(gid)
      let pixels = sizes?.get(key)
      if (!pixels) {
        scratch.clearRect(0, 0, dw, dh)
        if (!drawTile(scratch, tile, gid, 0, 0, dw, dh, x, y)) return false
        pixels = new Uint32Array(scratch.getImageData(0, 0, dw, dh).data.buffer)
        if (entries < 4096) {
          if (!sizes) {
            sizes = new Map()
            cache.set(gid, sizes)
          }
          sizes.set(key, pixels)
          entries++
        }
      }
      for (let row = 0; row < dh; row++) {
        const start = (top + row) * width + left
        for (let col = 0; col < dw; col++) dst[start + col] = pixels[row * dw + col]
      }
      return true
    },
    flush(top: number, height: number) {
      ctx.putImageData(strip, 0, top, 0, 0, width, height)
      dst.fill(0, 0, width * height)
    },
  }
}

function drawMarker(ctx: CanvasRenderingContext2D, label: string, x: number, y: number, radius: number) {
  const resource = label === '$'
  ctx.fillStyle = resource ? '#142614ed' : '#000b'
  ctx.strokeStyle = resource ? '#ffe278' : Number(label) % 2 ? '#67ff89' : '#ff726d'
  ctx.lineWidth = Math.max(1, radius * 0.08)
  ctx.beginPath()
  ctx.arc(x, y, radius, 0, Math.PI * 2)
  ctx.fill()
  ctx.stroke()
  ctx.fillStyle = ctx.strokeStyle
  ctx.textAlign = 'center'
  ctx.textBaseline = 'middle'
  ctx.font = `bold ${Math.max(1, Math.floor(radius * 1.32))}px sans-serif`
  ctx.fillText(label, x, y, radius * 1.65)
}

function drawStarts(ctx: CanvasRenderingContext2D, starts: Map<number, Point>, w: number, h: number) {
  const placed: Point[] = []
  const r = Math.min(w / 5, h / 5, Math.max(11, Math.min(w, h) / 60))
  for (const [team, point] of starts) {
    // 同一位置的玩家向周围空位展开，边缘标记向画布内收。
    let x = point.x
    let y = point.y
    for (let i = 0; i <= 32; i++) {
      const angle = i * Math.PI / 4
      const offset = Math.ceil(i / 8) * 2.2 * r
      x = Math.min(w - r - 1, Math.max(r + 1, point.x + Math.cos(angle) * offset))
      y = Math.min(h - r - 1, Math.max(r + 1, point.y + Math.sin(angle) * offset))
      if (placed.every(p => Math.hypot(p.x - x, p.y - y) >= 2 * r)) break
    }
    placed.push({ x, y })
    drawMarker(ctx, String(team + 1), x, y, r)
  }
}

function watermark(ctx: CanvasRenderingContext2D, map: TmxMap, name: string, w: number, h: number) {
  const size = Math.max(4, Math.min(38, Math.round(Math.min(w, h) / 68)))
  const time = new Date().toISOString().slice(0, 19).replace('T', ' ')
  const title = name.replace(/\.(tmx|xml)$/i, '')
  const lines = [`${title}   ${map.width}×${map.height}`, `RELAY-CN · deng-rui   ${time} UTC`]
  ctx.font = `600 ${size}px sans-serif`
  ctx.textBaseline = 'middle'
  ctx.textAlign = 'right'
  const width = Math.min(w, Math.max(...lines.map(line => ctx.measureText(line).width)) + size)
  ctx.fillStyle = '#0009'
  ctx.fillRect(w - width, h - size * 3, width, size * 3)
  ctx.fillStyle = '#fff'
  lines.forEach((line, i) => ctx.fillText(line, w - size / 2, h - size * (2.15 - i * 1.3), Math.max(1, width - size)))
}

/** 导出地图本身，不读取编辑视口、网格、选框或工具预览。 */
export async function exportMapPng(map: TmxMap, name: string, images: Record<string, HTMLImageElement> = {}) {
  const { width, height } = pngDimensions(map)
  const canvas = document.createElement('canvas')
  canvas.width = width
  canvas.height = height
  const ctx = canvas.getContext('2d')
  if (!ctx) throw new Error('浏览器无法分配 PNG 画布')
  const tw = width / map.width
  const th = height / map.height
  const lookup = tileLookup(map)
  const starts = new Map<number, Point>()
  const resources: number[] = []
  function markStart(props: TmxProperties, x: number, y: number) {
    if (!/^(builder|commandcenter)$/i.test(props.customUnit ?? props.unit ?? '')) return
    if (!/^[+-]?\d+$/.test(props.team)) return
    const team = Number(props.team)
    if (team < 0 || team > 9 || x < 0 || y < 0 || x >= width || y >= height) return
    if (!starts.has(team)) starts.set(team, { x, y })
  }
  try {
    ctx.imageSmoothingEnabled = tw < map.tilewidth || th < map.tileheight
    ctx.imageSmoothingQuality = 'high'
    let firstLayer = true
    for (const layer of map.layers) {
      if (!isTileLayer(layer) || /^(set|set-disabled|pathingoverride)$/i.test(layer.name)) continue
      const units = layer.name.toLowerCase() === 'units'
      // Units 是游戏出生数据，即使在 Tiled 中设为隐藏也需要读取。
      if (!units && (!layer.visible || layer.opacity <= 0)) continue
      ctx.globalAlpha = layer.opacity
      const cols = Math.min(map.width, layer.width)
      const rows = Math.min(map.height, layer.height)
      // 非整数缩放时画布的插值受位置影响，只给原尺寸地形扩展批量路径。
      const batch = ctx.imageSmoothingEnabled
        ? tw <= 12 && th <= 12
        : tw <= 20 && th <= 20 && cols * rows >= 4096
      const strip = firstLayer && layer.opacity === 1 && !units && tw >= 1 && th >= 1 && batch
        ? baseStrip(ctx, width, tw, th) : null
      firstLayer = false
      let stripTop = 0
      for (let y = 0; y < rows; y++) {
        const top = Math.round(y * th)
        const dh = Math.round((y + 1) * th) - top
        for (let x = 0; x < cols; x++) {
          const gid = layer.data[y * layer.width + x]
          if (!gid) continue
          const tile = lookup(gid)
          const props = tile?.props
          if (props && 'showFog' in props) continue
          if (props && ('unit' in props || 'customUnit' in props)) {
            markStart(props, (x + 0.5) * tw, (y + 0.5) * th)
            if (!layer.visible || layer.opacity <= 0) continue
          } else if (units) continue
          const left = Math.round(x * tw)
          const dw = Math.round((x + 1) * tw) - left
          if (props && 'res_pool' in props) resources.push(y * map.width + x)
          const drawn = tile && (strip ? strip.paint(tile, gid, left, top - stripTop, dw, dh, x, y)
            : drawTile(ctx, tile, gid, left, top, dw, dh, x, y))
          if (!drawn) {
            throw new Error(`图层「${layer.name}」的 GID ${gid} 缺少图片或超出图集范围（${x}, ${y}）`)
          }
        }
        if (strip && ((y + 1) % strip.rows === 0 || y + 1 === rows)) {
          strip.flush(stripTop, top + dh - stripTop)
          stripTop = top + dh
        }
      }
    }
    const sx = tw / map.tilewidth
    const sy = th / map.tileheight
    for (const group of map.layers) {
      if (isTileLayer(group)) continue
      ctx.globalAlpha = group.opacity
      for (const obj of group.objects) {
        const unit = isUnitObject(obj)
        if (!unit && !obj.gid) continue
        const bounds = objectBounds(obj, map)
        const x = bounds.x * sx
        const y = bounds.y * sy
        const w = bounds.w * sx
        const h = bounds.h * sy
        if (unit) markStart(obj.properties, x + w / 2, y + h / 2)
        if (!obj.visible || !group.visible || group.opacity <= 0) continue
        if (!drawObjectImage(ctx, images, lookup, obj, x, y, w, h)) {
          if (!unit) throw new Error(`对象 #${obj.id} 的图块 GID ${obj.gid} 无法绘制`)
          // 没有可用图像的模组单位仍保留位置。
          ctx.strokeStyle = '#ffe6a1'
          ctx.strokeRect(x, y, w, h)
        }
      }
    }
    ctx.globalAlpha = 1
    for (const i of resources) {
      drawMarker(ctx, '$', (i % map.width + 0.5) * tw, (Math.floor(i / map.width) + 0.5) * th,
        Math.max(5, Math.min(width, height) / 180))
    }
    watermark(ctx, map, name, width, height)
    drawStarts(ctx, starts, width, height)
    return await new Promise<Blob>((resolve, reject) => canvas.toBlob(blob => {
      if (blob) resolve(blob)
      else reject(new Error('PNG 编码失败，请检查浏览器可用内存'))
    }, 'image/png'))
  } finally {
    canvas.width = canvas.height = 0
  }
}
