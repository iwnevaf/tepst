// 初版: Claude Code / claude-opus-5-5 / 2026-10-31 (#25)

/** 購読をやめる関数 */
export type Unsubscribe = () => void

/**
 * 読み取り専用の状態。UI フレームワーク側のアダプタ（Vue の `shallowRef` など）から購読する（ADR-0007）。
 * スナップショットは差し替えるだけで書き換えないので、`===` で変化を判定できる。
 */
export interface ReadableStore<T> {
  getSnapshot: () => T
  subscribe: (listener: () => void) => Unsubscribe
}

/** app-core の中だけで使う、書き込みもできる store。UI には `ReadableStore` としてだけ渡す */
export interface WritableStore<T> extends ReadableStore<T> {
  setState: (next: T) => void
}

export const createStore = <T>(initial: T): WritableStore<T> => {
  let snapshot = initial
  const listeners = new Set<() => void>()
  return {
    getSnapshot: () => snapshot,
    subscribe: (listener) => {
      listeners.add(listener)
      return () => {
        listeners.delete(listener)
      }
    },
    setState: (next) => {
      snapshot = next
      // 通知の途中で購読の解除があっても残りの通知が崩れないように、写しを回す
      for (const listener of [...listeners]) {
        listener()
      }
    },
  }
}
