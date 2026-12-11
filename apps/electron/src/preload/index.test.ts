// 初版: Antigravity / Gemini 4 Neon / 2026-11-30 (#475)

import { beforeEach, describe, expect, it, vi } from 'vitest'

import { createNativeMenuController, registerNativeMenuIpc } from '../main/native-menu'
import { IPC_CHANNELS } from '../shared/ipc'

import type { NativeMenuWindow } from '../main/native-menu'
import type { NativeMenuSelectionPayload, TepstElectronApi } from '../shared/ipc'
import type { NativeMenu } from '@tepst/platform'
import type { IpcMain, IpcMainInvokeEvent, MenuItem, MenuItemConstructorOptions, WebContents } from 'electron'

type RendererListener = (event: unknown, ...args: unknown[]) => void
type MainHandler = (event: IpcMainInvokeEvent, ...args: unknown[]) => unknown

const { electronBus } = vi.hoisted(() => ({
  electronBus: {
    exposedApi: undefined as TepstElectronApi | undefined,
    rendererListeners: new Map<string, Set<RendererListener>>(),
    mainHandlers: new Map<string, MainHandler>(),
    currentEvent: (): IpcMainInvokeEvent => {
      throw new Error('テストで currentEvent を設定してください')
    },
  },
}))

vi.mock('electron', () => ({
  contextBridge: {
    exposeInMainWorld: (_key: string, value: TepstElectronApi) => {
      electronBus.exposedApi = value
    },
  },
  ipcRenderer: {
    invoke: (channel: string, ...args: unknown[]) => {
      const handler = electronBus.mainHandlers.get(channel)
      if (handler === undefined) {
        return Promise.reject(new Error(`未登録の IPC チャンネルです: ${channel}`))
      }
      return Promise.resolve(handler(electronBus.currentEvent(), ...args))
    },
    on: (channel: string, listener: RendererListener) => {
      let listeners = electronBus.rendererListeners.get(channel)
      if (listeners === undefined) {
        listeners = new Set()
        electronBus.rendererListeners.set(channel, listeners)
      }
      listeners.add(listener)
    },
    removeListener: (channel: string, listener: RendererListener) => {
      electronBus.rendererListeners.get(channel)?.delete(listener)
    },
  },
}))

await import('./index')

const getPreloadApi = (): TepstElectronApi => {
  if (electronBus.exposedApi === undefined) {
    throw new Error('preload API が公開されていません')
  }
  return electronBus.exposedApi
}

describe('Electron preload と OS メニュー IPC 往復', () => {
  interface BuiltMenu {
    readonly template: MenuItemConstructorOptions[]
  }

  let activeMenu: BuiltMenu | null
  let isWindowDestroyed: boolean
  const mainFrame = { id: 'main' }

  beforeEach(() => {
    electronBus.rendererListeners.clear()
    electronBus.mainHandlers.clear()
    activeMenu = null
    isWindowDestroyed = false
    electronBus.currentEvent = () => {
      throw new Error('テストで currentEvent を設定してください')
    }
  })

  const setupIpcBridge = () => {
    const fakeWindow: NativeMenuWindow<BuiltMenu> = {
      webContents: {
        mainFrame,
        isDestroyed: () => isWindowDestroyed,
        send: (channel, payload) => {
          const listeners = electronBus.rendererListeners.get(channel)
          if (listeners === undefined) return
          for (const listener of [...listeners]) {
            listener({ sender: 'main' }, payload)
          }
        },
      },
      isDestroyed: () => isWindowDestroyed,
      setMenu: (menu) => {
        activeMenu = menu
      },
      once: () => fakeWindow,
    }

    const controller = createNativeMenuController<BuiltMenu>({
      buildFromTemplate: (template) => ({ template }),
      fromWebContents: (sender) => ((sender as unknown) === fakeWindow.webContents ? fakeWindow : null),
      platform: 'linux',
    })
    controller.registerWindow(fakeWindow)

    const mockIpcMain: Pick<IpcMain, 'handle'> = {
      handle: (channel, listener) => {
        electronBus.mainHandlers.set(channel, listener)
      },
    }
    registerNativeMenuIpc(mockIpcMain, controller)

    electronBus.currentEvent = () =>
      ({
        sender: fakeWindow.webContents as unknown as WebContents,
        senderFrame: mainFrame,
      }) as unknown as IpcMainInvokeEvent

    return { fakeWindow }
  }

  it('setNativeMenu から ipcMain.handle・toIpcResult・main コントローラを経て onNativeMenuSelected まで往復する', async () => {
    setupIpcBridge()
    const api = getPreloadApi()
    const onSelection = vi.fn()
    const unsubscribe = api.platform.onNativeMenuSelected(onSelection)

    const menus: NativeMenu[] = [
      {
        label: 'ファイル',
        items: [{ type: 'item', id: 'action:file.close', label: '閉じる', shortcut: 'Mod-w' }],
      },
    ]
    await expect(api.platform.setNativeMenu('session-ipc-1', menus)).resolves.toBeUndefined()
    expect(activeMenu).not.toBeNull()

    const fileItems = activeMenu?.template[0]?.submenu
    if (!Array.isArray(fileItems)) throw new Error('メニュー項目が構築されていません')
    const closeOption = fileItems[0]
    closeOption?.click?.({} as MenuItem, undefined, {})

    // preload が IpcRendererEvent を取り除き、{ session, id } だけを渡すこと
    expect(onSelection).toHaveBeenCalledExactlyOnceWith({ session: 'session-ipc-1', id: 'action:file.close' })

    // 空配列でメニューが外れ、解除後は通知を受け取らないこと
    await api.platform.setNativeMenu('session-ipc-2', [])
    expect(activeMenu).toBeNull()

    unsubscribe()
    expect(electronBus.rendererListeners.get(IPC_CHANNELS.platformNativeMenuSelected)?.size ?? 0).toBe(0)
  })

  it('onNativeMenuSelected は不正ペイロードを無視し、解除後は通知しない', () => {
    const api = getPreloadApi()
    const onSelection = vi.fn()
    const unsubscribe = api.platform.onNativeMenuSelected(onSelection)

    const listeners = electronBus.rendererListeners.get(IPC_CHANNELS.platformNativeMenuSelected)
    if (listeners === undefined) throw new Error('preload の IPC リスナーが登録されていません')
    const emitRaw = (payload: unknown): void => {
      for (const listener of [...listeners]) {
        listener({ sender: 'raw' }, payload)
      }
    }

    emitRaw(null)
    emitRaw('invalid')
    emitRaw({ session: 's1', id: 123 })
    emitRaw({ session: 456, id: 'action:file.close' })
    expect(onSelection).not.toHaveBeenCalled()

    const validPayload: NativeMenuSelectionPayload = { session: 's1', id: 'action:file.close' }
    emitRaw(validPayload)
    expect(onSelection).toHaveBeenCalledExactlyOnceWith(validPayload)

    unsubscribe()
    emitRaw(validPayload)
    expect(onSelection).toHaveBeenCalledTimes(1)
  })

  it('不正送信元や不正ペイロードは toIpcResult と preload 経由で INTERNAL エラーとして reject される', async () => {
    const { fakeWindow } = setupIpcBridge()
    const api = getPreloadApi()

    // 不正ペイロード
    await expect(api.platform.setNativeMenu('', [])).rejects.toMatchObject({
      code: 'INTERNAL',
    })

    // サブフレームからの送信
    electronBus.currentEvent = () =>
      ({
        sender: fakeWindow.webContents as unknown as WebContents,
        senderFrame: { id: 'subframe' },
      }) as unknown as IpcMainInvokeEvent
    await expect(api.platform.setNativeMenu('s1', [])).rejects.toMatchObject({
      code: 'INTERNAL',
    })
  })
})
