// 初版: Claude Code / Opus 5.5 / 2026-11-20 (#284)

import { isErrorCode, isTepstError } from '@tepst/platform'

import type { MathEditingValue, MathPreviewState } from './app-state'
import type { MathMode, MathRenderRequest, MathRenderResult, MathStyle, MathSyntax } from '@tepst/platform'

/** 直前の組版がこれより長くかかったら（ミリ秒）、続く入力では待ってから組版する（04 §4.4） */
export const MATH_PREVIEW_SLOW_MS = 50
/** 遅い式で、最後の入力から組版までに待つ時間の上限（ミリ秒） */
export const MATH_PREVIEW_MAX_DELAY_MS = 300
/** 入力が止まったとみなす時間（ミリ秒）。それまでは直前の結果を残し、誤りと組版中を知らせない */
export const MATH_PREVIEW_SETTLE_MS = 300

const MATH_SYNTAXES: ReadonlySet<string> = new Set<MathSyntax>(['typst', 'latex', 'latex-gui'])

/** 画面（`packages/ui`）は `syntax` を文字列で渡すので、ここで確かめる（04 §4.4） */
export const isMathSyntax = (value: unknown): value is MathSyntax =>
  typeof value === 'string' && MATH_SYNTAXES.has(value)

interface MathPreviewOptions {
  /** 数式を組版する。アプリの `createCachedMathRenderer` の `render` を渡す */
  readonly render: (request: MathRenderRequest) => Promise<MathRenderResult>
  /** 組版するときの文書の見た目。要求を送るときに読む */
  readonly getStyle: () => MathStyle
  /** 表示する状態が替わったことを知らせる。古い要求の結果と、`stop` の後に届いた結果は知らせない */
  readonly publish: (preview: MathPreviewState) => void
}

interface MathPreviewUpdate {
  /** 編集部品が IME の変換中か。変換中は組版しない（変換の確定の `update` で組版する） */
  readonly isComposing: boolean
  /** 編集を開いたか。前の式の結果と組版の時間を忘れ、待たずに組版し、誤りもすぐに知らせる */
  readonly isImmediate?: boolean
}

interface MathPreview {
  /**
   * 値が替わったことを知らせ、すぐに表示する状態を返す。組版を待つ間は、直前の結果があればそれを、無ければ `pending` を返す。
   * 前の要求と待ちは捨てる。結果は後で `publish` に届く
   */
  readonly update: (value: MathEditingValue, mode: MathMode, options: MathPreviewUpdate) => MathPreviewState
  /** 編集を閉じた。待ちを止め、届いていない結果を捨てる */
  readonly stop: () => void
}

interface Request {
  readonly generation: number
  readonly session: number
  readonly value: MathEditingValue
  readonly mode: MathMode
}

const toPreview = (result: MathRenderResult): MathPreviewState =>
  result.type === 'rendered'
    ? {
        status: 'rendered',
        svg: result.svg,
        widthPt: result.widthPt,
        heightPt: result.heightPt,
        baselinePt: result.baselinePt,
      }
    : { status: 'failed', diagnostics: result.diagnostics, errorCode: null }

/**
 * 編集中の数式の組版をまとめる（04 §4.4）。
 * - 入力のたびに組版する。同時に走る組版は 1 つまでで、その間の入力は最後の 1 つだけを覚えておき、終わったら組版する。
 *   実行中の組版は中断できず、描画器のキュー（`createCachedMathRenderer`）は要求を捨てないので、ここで溜めない
 * - 直前の組版が遅く、入力が続いているときだけ、その時間（上限あり）を待つ
 * - 各要求に世代の番号を付け、新しい入力や `stop` の後に届いた結果は捨てる
 * - 成功した結果はすぐに知らせる。打鍵のたびに表示が切り替わらないよう、誤りと組版中は入力が止まってから知らせる
 */
export const createMathPreview = (options: MathPreviewOptions): MathPreview => {
  let generation = 0
  /** 編集ごとの番号。前の編集の組版の時間を、次の編集に使わないために見分ける */
  let session = 0
  let isRunning = false
  let next: Request | undefined
  let delayTimer: ReturnType<typeof setTimeout> | undefined
  let settleTimer: ReturnType<typeof setTimeout> | undefined
  let isSettled = false
  /** 表示している結果。`pending` と `none` の間は無い */
  let shown: MathPreviewState | undefined
  /** 今の値の誤り。入力が止まるまで知らせずに持つ */
  let withheld: MathPreviewState | undefined
  let lastDurationMs = 0
  let lastInputAt = -Infinity

  const clearTimers = (): void => {
    clearTimeout(delayTimer)
    clearTimeout(settleTimer)
    delayTimer = undefined
    settleTimer = undefined
  }

  const invalidate = (): void => {
    clearTimers()
    generation = (generation + 1) >>> 0
    next = undefined
    withheld = undefined
  }

  const startSession = (): void => {
    session = (session + 1) >>> 0
    shown = undefined
    lastDurationMs = 0
    lastInputAt = -Infinity
  }

  const show = (preview: MathPreviewState): void => {
    shown = preview
    clearTimeout(settleTimer)
    settleTimer = undefined
    options.publish(preview)
  }

  const run = async (request: Request): Promise<void> => {
    isRunning = true
    const startedAt = performance.now()
    const { value, mode } = request
    let preview: MathPreviewState
    try {
      preview = toPreview(
        await options.render({ src: value.src, syntax: value.syntax, mode, style: options.getStyle() }),
      )
    } catch (error: unknown) {
      // 式の誤りは `failed` の結果で返るので、ここに来るのはエンジン自体の失敗だけ（04 §3.2）
      preview = {
        status: 'failed',
        diagnostics: [],
        errorCode: isTepstError(error) && isErrorCode(error.code) ? error.code : 'INTERNAL',
      }
    }
    isRunning = false
    // 描画器のキューや Worker で待った時間も含む。待たされるときも、続けて送らないほうがよい
    if (request.session === session) lastDurationMs = performance.now() - startedAt
    if (request.generation === generation) {
      if (preview.status === 'rendered' || isSettled) show(preview)
      else withheld = preview
    }
    // 待ちの途中（`delayTimer`）の要求は `next` に入っていないので、ここでは始めない
    startNext()
  }

  const startNext = (): void => {
    if (isRunning || next === undefined) return
    const request = next
    next = undefined
    void run(request)
  }

  const schedule = (request: Request, delayMs: number): void => {
    const enqueue = (): void => {
      delayTimer = undefined
      next = request
      startNext()
    }
    if (delayMs > 0) delayTimer = setTimeout(enqueue, delayMs)
    else enqueue()
  }

  /** 入力が止まった。待たせていた誤りか、まだ結果が無ければ組版中を知らせる */
  const handleSettled = (): void => {
    settleTimer = undefined
    isSettled = true
    if (withheld !== undefined) {
      show(withheld)
      withheld = undefined
    } else if (shown !== undefined) {
      shown = undefined
      options.publish({ status: 'pending' })
    }
  }

  return {
    update: (value, mode, { isComposing, isImmediate = false }) => {
      invalidate()
      if (isImmediate) startSession()
      const now = performance.now()
      const sinceLastInputMs = now - lastInputAt
      lastInputAt = now
      // 空の式は組版しない（本文の NodeView も空のソースを表示するだけ）
      if (value.src === '' || isComposing) {
        shown = undefined
        return { status: value.src === '' ? 'none' : 'pending' }
      }
      isSettled = isImmediate
      if (!isImmediate) settleTimer = setTimeout(handleSettled, MATH_PREVIEW_SETTLE_MS)
      const delayMs = lastDurationMs > MATH_PREVIEW_SLOW_MS ? Math.min(lastDurationMs, MATH_PREVIEW_MAX_DELAY_MS) : 0
      // 入力が途切れていれば待たない。遅い式でも、1 回だけの入力の結果は早く出す
      schedule({ generation, session, value, mode }, sinceLastInputMs < delayMs ? delayMs : 0)
      return shown ?? { status: 'pending' }
    },
    stop: () => {
      invalidate()
      startSession()
    },
  }
}
