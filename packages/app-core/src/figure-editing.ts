// 初版: Claude Code / Opus 5.5 / 2026-12-02 (#494)
//
// 図の編集パネルの値（幅・配置）の読み取り・入力の検査・確定で文書に入れる値（04 §4.3.1）。UI に依存しない純粋な関数だけを置く。

import type { FigureAlign } from '@tepst/platform'

/**
 * 幅の指定の仕方。
 * - `natural`: 元の大きさ（`width` を書かない）
 * - `relative`: 本文の幅に対する %（`percent` の値）
 * - `kept`: 開いたときの値（`mm`・`pt` や、パネルの範囲の外の % など）をそのまま保つ。開いたときの値がそうだったときだけ選べる
 */
export type FigureWidthMode = 'natural' | 'relative' | 'kept'

/** 図の編集パネルの値 */
export interface FigureEditingValue {
  readonly widthMode: FigureWidthMode
  /** % の入力欄の文字列（`%` を除く）。`widthMode` が `relative` のときだけ使う */
  readonly percent: string
  readonly align: FigureAlign
}

/**
 * 幅の入力の誤り。
 * - `empty`: 何も入っていない
 * - `notNumber`: 数（`50`・`12.5` の形）でない
 * - `outOfRange`: 0 より大きく 100 以下でない
 */
export type FigureWidthError = 'empty' | 'notNumber' | 'outOfRange'

/** 図の幅の % の上限（エージェント決定 / 2026-12-02 / #494。04 §4.3.1） */
export const MAX_FIGURE_WIDTH_PERCENT = 100

/** 幅を % にしたときの、入力欄の最初の値（挿入の既定値と同じ。#487 の 4） */
const DEFAULT_PERCENT = '50'

const FIGURE_ALIGNS: readonly FigureAlign[] = ['left', 'center', 'right']
const WIDTH_MODES: readonly FigureWidthMode[] = ['natural', 'relative', 'kept']

export const isFigureAlign = (value: unknown): value is FigureAlign => FIGURE_ALIGNS.some((align) => align === value)

export const isFigureWidthMode = (value: unknown): value is FigureWidthMode =>
  WIDTH_MODES.some((mode) => mode === value)

/** 10 進数（指数表記なし）。`tepst-convert` の `is_relative_length` の数の部分と同じ形 */
const DECIMAL = /^(\d+)(?:\.(\d+))?$/u

/** 先頭の余分な 0 と小数の末尾の 0 を落とした形。`050.50` は `50.5` */
const canonicalDecimal = (integer: string, fraction: string | undefined): string => {
  const head = integer.replace(/^0+(?=\d)/u, '')
  const tail = (fraction ?? '').replace(/0+$/u, '')
  return tail === '' ? head : `${head}.${tail}`
}

/**
 * % の入力欄の文字列を読む。全角の数字・空白（NFKC）と、末尾に打った `%` を受け付ける。
 * 正しければ `width` に書く値（`50%` など。`is_relative_length` を通る形）、誤りなら理由を返す
 */
export const parseFigurePercent = (
  input: string,
): { readonly width: string } | { readonly error: FigureWidthError } => {
  const text = input.normalize('NFKC').trim().replace(/\s*%$/u, '')
  if (text === '') return { error: 'empty' }
  const match = DECIMAL.exec(text)
  const integer = match?.[1]
  if (match === null || integer === undefined) return { error: 'notNumber' }
  const canonical = canonicalDecimal(integer, match[2])
  const value = Number(canonical)
  if (!(value > 0) || value > MAX_FIGURE_WIDTH_PERCENT) return { error: 'outOfRange' }
  return { width: `${canonical}%` }
}

/** 開いたときの値を読む。パネルの範囲（0 より大きく 100 以下の %）に入らない `width` は `kept` にして、そのまま保つ */
export const readFigureEditingValue = ({
  width,
  align,
}: {
  readonly width: string | null
  readonly align: FigureAlign | null
}): FigureEditingValue => {
  const percent = width?.endsWith('%') === true ? width.slice(0, -1) : undefined
  const isRelative = percent !== undefined && DECIMAL.test(percent) && 'width' in parseFigurePercent(percent)
  const keptOrRelative: FigureWidthMode = isRelative ? 'relative' : 'kept'
  return {
    widthMode: width === null ? 'natural' : keptOrRelative,
    percent: isRelative ? percent : DEFAULT_PERCENT,
    align: align ?? 'center',
  }
}

/** 今の値の幅の誤り。% 以外の指定では誤りは無い */
export const figureWidthError = (value: FigureEditingValue): FigureWidthError | null => {
  if (value.widthMode !== 'relative') return null
  const parsed = parseFigurePercent(value.percent)
  return 'error' in parsed ? parsed.error : null
}

/** 2 つの値が同じか */
export const isSameFigureEditingValue = (a: FigureEditingValue, b: FigureEditingValue): boolean =>
  a.widthMode === b.widthMode && a.percent === b.percent && a.align === b.align

/**
 * 確定で文書に入れる変更（editor-core の `FigureUpdate` の形）。幅の誤りがあれば `undefined`。
 * 幅の指定を変えていなければ `width` を省き、開いたときの値（`mm` などや、`050%` のような書き方）を変えない
 */
export const toFigureUpdate = (
  initial: FigureEditingValue,
  value: FigureEditingValue,
): { readonly width?: string | null; readonly align: FigureAlign } | undefined => {
  if (figureWidthError(value) !== null) return undefined
  const isWidthUnchanged =
    value.widthMode === initial.widthMode && (value.widthMode !== 'relative' || value.percent === initial.percent)
  if (isWidthUnchanged || value.widthMode === 'kept') return { align: value.align }
  if (value.widthMode === 'natural') return { width: null, align: value.align }
  const parsed = parseFigurePercent(value.percent)
  return 'width' in parsed ? { width: parsed.width, align: value.align } : undefined
}
