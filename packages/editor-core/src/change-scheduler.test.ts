// 初版: Claude Code / claude-opus-5-5 / 2026-11-03 (#111)
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { createChangeScheduler } from './change-scheduler'

import type { FlushInfo } from './change-scheduler'

const DELAY_MS = 150

/** ProseMirror の `view.composing` を模した値を持つ scheduler */
const createFixture = () => {
  let isViewComposing = false
  const onFlush = vi.fn<(info: FlushInfo) => void>()
  const scheduler = createChangeScheduler({ delayMs: DELAY_MS, isViewComposing: () => isViewComposing, onFlush })
  /** ProseMirror と同じく、compositionstart で `view.composing` が立つ */
  const startComposition = (): void => {
    isViewComposing = true
    scheduler.handleCompositionStart()
  }
  const endComposition = (): void => {
    scheduler.handleCompositionEnd()
    isViewComposing = false
  }
  return { scheduler, onFlush, startComposition, endComposition }
}

beforeEach(() => {
  vi.useFakeTimers()
})

afterEach(() => {
  vi.useRealTimers()
})

describe('createChangeScheduler', () => {
  it('変更が止まってから 150ms 後に 1 回だけ流す', () => {
    const { scheduler, onFlush } = createFixture()

    scheduler.handleUpdate()
    vi.advanceTimersByTime(100)
    scheduler.handleUpdate()
    vi.advanceTimersByTime(149)
    expect(onFlush).not.toHaveBeenCalled()

    vi.advanceTimersByTime(1)
    expect(onFlush).toHaveBeenCalledExactlyOnceWith({ isAfterComposition: false })
  })

  it('流していない変更があるかを返す', () => {
    const { scheduler } = createFixture()
    expect(scheduler.hasPending()).toBe(false)

    scheduler.handleUpdate()
    expect(scheduler.hasPending()).toBe(true)

    vi.advanceTimersByTime(DELAY_MS)
    expect(scheduler.hasPending()).toBe(false)

    scheduler.handleUpdate()
    scheduler.discard()
    expect(scheduler.hasPending()).toBe(false)
  })

  it('変換中の変更は流さず、compositionend から 150ms 後に 1 回だけ流す（観測 1・2）', () => {
    const { scheduler, onFlush, startComposition, endComposition } = createFixture()

    startComposition()
    scheduler.handleUpdate()
    scheduler.handleUpdate()
    vi.advanceTimersByTime(1000)
    expect(onFlush).not.toHaveBeenCalled()

    // 確定の transaction が compositionend より前に composing=true のまま来る
    scheduler.handleUpdate()
    endComposition()
    vi.advanceTimersByTime(DELAY_MS)

    expect(onFlush).toHaveBeenCalledExactlyOnceWith({ isAfterComposition: true })
  })

  it('タイマーより先に次の変換が始まったら、その時点で前の確定を流す（観測 2）', () => {
    const { scheduler, onFlush, startComposition, endComposition } = createFixture()

    startComposition()
    scheduler.handleUpdate()
    endComposition()
    vi.advanceTimersByTime(50)
    startComposition()
    expect(onFlush).toHaveBeenCalledExactlyOnceWith({ isAfterComposition: true })

    scheduler.handleUpdate()
    endComposition()
    vi.advanceTimersByTime(DELAY_MS)
    expect(onFlush).toHaveBeenCalledTimes(2)
  })

  it('変換の前に打った変更は、compositionstart で変換と分けて流す', () => {
    const { scheduler, onFlush, startComposition } = createFixture()

    scheduler.handleUpdate()
    startComposition()

    expect(onFlush).toHaveBeenCalledExactlyOnceWith({ isAfterComposition: false })
  })

  it('compositionend が届かなくても、変換中でない input で保留を解く（観測 4）', () => {
    const { scheduler, onFlush, startComposition } = createFixture()

    startComposition()
    scheduler.handleUpdate()
    // 変換中の input は保留を解かない
    scheduler.handleInputSignal(true)
    vi.advanceTimersByTime(1000)
    expect(onFlush).not.toHaveBeenCalled()

    // view.composing は true のまま残っている
    scheduler.handleInputSignal(false)
    vi.advanceTimersByTime(DELAY_MS)
    expect(onFlush).toHaveBeenCalledExactlyOnceWith({ isAfterComposition: true })

    scheduler.handleUpdate()
    vi.advanceTimersByTime(DELAY_MS)
    expect(onFlush).toHaveBeenCalledTimes(2)
  })

  it('isComposing は view.composing と自前の印の両方が変換中のときだけ true になる', () => {
    const { scheduler, startComposition } = createFixture()
    expect(scheduler.isComposing()).toBe(false)

    startComposition()
    expect(scheduler.isComposing()).toBe(true)

    // view.composing が残っていても、変換中でないイベントを受けたら変換中でない（観測 4）
    scheduler.handleInputSignal(false)
    expect(scheduler.isComposing()).toBe(false)
  })

  it('compositionupdate で、誤って下ろした変換中の印を立て直す', () => {
    const { scheduler, onFlush, startComposition, endComposition } = createFixture()

    startComposition()
    scheduler.handleInputSignal(false)
    scheduler.handleCompositionUpdate()
    scheduler.handleUpdate()
    vi.advanceTimersByTime(1000)
    expect(onFlush).not.toHaveBeenCalled()

    endComposition()
    vi.advanceTimersByTime(DELAY_MS)
    expect(onFlush).toHaveBeenCalledExactlyOnceWith({ isAfterComposition: true })
  })

  it('discard は待っている変更を捨て、タイマーが発火しても流さない', () => {
    const { scheduler, onFlush, startComposition, endComposition } = createFixture()

    startComposition()
    scheduler.handleUpdate()
    scheduler.discard()
    endComposition()
    vi.advanceTimersByTime(DELAY_MS)
    scheduler.flush(true)

    expect(onFlush).not.toHaveBeenCalled()
  })

  it('flush は待っている変更をすぐに流し、変換中は流さない', () => {
    const { scheduler, onFlush, startComposition, endComposition } = createFixture()

    scheduler.flush()
    expect(onFlush).not.toHaveBeenCalled()

    scheduler.handleUpdate()
    scheduler.flush()
    expect(onFlush).toHaveBeenCalledOnce()
    vi.advanceTimersByTime(DELAY_MS)
    expect(onFlush).toHaveBeenCalledOnce()

    startComposition()
    scheduler.handleUpdate()
    scheduler.flush()
    expect(onFlush).toHaveBeenCalledOnce()

    scheduler.flush(true)
    expect(onFlush).toHaveBeenCalledTimes(2)
    endComposition()
  })

  it('dispose の後はタイマーが発火しても流さない', () => {
    const { scheduler, onFlush } = createFixture()

    scheduler.handleUpdate()
    scheduler.dispose()
    vi.advanceTimersByTime(DELAY_MS)

    expect(onFlush).not.toHaveBeenCalled()
  })
})
