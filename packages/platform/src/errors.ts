// 初版: Antigravity / Gemini 4 / 2026-10-30 (#23)

import type { ErrorCode } from './generated/ErrorCode'

export type { ErrorCode } from './generated/ErrorCode'

/**
 * 既知のエラーコードの一覧（`docs/10_conventions.md` §4、Rust の `tepst_model::ErrorCode` と一致する）。
 * 網羅性は `index.test.ts` の `expectTypeOf` で検証する。
 */
export const ERROR_CODES = [
  'INVALID_DOCUMENT',
  'UNSUPPORTED_SCHEMA',
  'COMPILE',
  'ASSET_NOT_FOUND',
  'PACKAGE',
  'IO',
  'FILE_IN_USE',
  'INTERNAL',
] as const satisfies readonly ErrorCode[]

/**
 * バインディングの境界で受け取るエラーの形（`docs/03_rust_engine.md` §4、02 §8 の 8）。
 *
 * 将来の版やバインディングから未知のエラーコードが渡されても `isTepstError` で捕捉し、
 * UI 側で `isErrorCode` を使って未定義のコードを `error.INTERNAL` にフォールバックできるように
 * `code` は `string` とする（`docs/04_frontend.md` §3.1、`docs/10_conventions.md` §4）。
 */
export interface TepstError {
  readonly code: string
  readonly message: string
  readonly detail?: unknown
}

/** 値が既知の `ErrorCode` かどうかを判定する。 */
export const isErrorCode = (value: unknown): value is ErrorCode =>
  typeof value === 'string' && ERROR_CODES.some((code) => code === value)

/**
 * 値がバインディング境界の `TepstError`（`{ code: string, message: string, detail?: unknown }`）かどうかを判定する
 * （`docs/03_rust_engine.md` §4、`docs/10_conventions.md` §3.3）。
 */
export const isTepstError = (value: unknown): value is TepstError => {
  if (typeof value !== 'object' || value === null) {
    return false
  }
  const record = value as Record<string, unknown>
  return typeof record.code === 'string' && typeof record.message === 'string'
}

/**
 * 投げられた値を `TepstError` にする。形の合わない値は `INTERNAL` にする。
 * `Error` は `code` を持っていても（Node・napi の例外）境界の値ではないので `INTERNAL` にする。
 */
export const toTepstError = (error: unknown): TepstError => {
  if (error instanceof Error) {
    return { code: 'INTERNAL', message: error.message }
  }
  return isTepstError(error) ? error : { code: 'INTERNAL', message: String(error) }
}
