import type { BrowserWindow } from 'electron'
import { describe, expect, it, vi } from 'vitest'
import { offerReloadAfterCrash } from '../../src/main/crashRecovery'

function setup(response: number) {
  let gone: (event: unknown, details: { reason: string; exitCode: number }) => void = () => {}
  const reload = vi.fn()
  const win = {
    isDestroyed: () => false,
    webContents: { on: (_name: string, listener: typeof gone) => (gone = listener), reload }
  } as unknown as BrowserWindow
  const ask = vi.fn(async () => ({ response }))
  const quit = vi.fn()
  offerReloadAfterCrash(win, { ask, quit })
  vi.spyOn(console, 'error').mockImplementation(() => {})
  return { crash: (reason: string) => gone({}, { reason, exitCode: 1 }), ask, quit, reload }
}

describe('offerReloadAfterCrash', () => {
  it('reloads only once the user agrees', async () => {
    const t = setup(0)
    t.crash('oom')
    expect(t.ask).toHaveBeenCalledOnce()
    expect(t.reload).not.toHaveBeenCalled()
    await vi.waitFor(() => expect(t.reload).toHaveBeenCalledOnce())
    expect(t.quit).not.toHaveBeenCalled()
  })

  it('quits when the user declines', async () => {
    const t = setup(1)
    t.crash('crashed')
    await vi.waitFor(() => expect(t.quit).toHaveBeenCalledOnce())
    expect(t.reload).not.toHaveBeenCalled()
  })

  it('ignores a normal exit', () => {
    const t = setup(0)
    t.crash('clean-exit')
    expect(t.ask).not.toHaveBeenCalled()
  })
})
