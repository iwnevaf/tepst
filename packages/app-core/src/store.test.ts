// 初版: Claude Code / claude-opus-5-5 / 2026-10-31 (#25)
import { describe, expect, it, vi } from 'vitest'

import { createStore } from './store'

describe('createStore', () => {
  it('setState でスナップショットが替わり、購読者に通知する', () => {
    const store = createStore(1)
    const listener = vi.fn()
    store.subscribe(listener)

    store.setState(2)

    expect(store.getSnapshot()).toBe(2)
    expect(listener).toHaveBeenCalledOnce()
  })

  it('購読を解除すると通知しない', () => {
    const store = createStore(1)
    const listener = vi.fn()
    const unsubscribe = store.subscribe(listener)

    unsubscribe()
    store.setState(2)

    expect(listener).not.toHaveBeenCalled()
  })

  it('通知の途中で購読を解除しても、残りの購読者に通知する', () => {
    const store = createStore(1)
    const second = vi.fn()
    const unsubscribeFirst = store.subscribe(() => {
      unsubscribeFirst()
    })
    store.subscribe(second)

    store.setState(2)

    expect(second).toHaveBeenCalledOnce()
  })
})
