import { afterEach, expect, it, vi } from 'vitest'
import { parseTmx } from '@/tmx/parse'
import { resolveTsx } from '@/game/builtin'
import { exportMapPng, pngDimensions } from '@/render/exportPng'
import { averageTexture } from '@/render/avgColor'

afterEach(() => vi.restoreAllMocks())

function fixture() {
  const map = parseTmx(`<map orientation="orthogonal" width="4" height="2" tilewidth="20" tileheight="20">
    <tileset firstgid="1" source="terrain/Long Grass.tsx"/>
    <tileset firstgid="101" source="misc.tsx"/>
    <tileset firstgid="201" source="units.tsx"/>
    <layer name="Ground" width="4" height="2"><data encoding="csv">1,1,1,1,1,1,1,1</data></layer>
    <layer name="Items" opacity="0.5" width="2" height="2"><data encoding="csv">0,0,105,0</data></layer>
    <layer name="Units" visible="0" width="4" height="1"><data encoding="csv">2147483850,207,0,0</data></layer>
    <layer name="set" width="1" height="1"><data encoding="csv">99999</data></layer>
    <objectgroup name="UnitObjects"><object id="3" x="60" y="0" width="20" height="20">
      <properties><property name="customUnit" value="CommandCenter"/><property name="team" value="9"/></properties>
    </object></objectgroup>
  </map>`, resolveTsx)
  for (const ts of map.tilesets) {
    ts.bitmap = document.createElement('canvas')
    ts.bitmap.width = ts.imagewidth
    ts.bitmap.height = ts.imageheight
    ts.columns ||= 5
    ts.tilecount ||= 40
  }
  return map
}

function canvasMock() {
  const drawImage = vi.fn()
  const fillText = vi.fn()
  const snapshots: Uint8ClampedArray[] = []
  const putImageData = vi.fn((img: ImageData) => snapshots.push(img.data.slice()))
  const ctx = new Proxy({ drawImage, fillText, putImageData,
    createImageData: (w: number, h: number) => ({ data: new Uint8ClampedArray(w * h * 4) }),
    getImageData: (_x: number, _y: number, w: number, h: number) => ({ data: new Uint8ClampedArray(w * h * 4).fill(255) }),
    measureText: () => ({ width: 45 }),
  }, { get: (target, key) => key in target ? target[key as keyof typeof target] : vi.fn() })
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(ctx as unknown as CanvasRenderingContext2D)
  vi.spyOn(HTMLCanvasElement.prototype, 'toBlob').mockImplementation(cb => cb(new Blob(['ok'], { type: 'image/png' })))
  return { drawImage, fillText, putImageData, snapshots }
}

it('保留原尺寸，超大画布同时限制面积和长边', () => {
  expect(pngDimensions(fixture())).toEqual({ width: 80, height: 40 })
  const map = { ...fixture(), width: 2000, height: 2000 }
  const size = pngDimensions(map)
  expect(size.width).toBe(size.height)
  expect(size.width * size.height).toBeLessThanOrEqual(4096 ** 2)
  expect(pngDimensions({ ...map, height: 1 }).width).toBeLessThanOrEqual(8192)
})

it('大图底层复用缩小后的图块，按坐标区分变体和翻转', async () => {
  const { drawImage, putImageData, snapshots } = canvasMock()
  const map = fixture()
  map.width = map.height = 2000
  map.layers = map.layers.slice(0, 1)
  const ground = map.layers[0]
  if (ground.kind !== 'tile') throw new Error('需要地形层')
  ground.width = 10
  ground.height = 1
  ground.data = new Uint32Array(10).fill(1)
  ground.data[9] = 0x80000001
  await exportMapPng(map, 'large')
  expect(drawImage).toHaveBeenCalledTimes(5)
  expect(putImageData).toHaveBeenCalledTimes(1)
  expect(snapshots[0].slice(0, 20 * 4).every(v => v === 255)).toBe(true)
})

it('全图导出跳过 set，保留隐藏单位层、翻转 GID、单位对象、资源与水印', async () => {
  const { drawImage, fillText } = canvasMock()
  const map = fixture()
  expect((await exportMapPng(map, '测试.tmx')).type).toBe('image/png')
  const labels = fillText.mock.calls.map(call => call[0])
  expect(labels.filter(t => t === '1')).toHaveLength(1)
  expect(labels).toEqual(expect.arrayContaining(['10', '$', expect.stringContaining('RELAY-CN'), expect.stringContaining('测试')]))
  expect(drawImage).toHaveBeenCalledTimes(9)
  expect(drawImage.mock.calls[1].slice(1, 5)).toEqual([20, 0, 20, 20])
  expect(drawImage.mock.calls.at(-1)!.slice(-4)).toEqual([0, 20, 20, 20])
})

it('缺少可见地形时报告地图位置，编码失败不下载空图', async () => {
  canvasMock()
  const map = fixture()
  map.tilesets[0].bitmap = undefined
  await expect(exportMapPng(map, 'test')).rejects.toThrow(/Ground.*1/)
  vi.mocked(HTMLCanvasElement.prototype.toBlob).mockImplementation(cb => cb(null))
  await expect(exportMapPng(fixture(), 'test')).rejects.toThrow(/PNG/)
})

it('共享缩略纹理，按图层行宽和透明度叠加，换层高亮后重建', () => {
  const { putImageData } = canvasMock()
  const map = fixture()
  map.layers[0].visible = false
  map.layers[3].visible = false
  const tex = averageTexture(map, 1, -1)
  expect(averageTexture(map, 1, -1)).toBe(tex)
  expect(putImageData).toHaveBeenCalledTimes(1)
  const pixels = putImageData.mock.calls[0][0].data
  expect(pixels[2 * 4]).toBe(11)
  expect(pixels[4 * 4]).toBe(133)
  averageTexture(map, 1, 0)
  expect(putImageData.mock.calls[1][0].data[4 * 4]).toBeLessThan(133)
})
