import { createPinia } from 'pinia'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { createApp, nextTick } from 'vue'
import App from '@/App.vue'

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
  vi.unstubAllGlobals()
})

function button(label: string) {
  return [...host.querySelectorAll('button')].find(b => b.textContent?.trim() === label)!
}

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
