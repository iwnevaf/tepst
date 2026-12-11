// 初版: Claude Code / claude-opus-5-5 / 2026-10-31 (#27)

import { isTepstError, toTepstError } from '@tepst/platform'

import type { IpcResult } from '../shared/ipc'
import type { TepstError } from '@tepst/platform'

/** napi のエラーの `message` は `ErrorPayload` の JSON（`crates/tepst-napi`）。それ以外は `undefined` */
const parseNapiError = (message: string): unknown => {
  try {
    return JSON.parse(message)
  } catch {
    return undefined
  }
}

/** 投げられた値を TS のエラーの形（02 §8 の 8）にする */
export const toElectronError = (error: unknown): TepstError => {
  const parsed = error instanceof Error ? parseNapiError(error.message) : undefined
  return toTepstError(isTepstError(parsed) ? parsed : error)
}

/** 処理を実行し、結果か失敗を `IpcResult` にする */
export const toIpcResult = async <T>(run: () => Promise<T>): Promise<IpcResult<T>> => {
  try {
    return { ok: true, value: await run() }
  } catch (error: unknown) {
    return { ok: false, error: toElectronError(error) }
  }
}
