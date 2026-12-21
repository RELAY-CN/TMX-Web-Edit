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

export function paintRect(layer: TmxLayer, x0: number, y0: number, x1: number, y1: number, stamp: Stamp | null): TilePatch | undefined {
  const ox = Math.min(x0, x1)
  const oy = Math.min(y0, y1)
  const left = Math.max(0, ox)
  const top = Math.max(0, oy)
  const width = Math.min(layer.width - 1, Math.max(x0, x1)) - left + 1
  const height = Math.min(layer.height - 1, Math.max(y0, y1)) - top + 1
  if (width <= 0 || height <= 0) return
  const sample = sampler(stamp)
  const before = new Uint32Array(width * height)
  let changed = false
  for (let row = 0; row < height; row++) {
    const start = (top + row) * layer.width + left
    before.set(layer.data.subarray(start, start + width), row * width)
    for (let x = 0; x < width && !changed; x++) {
      changed = layer.data[start + x] !== sample(left + x - ox, top + row - oy)
    }
  }
  if (!changed) return
  const solid = !stamp || (stamp.w === 1 && stamp.h === 1)
  const patch: TilePatch = (undo) => {
    for (let row = 0; row < height; row++) {
      const start = (top + row) * layer.width + left
      if (undo) layer.data.set(before.subarray(row * width, (row + 1) * width), start)
      else if (solid) layer.data.fill(sample(0, 0), start, start + width)
      else for (let x = 0; x < width; x++) layer.data[start + x] = sample(left + x - ox, top + row - oy)
    }
  }
  patch(false)
  return patch
}

export function floodFill(layer: TmxLayer, x: number, y: number, stamp: Stamp | null): TilePatch | undefined {
  const { width, height, data } = layer
  if (x < 0 || y < 0 || x >= width || y >= height) return
  const seed = y * width + x
  const target = data[seed]
  const sample = sampler(stamp)
  const solid = !stamp || (stamp.w === 1 && stamp.h === 1)
  if (solid && sample(0, 0) === target) return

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
