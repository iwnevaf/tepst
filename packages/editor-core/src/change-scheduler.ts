// 初版: Claude Code / claude-opus-5-5 / 2026-11-03 (#111)

/** 文書変更の通知を debounce し、IME の変換中は止める（04 §6・§6.1） */
export interface ChangeScheduler {
  /** エディタの文書が変わった（Tiptap の `update`） */
  handleUpdate: () => void
  handleCompositionStart: () => void
  /** 変換が続いている。誤って下ろした変換中の印を立て直す */
  handleCompositionUpdate: () => void
  handleCompositionEnd: () => void
  /**
   * 変換中かどうかがわかるイベント（`input`・`keydown`・`blur`）。`isComposing` はイベントから見た値。
   * 変換中でないイベントを受けたら、`compositionend` が届かなかったとみなす（観測 4）
   */
  handleInputSignal: (isComposing: boolean) => void
  /** 変換中か。Undo などの操作も、通知と同じ判定で変換中かを決める */
  isComposing: () => boolean
  /**
   * 待っている変更をすぐに流す。変換中は流さない（未確定の文字列を正本に入れない）。
   * `isForced` のときは変換中でも流す（エディタを取り外すときに変更を失わないため）。
   */
  flush: (isForced?: boolean) => void
  /** まだ流していない変更があるか（Undo の Action が実行できるかの判定に使う） */
  hasPending: () => boolean
  /** 待っている変更を捨てる。外から文書を替えて、エディタの内容を作り直したときに使う */
  discard: () => void
  dispose: () => void
}

export interface FlushInfo {
  /** 変換中に起きた変更を含む。IME の確定 1 回を Undo の 1 段にするために使う */
  readonly isAfterComposition: boolean
}

export interface ChangeSchedulerOptions {
  readonly delayMs: number
  /** ProseMirror の `view.composing` */
  readonly isViewComposing: () => boolean
  readonly onFlush: (info: FlushInfo) => void
}

/**
 * 変換中かどうかは、ProseMirror の `view.composing` と、composition のイベントから持つ自前の印の両方で判定する。
 *
 * - 変換中の transaction も文書を変えるので、`update` の有無ではなく `view.composing` を見る（04 §6.1 の観測 1）。
 * - 確定の transaction は `composing=true` のまま来ることがあるので、変換中の変更は保留し、
 *   `compositionend` を起点に流す。次の `compositionstart` がタイマーより先に来たら、その時点で流す（観測 2）。
 * - `compositionend` が届かず `view.composing` が `true` のまま残る場合に備えて、変換中でない `input`・`keydown`
 *   と `blur` を受けたら自前の印を下ろす（観測 4）。打鍵せずにマウスで操作した場合も `blur` で解ける。
 * - 印を誤って下ろしても（変換を残したままの `blur`、Android の `keydown` など）、変換が続いていれば
 *   次の `compositionupdate` で印を立て直す。両方が変換中のときだけ変換中とみなすので、印を下ろせば保留が解ける。
 */
export const createChangeScheduler = (options: ChangeSchedulerOptions): ChangeScheduler => {
  let timer: ReturnType<typeof setTimeout> | undefined
  let hasPending = false
  let hasCompositionChange = false
  let isInComposition = false

  const isComposing = (): boolean => isInComposition && options.isViewComposing()

  const clearTimer = (): void => {
    if (timer !== undefined) {
      clearTimeout(timer)
      timer = undefined
    }
  }

  const run = (): void => {
    clearTimer()
    const info: FlushInfo = { isAfterComposition: hasCompositionChange }
    hasPending = false
    hasCompositionChange = false
    options.onFlush(info)
  }

  const schedule = (): void => {
    clearTimer()
    timer = setTimeout(() => {
      timer = undefined
      // タイマーの間に次の変換が始まっていたら、その compositionend まで待つ
      if (hasPending && !isComposing()) {
        run()
      }
    }, options.delayMs)
  }

  return {
    handleUpdate: () => {
      hasPending = true
      if (isComposing()) {
        hasCompositionChange = true
        clearTimer()
        return
      }
      schedule()
    },
    handleCompositionStart: () => {
      // 変換の前の変更を、変換の変更と混ぜずに先に流す（観測 2）
      if (hasPending && !isComposing()) {
        run()
      }
      isInComposition = true
    },
    handleCompositionEnd: () => {
      isInComposition = false
      if (hasPending) {
        schedule()
      }
    },
    handleCompositionUpdate: () => {
      isInComposition = true
    },
    handleInputSignal: (isEventComposing) => {
      if (isEventComposing || !isInComposition) {
        return
      }
      // compositionend が届かなかったとみなす（観測 4）
      isInComposition = false
      if (hasPending) {
        schedule()
      }
    },
    flush: (isForced = false) => {
      if (hasPending && (isForced || !isComposing())) {
        run()
      }
    },
    isComposing,
    hasPending: () => hasPending,
    discard: () => {
      clearTimer()
      hasPending = false
      hasCompositionChange = false
    },
    dispose: () => {
      clearTimer()
      hasPending = false
      hasCompositionChange = false
    },
  }
}
