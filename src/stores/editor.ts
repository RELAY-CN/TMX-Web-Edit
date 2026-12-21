/**
 * 编辑器全局状态（Pinia）。
 * map 使用 shallowRef + 修订号（rev）驱动重绘，避免对大型 Uint32Array 做深层响应式代理。
 */
import { defineStore } from 'pinia'
import { markRaw, shallowRef } from 'vue'
import type { TmxLayer, TmxMap, TmxObject, TmxObjectGroup, TmxTileset } from '@/tmx/types'
import { isObjectGroup, isTileLayer } from '@/tmx/types'
import { parseTmx } from '@/tmx/parse'
import { serializeTmx } from '@/tmx/serialize'
import { loadAllTilesetBitmaps, loadPngBytes, loadTilesetBitmap, syncTilesetGeometry } from '@/tmx/images'
import { emptyOptimizationStats, isEmbeddedCustomTileset, optimizeEmbeddedTilesetsForSerialization, type EmbeddedTilesetOptimizationStats } from '@/tmx/optimize'
import { resolveTsx } from '@/game/builtin'
import { createNewMap, type NewMapOptions } from '@/game/mapFactory'
import { bytesToBase64 } from '@/tmx/base64'
import { floodFill, paintRect, type TilePatch } from './paint'
import { advanceTexture, unionArea, type TileArea } from '@/render/avgColor'

export type ToolId = 'pan' | 'brush' | 'erase' | 'rect' | 'fill' | 'picker' | 'object' | 'unit'

/** 笔刷图章：从地块面板选取的一块 gid 矩阵 */
export interface Stamp {
  w: number
  h: number
  gids: number[]
}

/** 剪贴板：地块区域或对象 */
export type Clipboard =
  | { kind: 'tiles'; w: number; h: number; gids: number[] }
  | { kind: 'object'; data: Omit<TmxObject, 'id'> }

/** 单位摆放预置（从单位面板选取） */
export interface UnitPlacePreset {
  unit: string
  team: string
  customUnit?: string
  /** 若来自 units.tsx 地块，带上 gid 以便画布预览 */
  gid?: number
}

interface HistoryEntry {
  label: string
  /** 省略表示整图失效，null 表示只改对象。 */
  area?: TileArea | null
  undo: () => void
  redo: () => void
}

let objectSeq = 1

export const useEditorStore = defineStore('editor', {
  state: () => ({
    mapRef: shallowRef<TmxMap | null>(null),
    /** 地图数据修订号，画布监听它重绘 */
    rev: 0,
    /** 结构修订号（图层增删/地块集变化），面板监听 */
    structRev: 0,
    /** 地图校验修订号；连续绘制在整笔提交后只递增一次 */
    validationRev: 0,
    fileName: 'untitled.tmx',
    dirty: false,

    tool: 'brush' as ToolId,
    activeLayerIndex: -1,
    activeObjectGroupIndex: -1,
    /** 当前笔刷 */
    stamp: null as Stamp | null,
    /** 地块面板当前地块集索引 */
    activeTilesetIndex: 0,

    /** 选中的对象（对象组索引 + 对象 id） */
    selectedObjectId: -1,

    /** 剪贴板 */
    clipboard: null as Clipboard | null,
    /** 单位摆放预置 */
    unitPreset: null as UnitPlacePreset | null,
    /** 默认摆放队伍 */
    placeTeam: '0',

    /** 视图设置 */
    showGrid: true,
    showObjects: true,
    showMinimap: true,
    highlightActiveLayer: false,

    history: [] as HistoryEntry[],
    historyIndex: -1,
    /** 当前笔画的补丁缓存（鼠标按下到抬起为一批） */
    strokePatches: markRaw([] as TilePatch[]),
    strokeArea: shallowRef<TileArea>(),

    statusMessage: '',
    loading: false,
  }),

  getters: {
    map(state): TmxMap | null {
      return state.mapRef as unknown as TmxMap | null
    },
    tileLayers(state): { layer: TmxLayer; index: number }[] {
      void state.structRev
      const m = this.map
      if (!m) return []
      return m.layers
        .map((l, index) => ({ layer: l as TmxLayer, index }))
        .filter((e) => isTileLayer(e.layer as TmxLayer))
    },
    objectGroups(state): { group: TmxObjectGroup; index: number }[] {
      void state.structRev
      const m = this.map
      if (!m) return []
      return m.layers
        .map((l, index) => ({ group: l as TmxObjectGroup, index }))
        .filter((e) => isObjectGroup(e.group as TmxObjectGroup))
    },
    activeLayer(): TmxLayer | null {
      void this.structRev
      const m = this.map
      if (!m) return null
      const l = m.layers[this.activeLayerIndex]
      return l && isTileLayer(l) ? l : null
    },
    activeObjectGroup(): TmxObjectGroup | null {
      void this.structRev
      const m = this.map
      if (!m) return null
      const g = m.layers[this.activeObjectGroupIndex]
      return g && isObjectGroup(g) ? g : null
    },
    selectedObject(): TmxObject | null {
      void this.structRev
      const g = this.activeObjectGroup
      if (!g) return null
      return g.objects.find((o) => o.id === this.selectedObjectId) ?? null
    },
    canUndo: (s) => s.historyIndex >= 0,
    canRedo: (s) => s.historyIndex < s.history.length - 1,
  },

  actions: {
    bump(validate = true, area?: TileArea | null) {
      if (area !== undefined && this.map) advanceTexture(this.map, this.rev, area)
      this.rev++
      this.dirty = true
      if (validate) this.validationRev++
    },
    bumpStruct(area?: TileArea | null) {
      this.structRev++
      this.bump(true, area)
    },

    setStatus(msg: string) {
      this.statusMessage = msg
    },

    // ---------------- 文件 ----------------
    async openTmxText(text: string, fileName: string) {
      this.loading = true
      try {
        const map = parseTmx(text, resolveTsx)
        markRaw(map)
        await loadAllTilesetBitmaps(map)
        this.mapRef = map
        this.fileName = fileName
        this.history = []
        this.historyIndex = -1
        this.dirty = false
        this.selectedObjectId = -1
        this.pickDefaultLayers()
        this.structRev++
        this.rev++
        this.validationRev++
        this.setStatus(`已打开 ${fileName}（${map.width}x${map.height}）`)
      } finally {
        this.loading = false
      }
    },

    async newMap(opts: NewMapOptions) {
      this.loading = true
      try {
        const map = createNewMap(opts)
        markRaw(map)
        await loadAllTilesetBitmaps(map)
        this.mapRef = map
        this.fileName = 'untitled.tmx'
        this.history = []
        this.historyIndex = -1
        this.dirty = true
        this.selectedObjectId = -1
        this.pickDefaultLayers()
        this.structRev++
        this.rev++
        this.validationRev++
        this.setStatus(`已新建地图 ${map.width}x${map.height}`)
      } finally {
        this.loading = false
      }
    },

    pickDefaultLayers() {
      const m = this.map
      if (!m) return
      // GID 只在所属地图内有效，切图后不得复用旧图章、剪贴板或未完成笔画。
      this.stamp = null
      this.clipboard = null
      this.unitPreset = null
      this.strokePatches = markRaw([])
      this.strokeArea = undefined
      // 打开地图默认只激活 Ground 画地形；不预选 Triggers 对象组，
      // 避免右侧面板/对象高亮把注意力拉到触发器层（触发器默认只描边，不铺满遮罩）。
      this.activeLayerIndex = -1
      this.activeObjectGroupIndex = -1
      this.selectedObjectId = -1
      this.tool = 'brush'
      m.layers.forEach((l, i) => {
        if (isTileLayer(l) && l.name.toLowerCase() === 'ground' && this.activeLayerIndex === -1) {
          this.activeLayerIndex = i
        }
      })
      if (this.activeLayerIndex === -1) {
        this.activeLayerIndex = m.layers.findIndex((l) => isTileLayer(l))
      }
      this.activeTilesetIndex = Math.max(0, m.tilesets.findIndex((t) => !t.missing))
    },

    exportTmxText(): string {
      const m = this.map
      if (!m) throw new Error('没有打开的地图')
      return serializeTmx(m)
    },

    async exportOptimizedTmxText(): Promise<{ text: string; stats: EmbeddedTilesetOptimizationStats }> {
      const m = this.map
      if (!m) throw new Error('没有打开的地图')
      // 纯内置地图可同步序列化，完全不需要为异步裁剪保留第二份图层。
      if (!m.tilesets.some(isEmbeddedCustomTileset)) return { text: serializeTmx(m), stats: emptyOptimizationStats() }
      const result = await optimizeEmbeddedTilesetsForSerialization(m)
      return { text: serializeTmx(result.map), stats: result.stats }
    },

    // ---------------- 历史 ----------------
    pushHistory(entry: HistoryEntry) {
      this.history.splice(this.historyIndex + 1)
      // 图层原地增删/排序后，索引会变化；历史回放必须跟随当前图层对象。
      const replay = (action: () => void) => {
        const layer = this.activeLayer
        const group = this.activeObjectGroup
        action()
        const layers = this.map?.layers ?? []
        this.activeLayerIndex = layer ? layers.indexOf(layer) : -1
        this.activeObjectGroupIndex = group ? layers.indexOf(group) : -1
        if (!group || !layers.includes(group) || !group.objects.some((o) => o.id === this.selectedObjectId)) {
          this.selectedObjectId = -1
        }
      }
      this.history.push({ ...entry, undo: () => replay(entry.undo), redo: () => replay(entry.redo) })
      if (this.history.length > 200) this.history.shift()
      this.historyIndex = this.history.length - 1
    },
    undo() {
      if (!this.canUndo) return
      const e = this.history[this.historyIndex]
      e.undo()
      this.historyIndex--
      this.bumpStruct(e.area)
      this.setStatus('撤销: ' + e.label)
    },
    redo() {
      if (!this.canRedo) return
      const e = this.history[this.historyIndex + 1]
      e.redo()
      this.historyIndex++
      this.bumpStruct(e.area)
      this.setStatus('重做: ' + e.label)
    },

    // ---------------- 地块绘制 ----------------
    recordTilePatch(patch: TilePatch, area: TileArea) {
      this.strokePatches.push(patch)
      this.strokeArea = unionArea(this.strokeArea, area)
      this.bump(false, area)
    },

    /** 单格写入（笔画内自动汇总撤销记录） */
    setTile(layerIndex: number, x: number, y: number, gid: number) {
      const m = this.map
      if (!m) return
      const layer = m.layers[layerIndex]
      if (!layer || !isTileLayer(layer)) return
      if (x < 0 || y < 0 || x >= layer.width || y >= layer.height) return
      const idx = y * layer.width + x
      const before = layer.data[idx]
      if (before === (gid >>> 0)) return
      const after = gid >>> 0
      layer.data[idx] = after
      this.recordTilePatch((undo) => { layer.data[idx] = undo ? before : after },
        { left: x, top: y, right: x + 1, bottom: y + 1 })
    },

    applyStamp(layerIndex: number, x: number, y: number, stamp: Stamp) {
      if (stamp.w === 1 && stamp.h === 1) this.setTile(layerIndex, x, y, stamp.gids[0])
      else this.fillRect(layerIndex, x, y, x + stamp.w - 1, y + stamp.h - 1, stamp)
    },

    fillRect(layerIndex: number, x0: number, y0: number, x1: number, y1: number, stamp: Stamp | null) {
      const layer = this.map?.layers[layerIndex]
      if (!layer || !isTileLayer(layer)) return
      const patch = paintRect(layer, x0, y0, x1, y1, stamp)
      if (!patch) return
      this.recordTilePatch(patch, {
        left: Math.min(x0, x1), top: Math.min(y0, y1),
        right: Math.max(x0, x1) + 1, bottom: Math.max(y0, y1) + 1,
      })
    },

    bucketFill(layerIndex: number, x: number, y: number, stamp: Stamp | null) {
      const layer = this.map?.layers[layerIndex]
      if (!layer || !isTileLayer(layer)) return
      const fill = floodFill(layer, x, y, stamp)
      if (fill) this.recordTilePatch(fill.patch, fill.area)
    },

    commitStroke(label: string) {
      if (!this.strokePatches.length) return
      const patches = this.strokePatches
      const area = this.strokeArea
      this.strokePatches = markRaw([])
      this.strokeArea = undefined
      // 逆序还原交叠的笔触，避免把整块填充再展开成逐格历史。
      this.pushHistory({
        label, area,
        undo() {
          for (let i = patches.length - 1; i >= 0; i--) patches[i](true)
        },
        redo() {
          for (const patch of patches) patch(false)
        },
      })
      this.validationRev++
    },

    /** 取色：把某格的 gid 变成 1x1 图章 */
    pickTile(layerIndex: number, x: number, y: number) {
      const m = this.map
      if (!m) return
      const layer = m.layers[layerIndex]
      if (!layer || !isTileLayer(layer)) return
      if (x < 0 || y < 0 || x >= layer.width || y >= layer.height) return
      const gid = layer.data[y * layer.width + x]
      if (gid === 0) {
        this.stamp = null
        return
      }
      this.stamp = { w: 1, h: 1, gids: [gid] }
      // 同步地块面板选择
      const ts = m.tilesets.filter((t) => t.firstgid <= (gid & 0x1fffffff))
      if (ts.length) {
        const best = ts.reduce((a, b) => (a.firstgid > b.firstgid ? a : b))
        this.activeTilesetIndex = m.tilesets.indexOf(best)
      }
    },

    // ---------------- 图层操作 ----------------
    addTileLayer(name: string) {
      const m = this.map
      if (!m) return
      const layer: TmxLayer = {
        kind: 'tile',
        name,
        width: m.width,
        height: m.height,
        visible: true,
        opacity: 1,
        properties: {},
        data: new Uint32Array(m.width * m.height),
        extraAttrs: {},
      }
      const store = this
      const index = m.layers.length
      m.layers.push(layer)
      this.activeLayerIndex = index
      this.pushHistory({
        label: '新建图层 ' + name,
        undo() {
          store.map?.layers.splice(index, 1)
        },
        redo() {
          store.map?.layers.splice(index, 0, layer)
        },
      })
      this.bumpStruct()
    },

    addObjectGroup(name: string) {
      const m = this.map
      if (!m) return
      const group: TmxObjectGroup = {
        kind: 'objectgroup',
        name,
        visible: true,
        opacity: 1,
        properties: {},
        objects: [],
        extraAttrs: {},
      }
      const store = this
      const index = m.layers.length
      m.layers.push(group)
      this.activeObjectGroupIndex = index
      this.pushHistory({
        label: '新建对象组 ' + name,
        undo() {
          store.map?.layers.splice(index, 1)
        },
        redo() {
          store.map?.layers.splice(index, 0, group)
        },
      })
      this.bumpStruct()
    },

    removeLayer(index: number) {
      const m = this.map
      if (!m) return
      const layer = m.layers[index]
      if (!layer) return
      const store = this
      m.layers.splice(index, 1)
      if (this.activeLayerIndex === index) this.activeLayerIndex = -1
      if (this.activeObjectGroupIndex === index) this.activeObjectGroupIndex = -1
      if (this.activeLayerIndex > index) this.activeLayerIndex--
      if (this.activeObjectGroupIndex > index) this.activeObjectGroupIndex--
      this.pushHistory({
        label: '删除图层 ' + layer.name,
        undo() {
          store.map?.layers.splice(index, 0, layer)
        },
        redo() {
          store.map?.layers.splice(index, 1)
        },
      })
      this.bumpStruct()
    },

    moveLayer(index: number, dir: -1 | 1) {
      const m = this.map
      if (!m) return
      const j = index + dir
      if (j < 0 || j >= m.layers.length) return
      const store = this
      const swap = () => {
        const arr = store.map!.layers
        const t = arr[index]
        arr[index] = arr[j]
        arr[j] = t
      }
      swap()
      if (this.activeLayerIndex === index) this.activeLayerIndex = j
      else if (this.activeLayerIndex === j) this.activeLayerIndex = index
      if (this.activeObjectGroupIndex === index) this.activeObjectGroupIndex = j
      else if (this.activeObjectGroupIndex === j) this.activeObjectGroupIndex = index
      this.pushHistory({ label: '移动图层', undo: swap, redo: swap })
      this.bumpStruct()
    },

    renameLayer(index: number, name: string) {
      const m = this.map
      if (!m) return
      const layer = m.layers[index]
      if (!layer) return
      const old = layer.name
      layer.name = name
      const store = this
      this.pushHistory({
        label: '重命名图层',
        undo() {
          const l = store.map?.layers[index]
          if (l) l.name = old
        },
        redo() {
          const l = store.map?.layers[index]
          if (l) l.name = name
        },
      })
      this.bumpStruct()
    },

    toggleLayerVisible(index: number) {
      const m = this.map
      if (!m) return
      const layer = m.layers[index]
      if (!layer) return
      const visible = layer.visible
      layer.visible = !visible
      this.pushHistory({
        label: '切换图层可见性',
        undo() { layer.visible = visible },
        redo() { layer.visible = !visible },
      })
      this.bumpStruct()
    },

    // ---------------- 对象操作 ----------------
    addObject(groupIndex: number, obj: Omit<TmxObject, 'id'>): TmxObject | null {
      const m = this.map
      if (!m) return null
      const group = m.layers[groupIndex]
      if (!group || !isObjectGroup(group)) return null
      const full: TmxObject = { ...obj, id: m.nextobjectid++ }
      group.objects.push(full)
      const store = this
      this.pushHistory({
        label: '添加对象 ' + (full.name || full.type || '#' + full.id),
        area: null,
        undo() {
          const g = store.map?.layers[groupIndex]
          if (g && isObjectGroup(g)) {
            const i = g.objects.indexOf(full)
            if (i >= 0) g.objects.splice(i, 1)
          }
        },
        redo() {
          const g = store.map?.layers[groupIndex]
          if (g && isObjectGroup(g)) g.objects.push(full)
        },
      })
      this.selectedObjectId = full.id
      this.bumpStruct(null)
      return full
    },

    removeObject(groupIndex: number, id: number) {
      const m = this.map
      if (!m) return
      const group = m.layers[groupIndex]
      if (!group || !isObjectGroup(group)) return
      const i = group.objects.findIndex((o) => o.id === id)
      if (i < 0) return
      const obj = group.objects[i]
      group.objects.splice(i, 1)
      if (this.selectedObjectId === id) this.selectedObjectId = -1
      const store = this
      this.pushHistory({
        label: '删除对象 ' + (obj.name || obj.type || '#' + obj.id),
        area: null,
        undo() {
          const g = store.map?.layers[groupIndex]
          if (g && isObjectGroup(g)) g.objects.splice(i, 0, obj)
        },
        redo() {
          const g = store.map?.layers[groupIndex]
          if (g && isObjectGroup(g)) {
            const j = g.objects.indexOf(obj)
            if (j >= 0) g.objects.splice(j, 1)
          }
        },
      })
      this.bumpStruct(null)
    },

    /** 修改对象（几何或属性），带撤销 */
    updateObject(groupIndex: number, id: number, mutate: (o: TmxObject) => void, label = '编辑对象') {
      const m = this.map
      if (!m) return
      const group = m.layers[groupIndex]
      if (!group || !isObjectGroup(group)) return
      const obj = group.objects.find((o) => o.id === id)
      if (!obj) return
      const before = JSON.stringify(serializableObject(obj))
      mutate(obj)
      const after = JSON.stringify(serializableObject(obj))
      if (before === after) return
      const store = this
      this.pushHistory({
        label, area: null,
        undo() {
          const g = store.map?.layers[groupIndex]
          if (!g || !isObjectGroup(g)) return
          const o = g.objects.find((o2) => o2.id === id)
          if (o) restoreObjectSnapshot(o, before)
        },
        redo() {
          const g = store.map?.layers[groupIndex]
          if (!g || !isObjectGroup(g)) return
          const o = g.objects.find((o2) => o2.id === id)
          if (o) restoreObjectSnapshot(o, after)
        },
      })
      this.bumpStruct(null)
    },

    /** 无撤销记录的对象几何移动（拖拽过程中调用，结束时用 updateObject 提交） */
    nudgeObject(groupIndex: number, id: number, patch: Partial<Pick<TmxObject, 'x' | 'y' | 'width' | 'height'>>) {
      const m = this.map
      if (!m) return
      const group = m.layers[groupIndex]
      if (!group || !isObjectGroup(group)) return
      const obj = group.objects.find((o) => o.id === id)
      if (!obj) return
      if (Object.entries(patch).every(([key, value]) => obj[key as keyof TmxObject] === value)) return
      Object.assign(obj, patch)
      this.bump(false, null)
    },

    /** 复制当前选中对象到剪贴板 */
    copySelectedObject() {
      const o = this.selectedObject
      if (!o) {
        this.setStatus('没有选中的对象可复制')
        return
      }
      const data = serializableObject(o)
      const { id: _id, ...rest } = data
      this.clipboard = { kind: 'object', data: rest }
      this.setStatus('已复制对象 ' + (o.name || o.type || '#' + o.id))
    },

    /** 粘贴对象（偏移一点避免完全重叠） */
    pasteObject(offsetX = 20, offsetY = 20) {
      const clip = this.clipboard
      if (!clip || clip.kind !== 'object') {
        this.setStatus('剪贴板没有对象')
        return
      }
      let gi = this.activeObjectGroupIndex
      if (gi < 0) {
        // 自动找 Triggers 或第一个对象组
        const m = this.map
        if (!m) return
        gi = m.layers.findIndex((l) => isObjectGroup(l) && l.name.toLowerCase() === 'triggers')
        if (gi < 0) gi = m.layers.findIndex((l) => isObjectGroup(l))
        if (gi < 0) {
          this.setStatus('没有可用的对象组')
          return
        }
        this.activeObjectGroupIndex = gi
      }
      const data = {
        ...clip.data,
        properties: { ...clip.data.properties },
        extraAttrs: { ...clip.data.extraAttrs },
        x: clip.data.x + offsetX,
        y: clip.data.y + offsetY,
      }
      this.addObject(gi, data)
      this.tool = 'object'
      this.setStatus('已粘贴对象')
    },

    /** 复制当前图层矩形区域到剪贴板（作为图章） */
    copyTileRect(layerIndex: number, x0: number, y0: number, x1: number, y1: number) {
      const m = this.map
      if (!m) return
      const layer = m.layers[layerIndex]
      if (!layer || !isTileLayer(layer)) return
      const xa = Math.max(0, Math.min(x0, x1))
      const ya = Math.max(0, Math.min(y0, y1))
      const xb = Math.min(layer.width - 1, Math.max(x0, x1))
      const yb = Math.min(layer.height - 1, Math.max(y0, y1))
      const w = xb - xa + 1
      const h = yb - ya + 1
      const gids: number[] = []
      for (let y = ya; y <= yb; y++) {
        for (let x = xa; x <= xb; x++) {
          gids.push(layer.data[y * layer.width + x])
        }
      }
      this.clipboard = { kind: 'tiles', w, h, gids }
      this.stamp = { w, h, gids }
      this.setStatus(`已复制 ${w}×${h} 地块区域`)
    },

    /** 粘贴地块剪贴板到指定位置 */
    pasteTiles(layerIndex: number, x: number, y: number) {
      const clip = this.clipboard
      if (!clip || clip.kind !== 'tiles') {
        this.setStatus('剪贴板没有地块区域')
        return
      }
      this.applyStamp(layerIndex, x, y, { w: clip.w, h: clip.h, gids: clip.gids })
      this.commitStroke('粘贴地块')
      this.setStatus(`已粘贴 ${clip.w}×${clip.h} 地块`)
    },

    /** 设置单位摆放预置并切换到 unit 工具 */
    setUnitPreset(preset: UnitPlacePreset) {
      this.unitPreset = preset
      this.tool = 'unit'
      this.setStatus(`摆放单位: ${preset.unit || preset.customUnit} (队伍 ${preset.team})`)
    },

    /**
     * 在世界坐标处放置单位对象。
     * 游戏导出单位时使用 UnitObjects；加载时扫描所有对象组，
     * 只要对象有 unit/customUnit + team 即生成单位。
     * 绝不写入 Triggers（Triggers 专放触发器）。
     */
    placeUnitAt(worldX: number, worldY: number) {
      const m = this.map
      const preset = this.unitPreset
      if (!m) return
      if (!preset) {
        this.setStatus('请先在单位面板选择要放置的单位')
        return
      }
      if (!Number.isFinite(worldX) || !Number.isFinite(worldY) || worldX < 0 || worldY < 0 ||
          worldX >= m.width * m.tilewidth || worldY >= m.height * m.tileheight) {
        this.setStatus('请在地图范围内放置单位')
        return
      }
      if (!this.showObjects) {
        this.setStatus('对象显示已关闭，请先按 H 显示对象后放置')
        return
      }
      let gi = m.layers.findIndex((l) => isObjectGroup(l) && l.name.toLowerCase() === 'unitobjects')
      if (gi < 0) {
        // 沿用已有的 Units 对象组，避免把同一张图的单位拆到两个对象组。
        gi = m.layers.findIndex((l) => isObjectGroup(l) && l.name.toLowerCase() === 'units')
      }
      if (gi < 0) {
        this.addObjectGroup('UnitObjects')
        gi = this.activeObjectGroupIndex
      }
      const group = m.layers[gi]
      if (!group.visible || group.opacity <= 0) {
        this.setStatus(`单位组「${group.name}」已隐藏或完全透明，请先显示该组`)
        return
      }
      this.activeObjectGroupIndex = gi
      const tw = m.tilewidth
      const th = m.tileheight
      // 对齐到格子中心
      const tx = Math.floor(worldX / tw)
      const ty = Math.floor(worldY / th)
      const x = tx * tw
      const y = ty * th
      const props: Record<string, string> = { team: preset.team || this.placeTeam }
      if (preset.customUnit) props.customUnit = preset.customUnit
      else props.unit = preset.unit
      const name = preset.unit || preset.customUnit || 'unit'
      this.addObject(gi, {
        name: `${name} (t:${props.team})`,
        type: 'unit',
        x,
        y,
        width: tw,
        height: th,
        rotation: 0,
        visible: true,
        gid: preset.gid,
        properties: props,
        extraAttrs: {},
      })
      this.setStatus(`已放置 ${name} @ ${tx},${ty}`)
    },

    // ---------------- 地块集操作 ----------------
    /** 导入自定义地块图片（PNG dataURL bytes），生成内嵌地块集 */
    async importCustomTileset(name: string, pngBytes: Uint8Array, tileSize = 20, spacing = 0) {
      const m = this.map
      if (!m) return
      const ts = await embedPng({
        firstgid: 1,
        name,
        tilewidth: tileSize,
        tileheight: tileSize,
        spacing,
        margin: 0,
        tilecount: 0,
        columns: 0,
        image: '',
        imagewidth: 0,
        imageheight: 0,
        properties: {},
        tileProperties: {},
      }, pngBytes)
      if (this.map !== m) throw new Error('地图已切换，未导入地块集')
      const last = m.tilesets.at(-1)
      ts.firstgid = last ? lastGidEnd(last) : 1
      m.tilesets.push(ts)
      this.activeTilesetIndex = m.tilesets.length - 1
      const store = this
      this.pushHistory({
        label: '导入地块集 ' + name,
        undo() {
          const i = store.map?.tilesets.indexOf(ts) ?? -1
          if (i >= 0) store.map!.tilesets.splice(i, 1)
        },
        redo() {
          store.map?.tilesets.push(ts)
        },
      })
      this.bumpStruct()
      this.setStatus(`已导入自定义地块集 ${name}（保存时将内嵌 PNG）`)
    },

    /** 添加内置 .tsx 地块集引用 */
    async addBuiltinTileset(tsxPath: string) {
      const m = this.map
      if (!m) return
      if (m.tilesets.some((t) => t.source === tsxPath)) {
        this.setStatus('该地块集已存在')
        return
      }
      const resolved = resolveTsx(tsxPath)
      if (!resolved) {
        this.setStatus('未找到内置地块集: ' + tsxPath)
        return
      }
      const ts: TmxTileset = { ...resolved, firstgid: 1, source: tsxPath }
      await loadTilesetBitmap(ts)
      if (this.map !== m || m.tilesets.some(t => t.source === tsxPath)) return
      const last = m.tilesets.at(-1)
      ts.firstgid = last ? lastGidEnd(last) : 1
      m.tilesets.push(ts)
      this.activeTilesetIndex = m.tilesets.length - 1
      const store = this
      this.pushHistory({
        label: '添加地块集 ' + tsxPath,
        undo() {
          const i = store.map?.tilesets.indexOf(ts) ?? -1
          if (i >= 0) store.map!.tilesets.splice(i, 1)
        },
        redo() {
          store.map?.tilesets.push(ts)
        },
      })
      this.bumpStruct()
    },

    /** 为图片缺失的地块集补充 PNG（转为内嵌自定义地块集） */
    async attachImageToTileset(index: number, pngBytes: Uint8Array) {
      const m = this.map
      if (!m) return
      const ts = m.tilesets[index]
      if (!ts) return
      const before = { ...ts, source: ts.source, bitmap: ts.bitmap, builtin: ts.builtin, missing: ts.missing }
      const after = await embedPng(ts, pngBytes)
      if (this.map !== m || m.tilesets[index] !== ts || ts.properties !== before.properties) {
        throw new Error('地图或地块集已改变，未替换图片')
      }
      // 保留图集对象身份。撤销与重做只切换完整快照，不再异步解码。
      Object.assign(ts, after)
      this.pushHistory({
        label: '补充地块集图片 ' + ts.name,
        undo() { Object.assign(ts, before) },
        redo() { Object.assign(ts, after) },
      })
      this.bumpStruct()
      this.setStatus(`已为 ${ts.name} 内嵌图片（保存时写入 embedded_png）`)
    },

    removeTileset(index: number) {
      const m = this.map
      if (!m) return
      const ts = m.tilesets[index]
      if (!ts) return
      // 检查是否使用中
      const used = usedGidRange(m, ts)
      if (used) {
        this.setStatus(`地块集 ${ts.name} 仍被图层或对象使用，无法删除`)
        return
      }
      m.tilesets.splice(index, 1)
      if (this.activeTilesetIndex >= m.tilesets.length) this.activeTilesetIndex = m.tilesets.length - 1
      const store = this
      this.pushHistory({
        label: '删除地块集 ' + ts.name,
        undo() {
          store.map?.tilesets.splice(index, 0, ts)
        },
        redo() {
          store.map?.tilesets.splice(index, 1)
        },
      })
      this.bumpStruct()
    },

    // ---------------- 地图属性 ----------------
    resizeMap(newW: number, newH: number, properties?: Record<string, string>) {
      const m = this.map
      if (!m) return
      const resized = newW !== m.width || newH !== m.height
      const nextProps = properties ?? m.properties
      if (!resized && JSON.stringify(m.properties) === JSON.stringify(nextProps)) return
      if (resized && ![newW, newH].every(n => Number.isInteger(n) && n >= 10 && n <= 2000)) {
        throw new RangeError('地图宽高必须是 10 至 2000 的整数')
      }
      const before = { width: m.width, height: m.height, properties: m.properties }
      const after = { width: newW, height: newH, properties: { ...nextProps } }
      // 独立图层可以比地图小，按各自的原始行宽复制，撤销时原样恢复。
      const snapshots = resized ? m.layers.filter(isTileLayer).map(layer => {
        const { width, height, data } = layer
        const next = new Uint32Array(newW * newH)
        const copyW = Math.min(width, newW)
        for (let y = 0; y < Math.min(height, newH); y++) {
          next.set(data.subarray(y * width, y * width + copyW), y * newW)
        }
        return { layer, before: { width, height, data }, after: { width: newW, height: newH, data: next } }
      }) : []
      const entry = {
        label: resized ? `调整地图尺寸 ${newW}x${newH}` : '编辑地图属性',
        undo() {
          Object.assign(m, before)
          for (const s of snapshots) Object.assign(s.layer, s.before)
        },
        redo() {
          Object.assign(m, after)
          for (const s of snapshots) Object.assign(s.layer, s.after)
        },
      }
      entry.redo()
      this.pushHistory(entry)
      this.bumpStruct()
    },
  },
})

function restoreObjectSnapshot(obj: TmxObject, json: string) {
  const snapshot: TmxObject = JSON.parse(json)
  // 保留对象身份供添加/删除历史使用，同时清除快照中不存在的可选字段。
  for (const key of ['rotation', 'gid', 'point', 'ellipse'] as const) {
    if (!(key in snapshot)) delete obj[key]
  }
  Object.assign(obj, snapshot)
}

function serializableObject(o: TmxObject): Omit<TmxObject, never> {
  return {
    id: o.id,
    name: o.name,
    type: o.type,
    x: o.x,
    y: o.y,
    width: o.width,
    height: o.height,
    rotation: o.rotation,
    gid: o.gid,
    visible: o.visible,
    properties: { ...o.properties },
    point: o.point,
    ellipse: o.ellipse,
    extraAttrs: { ...o.extraAttrs },
  }
}

function lastGidEnd(ts: TmxTileset): number {
  return ts.firstgid + Math.max(ts.tilecount, 1)
}

function sanitizeFilename(s: string): string {
  return s.replace(/[^\w\u4e00-\u9fa5-]+/g, '_') || 'custom'
}

/** 先校验和解码到独立副本，失败时保留原来的外部引用和位图。 */
async function embedPng(ts: TmxTileset, bytes: Uint8Array): Promise<TmxTileset> {
  const { tilewidth, tileheight, spacing, margin } = ts
  if (![tilewidth, tileheight].every(n => Number.isSafeInteger(n) && n > 0) ||
      ![spacing, margin].every(n => Number.isSafeInteger(n) && n >= 0)) {
    throw new Error('图块尺寸必须为正整数，间距和边距必须为非负整数')
  }
  if (![137, 80, 78, 71, 13, 10, 26, 10].every((value, i) => bytes[i] === value)) {
    throw new Error('请选择 PNG 格式的图片')
  }
  const bitmap = await loadPngBytes(bytes).catch(cause => {
    throw new Error('PNG 解码失败，请检查图片是否损坏', { cause })
  })
  if (bitmap.width < tilewidth + margin * 2 || bitmap.height < tileheight + margin * 2) {
    throw new Error('PNG 尺寸不足以容纳一个完整图块')
  }
  const next = {
    ...ts, source: undefined, image: ts.image || sanitizeFilename(ts.name) + '.png',
    properties: { ...ts.properties, embedded_png: bytesToBase64(bytes) },
    builtin: false, missing: false, bitmap,
  }
  syncTilesetGeometry(next)
  return next
}

/** 图块层与图块对象共用 GID，任一引用存在时都不能删除地块集。 */
function usedGidRange(map: TmxMap, ts: TmxTileset): boolean {
  const from = ts.firstgid
  const others = map.tilesets.filter((t) => t !== ts && t.firstgid > ts.firstgid)
  const to = others.length ? Math.min(...others.map((t) => t.firstgid)) : Infinity
  for (const l of map.layers) {
    if (isTileLayer(l)) {
      for (let i = 0; i < l.data.length; i++) {
        const g = l.data[i] & 0x1fffffff
        if (g >= from && g < to) return true
      }
    } else {
      for (const obj of l.objects) {
        const g = (obj.gid ?? 0) & 0x1fffffff
        if (g >= from && g < to) return true
      }
    }
  }
  return false
}
