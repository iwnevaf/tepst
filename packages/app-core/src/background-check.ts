// 初版: Codex / Sol 6.1 / 2026-11-17 (#124)

import { isErrorCode, isTepstError } from '@tepst/platform'

import type { PreviewPage, TypesettingState } from './app-state'
import type { AssetStoreHandle, EngineApi, EngineSession, TepstDocument } from '@tepst/platform'

const IDLE_DELAY_MS = 1000

interface BackgroundCheckOptions {
  readonly getInput: () => { readonly document: TepstDocument; readonly assets: AssetStoreHandle | null }
  readonly isBlocked: () => boolean
  readonly isPreviewOpen: () => boolean
  readonly getState: () => TypesettingState
  readonly setState: (state: TypesettingState, pages?: readonly PreviewPage[]) => void
}

interface BackgroundCheck {
  readonly changed: () => void
  readonly modeChanged: () => void
  readonly reset: () => void
  readonly editorChanged: () => void
  readonly hasCurrentDiagnostics: () => boolean
  readonly dispose: () => Promise<void>
}

/** 最新の要求だけを残す。実行中の組版は中断せず、世代の古い結果を画面に出さない（02 §4） */
export const createBackgroundCheck = (engine: EngineApi, options: BackgroundCheckOptions): BackgroundCheck => {
  let generation = 0
  let timer: ReturnType<typeof setTimeout> | undefined
  // 編集による結果の世代とは別に、セッションの開き直しを追う。
  let sessionGeneration = 0
  let session: { readonly generation: number; readonly opened: EngineSession } | undefined
  // 表示中のページとは別に、エンジンが次の差分の基準にするページを持つ。
  let receivedPages: readonly PreviewPage[] = []
  let running: Promise<void> | undefined
  let isReady = false
  let isDisposed = false
  // プレビューのページが古い状態でも、診断は現在の文書から得られる（コンパイル失敗時）。
  let diagnosticDocument: TepstDocument | undefined

  const clearTimer = (): void => {
    clearTimeout(timer)
    timer = undefined
  }

  const publish = (patch: Partial<TypesettingState>, pages?: readonly PreviewPage[]): void => {
    if (!isDisposed) options.setState({ ...options.getState(), ...patch }, pages)
  }

  const isStopped = (): boolean => isDisposed

  const closeSession = async (): Promise<void> => {
    const current = session
    session = undefined
    try {
      await current?.opened.close()
    } catch {
      // 旧セッションの終了時の失敗は、現在の文書には通知しない。
    }
  }

  const drain = (): void => {
    if (isDisposed || running !== undefined) return
    // open・check が終わってから閉じる。次の検査が保留中でも先に閉じる。
    if (session !== undefined && session.generation !== sessionGeneration) {
      running = (async () => {
        await Promise.resolve()
        await closeSession()
        running = undefined
        drain()
      })()
      return
    }
    if (!isReady || options.isBlocked()) return
    isReady = false
    const requestedGeneration = generation
    const requestedSessionGeneration = sessionGeneration
    const isPreview = options.isPreviewOpen()
    const isLatest = (): boolean => requestedGeneration === generation && !isStopped() && !options.isBlocked()
    running = (async () => {
      // 同期的な open の例外でも running を設定してから finally に入る。
      await Promise.resolve()
      try {
        if (isStopped() || requestedGeneration !== generation) return
        // 置き場が替わるときは、状態を公開する前に旧結果を消し、ここで更新済みの値を取る。
        const { document, assets } = options.getInput()
        session ??= {
          generation: requestedSessionGeneration,
          opened: await (assets === null ? engine.open() : engine.open({ assets })),
        }
        const { opened } = session
        // セッションの準備を待つ間に変換が始まったときも呼ばない。
        if (!isLatest()) return
        const result = isPreview
          ? await opened.preview(document, {
              generation: requestedGeneration,
              isFullRefresh: receivedPages.length === 0,
            })
          : await opened.check(document, { generation: requestedGeneration })
        let pages: readonly PreviewPage[] | undefined
        let pageCount: number | undefined
        if ('pages' in result) {
          if (requestedSessionGeneration !== sessionGeneration || isStopped()) return
          if (result.generation !== requestedGeneration) {
            receivedPages = []
            return
          }
          // コンパイルに失敗したときは空で返り、エンジンも前の差分の基準を保つ。
          if (result.pages.length > 0) {
            pages = result.pages.map(({ index, hash, svg }) => {
              const previous = receivedPages[index]
              if (svg !== undefined) return { index, hash, svg }
              if (previous?.hash === hash) return previous
              throw new Error('プレビューの差分に対応するページがありません')
            })
            receivedPages = pages
            pageCount = pages.length
          }
        } else {
          pageCount = result.pageCount
        }
        if (!isLatest() || result.generation !== requestedGeneration) return
        diagnosticDocument = document
        publish(
          {
            pageCount: pageCount ?? options.getState().pageCount,
            diagnostics: result.diagnostics,
            elapsedMs: result.elapsedMs,
            isStale: pageCount === undefined,
            errorCode: null,
          },
          pages,
        )
      } catch (error: unknown) {
        // open の失敗後は次の要求で開き直す。check の失敗なら既存のセッションを再利用する。
        if (isPreview && requestedSessionGeneration === sessionGeneration) receivedPages = []
        if (!isLatest()) return
        diagnosticDocument = undefined
        publish({
          isStale: true,
          diagnostics: [],
          errorCode: isTepstError(error) && isErrorCode(error.code) ? error.code : 'INTERNAL',
        })
      } finally {
        running = undefined
        publish({ isRunning: false })
        drain()
      }
    })()
    publish({ isRunning: true })
  }

  const schedule = (): void => {
    clearTimer()
    timer = setTimeout(
      () => {
        timer = undefined
        isReady = true
        drain()
      },
      options.isPreviewOpen() ? 0 : IDLE_DELAY_MS,
    )
  }

  const changed = (): void => {
    if (isDisposed) return
    generation = (generation + 1) >>> 0
    diagnosticDocument = undefined
    isReady = false
    publish({ isStale: true })
    schedule()
  }

  return {
    changed,
    modeChanged: (): void => {
      if (isDisposed) return
      clearTimer()
      generation = (generation + 1) >>> 0
      isReady = true
      publish({ isStale: true })
      drain()
    },
    /** 文書や置き場が替わったら、前の結果を消し、新しいセッションで検査する */
    reset: (): void => {
      if (isDisposed) return
      clearTimer()
      generation = (generation + 1) >>> 0
      sessionGeneration += 1
      receivedPages = []
      diagnosticDocument = undefined
      publish({ pageCount: null, diagnostics: null, elapsedMs: null, isStale: true, errorCode: null }, [])
      isReady = true
      drain()
    },
    editorChanged: (): void => {
      if (isDisposed) return
      if (options.isBlocked()) {
        // 正本への 150ms の通知待ち・IME 中でも、前の結果は既に古い。
        changed()
      } else if (isReady) {
        // 変換の終了後にも idle の時間を置く。
        isReady = false
        schedule()
      }
    },
    hasCurrentDiagnostics: () =>
      !isDisposed && !options.isBlocked() && diagnosticDocument === options.getInput().document,
    dispose: async (): Promise<void> => {
      isDisposed = true
      clearTimer()
      await running
      await closeSession()
    },
  }
}
