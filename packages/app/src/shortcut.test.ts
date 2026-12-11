// 初版: Claude Code / Opus 5.5 / 2026-11-16 (#114)
import { describe, expect, it } from 'vitest'

import { eventToShortcut, formatShortcut, isImeKeyboardEvent, matchesShortcut } from './shortcut'

describe('formatShortcut', () => {
  it.each([
    ['Mod-b', 'Ctrl+B', '⌘B'],
    ['Mod-Shift-z', 'Ctrl+Shift+Z', '⇧⌘Z'],
    ['Mod-Shift-8', 'Ctrl+Shift+8', '⇧⌘8'],
    ['Mod-Alt-Shift-x', 'Ctrl+Alt+Shift+X', '⌥⇧⌘X'],
    ['Mod-Alt-Shift-m', 'Ctrl+Alt+Shift+M', '⌥⇧⌘M'],
    ['Mod-,', 'Ctrl+,', '⌘,'],
    ['Mod-+', 'Ctrl++', '⌘+'],
    ['Mod--', 'Ctrl+-', '⌘-'],
    ['Mod-0', 'Ctrl+0', '⌘0'],
    ['Mod-Shift--', 'Ctrl+Shift+-', '⇧⌘-'],
    ['Mod-Shift-F2', 'Ctrl+Shift+F2', '⇧⌘F2'],
    ['Shift-Enter', 'Shift+Enter', '⇧Enter'],
    ['Ctrl-Shift-k', 'Ctrl+Shift+K', '⌃⇧K'],
    ['Shift-Meta-k', 'Shift+Meta+K', '⇧⌘K'],
  ])('%s を pc では %s、mac では %s にする', (shortcut, pc, mac) => {
    expect(formatShortcut(shortcut, 'pc')).toBe(pc)
    expect(formatShortcut(shortcut, 'mac')).toBe(mac)
  })
})

describe('eventToShortcut', () => {
  it('PC と macOS で Mod を ctrlKey / metaKey に対応づけ、修飾キーの並びをそろえる', () => {
    const ctrlShiftZ = new KeyboardEvent('keydown', { key: 'Z', ctrlKey: true, shiftKey: true })
    expect(eventToShortcut(ctrlShiftZ, 'pc')).toBe('Mod-Shift-z')
    expect(eventToShortcut(ctrlShiftZ, 'mac')).toBe('Ctrl-Shift-z')

    const cmdAltM = new KeyboardEvent('keydown', { key: 'µ', code: 'KeyM', metaKey: true, altKey: true })
    expect(eventToShortcut(cmdAltM, 'mac')).toBe('Mod-Alt-m')
    expect(eventToShortcut(cmdAltM, 'pc')).toBe('Meta-Alt-m')

    const ctrlComma = new KeyboardEvent('keydown', { key: ',', code: 'Comma', ctrlKey: true })
    expect(eventToShortcut(ctrlComma, 'pc')).toBe('Mod-,')
  })

  it('ズームの + / = / - / 0（テンキー・Shift 併用の + を含む）を 04 §1.1 の表記に正規化する', () => {
    expect(eventToShortcut(new KeyboardEvent('keydown', { key: '=', code: 'Equal', ctrlKey: true }), 'pc')).toBe(
      'Mod-=',
    )
    expect(
      eventToShortcut(new KeyboardEvent('keydown', { key: '+', code: 'Equal', ctrlKey: true, shiftKey: true }), 'pc'),
    ).toBe('Mod-Shift-+')
    expect(eventToShortcut(new KeyboardEvent('keydown', { key: '+', code: 'NumpadAdd', ctrlKey: true }), 'pc')).toBe(
      'Mod-+',
    )
    expect(eventToShortcut(new KeyboardEvent('keydown', { key: '-', code: 'Minus', ctrlKey: true }), 'pc')).toBe(
      'Mod--',
    )
    expect(
      eventToShortcut(new KeyboardEvent('keydown', { key: '-', code: 'NumpadSubtract', ctrlKey: true }), 'pc'),
    ).toBe('Mod--')
    expect(eventToShortcut(new KeyboardEvent('keydown', { key: '0', code: 'Digit0', ctrlKey: true }), 'pc')).toBe(
      'Mod-0',
    )
    expect(eventToShortcut(new KeyboardEvent('keydown', { key: '0', code: 'Numpad0', ctrlKey: true }), 'pc')).toBe(
      'Mod-0',
    )
    expect(eventToShortcut(new KeyboardEvent('keydown', { key: 'Insert', code: 'Numpad0', ctrlKey: true }), 'pc')).toBe(
      'Mod-Insert',
    )
  })

  it('Shift+数字の記号（US * や JIS (）や macOS Option の Dead/¡ を元のキーに戻す', () => {
    const usShift8 = new KeyboardEvent('keydown', { key: '*', code: 'Digit8', ctrlKey: true, shiftKey: true })
    expect(eventToShortcut(usShift8, 'pc')).toBe('Mod-Shift-8')

    const jisShift8 = new KeyboardEvent('keydown', { key: '(', ctrlKey: true, shiftKey: true, keyCode: 56 })
    expect(eventToShortcut(jisShift8, 'pc')).toBe('Mod-Shift-8')

    const macOption1 = new KeyboardEvent('keydown', { key: '¡', code: 'Digit1', metaKey: true, altKey: true })
    expect(eventToShortcut(macOption1, 'mac')).toBe('Mod-Alt-1')

    const macOptionE = new KeyboardEvent('keydown', { key: 'Dead', code: 'KeyE', metaKey: true, altKey: true })
    expect(eventToShortcut(macOptionE, 'mac')).toBe('Mod-Alt-e')
  })

  it('Dvorak などキー配列が異なる場合は ASCII の event.key を優先する', () => {
    const dvorakB = new KeyboardEvent('keydown', { key: 'b', code: 'KeyN', ctrlKey: true })
    expect(eventToShortcut(dvorakB, 'pc')).toBe('Mod-b')
  })

  it('IME 変換中・AltGraph 入力・修飾キー単体は undefined を返す', () => {
    const composing = new KeyboardEvent('keydown', { key: 'b', ctrlKey: true, isComposing: true })
    expect(isImeKeyboardEvent(composing)).toBe(true)
    expect(eventToShortcut(composing, 'pc')).toBeUndefined()

    const safariIme = new KeyboardEvent('keydown', { key: 'Enter', keyCode: 229 })
    expect(isImeKeyboardEvent(safariIme)).toBe(true)
    expect(eventToShortcut(safariIme, 'pc')).toBeUndefined()

    const processKey = new KeyboardEvent('keydown', { key: 'Process', ctrlKey: true })
    expect(eventToShortcut(processKey, 'pc')).toBeUndefined()

    const withAltGraph = (event: KeyboardEvent, isActive: boolean): KeyboardEvent => {
      Object.defineProperty(event, 'getModifierState', { value: (name: string) => isActive && name === 'AltGraph' })
      return event
    }

    const altGraphEuro = withAltGraph(
      new KeyboardEvent('keydown', { key: '€', code: 'KeyE', ctrlKey: true, altKey: true }),
      true,
    )
    expect(eventToShortcut(altGraphEuro, 'pc')).toBeUndefined()

    const altGraphMu = withAltGraph(
      new KeyboardEvent('keydown', { key: 'µ', code: 'KeyM', ctrlKey: true, altKey: true }),
      true,
    )
    expect(eventToShortcut(altGraphMu, 'pc')).toBeUndefined()

    // 非ラテン配列（例: ロシア語）では AltGraph 偽で記号・非 ASCII 文字になるため code から復元する
    const nonLatinCtrlAltM = withAltGraph(
      new KeyboardEvent('keydown', { key: 'ь', code: 'KeyM', ctrlKey: true, altKey: true }),
      false,
    )
    expect(eventToShortcut(nonLatinCtrlAltM, 'pc')).toBe('Mod-Alt-m')

    const normalCtrlAltE = withAltGraph(
      new KeyboardEvent('keydown', { key: 'e', code: 'KeyE', ctrlKey: true, altKey: true }),
      false,
    )
    expect(eventToShortcut(normalCtrlAltE, 'pc')).toBe('Mod-Alt-e')

    const modifierOnly = new KeyboardEvent('keydown', { key: 'Control', ctrlKey: true })
    expect(eventToShortcut(modifierOnly, 'pc')).toBeUndefined()
  })
})

describe('matchesShortcut', () => {
  it('主ショートカットおよび環境に合ったエイリアスに一致する', () => {
    const redo = {
      shortcut: 'Mod-Shift-z',
      aliases: [{ shortcut: 'Mod-y', style: 'pc' as const }],
    }
    expect(matchesShortcut(redo, 'Mod-Shift-z', 'pc')).toBe(true)
    expect(matchesShortcut(redo, 'Mod-Shift-z', 'mac')).toBe(true)
    expect(matchesShortcut(redo, 'Mod-y', 'pc')).toBe(true)
    expect(matchesShortcut(redo, 'Mod-y', 'mac')).toBe(false)
  })
})
