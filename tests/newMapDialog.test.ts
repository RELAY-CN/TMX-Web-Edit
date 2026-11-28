import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createApp, nextTick, type App } from 'vue'
import { createPinia, setActivePinia } from 'pinia'
import NewMapDialog from '@/components/NewMapDialog.vue'
import { useEditorStore } from '@/stores/editor'

describe('新建地图交互', () => {
  let app: App
  let host: HTMLDivElement
  let store: ReturnType<typeof useEditorStore>
  beforeEach(() => {
    const pinia = createPinia()
    setActivePinia(pinia)
    store = useEditorStore()
    host = document.createElement('div')
    document.body.appendChild(host)
    app = createApp(NewMapDialog).use(pinia)
    app.mount(host)
  })
  afterEach(() => {
    app.unmount()
    host.remove()
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
  })

  it.each(['', '10.5', '2001'])('非法宽度 %s 提示错误且不创建地图', async (width) => {
    const create = vi.spyOn(store, 'newMap').mockResolvedValue()
    const input = host.querySelector('input')!
    input.value = width
    input.dispatchEvent(new Event('input', { bubbles: true }))
    host.querySelector<HTMLButtonElement>('.primary')!.click()
    await nextTick()
    expect(host.querySelector('[role="alert"]')?.textContent).toContain('整数')
    expect(create).not.toHaveBeenCalled()
  })

  it('取消丢弃未保存修改时保持原地图', async () => {
    store.dirty = true
    const confirm = vi.fn(() => false)
    vi.stubGlobal('confirm', confirm)
    const create = vi.spyOn(store, 'newMap').mockResolvedValue()
    host.querySelector<HTMLButtonElement>('.primary')!.click()
    await nextTick()
    expect(confirm).toHaveBeenCalledOnce()
    expect(create).not.toHaveBeenCalled()
    expect(store.dirty).toBe(true)
  })

  it('创建失败在弹窗内显示实际错误', async () => {
    vi.spyOn(store, 'newMap').mockRejectedValue(new Error('资源加载失败'))
    host.querySelector<HTMLButtonElement>('.primary')!.click()
    await nextTick()
    await nextTick()
    expect(host.querySelector('[role="alert"]')?.textContent).toContain('资源加载失败')
  })
})
