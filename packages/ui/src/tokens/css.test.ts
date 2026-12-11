// 初版: Claude Code / claude-opus-5-5 / 2026-10-30 (#24)
import { describe, expect, it } from 'vitest'

import { COLOR_SCHEMES } from './color'
import {
  colorVarName,
  cornerVarName,
  renderTokenCss,
  SELECTABLE_CLASS,
  SELECTABLE_SELECTOR,
  toKebabCase,
  typescaleVarPrefix,
} from './css'

import type { ColorRole } from './color'

/** CSS の中から、セレクターに対応するブロックの中身を取り出す */
const blockOf = (css: string, selector: string): string => {
  const start = css.indexOf(`${selector} {`)
  expect(start).toBeGreaterThanOrEqual(0)
  return css.slice(start, css.indexOf('}', start))
}

describe('toKebabCase', () => {
  it('camelCase を kebab-case にする', () => {
    expect(toKebabCase('surfaceContainerHighest')).toBe('surface-container-highest')
    expect(toKebabCase('primary')).toBe('primary')
  })
})

describe('CSS 変数の名前', () => {
  it('--tepst-sys- で始まる', () => {
    expect(colorVarName('onPrimaryContainer')).toBe('--tepst-sys-color-on-primary-container')
    expect(cornerVarName('extraSmall')).toBe('--tepst-sys-shape-corner-extra-small')
    expect(typescaleVarPrefix('bodyLarge')).toBe('--tepst-sys-typescale-body-large')
  })
})

describe('renderTokenCss', () => {
  const css = renderTokenCss()

  it('ライトの色を :root と .v-theme--light に、ダークの色を .v-theme--dark に定義する', () => {
    const light = blockOf(css, ':root, .v-theme--light')
    const dark = blockOf(css, '.v-theme--dark')
    for (const role of Object.keys(COLOR_SCHEMES.light) as ColorRole[]) {
      expect(light).toContain(`${colorVarName(role)}: ${COLOR_SCHEMES.light[role]};`)
      expect(dark).toContain(`${colorVarName(role)}: ${COLOR_SCHEMES.dark[role]};`)
    }
  })

  it('ダークの数式は明暗差を保って明るくし、ライトでは元の色を使う', () => {
    expect(blockOf(css, ':root, .v-theme--light')).toContain('--tepst-sys-math-image-filter: none;')
    expect(blockOf(css, '.v-theme--dark')).toContain(
      '--tepst-sys-math-image-filter: grayscale(1) invert(1) contrast(0.36) brightness(1.47);',
    )
  })

  it.each([':root, .v-theme--light', '.v-theme--dark'])('選択色は %s の配色に従う', (selector) => {
    const theme = blockOf(css, selector)
    expect(theme).toContain('--tepst-sys-selection-background: var(--tepst-sys-color-primary);')
    expect(theme).toContain('--tepst-sys-selection-foreground: var(--tepst-sys-color-on-primary);')
    expect(theme).toContain('--tepst-sys-selection-outline: var(--tepst-sys-color-primary);')
    expect(theme).toContain('--tepst-sys-selection-outline-inactive: var(--tepst-sys-color-outline);')
    expect(theme).toContain(
      '--tepst-sys-current-paragraph-background: color-mix(in srgb, var(--tepst-sys-color-primary) 7%, transparent);',
    )
  })

  it('タイポグラフィと形をテーマによらず :root に定義する', () => {
    const common = blockOf(css, ':root')
    expect(common).toContain('--tepst-sys-editing-mark-color: #808080;')
    expect(common).toContain('--tepst-sys-editing-mark-frame-width: 2px;')
    expect(common).toContain('--tepst-sys-table-border-width: 2px;')
    expect(common).toContain('--tepst-sys-table-border-color: #808080;')
    expect(common).toContain('--tepst-sys-typescale-body-large-size: 16px;')
    expect(common).toContain('--tepst-sys-typescale-body-large-line-height: 24px;')
    expect(common).toContain('--tepst-sys-typescale-label-large-weight: 500;')
    expect(common).toContain('--tepst-sys-typescale-display-large-tracking: -0.25px;')
    expect(common).toContain('--tepst-sys-shape-corner-full: 9999px;')
  })

  it('UI の書体を body と Vuetify の部品（--v-font-body）に当てる', () => {
    expect(css).toContain('--v-font-body: var(--tepst-sys-typeface-plain);')
    expect(blockOf(css, 'body')).toContain('font-family: var(--tepst-sys-typeface-plain);')
  })

  it('画面全体のラベルは選択できず、本文・入力欄・コピーが要る情報は選択できる（#306）', () => {
    // body のブロックは書体用にもあるので、選択用のブロックを丸ごと確かめる
    expect(css).toContain('body {\n  -webkit-user-select: none;\n  user-select: none;\n}')
    const selectable = blockOf(css, SELECTABLE_SELECTOR)
    expect(selectable).toContain('user-select: text;')
    expect(selectable).toContain('-webkit-user-select: text;')
    for (const target of ['input', 'textarea', '[contenteditable]', `.${SELECTABLE_CLASS}`]) {
      expect(SELECTABLE_SELECTOR).toContain(target)
    }
  })
})

describe('COLOR_SCHEMES', () => {
  it('ライトとダークで同じ役割を持ち、値は #RRGGBB である', () => {
    expect(Object.keys(COLOR_SCHEMES.dark).sort()).toEqual(Object.keys(COLOR_SCHEMES.light).sort())
    for (const scheme of Object.values(COLOR_SCHEMES)) {
      for (const value of Object.values(scheme)) {
        expect(value).toMatch(/^#[0-9A-F]{6}$/)
      }
    }
  })
})
