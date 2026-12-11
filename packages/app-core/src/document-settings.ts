// 初版: Antigravity / Gemini 4 Neon / 2026-11-20 (#133)
//
// 文書設定（F-02・05 §2）の同梱フォント一覧・選択肢・値の検査。
// 検査の正本は Rust の `tepst-convert`（`preamble.rs`・`escape.rs`）で、ここは画面で不正な値を
// 文書に入れないための補助である（03 §2.9）。

import type { DocumentSettings } from '@tepst/platform'

/** 同梱フォントのうち本文の欧文として選べるもの（Q-05・03 §3.3。和文フォントは `BUNDLED_CJK_FONTS` で選ぶ） */
export const BUNDLED_LATIN_FONTS = ['XITS', 'DejaVu Sans Mono'] as const

/** 同梱フォントのうち和文として選べるもの（Q-05・03 §3.3） */
export const BUNDLED_CJK_FONTS = ['Noto Serif JP', 'Noto Sans JP'] as const

/** 画面で選ぶ主な用紙名（Typst の用紙名。03 §2.9 の `PAPER_NAMES` の一部） */
export const COMMON_PAPER_SIZES = ['a4', 'a3', 'a5', 'jis-b4', 'jis-b5', 'us-letter', 'us-legal'] as const

/** 画面で選ぶ組版の言語（03 §2.9） */
export const DOCUMENT_LANGS = ['ja', 'en'] as const

/** 見出しの番号の形式のプリセット。空文字列は「番号なし」（`heading.numbering` の省略）を表す */
export const HEADING_NUMBERING_PRESETS = ['', '1.1', '1.1.1', '1.', 'I.1', '一.1'] as const

/** 別行数式の中へ移す句読点として選べる 8 文字（ADR-0011・05 §2） */
export const MATH_TRAILING_PUNCTUATION_OPTIONS = [',', '.', ';', ':', '，', '．', '、', '。'] as const

const MATH_TRAILING_PUNCTUATION_SET: ReadonlySet<string> = new Set(MATH_TRAILING_PUNCTUATION_OPTIONS)

const CJK_FONT_SET: ReadonlySet<string> = new Set(BUNDLED_CJK_FONTS)
const ORIENTATION_SET: ReadonlySet<string> = new Set(['portrait', 'landscape'])

/**
 * Typst 0.15.1 の用紙名一覧（`crates/tepst-convert/src/preamble.rs` の `PAPER_NAMES` と揃える）。
 * Rust 側を更新したらここも同じ内容に更新する。
 */
const PAPER_NAME_SET: ReadonlySet<string> = new Set([
  'a0',
  'a1',
  'a2',
  'a3',
  'a4',
  'a5',
  'a6',
  'a7',
  'a8',
  'a9',
  'a10',
  'a11',
  'iso-b1',
  'iso-b2',
  'iso-b3',
  'iso-b4',
  'iso-b5',
  'iso-b6',
  'iso-b7',
  'iso-b8',
  'iso-c3',
  'iso-c4',
  'iso-c5',
  'iso-c6',
  'iso-c7',
  'iso-c8',
  'din-d3',
  'din-d4',
  'din-d5',
  'din-d6',
  'din-d7',
  'din-d8',
  'sis-g5',
  'sis-e5',
  'ansi-a',
  'ansi-b',
  'ansi-c',
  'ansi-d',
  'ansi-e',
  'arch-a',
  'arch-b',
  'arch-c',
  'arch-d',
  'arch-e1',
  'arch-e',
  'jis-b0',
  'jis-b1',
  'jis-b2',
  'jis-b3',
  'jis-b4',
  'jis-b5',
  'jis-b6',
  'jis-b7',
  'jis-b8',
  'jis-b9',
  'jis-b10',
  'jis-b11',
  'sac-d0',
  'sac-d1',
  'sac-d2',
  'sac-d3',
  'sac-d4',
  'sac-d5',
  'sac-d6',
  'iso-id-1',
  'iso-id-2',
  'iso-id-3',
  'asia-f4',
  'jp-shiroku-ban-4',
  'jp-shiroku-ban-5',
  'jp-shiroku-ban-6',
  'jp-kiku-4',
  'jp-kiku-5',
  'jp-business-card',
  'cn-business-card',
  'eu-business-card',
  'fr-tellière',
  'fr-couronne-écriture',
  'fr-couronne-édition',
  'fr-raisin',
  'fr-carré',
  'fr-jésus',
  'uk-brief',
  'uk-draft',
  'uk-foolscap',
  'uk-quarto',
  'uk-crown',
  'uk-book-a',
  'uk-book-b',
  'us-letter',
  'us-legal',
  'us-tabloid',
  'us-executive',
  'us-foolscap-folio',
  'us-statement',
  'us-ledger',
  'us-oficio',
  'us-gov-letter',
  'us-gov-legal',
  'us-business-card',
  'us-digest',
  'us-trade',
  'newspaper-compact',
  'newspaper-berliner',
  'newspaper-broadsheet',
  'presentation-16-9',
  'presentation-4-3',
])

const ABSOLUTE_LENGTH_UNITS = ['pt', 'mm', 'cm', 'in'] as const
const LENGTH_UNITS = ['pt', 'mm', 'cm', 'in', 'em'] as const
const RELATIVE_LENGTH_UNITS = ['%', 'pt', 'mm', 'cm', 'in', 'em'] as const
const DECIMAL_RE = /^\d+(?:\.\d+)?$/
const NON_ZERO_DIGIT_RE = /[1-9]/
const LANGUAGE_CODE_RE = /^[a-zA-Z]{2,3}$/
const MAX_PAGE_COLUMNS = 1000

/**
 * Typst 0.15.1 の番号の形式で数を表す文字（`crates/tepst-convert/src/preamble.rs` の `NUMBERING_SYMBOLS` と揃える）。
 * Rust 側を更新したらここも同じ内容に更新する。
 */
const NUMBERING_SYMBOL_SET: ReadonlySet<string> = new Set([
  '1',
  '①',
  '⓵',
  'a',
  'A',
  'i',
  'I',
  'α',
  'Α',
  'ա',
  'Ա',
  'א',
  '一',
  '壹',
  'あ',
  'い',
  'ア',
  'イ',
  'ㄱ',
  '가',
  '١',
  'أ',
  '۱',
  '१',
  '༡',
  '১',
  'ক',
  '*',
])

/**
 * `crates/tepst-convert/src/escape.rs` の `is_number_with_unit` と同じ規則。
 * 整数部 1 桁以上・任意の小数部（`.` と 1 桁以上）・指定単位で終わり、有限の浮動小数点数になる値だけを許す。
 */
const isValidNumberWithUnit = (value: string, units: readonly string[], canBeZero: boolean): boolean => {
  const unit = units.find((candidate) => value.endsWith(candidate))
  if (unit === undefined) return false
  const numberPart = value.slice(0, -unit.length)
  if (!DECIMAL_RE.test(numberPart)) return false
  if (!canBeZero && !NON_ZERO_DIGIT_RE.test(numberPart)) return false
  return Number.isFinite(Number(numberPart))
}

/** 用紙名（Typst 0.15.1 の `PAPER_NAMES`）として有効か */
export const isValidPaper = (value: string): boolean => PAPER_NAME_SET.has(value)

/** 文字の大きさ（正の絶対長: `pt`・`mm`・`cm`・`in`）として有効か */
export const isValidTextSize = (value: string): boolean => isValidNumberWithUnit(value, ABSOLUTE_LENGTH_UNITS, false)

/** 行間（0 以上の長さ: `pt`・`mm`・`cm`・`in`・`em`）として有効か */
export const isValidLeading = (value: string): boolean => isValidNumberWithUnit(value, LENGTH_UNITS, true)

/** 余白（0 以上の相対長: `%`・`pt`・`mm`・`cm`・`in`・`em`）として有効か */
export const isValidMargin = (value: string): boolean => isValidNumberWithUnit(value, RELATIVE_LENGTH_UNITS, true)

/** 段組の段数（1〜1000 の整数）として有効か */
export const isValidColumns = (value: number): boolean =>
  Number.isInteger(value) && value >= 1 && value <= MAX_PAGE_COLUMNS

/** 組版の言語（2〜3 文字の英字）として有効か */
export const isValidLang = (value: string): boolean => LANGUAGE_CODE_RE.test(value)

/** 見出し番号の形式（省略、または数を表す文字を 1 つ以上含む文字列）として有効か */
export const isValidHeadingNumbering = (value: string | undefined): boolean => {
  if (value === undefined) return true
  if (value === '') return false
  for (const ch of value) {
    if (NUMBERING_SYMBOL_SET.has(ch)) return true
  }
  return false
}

/** 段落の字下げ（省略、または正の長さ: `pt`・`mm`・`cm`・`in`・`em`）として有効か */
export const isValidFirstLineIndent = (value: string | undefined): boolean =>
  value === undefined || (typeof value === 'string' && isValidNumberWithUnit(value, LENGTH_UNITS, false))

/** 別行数式の中へ移す句読点（8 文字から重複なく選んだ並び。空の並び可）として有効か */
export const isValidTrailingPunctuation = (values: readonly string[]): boolean => {
  if (!Array.isArray(values)) return false
  const seen = new Set<string>()
  for (const entry of values) {
    if (typeof entry !== 'string' || !MATH_TRAILING_PUNCTUATION_SET.has(entry) || seen.has(entry)) return false
    seen.add(entry)
  }
  return true
}

/** 文書設定が組版に渡せる有効な値か */
export const isValidDocumentSettings = (settings: DocumentSettings): boolean =>
  isValidPaper(settings.page.paper) &&
  ORIENTATION_SET.has(settings.page.orientation) &&
  isValidMargin(settings.page.margin.top) &&
  isValidMargin(settings.page.margin.bottom) &&
  isValidMargin(settings.page.margin.left) &&
  isValidMargin(settings.page.margin.right) &&
  isValidColumns(settings.page.columns) &&
  // Rust の `check_settings`（preamble.rs）に合わせ、空配列だけを拒否する（無いフォントは警告扱い）
  settings.text.font.length > 0 &&
  isValidTextSize(settings.text.size) &&
  isValidLang(settings.text.lang) &&
  isValidLeading(settings.text.leading) &&
  typeof settings.text.justify === 'boolean' &&
  isValidFirstLineIndent(settings.text.firstLineIndent) &&
  isValidHeadingNumbering(settings.heading.numbering) &&
  isValidTrailingPunctuation(settings.math.trailingPunctuation)

/**
 * `settings.text.font` の並びを、画面で扱う欧文フォントと和文フォントに分ける。
 * - `["XITS", "Noto Serif JP"]` → `{ latin: "XITS", cjk: "Noto Serif JP" }`
 * - `["Noto Serif JP", "XITS"]` → `{ latin: "XITS", cjk: "Noto Serif JP" }`
 * - `["XITS"]`（和文未指定） → `{ latin: "XITS", cjk: "" }`
 */
export const splitTextFonts = (fonts: readonly string[]): { readonly latin: string; readonly cjk: string } => {
  const cjk = fonts.find((font) => CJK_FONT_SET.has(font)) ?? ''
  const latin = fonts.find((font) => !CJK_FONT_SET.has(font)) ?? fonts[0] ?? BUNDLED_LATIN_FONTS[0]
  return { latin, cjk }
}

/**
 * 欧文フォントと和文フォントから `settings.text.font` の並びを作る（和文が空または同じなら重複させない）。
 * 既存文書の欧文欄に和文フォントが入っている状態で別の和文フォントを選んだ場合は、選んだ和文フォントを先に並べる。
 */
export const joinTextFonts = (latin: string, cjk: string): string[] => {
  if (cjk === '' || latin === cjk) return [latin]
  if (CJK_FONT_SET.has(latin)) return [cjk, latin]
  return [latin, cjk]
}

/** 2 つの文書設定が同じ内容か（キー順に依存しない項目ごとの比較） */
export const isSameDocumentSettings = (a: DocumentSettings, b: DocumentSettings): boolean =>
  a === b ||
  (a.page.paper === b.page.paper &&
    a.page.orientation === b.page.orientation &&
    a.page.margin.top === b.page.margin.top &&
    a.page.margin.bottom === b.page.margin.bottom &&
    a.page.margin.left === b.page.margin.left &&
    a.page.margin.right === b.page.margin.right &&
    a.page.columns === b.page.columns &&
    a.text.font.length === b.text.font.length &&
    a.text.font.every((font, index) => font === b.text.font[index]) &&
    a.text.size === b.text.size &&
    a.text.lang === b.text.lang &&
    a.text.leading === b.text.leading &&
    a.text.justify === b.text.justify &&
    a.text.firstLineIndent === b.text.firstLineIndent &&
    a.heading.numbering === b.heading.numbering &&
    a.math.trailingPunctuation.length === b.math.trailingPunctuation.length &&
    a.math.trailingPunctuation.every((punctuation, index) => punctuation === b.math.trailingPunctuation[index]) &&
    a.template === b.template &&
    a.plugins.length === b.plugins.length &&
    a.plugins.every((plugin, index) => {
      const other = b.plugins[index]
      return other !== undefined && plugin.id === other.id && plugin.version === other.version
    }))

/**
 * 既定の文書の設定と違うとき、ダイアログで合わせられる項目（ADR-0011・04 §2.2）。
 * 項目の正本はここで、`AppSettings.documentSettingsDialogItems` のパスと対応する。
 */
interface DocumentSettingsItem {
  /** `settings` の中のパス（例: `math.trailingPunctuation`） */
  readonly path: string
  readonly isSame: (a: DocumentSettings, b: DocumentSettings) => boolean
  /** `source` の項目を `target` に写した設定を返す（`target` は変えない） */
  readonly apply: (target: DocumentSettings, source: DocumentSettings) => DocumentSettings
}

const sameStrings = (a: readonly string[], b: readonly string[]): boolean =>
  a.length === b.length && a.every((value, index) => value === b[index])

/** ダイアログで合わせられる項目の一覧。今は数式の句読点だけ（F-19） */
const DOCUMENT_SETTINGS_ITEMS: readonly DocumentSettingsItem[] = [
  {
    path: 'math.trailingPunctuation',
    isSame: (a, b) => sameStrings(a.math.trailingPunctuation, b.math.trailingPunctuation),
    apply: (target, source) => ({
      ...target,
      math: { ...target.math, trailingPunctuation: [...source.math.trailingPunctuation] },
    }),
  },
]

/** 設定画面で選べる、確認ダイアログの対象のパス */
export const DOCUMENT_SETTINGS_ITEM_PATHS: readonly string[] = DOCUMENT_SETTINGS_ITEMS.map((item) => item.path)

/** `paths` に入っている項目のうち、文書と既定の設定が違うもののパス（一覧の順） */
export const differingDocumentSettingsItems = (
  document: DocumentSettings,
  defaults: DocumentSettings,
  paths: readonly string[],
): string[] =>
  DOCUMENT_SETTINGS_ITEMS.filter((item) => paths.includes(item.path) && !item.isSame(document, defaults)).map(
    (item) => item.path,
  )

/** `paths` に入っている項目だけを `source` から写した文書の設定 */
export const applyDocumentSettingsItems = (
  document: DocumentSettings,
  source: DocumentSettings,
  paths: readonly string[],
): DocumentSettings =>
  DOCUMENT_SETTINGS_ITEMS.reduce(
    (next, item) => (paths.includes(item.path) ? item.apply(next, source) : next),
    document,
  )
