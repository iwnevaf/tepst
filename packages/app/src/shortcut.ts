// 初版: Claude Code / Opus 5.5 / 2026-11-16 (#114)
//
// Action のショートカット（ProseMirror のキー名の書式。04 §1.1・§5.7）を、
// OS に合わせた表示文字列への整形と、KeyboardEvent からの正規化・照合で扱う。

import type { ResolvedShortcut } from '@tepst/app-core'

/** 表示の書式。macOS は記号（⌘ など）を続けて書き、ほかは Ctrl+Shift+Z の形にする */
export type ShortcutStyle = 'mac' | 'pc'

// 修飾キーの名前は ProseMirror のキー名の書式（04 §1.1）
// （`Mod` は Windows・Linux では Ctrl、macOS では ⌘。`Ctrl`・`Meta` は OS によらずそのキー）
const MAC_MODIFIERS: ReadonlyMap<string, string> = new Map([
  ['Ctrl', '⌃'],
  ['Alt', '⌥'],
  ['Shift', '⇧'],
  ['Mod', '⌘'],
  ['Meta', '⌘'],
])

const PC_MODIFIERS: ReadonlyMap<string, string> = new Map([
  ['Mod', 'Ctrl'],
  ['Ctrl', 'Ctrl'],
  ['Alt', 'Alt'],
  ['Shift', 'Shift'],
  ['Meta', 'Meta'],
])

/** macOS のメニューの表示の並び（⌃⌥⇧⌘ の順） */
const MAC_ORDER = ['Ctrl', 'Alt', 'Shift', 'Mod', 'Meta']

const MODIFIER_KEYS: ReadonlySet<string> = new Set(['Control', 'Meta', 'Alt', 'Shift', 'AltGraph'])

/** 文字のキーは大文字で表示する。名前のあるキー（`Enter` など）はそのまま */
const formatKey = (key: string): string => (key.length === 1 ? key.toUpperCase() : key)

const KNOWN_MODIFIERS: ReadonlySet<string> = new Set(['Mod', 'Ctrl', 'Alt', 'Shift', 'Meta'])

/** `Mod--` のように末尾のキーが `-` でも修飾キーと最後のキーを正しく切り分ける */
const parseShortcut = (shortcut: string): { readonly modifiers: readonly string[]; readonly key: string } => {
  const modifiers: string[] = []
  let remaining = shortcut
  while (remaining.includes('-')) {
    const separatorIndex = remaining.indexOf('-')
    const candidate = remaining.slice(0, separatorIndex)
    if (!KNOWN_MODIFIERS.has(candidate) || separatorIndex === remaining.length - 1) break
    modifiers.push(candidate)
    remaining = remaining.slice(separatorIndex + 1)
  }
  return { modifiers, key: remaining }
}

/**
 * `Mod-Shift-z` を、mac なら `⇧⌘Z`、pc なら `Ctrl+Shift+Z` にする。
 * mac の修飾キーの並びは、macOS のメニューの表示（⌃⌥⇧⌘ の順）に合わせる
 */
export const formatShortcut = (shortcut: string, style: ShortcutStyle): string => {
  const { modifiers: parts, key } = parseShortcut(shortcut)
  if (style === 'pc') {
    return [...parts.map((modifier) => PC_MODIFIERS.get(modifier) ?? modifier), formatKey(key)].join('+')
  }
  const modifiers = [...parts].sort((a, b) => MAC_ORDER.indexOf(a) - MAC_ORDER.indexOf(b))
  return [...modifiers.map((modifier) => MAC_MODIFIERS.get(modifier) ?? modifier), formatKey(key)].join('')
}

/** 動いている OS の表示の書式。iPad の Safari も Mac と名乗るので mac にする */
export const detectShortcutStyle = (): ShortcutStyle =>
  typeof navigator !== 'undefined' && /Mac|iPhone|iPad/u.test(navigator.userAgent) ? 'mac' : 'pc'

/** IME の変換中や確定・Android の未確定入力かどうか */
export const isImeKeyboardEvent = (event: KeyboardEvent): boolean =>
  event.isComposing ||
  event.key === 'Process' ||
  event.key === 'Unidentified' ||
  // eslint-disable-next-line @typescript-eslint/no-deprecated -- Safari の IME 確定判定
  event.keyCode === 229

/** Shift+数字の記号や macOS の Option 修飾文字のフォールバック対象外として扱う通常のショートカットキーか */
const isPlainShortcutKey = (key: string): boolean =>
  /^[a-zA-Z0-9,+\-=]$/u.test(key) || key === 'Enter' || /^F(?:[1-9]|1[0-2])$/u.test(key)

/** Shift+数字の記号や macOS の Option 修飾文字を、元のキー名（04 §1.1 の書式）に戻す */
const normalizeEventKey = (event: KeyboardEvent): string => {
  if (isPlainShortcutKey(event.key)) return event.key.length === 1 ? event.key.toLowerCase() : event.key
  // NumLock オフのテンキー 0/Ins（Ctrl+Insert のコピー等）を数字 0 と誤認しない
  if (event.key === 'Insert') return 'Insert'

  const keyCodeMatch = /^Key([A-Z])$/u.exec(event.code)
  if (keyCodeMatch?.[1] !== undefined) return keyCodeMatch[1].toLowerCase()
  const digitCodeMatch = /^Digit([0-9])$/u.exec(event.code)
  if (digitCodeMatch?.[1] !== undefined) return digitCodeMatch[1]
  if (event.code === 'Comma') return ','
  if (event.code === 'Equal') return '='
  if (event.code === 'Minus') return '-'
  if (event.code === 'NumpadAdd') return '+'
  if (event.code === 'NumpadSubtract') return '-'
  if (event.code === 'Numpad0') return '0'
  if (event.code === 'Enter') return 'Enter'
  if (/^F(?:[1-9]|1[0-2])$/u.test(event.code)) return event.code

  // eslint-disable-next-line @typescript-eslint/no-deprecated -- code を持たない合成イベントや Shift/Option 記号のフォールバック
  const legacyCode = event.keyCode
  if (legacyCode >= 48 && legacyCode <= 57) return String(legacyCode - 48)
  if (legacyCode >= 65 && legacyCode <= 90) return String.fromCharCode(legacyCode + 32)
  if (legacyCode === 96) return '0'
  if (legacyCode === 107) return '+'
  if (legacyCode === 109) return '-'
  if (legacyCode === 187) return '='
  if (legacyCode === 188) return ','
  if (legacyCode === 189) return '-'
  if (legacyCode >= 112 && legacyCode <= 123) return `F${String(legacyCode - 111)}`

  return event.key.length === 1 ? event.key.toLowerCase() : event.key
}

/**
 * KeyboardEvent を 04 §1.1 のショートカット文字列（例: `Mod-Alt-1`）に正規化する。
 * IME 変換中・PC の AltGraph 記号入力・修飾キー単体の押下では `undefined` を返す
 */
export const eventToShortcut = (event: KeyboardEvent, style: ShortcutStyle): string | undefined => {
  if (isImeKeyboardEvent(event)) return undefined
  const isAltGraphInput =
    style === 'pc' &&
    event.ctrlKey &&
    event.altKey &&
    typeof event.getModifierState === 'function' &&
    event.getModifierState('AltGraph') &&
    !isPlainShortcutKey(event.key)
  if (isAltGraphInput) return undefined
  if (MODIFIER_KEYS.has(event.key)) return undefined

  const modifiers: string[] = []
  if (style === 'mac') {
    if (event.ctrlKey) modifiers.push('Ctrl')
    if (event.metaKey) modifiers.push('Mod')
  } else {
    if (event.ctrlKey) modifiers.push('Mod')
    if (event.metaKey) modifiers.push('Meta')
  }
  if (event.altKey) modifiers.push('Alt')
  if (event.shiftKey) modifiers.push('Shift')

  const key = normalizeEventKey(event)
  if (key === '') return undefined
  return [...modifiers, key].join('-')
}

/** 押されたキー表記が、主ショートカットまたはその環境で有効なエイリアスに一致するか */
export const matchesShortcut = (
  binding: Pick<ResolvedShortcut, 'shortcut' | 'aliases'>,
  pressed: string,
  style: ShortcutStyle,
): boolean =>
  binding.shortcut === pressed ||
  binding.aliases.some((alias) => (alias.style === undefined || alias.style === style) && alias.shortcut === pressed)
