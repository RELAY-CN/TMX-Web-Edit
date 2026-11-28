import { describe, expect, it } from 'vitest'
import { deflate, gzip } from 'pako'
import { parseTmx } from '@/tmx/parse'
import { bytesToBase64 } from '@/tmx/base64'
import { serializeTmx } from '@/tmx/serialize'

function mapXml(data: string, attrs = '', content = '') {
  return `<map orientation="orthogonal" width="2" height="1" tilewidth="20" tileheight="20" ${attrs}>
    <layer name="Ground" width="2" height="1">${data}</layer>${content}</map>`
}

describe('TMX 导入数据完整性', () => {
  it.each(['1', '1,2,3', '1,wat', '1,-1', '1,1.5', '1,4294967296', '1,,'])('拒绝损坏的 CSV：%s', (data) => {
    expect(() => parseTmx(mapXml(`<data encoding="csv">${data}</data>`))).toThrow(/图层|GID/)
  })

  it.each(['', 'zlib', 'gzip'])('拒绝长度不匹配的 base64 %s', (compression) => {
    for (const length of [4, 7, 12]) {
      const bytes = new Uint8Array(length)
      const encoded = compression === 'zlib' ? deflate(bytes) : compression === 'gzip' ? gzip(bytes) : bytes
      expect(() => parseTmx(mapXml(`<data encoding="base64" compression="${compression}">${bytesToBase64(encoded)}</data>`))).toThrow(/图层.*数据/)
    }
  })

  it.each(['', 'zlib', 'gzip'])('正确读取 base64 %s 的 32 位小端 GID', (compression) => {
    const bytes = new Uint8Array([1, 0, 0, 0, 2, 0, 0, 128])
    const encoded = compression === 'zlib' ? deflate(bytes) : compression === 'gzip' ? gzip(bytes) : bytes
    const map = parseTmx(mapXml(`<data encoding="base64" compression="${compression}">${bytesToBase64(encoded)}</data>`))
    const layer = map.layers[0]
    expect(layer.kind === 'tile' && Array.from(layer.data)).toEqual([1, 2147483650])
  })

  it('保留合法 CSV 中的空格、换行、尾逗号与翻转位', () => {
    const map = parseTmx(mapXml('<data encoding="csv">1,\n 2147483650,\n</data>'))
    const layer = parseTmx(serializeTmx(map)).layers[0]
    expect(layer.kind === 'tile' && Array.from(layer.data)).toEqual([1, 2147483650])
  })

  it('XML 图层同样验证数量与 GID', () => {
    expect(() => parseTmx(mapXml('<data><tile gid="1"/></data>'))).toThrow(/图层.*数据/)
    expect(() => parseTmx(mapXml('<data><tile gid="1"/><tile gid="bad"/></data>'))).toThrow(/GID/)
    expect(() => parseTmx(mapXml('<data encoding="bogus"><tile gid="1"/><tile gid="2"/></data>'))).toThrow(/编码/)
  })

  it.each(['0', '-1', '1.5', 'NaN'])('拒绝非法地图尺寸 %s', (width) => {
    expect(() => parseTmx(`<map orientation="orthogonal" width="${width}" height="1"/>`)).toThrow(/尺寸/)
  })

  it.each([
    ['infinite="1"', '', /无限地图/],
    ['', '<group name="Terrain"><layer name="Items" width="2" height="1"><data encoding="csv">0,0</data></layer></group>', /group/],
    ['', '<imagelayer name="Backdrop"><image source="background.png"/></imagelayer>', /imagelayer/],
    ['', '<objectgroup><object id="1"><polygon points="0,0 20,0 20,20"/></object></objectgroup>', /polygon/],
  ])('拒绝无法保留的 Tiled 内容 %#', (attrs, content, error) => {
    expect(() => parseTmx(mapXml('<data encoding="csv">1,1</data>', attrs as string, content as string))).toThrow(error as RegExp)
  })
})
