// 初版: Antigravity / Gemini 4 Neon / 2026-11-19 (#134)

import { afterEach, describe, expect, it, vi } from 'vitest'

import { createElectronPlatform } from './platform'

describe('createElectronPlatform', () => {
  afterEach(() => {
    vi.restoreAllMocks()
    Reflect.deleteProperty(globalThis, 'window')
  })

  it('onBeforeClose の許可・拒否・例外・解除を preload API と連携する', async () => {
    let emitBeforeClose: (() => void) | undefined
    const unsubscribeMain = vi.fn()
    const setCloseGuard = vi.fn().mockResolvedValue(undefined)
    const confirmClose = vi.fn().mockResolvedValue(undefined)
    const requestClose = vi.fn().mockResolvedValue(undefined)
    const setWindowTitle = vi.fn().mockResolvedValue(undefined)

    Object.defineProperty(globalThis, 'window', {
      configurable: true,
      value: {
        tepstElectron: {
          platform: {
            openDocument: vi.fn(),
            saveDocument: vi.fn(),
            saveBinary: vi.fn(),
            recentFiles: vi.fn().mockResolvedValue([]),
            openRecentFile: vi.fn(),
            getSettings: vi.fn(),
            setSettings: vi.fn(),
            setWindowTitle,
            setNativeMenu: vi.fn().mockResolvedValue(undefined),
            onNativeMenuSelected: vi.fn(() => vi.fn()),
            requestClose,
            setCloseGuard,
            confirmClose,
            onBeforeClose: vi.fn((listener: () => void) => {
              emitBeforeClose = listener
              return unsubscribeMain
            }),
          },
        },
      },
    })

    const platform = createElectronPlatform()
    const handler = vi
      .fn()
      .mockResolvedValueOnce(false)
      .mockRejectedValueOnce(new Error('boom'))
      .mockResolvedValueOnce(true)

    const unsubscribe = platform.onBeforeClose(handler)
    expect(setCloseGuard).toHaveBeenCalledWith(true)

    // 1 回目: false なので confirmClose を呼ばない
    emitBeforeClose?.()
    await vi.waitFor(() => {
      expect(handler).toHaveBeenCalledTimes(1)
    })
    expect(confirmClose).not.toHaveBeenCalled()

    // 2 回目: reject しても未処理エラーにならず、confirmClose を呼ばない
    emitBeforeClose?.()
    await vi.waitFor(() => {
      expect(handler).toHaveBeenCalledTimes(2)
    })
    expect(confirmClose).not.toHaveBeenCalled()

    // 3 回目: true なので confirmClose を呼ぶ
    emitBeforeClose?.()
    await vi.waitFor(() => {
      expect(confirmClose).toHaveBeenCalledTimes(1)
    })

    unsubscribe()
    expect(unsubscribeMain).toHaveBeenCalledTimes(1)
    expect(setCloseGuard).toHaveBeenCalledWith(false)
  })
})
