// 初版: Antigravity / Gemini 4 Neon / 2026-11-30 (#475)

import { toIpcResult } from './ipc-result'
import { IPC_CHANNELS } from '../shared/ipc'

import type { NativeMenuSelectionPayload } from '../shared/ipc'
import type { NativeMenu, NativeMenuEntry, TepstError } from '@tepst/platform'
import type { IpcMain, Menu, MenuItemConstructorOptions, WebContents } from 'electron'

const MAX_MENU_DEPTH = 16
const MAX_MENU_ENTRIES = 1000
const MAX_SESSION_LENGTH = 128

const BIDI_CONTROL_PATTERN = /[\u061C\u200E\u200F\u202A-\u202E\u2066-\u2069]/gu
// eslint-disable-next-line no-control-regex -- メニュー表示を崩す制御文字を明示的に空白へ置換する
const CONTROL_CHAR_PATTERN = /[\u0000-\u001F\u007F-\u009F\u2028\u2029]/gu

const MODIFIER_MAP: ReadonlyMap<string, string> = new Map([
  ['Mod', 'CommandOrControl'],
  ['Ctrl', 'Control'],
  ['Alt', 'Alt'],
  ['Shift', 'Shift'],
  ['Meta', 'Super'],
])

const SPECIAL_KEY_MAP: ReadonlyMap<string, string> = new Map([
  ['+', 'Plus'],
  ['-', '-'],
  [',', ','],
  ['Enter', 'Enter'],
  ['Return', 'Return'],
  ['Tab', 'Tab'],
  ['Space', 'Space'],
  ['Backspace', 'Backspace'],
  ['Delete', 'Delete'],
  ['Escape', 'Escape'],
  ['Esc', 'Esc'],
  ['Home', 'Home'],
  ['End', 'End'],
  ['PageUp', 'PageUp'],
  ['PageDown', 'PageDown'],
  ['ArrowUp', 'Up'],
  ['ArrowDown', 'Down'],
  ['ArrowLeft', 'Left'],
  ['ArrowRight', 'Right'],
])

const throwInternalError = (message: string): never => {
  const error: TepstError = { code: 'INTERNAL', message }
  // eslint-disable-next-line @typescript-eslint/only-throw-error -- 境界のエラーは { code, message } で渡す（02 §8 の 8）
  throw error
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

/** 双方向制御文字を除き、制御文字を空白にし、アクセスキー用の `&` をエスケープしてラベル文字列そのままを表示する */
export const escapeMenuLabel = (label: string): string =>
  label.replaceAll(BIDI_CONTROL_PATTERN, '').replaceAll(CONTROL_CHAR_PATTERN, ' ').replaceAll('&', '&&')

/** ProseMirror 形式のキー名を Electron の表示用 Accelerator 文字列へ変換する */
export const toElectronAccelerator = (shortcut: string): string | undefined => {
  if (shortcut.length === 0 || shortcut.length > 64) return undefined
  const modifiers: string[] = []
  const seenModifiers = new Set<string>()
  let remaining = shortcut

  while (remaining.includes('-')) {
    const separatorIndex = remaining.indexOf('-')
    if (separatorIndex <= 0) break
    const candidate = remaining.slice(0, separatorIndex)
    const mapped = MODIFIER_MAP.get(candidate)
    if (mapped === undefined) break
    if (seenModifiers.has(mapped)) return undefined
    const next = remaining.slice(separatorIndex + 1)
    if (next.length === 0) return undefined
    modifiers.push(mapped)
    seenModifiers.add(mapped)
    remaining = next
  }

  let key: string | undefined
  if (/^[a-z0-9]$/u.test(remaining)) {
    key = remaining.toUpperCase()
  } else if (/^F(?:[1-9]|1[0-9]|2[0-4])$/u.test(remaining)) {
    key = remaining
  } else {
    key = SPECIAL_KEY_MAP.get(remaining)
  }

  if (key === undefined) return undefined
  // F キー以外の単体文字・記号キーが誤って Accelerator にならないよう修飾キー無しを除外する
  if (modifiers.length === 0 && !/^F(?:[1-9]|1[0-9]|2[0-4])$/u.test(key)) return undefined
  return [...modifiers, key].join('+')
}

const validateOptionalBoolean = (value: unknown, field: string): boolean | undefined => {
  if (value === undefined) return undefined
  if (typeof value !== 'boolean') {
    return throwInternalError(`OS メニューの ${field} が正しくありません`)
  }
  return value
}

const validateEntry = (value: unknown, depth: number, counter: { count: number }): NativeMenuEntry => {
  if (depth > MAX_MENU_DEPTH) {
    return throwInternalError('OS メニューの階層が深すぎます')
  }
  counter.count += 1
  if (counter.count > MAX_MENU_ENTRIES) {
    return throwInternalError('OS メニューの項目数が上限を超えています')
  }
  if (!isRecord(value) || typeof value.type !== 'string') {
    return throwInternalError('OS メニュー項目の形式が正しくありません')
  }

  switch (value.type) {
    case 'separator':
      return { type: 'separator' }
    case 'item': {
      if (typeof value.id !== 'string' || value.id.length === 0 || typeof value.label !== 'string') {
        return throwInternalError('OS メニュー項目の id または label が正しくありません')
      }
      const isDisabled = validateOptionalBoolean(value.disabled, 'disabled')
      const isChecked = validateOptionalBoolean(value.checked, 'checked')
      if (value.shortcut !== undefined && typeof value.shortcut !== 'string') {
        return throwInternalError('OS メニュー項目の shortcut が正しくありません')
      }
      return {
        type: 'item',
        id: value.id,
        label: value.label,
        ...(isDisabled === undefined ? {} : { disabled: isDisabled }),
        ...(isChecked === undefined ? {} : { checked: isChecked }),
        ...(value.shortcut === undefined ? {} : { shortcut: value.shortcut }),
      }
    }
    case 'submenu': {
      if (typeof value.label !== 'string' || !Array.isArray(value.items)) {
        return throwInternalError('OS サブメニューの形式が正しくありません')
      }
      const isDisabled = validateOptionalBoolean(value.disabled, 'disabled')
      const items = value.items.map((child) => validateEntry(child, depth + 1, counter))
      return {
        type: 'submenu',
        label: value.label,
        ...(isDisabled === undefined ? {} : { disabled: isDisabled }),
        items,
      }
    }
    default:
      return throwInternalError('未知の OS メニュー項目種別です')
  }
}

/** renderer から受け取った OS メニュー更新ペイロードを検証して正規化する */
export const parseNativeMenuPayload = (
  session: unknown,
  menus: unknown,
): { readonly session: string; readonly menus: readonly NativeMenu[] } => {
  if (typeof session !== 'string' || session.length === 0 || session.length > MAX_SESSION_LENGTH) {
    return throwInternalError('OS メニューのセッション識別子が正しくありません')
  }
  if (!Array.isArray(menus)) {
    return throwInternalError('OS メニューの一覧は配列でなければなりません')
  }
  const counter = { count: 0 }
  const validatedMenus: NativeMenu[] = menus.map((group) => {
    counter.count += 1
    if (counter.count > MAX_MENU_ENTRIES) {
      return throwInternalError('OS メニューの項目数が上限を超えています')
    }
    if (!isRecord(group) || typeof group.label !== 'string' || !Array.isArray(group.items)) {
      return throwInternalError('トップレベル OS メニューの形式が正しくありません')
    }
    return {
      label: group.label,
      items: group.items.map((entry) => validateEntry(entry, 1, counter)),
    }
  })
  return { session, menus: validatedMenus }
}

const toMenuItemOptions = (entry: NativeMenuEntry, onSelect: (id: string) => void): MenuItemConstructorOptions => {
  switch (entry.type) {
    case 'separator':
      return { type: 'separator' }
    case 'submenu':
      return {
        type: 'submenu',
        label: escapeMenuLabel(entry.label),
        enabled: entry.disabled !== true,
        submenu: entry.items.map((child) => toMenuItemOptions(child, onSelect)),
      }
    case 'item': {
      const isEnabled = entry.disabled !== true
      const accelerator = entry.shortcut === undefined ? undefined : toElectronAccelerator(entry.shortcut)
      const isCheckItem = entry.checked !== undefined
      const isInitiallyChecked = entry.checked === true
      return {
        type: isCheckItem ? 'checkbox' : 'normal',
        label: escapeMenuLabel(entry.label),
        enabled: isEnabled,
        ...(isCheckItem ? { checked: isInitiallyChecked } : {}),
        ...(accelerator === undefined ? {} : { accelerator, registerAccelerator: false }),
        ...(isEnabled
          ? {
              click: (menuItem) => {
                if (isCheckItem) {
                  // Electron がクリックで自動反転したチェックを戻し、AppState からの更新だけを正とする
                  menuItem.checked = isInitiallyChecked
                }
                onSelect(entry.id)
              },
            }
          : {}),
      }
    }
  }
}

/** 共通のメニュースナップショットを Electron のメニューテンプレートへ変換する */
export const buildElectronMenuTemplate = (
  menus: readonly NativeMenu[],
  onSelect: (id: string) => void,
): MenuItemConstructorOptions[] =>
  menus.map((menu) => ({
    type: 'submenu',
    label: escapeMenuLabel(menu.label),
    submenu: menu.items.map((entry) => toMenuItemOptions(entry, onSelect)),
  }))

interface NativeMenuWebContents {
  isDestroyed(): boolean
  readonly mainFrame: unknown
  send(channel: string, payload: NativeMenuSelectionPayload): void
}

export interface NativeMenuWindow<MenuType = Menu> {
  readonly webContents: NativeMenuWebContents
  isDestroyed(): boolean
  setMenu(menu: MenuType | null): void
  once(event: 'closed', listener: () => void): unknown
}

export interface NativeMenuControllerDeps<
  MenuType = Menu,
  WindowType extends NativeMenuWindow<MenuType> = NativeMenuWindow<MenuType>,
> {
  readonly buildFromTemplate: (template: MenuItemConstructorOptions[]) => MenuType
  readonly fromWebContents: (sender: WebContents) => WindowType | null
  readonly platform: NodeJS.Platform
}

interface WindowMenuState {
  activeSession: string | undefined
}

export interface NativeMenuController<
  MenuType = Menu,
  WindowType extends NativeMenuWindow<MenuType> = NativeMenuWindow<MenuType>,
> {
  registerWindow(window: WindowType): void
  setWindowMenu(sender: WebContents, senderFrame: unknown, session: unknown, menus: unknown): void
}

/** ウィンドウごとに OS メニューのセッションと選択通知を管理する */
export const createNativeMenuController = <
  MenuType = Menu,
  WindowType extends NativeMenuWindow<MenuType> = NativeMenuWindow<MenuType>,
>(
  deps: NativeMenuControllerDeps<MenuType, WindowType>,
): NativeMenuController<MenuType, WindowType> => {
  const windowStates = new Map<WindowType, WindowMenuState>()

  return {
    registerWindow: (window) => {
      if (windowStates.has(window)) return
      windowStates.set(window, { activeSession: undefined })
      window.once('closed', () => {
        windowStates.delete(window)
      })
    },
    setWindowMenu: (sender, senderFrame, session, menus) => {
      const window = deps.fromWebContents(sender)
      const state = window === null ? undefined : windowStates.get(window)
      if (
        window === null ||
        state === undefined ||
        window.isDestroyed() ||
        window.webContents.isDestroyed() ||
        senderFrame === null ||
        senderFrame !== window.webContents.mainFrame
      ) {
        return throwInternalError('OS メニューを更新できる対象ウィンドウが見つかりません')
      }

      const parsed = parseNativeMenuPayload(session, menus)
      if (parsed.menus.length === 0) {
        state.activeSession = undefined
        if (deps.platform !== 'darwin') {
          // Electron 45.1.0 (Windows) ではメニュー展開中に setMenu(null) を呼ぶと後の終了時に落ちる既知挙動がある（Linux 未確認）。
          // 現状はウィンドウ終了時にメニューを外さないため到達しないが、将来呼び出す場合は挙動を確認する。
          window.setMenu(null)
        }
        return
      }

      const template = buildElectronMenuTemplate(parsed.menus, (id) => {
        const currentState = windowStates.get(window)
        if (
          currentState === undefined ||
          window.isDestroyed() ||
          window.webContents.isDestroyed() ||
          currentState.activeSession !== parsed.session
        ) {
          return
        }
        window.webContents.send(IPC_CHANNELS.platformNativeMenuSelected, {
          session: parsed.session,
          id,
        })
      })

      try {
        const builtMenu = deps.buildFromTemplate(template)
        if (deps.platform !== 'darwin') {
          window.setMenu(builtMenu)
        }
        state.activeSession = parsed.session
      } catch (error) {
        state.activeSession = undefined
        if (deps.platform !== 'darwin') {
          try {
            // 上記と同様、メニュー展開中の setMenu(null) には既知の制約があるが、失敗時の整合性を優先する
            window.setMenu(null)
          } catch {
            // 失敗後の復旧で元の失敗理由を上書きしない
          }
        }
        throw error
      }
    },
  }
}

/** OS メニュー更新の IPC ハンドラを登録する */
export const registerNativeMenuIpc = (
  ipc: Pick<IpcMain, 'handle'>,
  nativeMenu: Pick<NativeMenuController, 'setWindowMenu'>,
): void => {
  ipc.handle(IPC_CHANNELS.platformSetNativeMenu, (event, session: unknown, menus: unknown) =>
    toIpcResult(() => {
      nativeMenu.setWindowMenu(event.sender, event.senderFrame, session, menus)
      return Promise.resolve()
    }),
  )
}
