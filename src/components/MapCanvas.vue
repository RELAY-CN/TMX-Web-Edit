<script setup lang="ts">
/**
 * 地图画布：
 *  - 双模式渲染：缩放 < 8px/格 用平均色纹理（1 tile = 1px），>= 8px/格 绘制真实地块
 *  - 工具：笔刷/橡皮/矩形/油漆桶/取色/对象编辑，滚轮缩放，空格或中键平移
 *  - 对象叠加层：矩形、名称标签、选中高亮、拖拽移动/缩放
 */
import { computed, onBeforeUnmount, onMounted, reactive, ref, watch } from 'vue'
import { storeToRefs } from 'pinia'
import { useEditorStore } from '@/stores/editor'
import { FLIP_D, FLIP_H, FLIP_V, isObjectGroup, isTileLayer, rawGid } from '@/tmx/types'
import type { TmxObject, TmxProperties, TmxTileset } from '@/tmx/types'
import { tileSourceRect } from '@/tmx/images'
import { gidColor } from '@/render/avgColor'
import { isUnitObject, objectBounds } from '@/render/objectGeometry'
import { objectColor } from '@/game/triggers'
import { getUnitPreview, unitPreviewRotation, unitTileMatches, useUnitPreviewImages } from '@/game/unitPreview'
import Minimap from '@/components/Minimap.vue'

const store = useEditorStore()
const { images: unitImages } = useUnitPreviewImages()
const { rev, structRev, tool, showGrid, showObjects, selectedObjectId, highlightActiveLayer, showMinimap, unitPreset } =
  storeToRefs(store)

const wrapEl = ref<HTMLDivElement>()
const canvasEl = ref<HTMLCanvasElement>()

// 视图状态（世界坐标 = 像素坐标，1 格 = map.tilewidth 像素）
const view = reactive({
  x: 0, // 世界坐标下画布左上角
  y: 0,
  zoom: 1,
})
const zoomText = ref('100%')
const canvasSize = reactive({ w: 0, h: 0 })

let raf = 0
let needRedraw = true
function requestRedraw() {
  needRedraw = true
}

// ---------------- 输入状态 ----------------
let panning = false
let spaceHeld = false
let panStart = { x: 0, y: 0, vx: 0, vy: 0 }
let painting = false
let paintButton = 0
let rectStart: { x: number; y: number } | null = null
const rectPreview = ref<{ x0: number; y0: number; x1: number; y1: number } | null>(null)
const hoverTile = ref<{ x: number; y: number } | null>(null)
let hoverScreen: { x: number; y: number } | null = null

// 对象拖拽
type DragMode = 'move' | 'resize-se' | null
let objDrag: {
  mode: DragMode
  groupIndex: number
  id: number
  startX: number
  startY: number
  origX: number
  origY: number
  origW: number
  origH: number
  bottomAnchored: boolean
  moved: boolean
} | null = null

function screenToWorld(sx: number, sy: number) {
  return { x: view.x + sx / view.zoom, y: view.y + sy / view.zoom }
}
function worldToTile(wx: number, wy: number) {
  const m = store.map
  const tw = m?.tilewidth ?? 20
  const th = m?.tileheight ?? 20
  return { x: Math.floor(wx / tw), y: Math.floor(wy / th) }
}

function canvasPos(e: MouseEvent) {
  const rect = canvasEl.value!.getBoundingClientRect()
  return { x: e.clientX - rect.left, y: e.clientY - rect.top }
}

// ---------------- 渲染 ----------------
let avgTexCanvas: HTMLCanvasElement | null = null
let avgTexCtx: CanvasRenderingContext2D | null = null
let avgTexRev = -1
let avgTexStructRev = -1

function buildAvgTexture() {
  const m = store.map
  if (!m) return
  if (!avgTexCanvas) {
    avgTexCanvas = document.createElement('canvas')
    avgTexCtx = avgTexCanvas.getContext('2d')
  }
  if (avgTexCanvas.width !== m.width || avgTexCanvas.height !== m.height) {
    avgTexCanvas.width = m.width
    avgTexCanvas.height = m.height
  }
  const img = avgTexCtx!.createImageData(m.width, m.height)
  const buf = new Uint32Array(img.data.buffer)
  buf.fill(0xff10120a)
  for (const item of m.layers) {
    if (!isTileLayer(item) || !item.visible) continue
    const data = item.data
    for (let i = 0; i < data.length; i++) {
      const c = gidColor(m, data[i])
      if (c !== 0 && (c >>> 24) > 8) buf[i] = c
    }
  }
  avgTexCtx!.putImageData(img, 0, 0)
  avgTexRev = rev.value
  avgTexStructRev = structRev.value
}

function draw() {
  const canvas = canvasEl.value
  const m = store.map
  if (!canvas) return
  const ctx = canvas.getContext('2d')!
  const W = canvas.width
  const H = canvas.height
  ctx.fillStyle = '#101216'
  ctx.fillRect(0, 0, W, H)
  if (!m) return

  const tw = m.tilewidth
  const th = m.tileheight
  const z = view.zoom
  const pxPerTile = tw * z

  const mapPxW = m.width * tw
  const mapPxH = m.height * th

  // 地图边界底色
  const bx = (0 - view.x) * z
  const by = (0 - view.y) * z
  ctx.fillStyle = '#0b0d08'
  ctx.fillRect(bx, by, mapPxW * z, mapPxH * z)

  if (pxPerTile < 8) {
    // 低缩放：平均色纹理
    if (avgTexRev !== rev.value || avgTexStructRev !== structRev.value || !avgTexCanvas) buildAvgTexture()
    if (avgTexCanvas) {
      ctx.imageSmoothingEnabled = pxPerTile < 2
      ctx.drawImage(
        avgTexCanvas,
        0, 0, m.width, m.height,
        bx, by, mapPxW * z, mapPxH * z,
      )
      ctx.imageSmoothingEnabled = false
    }
  } else {
    // 高缩放：绘制真实地块（只画可见区域）
    ctx.imageSmoothingEnabled = false
    const x0 = Math.max(0, Math.floor(view.x / tw))
    const y0 = Math.max(0, Math.floor(view.y / th))
    const x1 = Math.min(m.width - 1, Math.ceil((view.x + W / z) / tw))
    const y1 = Math.min(m.height - 1, Math.ceil((view.y + H / z) / th))
    const activeIdx = store.activeLayerIndex

    for (let li = 0; li < m.layers.length; li++) {
      const item = m.layers[li]
      if (!isTileLayer(item) || !item.visible) continue
      const dim = highlightActiveLayer.value && activeIdx >= 0 && li !== activeIdx
      ctx.globalAlpha = (dim ? 0.35 : 1) * (item.opacity ?? 1)
      const data = item.data
      const lw = item.width
      for (let ty = y0; ty <= y1; ty++) {
        const rowOff = ty * lw
        for (let tx = x0; tx <= x1; tx++) {
          const gid = data[rowOff + tx]
          if (gid === 0) continue
          drawTile(ctx, m, gid, (tx * tw - view.x) * z, (ty * th - view.y) * z, tw * z, th * z)
        }
      }
      ctx.globalAlpha = 1
    }

    // 网格
    if (showGrid.value && pxPerTile >= 10) {
      ctx.strokeStyle = 'rgba(255,255,255,0.07)'
      ctx.lineWidth = 1
      ctx.beginPath()
      for (let tx = x0; tx <= x1 + 1; tx++) {
        const sx = Math.round((tx * tw - view.x) * z) + 0.5
        ctx.moveTo(sx, Math.max(0, by))
        ctx.lineTo(sx, Math.min(H, by + mapPxH * z))
      }
      for (let ty = y0; ty <= y1 + 1; ty++) {
        const sy = Math.round((ty * th - view.y) * z) + 0.5
        ctx.moveTo(Math.max(0, bx), sy)
        ctx.lineTo(Math.min(W, bx + mapPxW * z), sy)
      }
      ctx.stroke()
    }
  }

  // 地图边框
  ctx.strokeStyle = '#3a4048'
  ctx.lineWidth = 1
  ctx.strokeRect(bx + 0.5, by + 0.5, mapPxW * z, mapPxH * z)

  // 对象层
  if (showObjects.value) drawObjects(ctx, z)

  // 笔刷预览 / 矩形预览
  drawToolPreview(ctx, z, tw, th)
}

const gidToTilesetCache = new Map<number, TmxTileset | null>()
watch([structRev], () => gidToTilesetCache.clear())

function findTs(gid: number): TmxTileset | null {
  const m = store.map!
  const g = rawGid(gid)
  let ts = gidToTilesetCache.get(g)
  if (ts !== undefined) return ts
  ts = null
  for (const t of m.tilesets) {
    if (t.firstgid <= g && (!ts || t.firstgid > ts.firstgid)) ts = t
  }
  gidToTilesetCache.set(g, ts)
  return ts
}

function drawTile(
  ctx: CanvasRenderingContext2D,
  m: NonNullable<typeof store.map>,
  gid: number,
  dx: number,
  dy: number,
  dw: number,
  dh: number,
) {
  const ts = findTs(gid)
  if (!ts || !ts.bitmap) {
    // 缺失地块：紫色占位
    ctx.fillStyle = '#5a2a6a'
    ctx.fillRect(dx, dy, dw, dh)
    return
  }
  const local = rawGid(gid) - ts.firstgid
  const src = tileSourceRect(ts, local)
  const flipH = (gid & FLIP_H) !== 0
  const flipV = (gid & FLIP_V) !== 0
  const flipD = (gid & FLIP_D) !== 0
  if (!flipH && !flipV && !flipD) {
    ctx.drawImage(ts.bitmap, src.x, src.y, src.w, src.h, dx, dy, dw, dh)
    return
  }
  ctx.save()
  ctx.translate(dx + dw / 2, dy + dh / 2)
  if (flipD) {
    ctx.rotate(Math.PI / 2)
    ctx.scale(1, -1)
  }
  ctx.scale(flipH ? -1 : 1, flipV ? -1 : 1)
  ctx.drawImage(ts.bitmap, src.x, src.y, src.w, src.h, -dw / 2, -dh / 2, dw, dh)
  ctx.restore()
}

function drawUnitImage(ctx: CanvasRenderingContext2D, properties: TmxProperties, x: number, y: number, w: number, h: number, rotation = 0): boolean {
  const preview = getUnitPreview(properties)
  const bitmap = preview && unitImages.value[preview.tileset.image]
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

function drawObjects(ctx: CanvasRenderingContext2D, z: number) {
  const m = store.map!
  // 编辑对象时才给矩形铺淡填充；平时只描边，避免 Triggers 大区域挡住地形
  const editingObjects = tool.value === 'object' || tool.value === 'unit'
  for (let gi = 0; gi < m.layers.length; gi++) {
    const item = m.layers[gi]
    if (!isObjectGroup(item) || !item.visible || item.opacity <= 0) continue
    ctx.globalAlpha = item.opacity
    const isActiveGroup = gi === store.activeObjectGroupIndex
    for (const o of item.objects) {
      if (!o.visible) continue
      const bounds = objectBounds(o, m)
      const sx = (bounds.x - view.x) * z
      const sy = (bounds.y - view.y) * z
      const sw = bounds.w * z
      const sh = bounds.h * z
      const col = objectColor(o.type, o.name)
      const selected = isActiveGroup && o.id === selectedObjectId.value

      let hasUnitImage = false
      const isGameUnit = isUnitObject(o)
      if (isGameUnit) {
        // 游戏导出的单位即使带 gid 也使用矩形中心；生成形态与队伍以属性为准。
        const preview = getUnitPreview(o.properties)
        hasUnitImage = drawUnitImage(ctx, o.properties, sx, sy, sw, sh, unitPreviewRotation(o))
        if (!preview && o.gid) {
          const ts = findTs(o.gid)
          const local = ts ? rawGid(o.gid) - ts.firstgid : -1
          if (ts?.bitmap && local >= 0 && local < ts.tilecount && unitTileMatches(o.properties, ts.tileProperties[local] ?? {})) {
            drawTile(ctx, m, o.gid, sx, sy, sw, sh)
            hasUnitImage = true
          }
        }
      } else if (o.gid) {
        // 无单位属性的普通 TMX 图块仍使用左下角锚点。
        drawTile(ctx, m, o.gid, sx, sy, sw, sh)
      }

      ctx.lineWidth = selected ? 2 : 1
      ctx.strokeStyle = col
      if (!isGameUnit && !o.gid && (o.point || (!o.width && !o.height))) {
        if (!hasUnitImage || selected) {
          ctx.beginPath()
          ctx.arc(sx, sy, selected ? 6 : 4, 0, Math.PI * 2)
          ctx.fillStyle = col
          ctx.fill()
          ctx.stroke()
        }
      } else {
        // 仅选中或正在编辑对象时淡填；否则只描边，不遮挡地形
        if (selected || (editingObjects && isActiveGroup)) {
          ctx.fillStyle = selected ? col + '33' : col + '18'
          ctx.fillRect(sx, sy, sw, sh)
        }
        ctx.strokeRect(sx + 0.5, sy + 0.5, sw, sh)
        if (selected && o.width > 0 && o.height > 0) {
          // 右下角缩放手柄
          ctx.fillStyle = col
          ctx.fillRect(sx + sw - 4, sy + sh - 4, 8, 8)
        }
      }

      // 有单位图片时仅选中显示名称，避免文字覆盖相邻单位。
      const showLabel = selected || (!hasUnitImage && ((editingObjects && z >= 0.5) || (!editingObjects && z >= 0.8)))
      if (showLabel) {
        const label = isGameUnit
          ? `${o.properties.customUnit ?? o.properties.unit} (t:${o.properties.team ?? '?'})`
          : o.name || o.type || '#' + o.id
        if (label) {
          ctx.font = '11px "Segoe UI", sans-serif'
          const tm = ctx.measureText(label)
          ctx.fillStyle = selected ? 'rgba(0,0,0,0.72)' : 'rgba(0,0,0,0.45)'
          ctx.fillRect(sx, sy - 14, tm.width + 8, 13)
          ctx.fillStyle = selected ? '#ffffff' : col
          ctx.fillText(label, sx + 4, sy - 4)
        }
      }
    }
    ctx.globalAlpha = 1
  }
}

function drawToolPreview(ctx: CanvasRenderingContext2D, z: number, tw: number, th: number) {
  const t = tool.value
  if (t === 'object' || t === 'pan') return
  const hov = hoverTile.value
  if (!hov) return
  const m = store.map!
  if (t === 'unit' && unitPreset.value) {
    if (!showObjects.value || hov.x < 0 || hov.y < 0 || hov.x >= m.width || hov.y >= m.height) return
    const sx = (hov.x * tw - view.x) * z
    const sy = (hov.y * th - view.y) * z
    ctx.globalAlpha = 0.55
    if (unitPreset.value.gid) {
      drawTile(ctx, m, unitPreset.value.gid, sx, sy, tw * z, th * z)
    } else if (!drawUnitImage(ctx, {
      ...(unitPreset.value.customUnit ? { customUnit: unitPreset.value.customUnit } : { unit: unitPreset.value.unit }),
      team: unitPreset.value.team,
    }, sx, sy, tw * z, th * z)) {
      ctx.fillStyle = '#c0f060'
      ctx.fillRect(sx, sy, tw * z, th * z)
    }
    ctx.globalAlpha = 1
    ctx.strokeStyle = '#40c080'
    ctx.lineWidth = 1.5
    ctx.strokeRect(sx + 0.5, sy + 0.5, tw * z, th * z)
    return
  }
  if (rectPreview.value && t === 'rect') {
    const r = rectPreview.value
    const xa = Math.min(r.x0, r.x1)
    const ya = Math.min(r.y0, r.y1)
    const xb = Math.max(r.x0, r.x1)
    const yb = Math.max(r.y0, r.y1)
    ctx.fillStyle = 'rgba(74,158,255,0.25)'
    ctx.strokeStyle = '#4a9eff'
    ctx.lineWidth = 1
    const sx = (xa * tw - view.x) * z
    const sy = (ya * th - view.y) * z
    ctx.fillRect(sx, sy, (xb - xa + 1) * tw * z, (yb - ya + 1) * th * z)
    ctx.strokeRect(sx + 0.5, sy + 0.5, (xb - xa + 1) * tw * z, (yb - ya + 1) * th * z)
    return
  }
  const stamp = store.stamp
  const w = t === 'brush' && stamp ? stamp.w : 1
  const h = t === 'brush' && stamp ? stamp.h : 1
  const sx = (hov.x * tw - view.x) * z
  const sy = (hov.y * th - view.y) * z
  // 半透明画出图章内容
  if (t === 'brush' && stamp && store.map) {
    ctx.globalAlpha = 0.5
    for (let yy = 0; yy < stamp.h; yy++) {
      for (let xx = 0; xx < stamp.w; xx++) {
        const gid = stamp.gids[yy * stamp.w + xx]
        if (!gid) continue
        drawTile(ctx, m, gid, sx + xx * tw * z, sy + yy * th * z, tw * z, th * z)
      }
    }
    ctx.globalAlpha = 1
  }
  ctx.strokeStyle = t === 'erase' ? '#e05050' : '#4a9eff'
  ctx.lineWidth = 1
  ctx.strokeRect(sx + 0.5, sy + 0.5, w * tw * z, h * th * z)
}

// ---------------- 渲染循环 ----------------
function tick() {
  if (needRedraw) {
    needRedraw = false
    draw()
  }
  raf = requestAnimationFrame(tick)
}

watch([rev, structRev, tool, showGrid, showObjects, selectedObjectId, highlightActiveLayer, unitPreset, unitImages], requestRedraw)
watch(() => [view.x, view.y, view.zoom], () => {
  if (hoverScreen) {
    const world = screenToWorld(hoverScreen.x, hoverScreen.y)
    hoverTile.value = worldToTile(world.x, world.y)
  }
})

// ---------------- 事件 ----------------
function fitView() {
  const m = store.map
  const canvas = canvasEl.value
  if (!m || !canvas) return
  const mapPxW = m.width * m.tilewidth
  const mapPxH = m.height * m.tileheight
  const zx = canvas.width / mapPxW
  const zy = canvas.height / mapPxH
  view.zoom = Math.min(zx, zy) * 0.95
  view.zoom = Math.max(0.02, Math.min(8, view.zoom))
  view.x = (mapPxW - canvas.width / view.zoom) / 2
  view.y = (mapPxH - canvas.height / view.zoom) / 2
  zoomText.value = Math.round(view.zoom * 100) + '%'
  requestRedraw()
}

/** 把视口中心移到世界坐标 (wx, wy) */
function centerOn(wx: number, wy: number) {
  const canvas = canvasEl.value
  if (!canvas) return
  view.x = wx - canvas.width / view.zoom / 2
  view.y = wy - canvas.height / view.zoom / 2
  requestRedraw()
}

/** 跳转到格子并高亮 */
function jumpToTile(tx: number, ty: number) {
  const m = store.map
  if (!m) return
  centerOn(tx * m.tilewidth + m.tilewidth / 2, ty * m.tileheight + m.tileheight / 2)
  if (view.zoom < 1) {
    view.zoom = Math.min(2, Math.max(1, view.zoom * 2))
    zoomText.value = Math.round(view.zoom * 100) + '%'
    centerOn(tx * m.tilewidth + m.tilewidth / 2, ty * m.tileheight + m.tileheight / 2)
  }
}

function onMinimapJump(wx: number, wy: number) {
  centerOn(wx, wy)
}

function onWheel(e: WheelEvent) {
  e.preventDefault()
  const pos = canvasPos(e)
  const before = screenToWorld(pos.x, pos.y)
  const factor = e.deltaY < 0 ? 1.15 : 1 / 1.15
  view.zoom = Math.max(0.02, Math.min(12, view.zoom * factor))
  const after = screenToWorld(pos.x, pos.y)
  view.x += before.x - after.x
  view.y += before.y - after.y
  hoverScreen = pos
  hoverTile.value = worldToTile(before.x, before.y)
  zoomText.value = Math.round(view.zoom * 100) + '%'
  requestRedraw()
}

function hitTestObject(wx: number, wy: number): { groupIndex: number; obj: TmxObject; onHandle: boolean } | null {
  const m = store.map
  if (!m || !showObjects.value) return null
  // 后画的在上层，倒序检测；优先当前激活组
  const order: number[] = []
  for (let i = m.layers.length - 1; i >= 0; i--) order.push(i)
  order.sort((a, b) => (b === store.activeObjectGroupIndex ? 1 : 0) - (a === store.activeObjectGroupIndex ? 1 : 0))
  const tol = 6 / view.zoom
  for (const gi of order) {
    const item = m.layers[gi]
    if (!isObjectGroup(item) || !item.visible || item.opacity <= 0) continue
    for (let oi = item.objects.length - 1; oi >= 0; oi--) {
      const o = item.objects[oi]
      if (!o.visible) continue
      const bounds = objectBounds(o, m)
      if (!isUnitObject(o) && !o.gid && (o.point || (!o.width && !o.height))) {
        if (Math.abs(wx - o.x) <= tol && Math.abs(wy - o.y) <= tol) {
          return { groupIndex: gi, obj: o, onHandle: false }
        }
      } else {
        const onHandle =
          gi === store.activeObjectGroupIndex && o.id === selectedObjectId.value && o.width > 0 && o.height > 0 &&
          wx >= bounds.x + bounds.w - tol && wx <= bounds.x + bounds.w + tol &&
          wy >= bounds.y + bounds.h - tol && wy <= bounds.y + bounds.h + tol
        if (onHandle || (wx >= bounds.x && wx <= bounds.x + bounds.w && wy >= bounds.y && wy <= bounds.y + bounds.h)) {
          return { groupIndex: gi, obj: o, onHandle }
        }
      }
    }
  }
  return null
}

function applyToolAt(tx: number, ty: number, erase: boolean) {
  const li = store.activeLayerIndex
  if (li < 0) return
  const t = tool.value
  if (t === 'brush') {
    if (erase) {
      store.setTile(li, tx, ty, 0)
    } else if (store.stamp) {
      store.applyStamp(li, tx, ty, store.stamp)
    }
  } else if (t === 'erase') {
    store.setTile(li, tx, ty, 0)
  }
}

function onMouseDown(e: MouseEvent) {
  if (store.loading || (e.button !== 0 && e.button !== 1 && e.button !== 2)) return
  const pos = canvasPos(e)
  const world = screenToWorld(pos.x, pos.y)
  const tile = worldToTile(world.x, world.y)

  if (e.button === 1 || spaceHeld || tool.value === 'pan') {
    panning = true
    panStart = { x: e.clientX, y: e.clientY, vx: view.x, vy: view.y }
    e.preventDefault()
    return
  }
  const m = store.map
  if (!m) return

  // 空图章代表尚未选择地块；只有显式右键或橡皮操作才能写入空格。
  if (e.button === 0 && ['brush', 'fill', 'rect'].includes(tool.value) && !store.stamp) {
    store.setStatus('请先在左侧地块面板选择地块，再进行绘制或填充')
    return
  }

  if (tool.value === 'object') {
    if (e.button !== 0) return
    const hit = hitTestObject(world.x, world.y)
    if (hit) {
      store.activeObjectGroupIndex = hit.groupIndex
      store.selectedObjectId = hit.obj.id
      objDrag = {
        mode: hit.onHandle ? 'resize-se' : 'move',
        groupIndex: hit.groupIndex,
        id: hit.obj.id,
        startX: world.x,
        startY: world.y,
        origX: hit.obj.x,
        origY: hit.obj.y,
        origW: hit.obj.width,
        origH: hit.obj.height,
        bottomAnchored: !!hit.obj.gid && !isUnitObject(hit.obj),
        moved: false,
      }
    } else {
      store.selectedObjectId = -1
    }
    requestRedraw()
    return
  }

  if (tool.value === 'unit') {
    if (e.button === 0) store.placeUnitAt(world.x, world.y)
    requestRedraw()
    return
  }

  if (tool.value === 'picker') {
    store.pickTile(store.activeLayerIndex, tile.x, tile.y)
    requestRedraw()
    return
  }
  if (tool.value === 'fill') {
    const erase = e.button === 2
    store.bucketFill(store.activeLayerIndex, tile.x, tile.y, erase ? null : store.stamp)
    store.commitStroke('油漆桶')
    requestRedraw()
    return
  }
  if (tool.value === 'rect') {
    rectStart = tile
    rectPreview.value = { x0: tile.x, y0: tile.y, x1: tile.x, y1: tile.y }
    paintButton = e.button
    requestRedraw()
    return
  }
  // brush / erase
  painting = true
  paintButton = e.button
  applyToolAt(tile.x, tile.y, e.button === 2)
  requestRedraw()
}

function onMouseMove(e: MouseEvent) {
  if (store.loading) return
  const pos = canvasPos(e)
  hoverScreen = pos
  const world = screenToWorld(pos.x, pos.y)
  const tile = worldToTile(world.x, world.y)
  hoverTile.value = tile

  if (panning) {
    view.x = panStart.vx - (e.clientX - panStart.x) / view.zoom
    view.y = panStart.vy - (e.clientY - panStart.y) / view.zoom
    const after = screenToWorld(pos.x, pos.y)
    hoverTile.value = worldToTile(after.x, after.y)
    requestRedraw()
    return
  }
  if (objDrag) {
    const dx = world.x - objDrag.startX
    const dy = world.y - objDrag.startY
    // 先越过屏幕像素阈值，避免点选时的轻微抖动触发网格吸附。
    if (!objDrag.moved && Math.hypot(dx, dy) * view.zoom < 3) return
    objDrag.moved = true
    const snapX = e.ctrlKey ? 1 : store.map!.tilewidth / 2
    const snapY = e.ctrlKey ? 1 : store.map!.tileheight / 2
    const rndX = (v: number) => Math.round(v / snapX) * snapX
    const rndY = (v: number) => Math.round(v / snapY) * snapY
    if (objDrag.mode === 'move') {
      store.nudgeObject(objDrag.groupIndex, objDrag.id, {
        x: rndX(objDrag.origX + dx),
        y: rndY(objDrag.origY + dy),
      })
    } else if (objDrag.mode === 'resize-se') {
      const height = Math.max(0, rndY(objDrag.origH + dy))
      store.nudgeObject(objDrag.groupIndex, objDrag.id, {
        width: Math.max(0, rndX(objDrag.origW + dx)),
        height,
        // TMX 图块的 y 是下边缘；缩放右下角时同步锚点以固定上边缘。
        y: objDrag.bottomAnchored ? objDrag.origY + height - objDrag.origH : objDrag.origY,
      })
    }
    requestRedraw()
    return
  }
  if (painting) {
    applyToolAt(tile.x, tile.y, paintButton === 2)
  }
  if (rectStart && rectPreview.value) {
    rectPreview.value = { x0: rectStart.x, y0: rectStart.y, x1: tile.x, y1: tile.y }
  }
  requestRedraw()
}

function onMouseUp() {
  if (panning) {
    panning = false
    return
  }
  if (objDrag) {
    // 提交一次可撤销的几何修改
    const d = objDrag
    objDrag = null
    if (!d.moved) return
    const m = store.map
    if (m) {
      const g = m.layers[d.groupIndex]
      if (g && isObjectGroup(g)) {
        const o = g.objects.find((x) => x.id === d.id)
        if (o) {
          const cur = { x: o.x, y: o.y, width: o.width, height: o.height }
          // 先还原再通过 updateObject 记录历史
          o.x = d.origX
          o.y = d.origY
          o.width = d.origW
          o.height = d.origH
          store.updateObject(d.groupIndex, d.id, (obj) => Object.assign(obj, cur), '移动/缩放对象')
        }
      }
    }
    return
  }
  if (painting) {
    painting = false
    store.commitStroke(paintButton === 2 ? '擦除' : '绘制')
    return
  }
  if (rectStart && rectPreview.value) {
    const r = rectPreview.value
    const erase = paintButton === 2
    store.fillRect(store.activeLayerIndex, r.x0, r.y0, r.x1, r.y1, erase ? null : store.stamp)
    store.commitStroke('矩形填充')
    rectStart = null
    rectPreview.value = null
    requestRedraw()
  }
}

function onMouseLeave() {
  hoverScreen = null
  hoverTile.value = null
  onMouseUp()
  requestRedraw()
}

function onKeyDown(e: KeyboardEvent) {
  const target = e.target instanceof HTMLElement ? e.target : null
  if (e.defaultPrevented || e.isComposing || store.loading) return
  if (target?.closest('input, textarea, select, [contenteditable]:not([contenteditable="false"])')) return
  if (document.querySelector('.dialog-mask, [role="dialog"]')) return
  const command = e.ctrlKey || e.metaKey
  if (e.altKey) return
  if (!command && e.code === 'Space') {
    spaceHeld = true
    e.preventDefault()
    return
  }
  // 快捷键改变历史、工具或选中对象前，先结束尚未提交的鼠标操作。
  const endsGesture = command
    ? ['KeyZ', 'KeyY', 'KeyC', 'KeyV', 'KeyD', 'KeyS', 'KeyO'].includes(e.code)
    : ['KeyB', 'KeyE', 'KeyR', 'KeyF', 'KeyI', 'KeyO', 'KeyU', 'KeyH', 'Delete', 'Backspace'].includes(e.code)
  if (endsGesture) {
    onMouseUp()
  }
  if (command && e.code === 'KeyZ') {
    e.shiftKey ? store.redo() : store.undo()
    e.preventDefault()
    return
  }
  if (command && e.code === 'KeyY') {
    store.redo()
    e.preventDefault()
    return
  }
  if (command && e.code === 'KeyC') {
    e.preventDefault()
    if (store.tool === 'object' && store.selectedObjectId >= 0) {
      store.copySelectedObject()
    } else if (store.stamp) {
      store.clipboard = { kind: 'tiles', w: store.stamp.w, h: store.stamp.h, gids: [...store.stamp.gids] }
      store.setStatus(`已复制 ${store.stamp.w}×${store.stamp.h} 图章到剪贴板`)
    }
    return
  }
  if (command && e.code === 'KeyV') {
    e.preventDefault()
    const clip = store.clipboard
    if (!clip) return
    if (clip.kind === 'object') {
      store.pasteObject()
    } else if (clip.kind === 'tiles' && hoverTile.value && store.activeLayerIndex >= 0) {
      store.pasteTiles(store.activeLayerIndex, hoverTile.value.x, hoverTile.value.y)
    }
    return
  }
  if (command && e.code === 'KeyD') {
    // 复制并粘贴选中对象
    e.preventDefault()
    if (store.selectedObjectId >= 0) {
      store.copySelectedObject()
      store.pasteObject()
    }
    return
  }
  if (command || e.repeat) return
  switch (e.code) {
    case 'KeyB': store.tool = 'brush'; break
    case 'KeyE': store.tool = 'erase'; break
    case 'KeyR': store.tool = 'rect'; break
    case 'KeyF': store.tool = 'fill'; break
    case 'KeyI': store.tool = 'picker'; break
    case 'KeyO': store.tool = 'object'; break
    case 'KeyU': store.tool = 'unit'; break
    case 'KeyG': store.showGrid = !store.showGrid; break
    case 'KeyH': store.showObjects = !store.showObjects; break
    case 'KeyM': store.showMinimap = !store.showMinimap; break
    case 'Delete':
    case 'Backspace':
      if (store.tool === 'object' && store.selectedObjectId >= 0 && store.activeObjectGroupIndex >= 0) {
        store.removeObject(store.activeObjectGroupIndex, store.selectedObjectId)
      }
      break
  }
}
function onKeyUp(e: KeyboardEvent) {
  if (e.code === 'Space') spaceHeld = false
}

function onWindowBlur() {
  spaceHeld = false
  onMouseLeave()
}

function resize() {
  const wrap = wrapEl.value
  const canvas = canvasEl.value
  if (!wrap || !canvas) return
  const r = wrap.getBoundingClientRect()
  canvas.width = Math.max(50, Math.floor(r.width))
  canvas.height = Math.max(50, Math.floor(r.height))
  canvasSize.w = canvas.width
  canvasSize.h = canvas.height
  requestRedraw()
}

let resizeObserver: ResizeObserver | null = null

onMounted(() => {
  resize()
  resizeObserver = new ResizeObserver(resize)
  if (wrapEl.value) resizeObserver.observe(wrapEl.value)
  window.addEventListener('keydown', onKeyDown)
  window.addEventListener('keyup', onKeyUp)
  window.addEventListener('mouseup', onMouseUp)
  window.addEventListener('blur', onWindowBlur)
  raf = requestAnimationFrame(tick)
  fitView()
})
onBeforeUnmount(() => {
  cancelAnimationFrame(raf)
  resizeObserver?.disconnect()
  window.removeEventListener('keydown', onKeyDown)
  window.removeEventListener('keyup', onKeyUp)
  window.removeEventListener('mouseup', onMouseUp)
  window.removeEventListener('blur', onWindowBlur)
})

// 打开新地图时适配视图
watch(
  [() => store.map, () => {
    void store.structRev
    return store.map ? `${store.map.width}x${store.map.height}` : ''
  }],
  () => {
    panning = painting = spaceHeld = false
    objDrag = null
    rectStart = null
    rectPreview.value = hoverTile.value = null
    hoverScreen = null
    gidToTilesetCache.clear()
    fitView()
  },
)

const cursorStyle = computed(() => {
  if (tool.value === 'pan') return 'grab'
  if (tool.value === 'object') return 'default'
  if (tool.value === 'picker') return 'crosshair'
  if (tool.value === 'unit') return 'copy'
  return 'crosshair'
})

defineExpose({ fitView, centerOn, jumpToTile })
</script>

<template>
  <div ref="wrapEl" class="canvas-wrap">
    <canvas
      ref="canvasEl"
      :style="{ cursor: cursorStyle }"
      @wheel="onWheel"
      @mousedown="onMouseDown"
      @mousemove="onMouseMove"
      @mouseleave="onMouseLeave"
      @contextmenu.prevent
    />
    <Minimap
      v-if="showMinimap"
      :view-x="view.x"
      :view-y="view.y"
      :view-zoom="view.zoom"
      :canvas-w="canvasSize.w"
      :canvas-h="canvasSize.h"
      @jump="onMinimapJump"
    />
    <div class="canvas-hud">
      <span>{{ zoomText }}</span>
      <span v-if="hoverTile">格 {{ hoverTile.x }}, {{ hoverTile.y }}</span>
      <span v-if="tool === 'unit' && unitPreset" class="unit-tip">
        {{ unitPreset.unit || unitPreset.customUnit }} t:{{ unitPreset.team }}
      </span>
      <button class="icon" title="适配视图" @click="fitView()">⛶</button>
    </div>
  </div>
</template>

<style scoped>
.canvas-wrap {
  position: relative;
  width: 100%;
  height: 100%;
  overflow: hidden;
  background: #101216;
}
canvas {
  display: block;
}
.canvas-hud {
  position: absolute;
  right: 10px;
  bottom: 10px;
  display: flex;
  gap: 10px;
  align-items: center;
  background: rgba(20, 22, 28, 0.85);
  border: 1px solid var(--border);
  border-radius: 6px;
  padding: 4px 10px;
  font-size: 12px;
  color: var(--text-dim);
  user-select: none;
  z-index: 6;
}
.unit-tip {
  color: var(--ok);
}
</style>
