import { createPinia } from 'pinia'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { createApp, nextTick } from 'vue'
import App from '@/App.vue'
import { useEditorStore } from '@/stores/editor'
import { parseTmx } from '@/tmx/parse'
import { exportMapPng } from '@/render/exportPng'

vi.mock('@/render/exportPng', () => ({ exportMapPng: vi.fn() }))
vi.mock('@/components/MapCanvas.vue', () => ({ default: { template: '<div />' } }))
vi.mock('@/components/TilesetPanel.vue', () => ({ default: { template: '<div />' } }))

let app: ReturnType<typeof createApp>
let host: HTMLDivElement

beforeEach(() => {
  vi.stubGlobal('localStorage', { getItem: () => null })
  host = document.createElement('div')
  document.body.append(host)
  app = createApp(App).use(createPinia())
  app.mount(host)
})

afterEach(() => {
  app.unmount()
  host.remove()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

function button(label: string) {
  return [...host.querySelectorAll('button')].find(b => b.textContent?.trim() === label)!
}

async function openMap() {
  const store = useEditorStore()
  store.mapRef = parseTmx('<map orientation="orthogonal" width="10" height="10"/>')
  store.fileName = '本地地图.TMX'
  store.dirty = true
  await nextTick()
  return store
}

it('导出 PNG 只下载图片，保留未保存状态并在失败时显示原因', async () => {
  expect(button('导出 PNG').disabled).toBe(true)
  const store = await openMap()
  const download = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {})
  vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:test')
  const revoke = vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {})
  vi.mocked(exportMapPng).mockResolvedValueOnce(new Blob(['PNG']))
  button('导出 PNG').click()
  await vi.waitFor(() => expect(download).toHaveBeenCalledTimes(1))
  expect(download.mock.instances[0].download).toBe('本地地图.png')
  expect(revoke).toHaveBeenCalledWith('blob:test')
  expect(store.dirty).toBe(true)
  vi.mocked(exportMapPng).mockRejectedValueOnce(new Error('缺少图片'))
  button('导出 PNG').click()
  await vi.waitFor(() => expect(host.querySelector('.error-pre')?.textContent).toContain('缺少图片'))
  expect(download).toHaveBeenCalledTimes(1)
})

it('设置对话框取消不改变地图，应用后可撤销', async () => {
  const store = await openMap()
  store.dirty = false
  for (const action of ['取消', '应用']) {
    button('地图设置').click()
    await nextTick()
    const input = host.querySelector<HTMLInputElement>('input[placeholder="属性名"]')!
    input.value = 'fog'
    input.dispatchEvent(new Event('input'))
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter' }))
    await nextTick()
    expect(store.map!.properties).toEqual({})
    expect(store.dirty).toBe(false)
    button(action).click()
    await nextTick()
  }
  expect(store.map!.properties).toEqual({ fog: '' })
  store.undo()
  expect(store.map!.properties).toEqual({})
})

it('未打开地图也能查看项目、团队、制作人与许可链接', async () => {
  button('关于').click()
  await nextTick()
  const dialog = host.querySelector('dialog')!
  expect(dialog.open).toBe(true)
  expect(dialog.textContent).toContain('Apache License 2.0')
  expect([...dialog.querySelectorAll('a')].map(a => a.href)).toEqual(expect.arrayContaining([
    'https://github.com/RELAY-CN',
    'https://github.com/deng-rui',
    'https://github.com/RELAY-CN/TMX-Web-Edit',
    'https://github.com/RELAY-CN/TMX-Web-Edit/blob/main/LICENSE',
  ]))
  button('关闭').click()
  expect(dialog.open).toBe(false)
})
