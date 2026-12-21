import type { TmxLayer } from '@/tmx/types'
import type { Stamp } from './editor'

/** 历史只保留图章快照与变动范围，回放时读取图层当时的缓冲区。 */
export type TilePatch = (undo: boolean) => void

function sampler(stamp: Stamp | null) {
  if (!stamp) return () => 0
  const { w, h } = stamp
  const gids = new Uint32Array(stamp.gids)
  if (gids.length === 1) return () => gids[0]
  return (x: number, y: number) => gids[(y % h) * w + (x % w)]
}

function isUniform(layer: TmxLayer, start: number, width: number, height: number, original: number) {
  const { data } = layer
  for (let y = 0; y < height; y++, start += layer.width) {
    for (let i = start; i < start + width; i++) {
      if (data[i] !== original) return false
    }
  }
  return true
}

export function paintRect(layer: TmxLayer, x0: number, y0: number, x1: number, y1: number, stamp: Stamp | null): TilePatch | undefined {
  const ox = Math.min(x0, x1)
  const oy = Math.min(y0, y1)
  const left = Math.max(0, ox)
  const top = Math.max(0, oy)
  const width = Math.min(layer.width - 1, Math.max(x0, x1)) - left + 1
  const height = Math.min(layer.height - 1, Math.max(y0, y1)) - top + 1
  if (width <= 0 || height <= 0) return
  const sample = sampler(stamp)
  const solid = !stamp || (stamp.w === 1 && stamp.h === 1)
  const first = top * layer.width + left
  const original = layer.data[first]
  // 单色区域只保存一个撤销值，避免每次全图填充都复制整层。
  const uniform = isUniform(layer, first, width, height, original)
  if (solid && uniform && original === sample(0, 0)) return
  if (!solid) {
    let changed = false
    for (let row = 0; row < height && !changed; row++) {
      const start = first + row * layer.width
      for (let x = 0; x < width && !changed; x++) {
        changed = layer.data[start + x] !== sample(left + x - ox, top + row - oy)
      }
    }
    if (!changed) return
  }
  const before = uniform ? null : new Uint32Array(width * height)
  if (before) {
    for (let row = 0; row < height; row++) {
      const start = first + row * layer.width
      before.set(layer.data.subarray(start, start + width), row * width)
    }
  }
  const patch: TilePatch = (undo) => {
    for (let row = 0; row < height; row++) {
      const start = first + row * layer.width
      if (undo && before) layer.data.set(before.subarray(row * width, (row + 1) * width), start)
      else if (undo || solid) layer.data.fill(undo ? original : sample(0, 0), start, start + width)
      else for (let x = 0; x < width; x++) layer.data[start + x] = sample(left + x - ox, top + row - oy)
    }
  }
  patch(false)
  return patch
}

function fillSpans({ width, data }: TmxLayer, seed: number, target: number) {
  // 扫描线同时作为队列和撤销范围。图章可能含原色，不能拿写入后的颜色判断是否访问过。
  const seen = new Uint8Array(data.length)
  const spans: number[] = []
  const matches = (i: number) => !seen[i] && data[i] === target
  function enqueue(i: number) {
    const row = i - i % width
    let start = i
    let end = i + 1
    while (start > row && matches(start - 1)) start--
    while (end < row + width && matches(end)) end++
    seen.fill(1, start, end)
    spans.push(start, end)
  }
  enqueue(seed)
  for (let n = 0; n < spans.length; n += 2) {
    for (let i = spans[n]; i < spans[n + 1]; i++) {
      if (i >= width && matches(i - width)) enqueue(i - width)
      if (i + width < data.length && matches(i + width)) enqueue(i + width)
    }
  }
  return spans
}

export function floodFill(layer: TmxLayer, x: number, y: number, stamp: Stamp | null): TilePatch | undefined {
  const { width, height } = layer
  if (x < 0 || y < 0 || x >= width || y >= height) return
  const seed = y * width + x
  const target = layer.data[seed]
  const sample = sampler(stamp)
  const solid = !stamp || (stamp.w === 1 && stamp.h === 1)
  if (solid && sample(0, 0) === target) return

  // 历史只引用扫描线，让访问标记随搜索结束释放。
  const spans = fillSpans(layer, seed, target)
  let changed = solid
  const patch: TilePatch = (undo) => {
    for (let n = 0; n < spans.length; n += 2) {
      const start = spans[n]
      const end = spans[n + 1]
      if (undo || solid) layer.data.fill(undo ? target : sample(0, 0), start, end)
      else {
        const row = Math.floor(start / width)
        for (let i = start; i < end; i++) {
          const gid = sample(i % width, row)
          if (gid !== target) changed = true
          layer.data[i] = gid
        }
      }
    }
  }
  patch(false)
  return changed ? patch : undefined
}
