// 初版: Antigravity / Gemini 4 Neon / 2026-11-30 (#475)

import { formatShortcut } from '@tepst/app/shortcut'
import { resolveShortcutBindings } from '@tepst/app-core'
import { describe, expect, it, vi } from 'vitest'

import {
  buildElectronMenuTemplate,
  createNativeMenuController,
  escapeMenuLabel,
  parseNativeMenuPayload,
  toElectronAccelerator,
} from './native-menu'
import { IPC_CHANNELS } from '../shared/ipc'

import type { NativeMenuWindow } from './native-menu'
import type { NativeMenuSelectionPayload } from '../shared/ipc'
import type { NativeMenu } from '@tepst/platform'
import type { MenuItem, MenuItemConstructorOptions, WebContents } from 'electron'

interface FakeMenu {
  readonly template: MenuItemConstructorOptions[]
}

const createFakeWindow = (platform: NodeJS.Platform = 'linux') => {
  const closedListeners: (() => void)[] = []
  const mainFrame = { id: 'main-frame' }
  const sentPayloads: { channel: string; payload: NativeMenuSelectionPayload }[] = []
  let isWindowDestroyed = false
  let isContentsDestroyed = false
  let currentMenu: FakeMenu | null = null
  let pendingSetMenuError: Error | undefined
  const setMenuCalls: (FakeMenu | null)[] = []

  const window: NativeMenuWindow<FakeMenu> = {
    webContents: {
      mainFrame,
      isDestroyed: () => isContentsDestroyed,
      send: (channel, payload) => {
        sentPayloads.push({ channel, payload })
      },
    },
    isDestroyed: () => isWindowDestroyed,
    setMenu: (menu) => {
      setMenuCalls.push(menu)
      if (pendingSetMenuError !== undefined && menu !== null) {
        const error = pendingSetMenuError
        pendingSetMenuError = undefined
        throw error
      }
      currentMenu = menu
    },
    once: (_event, listener) => {
      closedListeners.push(listener)
      return window
    },
  }

  const fromWebContents = vi.fn((sender: WebContents) => ((sender as unknown) === window.webContents ? window : null))
  const buildFromTemplate = vi.fn((template: MenuItemConstructorOptions[]): FakeMenu => ({ template }))
  const controller = createNativeMenuController({ buildFromTemplate, fromWebContents, platform })

  return {
    controller,
    window,
    mainFrame,
    sentPayloads,
    setMenuCalls,
    getCurrentMenu: () => currentMenu,
    closeWindow: () => {
      isWindowDestroyed = true
      isContentsDestroyed = true
      for (const listener of closedListeners) listener()
    },
    destroyContents: () => {
      isContentsDestroyed = true
    },
    setSetMenuErrorOnce: (error: Error) => {
      pendingSetMenuError = error
    },
    setBuildFromTemplateErrorOnce: (error: Error) => {
      buildFromTemplate.mockImplementationOnce(() => {
        throw error
      })
    },
  }
}

const clickAt = (menu: FakeMenu | null, ...indices: number[]): { item: MenuItem } => {
  if (menu === null) throw new Error('メニューが設定されていません')
  let options: MenuItemConstructorOptions | undefined = menu.template[indices[0] ?? -1]
  for (const index of indices.slice(1)) {
    if (options === undefined || !Array.isArray(options.submenu)) {
      throw new Error('指定位置にサブメニューがありません')
    }
    options = options.submenu[index]
  }
  if (options === undefined || options.click === undefined) {
    throw new Error('指定位置にクリック可能な項目がありません')
  }
  const fakeItem = { checked: options.checked === true } as MenuItem
  options.click(fakeItem, undefined, {})
  return { item: fakeItem }
}

const sampleMenus = (): NativeMenu[] => [
  {
    label: 'ファイル(&F)',
    items: [
      { type: 'item', id: 'action:file.save', label: '上書き保存', shortcut: 'Mod-s' },
      { type: 'separator' },
      {
        type: 'submenu',
        label: '最近使ったファイル',
        items: [
          { type: 'item', id: 'recent:r1', label: 'A & B\tDraft.tepst' },
          { type: 'item', id: 'recent:r2', label: '古い文書.tepst' },
        ],
      },
      { type: 'item', id: 'action:file.disabled', label: '無効項目', disabled: true, shortcut: 'Mod-Shift-x' },
    ],
  },
  {
    label: '表示',
    items: [
      {
        type: 'item',
        id: 'action:view.togglePreview',
        label: 'プレビュー',
        checked: false,
        shortcut: 'Mod-Alt-p',
      },
      { type: 'item', id: 'action:file.close', label: '閉じる', shortcut: 'Mod-w' },
    ],
  },
]

describe('Electron の OS メニュー変換と制御', () => {
  it('ラベルのアクセスキー記号と制御文字・双方向制御文字を安全に整形する', () => {
    expect(escapeMenuLabel('A & B & C')).toBe('A && B && C')
    expect(escapeMenuLabel('行1\t列2\r\n改行\0終端')).toBe('行1 列2  改行 終端')
    expect(escapeMenuLabel('垂直\vESC\x1bDEL\x7f行区切\u2028前後\u202Etxt\u200E')).toBe('垂直 ESC DEL 行区切 前後txt')
  })

  it('Electron 向けの全ショートカット定義と主要記号を Accelerator 文字列に変換する', () => {
    for (const binding of resolveShortcutBindings('electron')) {
      if (binding.shortcut !== undefined) {
        const expected = formatShortcut(binding.shortcut, 'pc')
          .replace(/\bCtrl\b/u, 'CommandOrControl')
          .replace(/\+\+$/u, '+Plus')
        expect(toElectronAccelerator(binding.shortcut)).toBe(expected)
      }
    }
    expect(toElectronAccelerator('Mod-Shift-z')).toBe('CommandOrControl+Shift+Z')
    expect(toElectronAccelerator('Mod-,')).toBe('CommandOrControl+,')
    expect(toElectronAccelerator('Shift-Enter')).toBe('Shift+Enter')
    expect(toElectronAccelerator('Mod-Alt-Shift-m')).toBe('CommandOrControl+Alt+Shift+M')
    expect(toElectronAccelerator('Mod--')).toBe('CommandOrControl+-')
    expect(toElectronAccelerator('Mod-+')).toBe('CommandOrControl+Plus')
    expect(toElectronAccelerator('F1')).toBe('F1')
    expect(toElectronAccelerator('a')).toBeUndefined()
    expect(toElectronAccelerator('Mod-UnknownKey')).toBeUndefined()
    expect(toElectronAccelerator('Mod-Mod-a')).toBeUndefined()
    expect(toElectronAccelerator('')).toBeUndefined()
  })

  it('テンプレートで階層・順序・区切り・無効状態・表示専用ショートカット・チェック戻しを構成し、OS role を使わない', () => {
    const onSelect = vi.fn()
    const template = buildElectronMenuTemplate(sampleMenus(), onSelect)

    expect(template).toHaveLength(2)
    expect(template[0]).toMatchObject({ type: 'submenu', label: 'ファイル(&&F)' })
    const fileSubmenu = template[0]?.submenu as MenuItemConstructorOptions[]
    expect(fileSubmenu[0]).toMatchObject({
      type: 'normal',
      label: '上書き保存',
      enabled: true,
      accelerator: 'CommandOrControl+S',
      registerAccelerator: false,
    })
    expect(fileSubmenu[0]?.role).toBeUndefined()
    expect(fileSubmenu[1]).toEqual({ type: 'separator' })
    expect(fileSubmenu[2]).toMatchObject({ type: 'submenu', label: '最近使ったファイル', enabled: true })
    const recentSubmenu = fileSubmenu[2]?.submenu as MenuItemConstructorOptions[]
    expect(recentSubmenu[0]).toMatchObject({ label: 'A && B Draft.tepst', enabled: true })
    expect(fileSubmenu[3]).toMatchObject({
      label: '無効項目',
      enabled: false,
      accelerator: 'CommandOrControl+Shift+X',
      registerAccelerator: false,
    })
    expect(fileSubmenu[3]?.click).toBeUndefined()

    const viewSubmenu = template[1]?.submenu as MenuItemConstructorOptions[]
    const checkOption = viewSubmenu[0]
    expect(checkOption).toMatchObject({
      type: 'checkbox',
      checked: false,
      enabled: true,
      accelerator: 'CommandOrControl+Alt+P',
      registerAccelerator: false,
    })
    const fakeItem = { checked: true } as MenuItem
    checkOption?.click?.(fakeItem, undefined, {})
    expect(fakeItem.checked).toBe(false)
    expect(onSelect).toHaveBeenCalledExactlyOnceWith('action:view.togglePreview')
  })

  it('ウィンドウへメニューを反映し、古いセッションや閉じられたウィンドウからの通知を無視する', () => {
    const fixture = createFakeWindow('linux')
    const { controller, window, mainFrame, sentPayloads } = fixture
    const sender = window.webContents as unknown as WebContents
    controller.registerWindow(window)

    controller.setWindowMenu(sender, mainFrame, 'session-1', sampleMenus())
    const firstMenu = fixture.getCurrentMenu()
    expect(firstMenu).not.toBeNull()

    clickAt(firstMenu, 0, 2, 0)
    expect(sentPayloads).toEqual([
      { channel: IPC_CHANNELS.platformNativeMenuSelected, payload: { session: 'session-1', id: 'recent:r1' } },
    ])

    // 履歴順やラベルを更新した後は、古いメニューの遅延クリックを無視する
    controller.setWindowMenu(sender, mainFrame, 'session-2', [
      {
        label: 'ファイル',
        items: [{ type: 'item', id: 'recent:r2', label: '古い文書.tepst' }],
      },
    ])
    const secondMenu = fixture.getCurrentMenu()
    clickAt(firstMenu, 0, 0)
    expect(sentPayloads).toHaveLength(1)

    clickAt(secondMenu, 0, 0)
    expect(sentPayloads).toHaveLength(2)
    expect(sentPayloads[1]).toEqual({
      channel: IPC_CHANNELS.platformNativeMenuSelected,
      payload: { session: 'session-2', id: 'recent:r2' },
    })

    // 空配列でメニューを外すと以前のメニュー参照のクリックも届かない
    controller.setWindowMenu(sender, mainFrame, 'session-3', [])
    expect(fixture.getCurrentMenu()).toBeNull()
    clickAt(secondMenu, 0, 0)
    expect(sentPayloads).toHaveLength(2)

    // 再設定後にウィンドウを閉じたらクリック通知を出さず、以後の更新も拒否する
    controller.setWindowMenu(sender, mainFrame, 'session-4', sampleMenus())
    const fourthMenu = fixture.getCurrentMenu()
    fixture.closeWindow()
    clickAt(fourthMenu, 1, 1)
    expect(sentPayloads).toHaveLength(2)
    expect(() => {
      controller.setWindowMenu(sender, mainFrame, 'session-5', sampleMenus())
    }).toThrow(expect.objectContaining({ code: 'INTERNAL' }) as Error)
  })

  it('反映やテンプレート構築に失敗したらメニューを解除し、現在の有効セッションも破棄する', () => {
    const fixture = createFakeWindow('linux')
    const { controller, window, mainFrame, sentPayloads } = fixture
    const sender = window.webContents as unknown as WebContents
    controller.registerWindow(window)

    controller.setWindowMenu(sender, mainFrame, 'session-1', sampleMenus())
    const firstMenu = fixture.getCurrentMenu()

    fixture.setSetMenuErrorOnce(new Error('setMenu 失敗'))
    expect(() => {
      controller.setWindowMenu(sender, mainFrame, 'session-2', sampleMenus())
    }).toThrow('setMenu 失敗')
    expect(fixture.getCurrentMenu()).toBeNull()

    clickAt(firstMenu, 0, 0)
    expect(sentPayloads).toHaveLength(0)

    controller.setWindowMenu(sender, mainFrame, 'session-3', sampleMenus())
    const thirdMenu = fixture.getCurrentMenu()
    fixture.setBuildFromTemplateErrorOnce(new Error('buildFromTemplate 失敗'))
    expect(() => {
      controller.setWindowMenu(sender, mainFrame, 'session-4', sampleMenus())
    }).toThrow('buildFromTemplate 失敗')
    expect(fixture.getCurrentMenu()).toBeNull()

    clickAt(thirdMenu, 0, 0)
    expect(sentPayloads).toHaveLength(0)
  })

  it('macOS ではウィンドウごとの setMenu を呼ばない', () => {
    const fixture = createFakeWindow('darwin')
    const { controller, window, mainFrame, setMenuCalls } = fixture
    controller.registerWindow(window)

    controller.setWindowMenu(window.webContents as unknown as WebContents, mainFrame, 'session-1', sampleMenus())
    controller.setWindowMenu(window.webContents as unknown as WebContents, mainFrame, 'session-2', [])
    expect(setMenuCalls).toEqual([])
  })

  it('未登録ウィンドウ・サブフレーム・不正なメニューペイロードを INTERNAL で拒否する', () => {
    const fixture = createFakeWindow('linux')
    const { controller, window, mainFrame } = fixture
    const sender = window.webContents as unknown as WebContents

    // 未登録ウィンドウ
    expect(() => {
      controller.setWindowMenu(sender, mainFrame, 'session-1', sampleMenus())
    }).toThrow(expect.objectContaining({ code: 'INTERNAL' }) as Error)

    controller.registerWindow(window)

    // サブフレーム・null フレーム
    expect(() => {
      controller.setWindowMenu(sender, { id: 'subframe' }, 'session-1', sampleMenus())
    }).toThrow(expect.objectContaining({ code: 'INTERNAL' }) as Error)
    expect(() => {
      controller.setWindowMenu(sender, null, 'session-1', sampleMenus())
    }).toThrow(expect.objectContaining({ code: 'INTERNAL' }) as Error)

    // 不正ペイロード各種
    expect(() => parseNativeMenuPayload('', [])).toThrow(expect.objectContaining({ code: 'INTERNAL' }) as Error)
    expect(() => parseNativeMenuPayload('s', 'not-array')).toThrow(
      expect.objectContaining({ code: 'INTERNAL' }) as Error,
    )
    expect(() => parseNativeMenuPayload('s', [{ label: 'a', items: [{ type: 'unknown' }] }])).toThrow(
      expect.objectContaining({ code: 'INTERNAL' }) as Error,
    )
    expect(() =>
      parseNativeMenuPayload('s', [{ label: 'a', items: [{ type: 'item', id: '', label: '空 ID' }] }]),
    ).toThrow(expect.objectContaining({ code: 'INTERNAL' }) as Error)

    // 深さ超過
    let deep: NativeMenu['items'][number] = { type: 'item', id: 'leaf', label: '葉' }
    for (let depth = 0; depth < 20; depth += 1) {
      deep = { type: 'submenu', label: '入れ子', items: [deep] }
    }
    expect(() => parseNativeMenuPayload('s', [{ label: 'a', items: [deep] }])).toThrow(
      expect.objectContaining({ code: 'INTERNAL' }) as Error,
    )

    // 件数超過
    const tooMany = Array.from({ length: 1001 }, (_, index) => ({
      type: 'item' as const,
      id: `item:${String(index)}`,
      label: String(index),
    }))
    expect(() => parseNativeMenuPayload('s', [{ label: 'a', items: tooMany }])).toThrow(
      expect.objectContaining({ code: 'INTERNAL' }) as Error,
    )
  })
})
