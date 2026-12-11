// 初版: Claude Code / claude-opus-5-5 / 2026-10-31 (#27)

import { describe, expect, it } from 'vitest'

import { toIpcResult, toElectronError } from './ipc-result'

describe('toElectronError', () => {
  it('napi のエラーの JSON を { code, message, detail } に戻す', () => {
    const payload = { code: 'UNSUPPORTED_SCHEMA', message: '対応していません', detail: { found: 9, max: 1 } }
    expect(toElectronError(new Error(JSON.stringify(payload)))).toEqual(payload)
  })

  it('形の合っているエラーはそのまま返す', () => {
    const error = { code: 'INTERNAL', message: 'セッションがありません' }
    expect(toElectronError(error)).toBe(error)
  })

  it('知らないエラーは INTERNAL にする', () => {
    expect(toElectronError(new Error('boom'))).toEqual({ code: 'INTERNAL', message: 'boom' })
    expect(toElectronError('boom')).toEqual({ code: 'INTERNAL', message: 'boom' })
    // napi 自身の例外は `code` を持つ Error で、IPC で渡すと `code` が失われる
    expect(toElectronError(Object.assign(new Error('boom'), { code: 'StringExpected' }))).toEqual({
      code: 'INTERNAL',
      message: 'boom',
    })
  })
})

describe('toIpcResult', () => {
  it('成功は値を、失敗はエラーを包む', async () => {
    await expect(toIpcResult(() => Promise.resolve(1))).resolves.toEqual({ ok: true, value: 1 })
    await expect(toIpcResult(() => Promise.reject(new Error('boom')))).resolves.toEqual({
      ok: false,
      error: { code: 'INTERNAL', message: 'boom' },
    })
  })
})
