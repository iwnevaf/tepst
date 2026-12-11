// 初版: Claude Code / claude-opus-5-5 / 2026-10-30 (#24)

/**
 * デザイントークンを CSS 変数（`--tepst-sys-*`）にする。
 *
 * 色はライト / ダークで値が変わる。切り替えは Vuetify のテーマの仕組みに任せ、Vuetify がテーマごとに付ける
 * クラス（`.v-theme--light` / `.v-theme--dark`）に合わせて値を定義する。こうすると、画面の一部だけ別のテーマに
 * する場合（Vuetify の `theme` prop）にもトークンが追従する。`:root` にはライトの値を置く。
 */

import { COLOR_SCHEMES } from './color'
import { CORNERS } from './shape'
import { TYPESCALE, UI_FONT_FAMILY } from './typography'

import type { ColorMode, ColorRole, ColorScheme } from './color'
import type { CornerName } from './shape'
import type { TypescaleName } from './typography'

const PREFIX = '--tepst-sys'

/** テキストの選択を許す要素に付けるクラス名（#306） */
export const SELECTABLE_CLASS = 'tepst-selectable'

/** Vuetify がテーマごとに付けるクラス（Vuetify の既定の接頭辞 `v-`） */
const THEME_SELECTORS: Readonly<Record<ColorMode, string>> = {
  light: ':root, .v-theme--light',
  dark: '.v-theme--dark',
}

/** camelCase を kebab-case にする（`surfaceContainerHigh` → `surface-container-high`） */
export const toKebabCase = (name: string): string => name.replaceAll(/[A-Z]/g, (c) => `-${c.toLowerCase()}`)

/** 色の役割の CSS 変数の名前（例: `--tepst-sys-color-primary`） */
export const colorVarName = (role: ColorRole): string => `${PREFIX}-color-${toKebabCase(role)}`

/** 角の丸みの CSS 変数の名前（例: `--tepst-sys-shape-corner-small`） */
export const cornerVarName = (corner: CornerName): string => `${PREFIX}-shape-corner-${toKebabCase(corner)}`

/** 文字スタイルの CSS 変数の名前の接頭辞（例: `--tepst-sys-typescale-body-large`。後に `-size` などが続く） */
export const typescaleVarPrefix = (name: TypescaleName): string => `${PREFIX}-typescale-${toKebabCase(name)}`

const block = (selector: string, declarations: readonly string[]): string =>
  `${selector} {\n${declarations.map((d) => `  ${d};\n`).join('')}}\n`

const colorDeclarations = (scheme: ColorScheme): string[] => [
  ...(Object.entries(scheme) as [ColorRole, string][]).map(([role, value]) => `${colorVarName(role)}: ${value}`),
  `${PREFIX}-selection-background: var(${colorVarName('primary')})`,
  `${PREFIX}-selection-foreground: var(${colorVarName('onPrimary')})`,
  `${PREFIX}-selection-outline: var(${colorVarName('primary')})`,
  `${PREFIX}-selection-outline-inactive: var(${colorVarName('outline')})`,
  // カーソルがある段落の範囲（#378）。選択の色より十分に薄くし、文字の読みやすさを変えない
  `${PREFIX}-current-paragraph-background: color-mix(in srgb, var(${colorVarName('primary')}) 7%, transparent)`,
]

const commonDeclarations = (): string[] => [
  `${PREFIX}-editing-mark-color: #808080`,
  `${PREFIX}-editing-mark-frame-width: 2px`,
  `${PREFIX}-table-border-width: 2px`,
  `${PREFIX}-table-border-color: #808080`,
  `${PREFIX}-typeface-plain: ${UI_FONT_FAMILY}`,
  ...(Object.entries(TYPESCALE) as [TypescaleName, (typeof TYPESCALE)[TypescaleName]][]).flatMap(([name, s]) => {
    const p = typescaleVarPrefix(name)
    return [
      `${p}-font: var(${PREFIX}-typeface-plain)`,
      `${p}-size: ${String(s.size)}px`,
      `${p}-line-height: ${String(s.lineHeight)}px`,
      `${p}-weight: ${String(s.weight)}`,
      `${p}-tracking: ${String(s.tracking)}px`,
    ]
  }),
  ...(Object.entries(CORNERS) as [CornerName, string][]).map(([name, value]) => `${cornerVarName(name)}: ${value}`),
]

/**
 * 書体のトークンを、画面の地の文字と Vuetify の部品に当てる。
 * Vuetify 4 の部品は `var(--v-font-body, "Roboto", sans-serif)` で書体を決める（Vuetify 自身は `--v-font-body` を
 * 定義しない）ので、ここで UI の書体を渡す。見出し用の `--v-font-heading` は、未定義のときに `--v-font-body` を使う。
 */
const typefaceBlocks = (): string[] => [
  block(':root', [`--v-font-body: var(${PREFIX}-typeface-plain)`]),
  block('body', [`font-family: var(${PREFIX}-typeface-plain)`]),
]

/** テキストを選択できる要素。操作用のラベルは選択させず、ここに挙げた要素だけ選択を許す（#306） */
export const SELECTABLE_SELECTOR = [
  'input',
  'textarea',
  '[contenteditable]:not([contenteditable="false"])',
  `.${SELECTABLE_CLASS}`,
].join(', ')

/**
 * 操作用のラベル（ボタン・見出し・メニューなど）の意図しないテキスト選択を防ぐ（#306）。
 * Vuetify のダイアログやメニューは `body` 直下に出るので、`body` に当てて画面全体を対象にする。
 * 本文（`contenteditable`）・入力欄・`SELECTABLE_CLASS` を付けた要素（診断メッセージなどコピーが要る情報）は選択できるままにする。
 * WebKit 系（将来の macOS・モバイル）には接頭辞が要る。
 */
const selectionBlocks = (): string[] => [
  block('body', ['-webkit-user-select: none', 'user-select: none']),
  block(SELECTABLE_SELECTOR, ['-webkit-user-select: text', 'user-select: text']),
]

/** すべてのデザイントークンを CSS の文字列にする */
export const renderTokenCss = (): string =>
  [
    block(':root', commonDeclarations()),
    ...typefaceBlocks(),
    ...selectionBlocks(),
    block(THEME_SELECTORS.light, [...colorDeclarations(COLOR_SCHEMES.light), `${PREFIX}-math-image-filter: none`]),
    block(THEME_SELECTORS.dark, [
      ...colorDeclarations(COLOR_SCHEMES.dark),
      // 元の黒を白にし、元の白も暗い背景で見える灰色にする。文字と塗りの明暗差を残す。
      `${PREFIX}-math-image-filter: grayscale(1) invert(1) contrast(0.36) brightness(1.47)`,
    ]),
  ].join('\n')
