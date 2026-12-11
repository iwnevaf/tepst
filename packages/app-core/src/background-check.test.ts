// 初版: Codex / Sol 6.1 / 2026-11-17 (#124)
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { createBackgroundCheck } from './background-check'
import { SAMPLE_DOCUMENT } from './test-document'

import type { PreviewPage, TypesettingState } from './app-state'
import type { AssetStoreHandle, CheckResult, EngineApi, EngineSession, PreviewResult } from '@tepst/platform'

const deferred = <T>() => {
  let resolve!: (value: T) => void
  const promise = new Promise<T>((done) => {
    resolve = done
  })
  return { promise, resolve }
}

const fixture = () => {
  let state: TypesettingState = {
    pageCount: null,
    diagnostics: null,
    elapsedMs: null,
    isStale: true,
    isRunning: false,
    errorCode: null,
  }
  let document = SAMPLE_DOCUMENT
  let assets: AssetStoreHandle | null = null
  let isBlocked = false
  let isPreviewOpen = false
  let displayedPages: readonly PreviewPage[] = []
  const check = vi
    .fn<EngineSession['check']>()
    .mockImplementation((_doc, opts) =>
      Promise.resolve({ generation: opts.generation, pageCount: 2, diagnostics: [], elapsedMs: 12, usedAssets: [] }),
    )
  const close = vi.fn<EngineSession['close']>().mockResolvedValue()
  const preview = vi
    .fn<EngineSession['preview']>()
    .mockImplementation((_doc, { generation }) =>
      Promise.resolve({ generation, pages: [{ index: 0, hash: 'a', svg: '<svg/>' }], diagnostics: [], elapsedMs: 12 }),
    )
  const open = vi.fn<EngineApi['open']>().mockResolvedValue({ check, close, preview, exportPdf: vi.fn() })
  const queue = createBackgroundCheck(
    {
      open,
      openDocument: vi.fn(),
      writeDocument: vi.fn(),
      openMathRenderer: vi.fn(),
      checkMath: vi.fn(),
      engineVersion: vi.fn(),
    },
    {
      getInput: () => ({ document, assets }),
      isBlocked: () => isBlocked,
      isPreviewOpen: () => isPreviewOpen,
      getState: () => state,
      setState: (next, pages) => {
        state = next
        displayedPages = pages ?? displayedPages
      },
    },
  )
  return {
    queue,
    check,
    close,
    open,
    preview,
    getState: () => state,
    getPages: () => displayedPages,
    showPreview: (isOpen: boolean) => {
      isPreviewOpen = isOpen
      queue.modeChanged()
    },
    replace: (nextAssets: AssetStoreHandle) => {
      assets = nextAssets
      queue.reset()
    },
    edit: (title: string) => {
      document = { ...document, meta: { ...document.meta, title } }
      queue.changed()
    },
    block: (isValue: boolean) => {
      isBlocked = isValue
      queue.editorChanged()
    },
  }
}

beforeEach(() => {
  vi.useFakeTimers()
})
afterEach(() => {
  vi.useRealTimers()
})

// Promise の check と finally を終わらせる。タイマーは進めない。
const settle = async () => {
  await vi.advanceTimersByTimeAsync(0)
}

describe('裏の組版の最新優先キュー', () => {
  it('古い世代の差分を受け取り、最新の結果で省略されたページを復元してから表示する', async () => {
    const f = fixture()
    const first = deferred<PreviewResult>()
    const latest = deferred<PreviewResult>()
    f.preview.mockReturnValueOnce(first.promise).mockReturnValueOnce(latest.promise)
    f.showPreview(true)
    await settle()
    expect(f.preview.mock.calls[0]?.[1]).toEqual({ generation: 1, isFullRefresh: true })
    f.edit('途中')
    f.edit('最新')
    await settle()
    first.resolve({
      generation: 1,
      pages: [{ index: 0, hash: 'a', svg: 'ページ 1' }],
      diagnostics: [],
      elapsedMs: 10,
    })
    await settle()
    expect(f.getPages()).toEqual([])
    expect(f.preview.mock.calls[1]?.[1]).toEqual({ generation: 3, isFullRefresh: false })
    expect(f.preview.mock.calls[1]?.[0].meta.title).toBe('最新')
    latest.resolve({
      generation: 3,
      pages: [
        { index: 0, hash: 'a' },
        { index: 1, hash: 'b', svg: 'ページ 2' },
      ],
      diagnostics: [],
      elapsedMs: 12,
    })
    await settle()
    expect(f.getPages().map(({ svg }) => svg)).toEqual(['ページ 1', 'ページ 2'])
    expect(f.getState()).toMatchObject({ pageCount: 2, isStale: false })
    expect(f.check).not.toHaveBeenCalled()
    await f.queue.dispose()
  })

  it('閉じた後の結果を表示せず、再度開くときはその差分を利用する', async () => {
    const f = fixture()
    const pending = deferred<PreviewResult>()
    f.preview.mockReturnValueOnce(pending.promise)
    f.showPreview(true)
    await settle()
    f.showPreview(false)
    pending.resolve({
      generation: 1,
      pages: [{ index: 0, hash: 'a', svg: 'ページ 1' }],
      diagnostics: [],
      elapsedMs: 5,
    })
    await settle()
    expect(f.getPages()).toEqual([])
    expect(f.check).toHaveBeenCalledOnce()
    f.preview.mockResolvedValueOnce({ generation: 3, pages: [{ index: 0, hash: 'a' }], diagnostics: [], elapsedMs: 0 })
    f.showPreview(true)
    await settle()
    expect(f.getPages()).toEqual([{ index: 0, hash: 'a', svg: 'ページ 1' }])
    expect(f.open).toHaveBeenCalledOnce()
    await f.queue.dispose()
  })

  it('プレビューの組版失敗時は前のページを保ち、次の文書では全ページを取り直す', async () => {
    const f = fixture()
    f.showPreview(true)
    await settle()
    const oldPages = f.getPages()
    const diagnostics = [{ severity: 'error' as const, message: 'failed', hints: [] }]
    f.preview.mockResolvedValueOnce({ generation: 2, pages: [], diagnostics, elapsedMs: 7 })
    f.edit('組版エラー')
    expect(f.queue.hasCurrentDiagnostics()).toBe(false)
    await settle()
    expect(f.getPages()).toBe(oldPages)
    expect(f.getState()).toMatchObject({ pageCount: 1, diagnostics, isStale: true })
    expect(f.queue.hasCurrentDiagnostics()).toBe(true)
    f.replace({ id: 'new' })
    expect(f.getPages()).toEqual([])
    expect(f.queue.hasCurrentDiagnostics()).toBe(false)
    await settle()
    expect(f.preview.mock.lastCall?.[1].isFullRefresh).toBe(true)
    expect(f.close).toHaveBeenCalledOnce()
    await f.queue.dispose()
  })

  it('開いた直後に検査し、連続する編集は停止から 1 秒後の最新の文書だけを検査する', async () => {
    const f = fixture()
    f.queue.reset()
    await settle()
    expect(f.getState()).toMatchObject({ pageCount: 2, elapsedMs: 12, isStale: false })
    f.edit('先の編集')
    await vi.advanceTimersByTimeAsync(700)
    f.edit('最後の編集')
    expect(f.getState().isStale).toBe(true)
    await vi.advanceTimersByTimeAsync(999)
    expect(f.check).toHaveBeenCalledTimes(1)
    await vi.advanceTimersByTimeAsync(1)
    expect(f.check).toHaveBeenCalledTimes(2)
    expect(f.check.mock.lastCall?.[0].meta.title).toBe('最後の編集')
    expect(f.open).toHaveBeenCalledOnce()
    await f.queue.dispose()
    expect(f.close).toHaveBeenCalledOnce()
  })

  it('実行中の結果は捨て、待ち行列には最新の 1 件だけ残す', async () => {
    const f = fixture()
    const pending = deferred<CheckResult>()
    f.check.mockReturnValueOnce(pending.promise)
    f.queue.reset()
    await settle()
    const firstGeneration = f.check.mock.calls[0]?.[1].generation ?? 0
    f.edit('2')
    await vi.advanceTimersByTimeAsync(1000)
    f.edit('3')
    await vi.advanceTimersByTimeAsync(1000)
    expect(f.check).toHaveBeenCalledOnce()
    pending.resolve({ generation: firstGeneration, pageCount: 99, diagnostics: [], elapsedMs: 99 })
    await settle()
    expect(f.check).toHaveBeenCalledTimes(2)
    expect(f.check.mock.lastCall?.[0].meta.title).toBe('3')
    expect(f.getState().pageCount).toBe(2)
    await f.queue.dispose()
  })

  it('文書が替わっても実行中の検査を待ち、旧セッションを閉じてから最新のファイルで検査する', async () => {
    const f = fixture()
    const pending = deferred<CheckResult>()
    const closing = deferred<undefined>()
    const firstFile = { id: 'old', name: 'sample.tepst' }
    const latestAssets = { id: 'latest' }
    f.check.mockReturnValueOnce(pending.promise)
    f.close.mockReturnValueOnce(closing.promise)
    f.queue.reset()
    await settle()
    const firstGeneration = f.check.mock.calls[0]?.[1].generation ?? 0

    f.replace(firstFile)
    f.replace(latestAssets)
    expect(f.close).not.toHaveBeenCalled()
    expect(f.open).toHaveBeenCalledExactlyOnceWith()

    pending.resolve({
      generation: firstGeneration,
      diagnostics: [{ severity: 'error', message: '画像が見つかりません', hints: [] }],
      elapsedMs: 99,
    })
    await settle()
    expect(f.close).toHaveBeenCalledOnce()
    expect(f.getState()).toMatchObject({ diagnostics: null, pageCount: null, elapsedMs: null })
    expect(f.open).toHaveBeenCalledTimes(1)

    const nextCheck = vi.fn<EngineSession['check']>((_doc, { generation }) =>
      Promise.resolve({ generation, diagnostics: [], pageCount: 2, elapsedMs: 12 }),
    )
    const nextClose = vi.fn<EngineSession['close']>().mockResolvedValue()
    f.open.mockResolvedValueOnce({ check: nextCheck, close: nextClose, preview: vi.fn(), exportPdf: vi.fn() })
    closing.resolve(undefined)
    await settle()
    expect(f.open.mock.calls).toEqual([[], [{ assets: latestAssets }]])
    expect(f.check).toHaveBeenCalledOnce()
    expect(nextCheck).toHaveBeenCalledOnce()
    expect(nextClose).not.toHaveBeenCalled()
    expect(f.getState()).toMatchObject({ diagnostics: [], pageCount: 2, isStale: false })
    await f.queue.dispose()
    expect(f.close).toHaveBeenCalledOnce()
    expect(nextClose).toHaveBeenCalledOnce()
  })

  it('準備中に文書が替わったら古い check は呼ばず、次の検査が保留中でも閉じる', async () => {
    const f = fixture()
    const pending = deferred<EngineSession>()
    f.open.mockReturnValueOnce(pending.promise)
    const pendingClose = vi.fn<EngineSession['close']>().mockRejectedValue(new Error('failed'))
    const assets = { id: 'next' }
    f.queue.reset()
    await settle()
    f.block(true)
    f.replace(assets)
    pending.resolve({ check: f.check, close: pendingClose, preview: vi.fn(), exportPdf: vi.fn() })
    await settle()

    expect(pendingClose).toHaveBeenCalledOnce()
    expect(f.getState().errorCode).toBeNull()
    expect(f.check).not.toHaveBeenCalled()
    expect(f.open).toHaveBeenCalledTimes(1)

    f.block(false)
    await vi.advanceTimersByTimeAsync(1000)
    expect(f.open).toHaveBeenLastCalledWith({ assets })
    expect(f.check).toHaveBeenCalledOnce()
    await f.queue.dispose()
    expect(pendingClose).toHaveBeenCalledOnce()
    expect(f.close).toHaveBeenCalledOnce()
  })

  it('実行中でも次の編集から 1 秒経つまでは後続を始めない', async () => {
    const f = fixture()
    const pending = deferred<CheckResult>()
    f.check.mockReturnValueOnce(pending.promise)
    f.queue.reset()
    await settle()
    f.edit('new')
    pending.resolve({ generation: 1, pageCount: 99, diagnostics: [], elapsedMs: 99 })
    await settle()
    expect(f.getState().pageCount).toBeNull()
    expect(f.check).toHaveBeenCalledOnce()
    await vi.advanceTimersByTimeAsync(1000)
    expect(f.check).toHaveBeenCalledTimes(2)
    await f.queue.dispose()
  })

  it('失敗しても前のページ数を保ち、診断と時間を更新して古い印を残す', async () => {
    const f = fixture()
    f.queue.reset()
    await settle()
    const diagnostics = [{ severity: 'error' as const, message: 'failed', hints: [] }]
    f.check.mockImplementationOnce((_doc, opts) =>
      Promise.resolve({ generation: opts.generation, diagnostics, elapsedMs: 7 }),
    )
    f.edit('bad')
    await vi.advanceTimersByTimeAsync(1000)
    expect(f.getState()).toMatchObject({ pageCount: 2, diagnostics, elapsedMs: 7, isStale: true })
    await f.queue.dispose()
  })

  it('初回の失敗はページ数が不明で、次の文書へ前の値を持ち越さない', async () => {
    const f = fixture()
    f.queue.reset()
    await settle()
    f.check.mockImplementationOnce((_doc, opts) =>
      Promise.resolve({ generation: opts.generation, diagnostics: [], elapsedMs: 3 }),
    )
    f.queue.reset()
    expect(f.getState()).toMatchObject({ pageCount: null, diagnostics: null, elapsedMs: null })
    await settle()
    expect(f.getState()).toMatchObject({ pageCount: null, isStale: true })
    await f.queue.dispose()
  })

  it('変換や通知待ちの間は呼ばず、終了して 1 秒経ったら再開する', async () => {
    const f = fixture()
    f.queue.reset()
    await settle()
    f.edit('pending')
    await vi.advanceTimersByTimeAsync(500)
    f.block(true)
    await vi.advanceTimersByTimeAsync(5000)
    expect(f.check).toHaveBeenCalledOnce()
    f.block(false)
    await vi.advanceTimersByTimeAsync(999)
    expect(f.check).toHaveBeenCalledOnce()
    await vi.advanceTimersByTimeAsync(1)
    expect(f.check).toHaveBeenCalledTimes(2)
    await f.queue.dispose()
  })

  it('失敗した open は次の編集で開き直す', async () => {
    const f = fixture()
    f.open.mockRejectedValueOnce({ code: 'IO', message: 'failed' })
    f.queue.reset()
    await settle()
    expect(f.getState().errorCode).toBe('IO')
    f.edit('retry')
    await vi.advanceTimersByTimeAsync(1000)
    expect(f.open).toHaveBeenCalledTimes(2)
    expect(f.getState()).toMatchObject({ errorCode: null, pageCount: 2, isStale: false })
    await f.queue.dispose()
  })

  it('open を待つ間に変換が始まったら check せず、確定後に再開する', async () => {
    const f = fixture()
    const pending = deferred<EngineSession>()
    f.open.mockReturnValueOnce(pending.promise)
    f.queue.reset()
    await settle()
    f.block(true)
    pending.resolve({ check: f.check, close: f.close, preview: vi.fn(), exportPdf: vi.fn() })
    await vi.advanceTimersByTimeAsync(5000)
    expect(f.check).not.toHaveBeenCalled()
    f.block(false)
    await vi.advanceTimersByTimeAsync(1000)
    expect(f.check).toHaveBeenCalledOnce()
    await f.queue.dispose()
  })

  it('check の拒否を通知し、同じセッションで次の編集を検査できる', async () => {
    const f = fixture()
    f.check.mockRejectedValueOnce(new Error('failed'))
    f.queue.reset()
    await settle()
    expect(f.getState()).toMatchObject({ errorCode: 'INTERNAL', pageCount: null, isStale: true, isRunning: false })
    f.edit('retry')
    await vi.advanceTimersByTimeAsync(1000)
    expect(f.getState().pageCount).toBe(2)
    expect(f.open).toHaveBeenCalledOnce()
    await f.queue.dispose()
  })

  it('終了は実行中の処理を待って閉じ、後続の要求や結果を通知しない', async () => {
    const f = fixture()
    const pending = deferred<CheckResult>()
    f.check.mockReturnValueOnce(pending.promise)
    f.queue.reset()
    await settle()
    f.edit('pending')
    const before = f.getState()
    const disposed = f.queue.dispose()
    pending.resolve({ generation: 1, pageCount: 10, diagnostics: [], elapsedMs: 1 })
    await disposed
    await vi.advanceTimersByTimeAsync(5000)
    f.queue.reset()
    expect(f.check).toHaveBeenCalledOnce()
    expect(f.getState()).toBe(before)
    expect(f.close).toHaveBeenCalledOnce()
  })
})
