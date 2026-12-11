// 初版: Antigravity / Gemini 4 Neon / 2026-11-30 (#475)

import { createAppApi } from '@tepst/app-core'
import { DEFAULT_APP_SETTINGS } from '@tepst/platform'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { createElectronNativeMenu } from './native-menu'
import { createElectronPlatform } from './platform'
import { createNativeMenuController } from '../../main/native-menu'

import type { NativeMenuWindow } from '../../main/native-menu'
import type { NativeMenuSelectionPayload } from '../../shared/ipc'
import type { PlaceholderAction } from '@tepst/app-core'
import type { EngineApi, NativeMenu } from '@tepst/platform'
import type { MenuItem, MenuItemConstructorOptions, WebContents } from 'electron'

const deferred = <T>() => {
  let resolve!: (value: T) => void
  let reject!: (reason: Error) => void
  const promise = new Promise<T>((done, fail) => {
    resolve = done
    reject = fail
  })
  return { promise, resolve, reject }
}

const sampleMenus = (label: string, isChecked = false): [NativeMenu] => [
  {
    label,
    items: [
      { type: 'item', id: 'action:view.togglePreview', label: 'プレビュー', checked: isChecked, shortcut: 'Mod-Alt-p' },
      { type: 'separator' },
      { type: 'submenu', label: '履歴', items: [{ type: 'item', id: 'recent:r1', label: 'A & B.tepst' }] },
      { type: 'item', id: 'action:file.save', label: '保存', disabled: true },
      { type: 'item', id: 'action:file.close', label: '閉じる' },
    ],
  },
]

const createMockIpc = () => {
  const listeners = new Set<(selection: NativeMenuSelectionPayload) => void>()
  const setNativeMenu = vi.fn<(session: string, menus: readonly NativeMenu[]) => Promise<void>>().mockResolvedValue()
  const onNativeMenuSelected = vi.fn((listener: (selection: NativeMenuSelectionPayload) => void) => {
    listeners.add(listener)
    return () => {
      listeners.delete(listener)
    }
  })

  const emit = (session: string, id: string): void => {
    for (const listener of [...listeners]) {
      if (listeners.has(listener)) listener({ session, id })
    }
  }

  return { setNativeMenu, onNativeMenuSelected, emit, listenerCount: () => listeners.size }
}

const translateJa = (key: string): string => {
  switch (key) {
    case 'menu.bar.file':
      return 'ファイル'
    case 'menu.file.openRecent':
      return '最近使ったファイル'
    case 'menu.bar.recentFilesEmpty':
      return '(履歴なし)'
    case 'menu.file.close':
      return '閉じる'
    case 'menu.view.togglePreview':
      return 'プレビュー'
    default:
      return key
  }
}

const translateEn = (key: string): string => {
  switch (key) {
    case 'menu.bar.file':
      return 'File'
    case 'menu.file.openRecent':
      return 'Open Recent'
    case 'menu.bar.recentFilesEmpty':
      return '(No Recent Files)'
    case 'menu.file.close':
      return 'Close'
    case 'menu.view.togglePreview':
      return 'Preview'
    default:
      return key
  }
}

describe('Electron の OS メニュー（Renderer / Platform 接続）', () => {
  afterEach(() => {
    vi.useRealTimers()
    vi.restoreAllMocks()
    Reflect.deleteProperty(globalThis, 'window')
  })

  it('複数購読の一部解除ではメニューを残し、最後の解除で IPC 購読とメニューを取り外す', async () => {
    const ipc = createMockIpc()
    const menu = createElectronNativeMenu({
      setNativeMenu: ipc.setNativeMenu,
      onNativeMenuSelected: ipc.onNativeMenuSelected,
    })

    const first = vi.fn()
    const second = vi.fn()
    const stopFirst = menu.subscribe(first)
    const stopSecond = menu.subscribe(second)
    expect(ipc.onNativeMenuSelected).toHaveBeenCalledOnce()
    expect(ipc.listenerCount()).toBe(1)

    menu.setMenus(sampleMenus('表示'))
    await vi.waitFor(() => {
      expect(ipc.setNativeMenu).toHaveBeenCalledTimes(1)
    })
    const initialSession = ipc.setNativeMenu.mock.calls[0]?.[0]
    if (initialSession === undefined) throw new Error('セッションがありません')

    ipc.emit(initialSession, 'recent:r1')
    expect(first).toHaveBeenCalledExactlyOnceWith('recent:r1')
    expect(second).toHaveBeenCalledExactlyOnceWith('recent:r1')

    stopSecond()
    expect(ipc.listenerCount()).toBe(1)
    ipc.emit(initialSession, 'action:file.close')
    expect(first).toHaveBeenCalledTimes(2)
    expect(second).toHaveBeenCalledTimes(1)

    stopFirst()
    expect(ipc.listenerCount()).toBe(0)
    await vi.waitFor(() => {
      expect(ipc.setNativeMenu).toHaveBeenCalledTimes(2)
    })
    expect(ipc.setNativeMenu.mock.calls[1]?.[1]).toEqual([])

    ipc.emit(initialSession, 'action:file.close')
    expect(first).toHaveBeenCalledTimes(2)
  })

  it('IPC の購読解除関数が例外を投げても、状態更新とメニュー取り外しを実行する', async () => {
    const ipc = createMockIpc()
    const selectionListener = vi.fn()
    ipc.onNativeMenuSelected.mockImplementationOnce((listener) => {
      selectionListener.mockImplementation(listener)
      return () => {
        throw new Error('removeListener 失敗')
      }
    })
    const menu = createElectronNativeMenu({
      setNativeMenu: ipc.setNativeMenu,
      onNativeMenuSelected: ipc.onNativeMenuSelected,
    })

    const onSelect = vi.fn()
    const stop = menu.subscribe(onSelect)
    menu.setMenus(sampleMenus('表示'))
    await vi.waitFor(() => {
      expect(ipc.setNativeMenu).toHaveBeenCalledTimes(1)
    })
    const initialSession = ipc.setNativeMenu.mock.calls[0]?.[0]
    if (initialSession === undefined) throw new Error('セッションがありません')

    expect(() => {
      stop()
    }).toThrow('removeListener 失敗')

    await vi.waitFor(() => {
      expect(ipc.setNativeMenu).toHaveBeenCalledTimes(2)
    })
    expect(ipc.setNativeMenu.mock.calls[1]?.[0]).not.toBe(initialSession)
    expect(ipc.setNativeMenu.mock.calls[1]?.[1]).toEqual([])

    selectionListener({ session: initialSession, id: 'action:file.close' })
    expect(onSelect).not.toHaveBeenCalled()
  })

  it('更新が進行中なら中間スナップショットを省き、失敗後も最新の構成を反映する', async () => {
    const errorLog = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    const ipc = createMockIpc()
    const finish = deferred<undefined>()
    ipc.setNativeMenu.mockReturnValueOnce(finish.promise)
    const menu = createElectronNativeMenu({
      setNativeMenu: ipc.setNativeMenu,
      onNativeMenuSelected: ipc.onNativeMenuSelected,
    })
    const stop = menu.subscribe(vi.fn())

    menu.setMenus(sampleMenus('初期'))
    await vi.waitFor(() => {
      expect(ipc.setNativeMenu).toHaveBeenCalledTimes(1)
    })
    menu.setMenus(sampleMenus('中間'))
    menu.setMenus(sampleMenus('最後', true))
    expect(ipc.setNativeMenu).toHaveBeenCalledTimes(1)

    const failure = new Error('更新失敗')
    finish.reject(failure)
    await vi.waitFor(() => {
      expect(ipc.setNativeMenu).toHaveBeenCalledTimes(2)
    })
    expect(errorLog).toHaveBeenCalledWith('OS メニューを更新できませんでした', failure)
    expect(ipc.setNativeMenu.mock.calls[1]?.[1]?.[0]?.label).toBe('最後')

    stop()
  })

  it('新しい反映を待つ間も表示中メニューの選択を受け取り、再購読後の旧セッション通知は無視する', async () => {
    const ipc = createMockIpc()
    const pendingUpdate = deferred<undefined>()
    ipc.setNativeMenu.mockResolvedValueOnce(undefined).mockReturnValueOnce(pendingUpdate.promise)
    const menu = createElectronNativeMenu({
      setNativeMenu: ipc.setNativeMenu,
      onNativeMenuSelected: ipc.onNativeMenuSelected,
    })
    const onSelection = vi.fn()
    const stop = menu.subscribe(onSelection)

    menu.setMenus(sampleMenus('表示'))
    await vi.waitFor(() => {
      expect(ipc.setNativeMenu).toHaveBeenCalledTimes(1)
    })
    const firstSession = ipc.setNativeMenu.mock.calls[0]?.[0]
    if (firstSession === undefined) throw new Error('セッションがありません')

    menu.setMenus(sampleMenus('View', true))
    await vi.waitFor(() => {
      expect(ipc.setNativeMenu).toHaveBeenCalledTimes(2)
    })

    // 2 回目の反映中でも、同じセッションの表示中メニューのクリックは受け取る
    ipc.emit(firstSession, 'action:file.close')
    expect(onSelection).toHaveBeenCalledExactlyOnceWith('action:file.close')

    pendingUpdate.resolve(undefined)
    stop()
    const afterDetach = vi.fn()
    const stopAfterDetach = menu.subscribe(afterDetach)
    menu.setMenus(sampleMenus('再表示'))
    ipc.emit(firstSession, 'action:file.close')
    expect(afterDetach).not.toHaveBeenCalled()
    stopAfterDetach()
  })

  it('状態が変わらなくても一時失敗後に 1 回だけ再試行し、後続の更新があれば再試行を中止する', async () => {
    vi.useFakeTimers()
    const errorLog = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    const ipc = createMockIpc()
    ipc.setNativeMenu.mockRejectedValueOnce(new Error('一時失敗 1')).mockRejectedValueOnce(new Error('連続失敗 2'))
    const menu = createElectronNativeMenu({
      setNativeMenu: ipc.setNativeMenu,
      onNativeMenuSelected: ipc.onNativeMenuSelected,
    })
    const stop = menu.subscribe(vi.fn())

    menu.setMenus(sampleMenus('同じ構成'))
    await vi.runAllTimersAsync()
    // 初回 1 回 + 再試行 1 回の計 2 回で止まる（無限再試行しない）
    expect(ipc.setNativeMenu).toHaveBeenCalledTimes(2)
    expect(ipc.setNativeMenu.mock.calls[1]).toEqual(ipc.setNativeMenu.mock.calls[0])
    expect(errorLog).toHaveBeenCalledTimes(2)

    // 後続の更新が再試行待機中に来たら、待機タイマーが破棄されて新しい構成だけ送られる
    ipc.setNativeMenu.mockReset()
    ipc.setNativeMenu.mockRejectedValueOnce(new Error('一時失敗 3')).mockResolvedValue(undefined)
    menu.setMenus(sampleMenus('更新前'))
    await Promise.resolve()
    await Promise.resolve()
    expect(ipc.setNativeMenu).toHaveBeenCalledTimes(1)

    menu.setMenus(sampleMenus('更新後'))
    await vi.runAllTimersAsync()
    expect(ipc.setNativeMenu).toHaveBeenCalledTimes(2)
    expect(ipc.setNativeMenu.mock.calls[1]?.[1]?.[0]?.label).toBe('更新後')

    stop()
  })

  it('AppApi と main コントローラを繋いで翻訳・状態・履歴・未保存確認の閉じる経路と本番/開発差を往復確認する', async () => {
    interface BuiltMenu {
      readonly template: MenuItemConstructorOptions[]
    }

    const selectionListeners = new Set<(selection: NativeMenuSelectionPayload) => void>()
    const mainFrame = { id: 'main' }
    const menuState: { active: BuiltMenu | null } = { active: null }
    let isClosed = false
    let isDirtyOnClose = false
    const confirmCloseCalls = vi.fn()
    const requestCloseHandler = { fn: () => undefined }

    const closedListeners: (() => void)[] = []
    const fakeWindow: NativeMenuWindow<BuiltMenu> = {
      webContents: {
        mainFrame,
        isDestroyed: () => isClosed,
        send: (_channel, payload) => {
          for (const listener of [...selectionListeners]) listener(payload)
        },
      },
      isDestroyed: () => isClosed,
      setMenu: (menu) => {
        menuState.active = menu
      },
      once: (_event, listener) => {
        closedListeners.push(listener)
        return fakeWindow
      },
    }
    const controller = createNativeMenuController<BuiltMenu>({
      buildFromTemplate: (template) => ({ template }),
      fromWebContents: (sender) => ((sender as unknown) === fakeWindow.webContents ? fakeWindow : null),
      platform: 'linux',
    })
    controller.registerWindow(fakeWindow)

    const beforeCloseListeners = new Set<() => void>()
    const recentFiles = vi
      .fn()
      .mockResolvedValue([{ id: 'r1', name: 'sample.tepst', openedAt: '2026-11-30T00:00:00Z' }])
    const openRecentFile = vi.fn().mockRejectedValue({ code: 'IO', message: 'not found' })

    Object.defineProperty(globalThis, 'window', {
      configurable: true,
      value: {
        tepstElectron: {
          platform: {
            openDocument: vi.fn().mockResolvedValue(null),
            openAssociatedFile: vi.fn().mockResolvedValue(null),
            onAssociatedFilePending: vi.fn(() => vi.fn()),
            saveDocument: vi.fn().mockResolvedValue(null),
            saveBinary: vi.fn(),
            recentFiles,
            openRecentFile,
            getSettings: vi.fn().mockResolvedValue(DEFAULT_APP_SETTINGS),
            setSettings: vi.fn().mockResolvedValue(undefined),
            setWindowTitle: vi.fn().mockResolvedValue(undefined),
            setNativeMenu: (session: string, menus: readonly NativeMenu[]) => {
              controller.setWindowMenu(fakeWindow.webContents as unknown as WebContents, mainFrame, session, menus)
              return Promise.resolve()
            },
            onNativeMenuSelected: (listener: (selection: NativeMenuSelectionPayload) => void) => {
              selectionListeners.add(listener)
              return () => {
                selectionListeners.delete(listener)
              }
            },
            requestClose: () => {
              requestCloseHandler.fn()
              return Promise.resolve()
            },
            setCloseGuard: (isEnabled: boolean) => {
              isDirtyOnClose = isEnabled
              return Promise.resolve()
            },
            confirmClose: () => {
              confirmCloseCalls()
              isClosed = true
              for (const listener of closedListeners) listener()
              return Promise.resolve()
            },
            onBeforeClose: (listener: () => void) => {
              beforeCloseListeners.add(listener)
              return () => {
                beforeCloseListeners.delete(listener)
              }
            },
          },
        },
      },
    })

    requestCloseHandler.fn = () => {
      if (isDirtyOnClose) {
        for (const listener of beforeCloseListeners) listener()
      } else {
        confirmCloseCalls()
      }
    }

    const createMockEngine = (): EngineApi => ({
      openDocument: vi.fn(),
      writeDocument: vi.fn(),
      open: vi.fn().mockResolvedValue({
        preview: vi.fn().mockResolvedValue({ generation: 1, pages: [], diagnostics: [], elapsedMs: 1 }),
        check: vi.fn().mockResolvedValue({ generation: 1, pageCount: 1, diagnostics: [], elapsedMs: 1 }),
        exportPdf: vi.fn(),
        close: vi.fn().mockResolvedValue(undefined),
      }),
      openMathRenderer: vi.fn(),
      engineVersion: vi.fn().mockResolvedValue({ version: '1.0.0-alpha.0' }),
      checkMath: vi.fn(),
    })

    const findMenuOption = (predicate: (option: MenuItemConstructorOptions) => boolean): MenuItemConstructorOptions => {
      if (menuState.active === null) throw new Error('OS メニューが未反映です')
      const queue = [...menuState.active.template]
      while (queue.length > 0) {
        const entry = queue.shift()
        if (entry === undefined) continue
        if (predicate(entry)) return entry
        if (Array.isArray(entry.submenu)) {
          queue.push(...entry.submenu)
        }
      }
      throw new Error('該当メニュー項目が見つかりません')
    }

    const triggerOption = (label: string): void => {
      const option = findMenuOption((entry) => entry.label === label)
      const item = { checked: option.checked === true } as MenuItem
      option.click?.(item, undefined, {})
    }

    // 1. 本番相当では開発用メニュー（デバッグ）が出ない
    const prodApp = createAppApi(createElectronPlatform(), createMockEngine())
    prodApp.updateNativeMenu(translateJa)
    await vi.waitFor(() => {
      expect(menuState.active).not.toBeNull()
    })
    expect(menuState.active?.template.some((group) => group.label === 'デバッグ')).toBe(false)
    await prodApp.dispose()
    await vi.waitFor(() => {
      expect(menuState.active).toBeNull()
    })

    // 2. 開発版相当では開発用メニューが出、状態・言語・履歴・チェック・未保存確認・dispose を確認する
    const runDev = vi.fn().mockResolvedValue(undefined)
    const devPlaceholder: PlaceholderAction = {
      id: 'dev.placeholder.probe',
      label: '疎通確認',
      menu: { slot: 'debug', submenu: 'デバッグ' },
      run: runDev,
    }
    const devApp = createAppApi(createElectronPlatform(), createMockEngine(), {
      placeholderActions: [devPlaceholder],
    })
    const getTranslate = () => (devApp.state.getSnapshot().settings.locale === 'en' ? translateEn : translateJa)
    const unsubscribeState = devApp.state.subscribe(() => {
      devApp.updateNativeMenu(getTranslate())
    })
    devApp.updateNativeMenu(getTranslate())

    await vi.waitFor(() => {
      expect(menuState.active?.template.some((group) => group.label === 'デバッグ')).toBe(true)
      expect(findMenuOption((entry) => entry.label === 'sample.tepst').enabled).toBe(true)
    })

    // チェック項目をクリックすると、1 回だけ実行されてチェック状態が追従する
    triggerOption('プレビュー')
    await vi.waitFor(() => {
      expect(devApp.state.getSnapshot().settings.viewMode).toBe('split')
      expect(findMenuOption((entry) => entry.label === 'プレビュー').checked).toBe(true)
    })

    // 開発用項目も一度だけ実行される
    triggerOption('疎通確認')
    expect(runDev).toHaveBeenCalledOnce()

    // 言語切り替えでメニュー翻訳が追従する（ダイアログ中はファイルを開くが無効になる）
    await devApp.run('view.openSettings')
    await vi.waitFor(() => {
      expect(findMenuOption((entry) => entry.label === 'menu.file.open').enabled).toBe(false)
    })
    await devApp.run('view.updatePreferences', { locale: 'en' })
    await devApp.run('view.closeDialog')
    await vi.waitFor(() => {
      expect(menuState.active?.template[0]?.label).toBe('File')
      expect(findMenuOption((entry) => entry.label === 'Preview').checked).toBe(true)
      expect(findMenuOption((entry) => entry.label === 'menu.file.open').enabled).toBe(true)
    })

    // 履歴の選択が一度だけ openRecentFile へ届く
    triggerOption('sample.tepst')
    await vi.waitFor(() => {
      expect(openRecentFile).toHaveBeenCalledExactlyOnceWith('r1')
      expect(devApp.state.getSnapshot().fileOperation.status).toBe('failed')
    })

    // 未保存時は閉じるが onBeforeClose → dialog: 'discard' に繋がり、破棄確認で初めて confirmClose が呼ばれる
    const currentSettings = devApp.state.getSnapshot().documentSettings
    await devApp.run('format.updateDocumentSettings', {
      ...currentSettings,
      text: { ...currentSettings.text, size: '12pt' },
    })
    expect(devApp.state.getSnapshot().document.isDirty).toBe(true)
    await vi.waitFor(() => {
      expect(findMenuOption((entry) => entry.label === 'Close').enabled).toBe(true)
    })
    expect(isDirtyOnClose).toBe(true)
    triggerOption('Close')
    await vi.waitFor(() => {
      expect(devApp.state.getSnapshot().dialog).toBe('discard')
    })
    expect(confirmCloseCalls).not.toHaveBeenCalled()

    const errorLog = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    try {
      await devApp.run('file.confirmDiscard')
      await vi.waitFor(() => {
        expect(confirmCloseCalls).toHaveBeenCalledOnce()
      })

      unsubscribeState()
      // ウィンドウが閉じた後の破棄でも、エラーを漏らさず後処理を完了する
      await expect(devApp.dispose()).resolves.toBeUndefined()
    } finally {
      errorLog.mockRestore()
    }
  })
})
