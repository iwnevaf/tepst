// 初版: Claude Code / claude-opus-5-5 / 2026-10-31 (#26)

import { describe, expect, it, vi } from 'vitest'

import { rejectOnWorkerFailure } from './worker-failure'

import type { EngineTransport } from '@tepst/platform'

/** 応答が返らない通路（読み込みに失敗した Worker への Comlink の呼び出し） */
const hangingTransport: EngineTransport = {
  openDocument: () => new Promise(() => undefined),
  writeDocument: () => new Promise(() => undefined),
  open: () => new Promise(() => undefined),
  preview: () => new Promise(() => undefined),
  check: () => new Promise(() => undefined),
  exportPdf: () => new Promise(() => undefined),
  close: () => new Promise(() => undefined),
  openMathRenderer: () => new Promise(() => undefined),
  renderMath: () => new Promise(() => undefined),
  closeMathRenderer: () => new Promise(() => undefined),
  engineVersion: () => new Promise(() => undefined),
  checkMath: () => new Promise(() => undefined),
}

describe('rejectOnWorkerFailure', () => {
  it.each(['error', 'messageerror'])('Worker の %s で呼び出しが INTERNAL で失敗する', async (type) => {
    const worker = new EventTarget()
    const transport = rejectOnWorkerFailure(worker, hangingTransport)

    const open = transport.open()
    worker.dispatchEvent(new Event(type))

    await expect(open).rejects.toMatchObject({ code: 'INTERNAL' })
    // 失敗の後の呼び出しも止まらない
    await expect(transport.preview(1, '{}', '{}')).rejects.toMatchObject({ code: 'INTERNAL' })
    await expect(transport.check(1, '{}', '{}')).rejects.toMatchObject({ code: 'INTERNAL' })
    await expect(transport.exportPdf(1, '{}', '{}')).rejects.toMatchObject({ code: 'INTERNAL' })
    await expect(transport.openMathRenderer()).rejects.toMatchObject({ code: 'INTERNAL' })
    await expect(transport.renderMath(1, '{}')).rejects.toMatchObject({ code: 'INTERNAL' })
    await expect(transport.engineVersion()).rejects.toMatchObject({ code: 'INTERNAL' })
    await expect(transport.checkMath('{}')).rejects.toMatchObject({ code: 'INTERNAL' })
  })

  it('失敗がなければ通路の結果をそのまま返す', async () => {
    const open = vi.fn<EngineTransport['open']>().mockResolvedValue(3)
    const transport = rejectOnWorkerFailure(new EventTarget(), { ...hangingTransport, open })

    await expect(transport.open()).resolves.toBe(3)
  })
})
