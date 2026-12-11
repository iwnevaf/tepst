// 初版: Claude Code / Opus 5.5 / 2026-11-23 (#351)
//
// 数式の確定で、末尾の句読点を式の外へ移してよいか（式の書き方に誤りが無いか）の判定（04 §4.4・ADR-0011 の決定 7）。
// `math.edit` のたびに、末尾の句読点を除いた `src` を `EngineApi.checkMath` で検査し、最新の値の結果を持つ。

import { splitTrailingPunctuation } from '@tepst/editor-core'

import type { MathEditingValue } from './app-state'
import type { EngineApi } from '@tepst/platform'

/** 確定で検査の結果を待つ上限（ミリ秒）。超えたら移さずに確定する */
export const MATH_CHECK_TIMEOUT_MS = 1000

interface Entry {
  readonly key: string
  /** 移してよければ `true`。誤り・検査の失敗なら `false`。まだ返っていなければ `undefined` */
  result: boolean | undefined
  promise: Promise<boolean>
}

export interface MathChecks {
  /** 値の検査を始める。同じ値の検査は 1 回にまとめ、最新の値の結果だけを持つ */
  readonly request: (value: MathEditingValue, punctuation: readonly string[]) => void
  /**
   * 今分かっている、句読点を移してよいか。末尾に句読点が無ければ `false`。検査の結果がまだ無ければ `undefined`
   */
  readonly peek: (value: MathEditingValue, punctuation: readonly string[]) => boolean | undefined
  /** 検査の結果を待つ。検査の失敗と `timeoutMs` の打ち切りでは `false` */
  readonly wait: (value: MathEditingValue, punctuation: readonly string[], timeoutMs: number) => Promise<boolean>
  /** 持っている結果を捨てる（編集を閉じたとき） */
  readonly clear: () => void
}

export const createMathChecks = (engine: Pick<EngineApi, 'checkMath'>, onSettled?: () => void): MathChecks => {
  let latest: Entry | undefined

  const entryFor = (value: MathEditingValue, punctuation: readonly string[]): Entry | undefined => {
    const split = splitTrailingPunctuation(value.src, punctuation)
    if (split === undefined) return undefined
    const key = `${value.syntax}\u0000${split.body}`
    if (latest?.key === key) return latest
    const entry: Entry = { key, result: undefined, promise: Promise.resolve(false) }
    const check = async (): Promise<boolean> => {
      let isValid: boolean
      try {
        isValid = (await engine.checkMath(split.body, value.syntax)).type === 'valid'
      } catch {
        isValid = false
      }
      entry.result = isValid
      if (latest === entry && isValid) onSettled?.()
      return isValid
    }
    entry.promise = check()
    latest = entry
    return entry
  }

  return {
    request: (value, punctuation) => {
      entryFor(value, punctuation)
    },
    peek: (value, punctuation) => {
      const split = splitTrailingPunctuation(value.src, punctuation)
      if (split === undefined) return false
      return latest?.key === `${value.syntax}\u0000${split.body}` ? latest.result : undefined
    },
    wait: (value, punctuation, timeoutMs) => {
      const entry = entryFor(value, punctuation)
      if (entry === undefined) return Promise.resolve(false)
      if (entry.result !== undefined) return Promise.resolve(entry.result)
      let timer: ReturnType<typeof setTimeout> | undefined
      const timeout = new Promise<boolean>((resolve) => {
        timer = setTimeout(() => {
          resolve(false)
        }, timeoutMs)
      })
      const finish = async (): Promise<boolean> => {
        try {
          return await Promise.race([entry.promise, timeout])
        } finally {
          clearTimeout(timer)
        }
      }
      return finish()
    },
    clear: () => {
      latest = undefined
    },
  }
}
