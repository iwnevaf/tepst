// 初版: Claude Code / claude-opus-5-5 / 2026-11-03 (#111)

import { isSameDocumentContent, normalizeDocument } from './tiptap-adapter'

import type { AssetStoreHandle, FileHandle, TepstDocument } from '@tepst/platform'

/** 購読をやめる関数 */
export type Unsubscribe = () => void

/** 同じ文書を再度開いたときも、エディタに文書を読み直させる */
type LoadInfo = 'load' | undefined

/**
 * 構造化エディタ（Tiptap）の選択範囲。ProseMirror の文書の中の位置で表す。
 * Undo/Redo で文書と一緒に戻すために、履歴の各段に持たせる。
 */
export interface EditorSelection {
  readonly anchor: number
  readonly head: number
  readonly kind?: 'text' | 'cell'
}

/** 文書の状態（04 §4.2）。スナップショットは差し替えるだけで書き換えないので、`===` で変化を判定できる */
export interface DocState {
  /** 正本の文書（ADR-0005） */
  readonly document: TepstDocument
  /**
   * エディタが復元すべき選択範囲。`commit` は渡された編集後の選択範囲、`undo` は取り消した段の編集前の選択範囲、
   * `redo` はやり直した段の編集後の選択範囲、`load` は `undefined` である（prosemirror-history と同じ意味）
   */
  readonly selection: EditorSelection | undefined
  /** 今の文書のファイル。まだ保存していなければ `null` */
  readonly file: FileHandle | null
  /** 今の文書の画像などの置き場。新しい文書は、初めて画像を入れるか保存するまで `null`（`setAssets`） */
  readonly assets: AssetStoreHandle | null
  /**
   * 最後に開いた・保存した文書から、正規形（05 §4.2）で比べて内容が変わっているか（#193 の決定 7）、
   * 保存で書く画像を変えた（`markAssetsChanged`）か
   */
  readonly isDirty: boolean
  readonly canUndo: boolean
  readonly canRedo: boolean
}

export interface CommitOptions {
  /** 変更の後の選択範囲。Redo で復元する */
  readonly selection?: EditorSelection
  /**
   * 変更が始まる直前の選択範囲。Undo で復元する。前の変更とまとめた段では、最初の `commit` の値を保つ（後の値で上書きしない）。
   * 取れなかったときは省く（Undo で選択範囲を動かさない）
   */
  readonly selectionBefore?: EditorSelection
  /**
   * 前後の変更とまとめず、この変更だけで Undo の 1 段にする。
   * IME の確定 1 回を 1 段にするために使う（04 §6.1 の確定直後の Undo）。
   */
  readonly isIsolated?: boolean
}

/**
 * 文書状態のストア（04 §4.2）。UI フレームワークに依存しない。
 * エディタ（Tiptap・Phase 6 の WYSIWYG）は変更を `commit` で入れ、`subscribe` で外からの変更（Undo・開く）を受け取る。
 */
export interface DocStore {
  getSnapshot: () => DocState
  subscribe: (listener: (info: LoadInfo) => void) => Unsubscribe
  /** エディタで変えた文書を入れる。Redo の履歴は捨てる */
  commit: (document: TepstDocument, options?: CommitOptions) => void
  undo: () => void
  redo: () => void
  /** 新しい文書・開いた文書に替える。履歴を捨て、未保存でない状態にする */
  load: (document: TepstDocument, file: FileHandle | null, assets: AssetStoreHandle | null) => void
  /** 今の文書に置き場を結び付ける。文書・履歴・未保存の状態は変えない */
  setAssets: (assets: AssetStoreHandle) => void
  /**
   * 文書の中身は変えずに、保存で書く画像を変えたこと（使っていない画像の削除。#503）を記録し、未保存にする。
   * Undo の履歴には入れない。次の `markSaved`・`load` まで未保存のままにする
   */
  markAssetsChanged: () => void
  /**
   * `document` を、`assets` の置き場で `file` に保存したことを記録する。`file` への上書きは同じ置き場でしかできないので、
   * 2 つを必ず一緒に替える。`document` は書き出した文書（書き出す前に `getSnapshot` で得たもの）。
   * 書き出しを待つ間に編集が `commit` されても、その編集は未保存のまま残る。
   */
  markSaved: (file: FileHandle, document: TepstDocument, assets: AssetStoreHandle) => void
  /**
   * エディタがまだ `commit` していない変更（debounce の待ち）を、すぐに入れさせる。
   * 保存・出力の前に呼ぶ。Undo/Redo・`load` は自分で呼ぶ。この後の変更は Undo の別の段になる。
   */
  flush: () => void
  /** エディタが `flush` で呼ばれる関数を登録する。取り外すときに戻り値を呼ぶ */
  attachEditor: (flushPending: () => void) => Unsubscribe
}

/**
 * 保存（書き出し）する文書にする。エディタの正規形（05 §4.2）にし、空の文字ブロックを再帰的に落とす（#193 の決定 5）。
 * 開いた文書を編集せずに保存するときも、DocStore には開いたままの文書があるので、書き出す前に必ずこれを通す。
 * 保存の手順は「`flush()` → `toSavedDocument(getSnapshot().document)` を書き出す → `markSaved(file, 書き出した文書, 書き出した置き場)`」である
 */
export const toSavedDocument = (document: TepstDocument): TepstDocument => normalizeDocument(document)

export interface DocStoreOptions {
  /** 最初の文書。既定値はストアでは持たない（#161） */
  readonly document: TepstDocument
  readonly file?: FileHandle | null
  /** 最初の文書の置き場。`file` を渡すなら、そのファイルの置き場も渡す（上書きは同じ置き場でしかできない） */
  readonly assets?: AssetStoreHandle | null
  /** 今の時刻（ミリ秒）。テストで差し替える */
  readonly now?: () => number
}

interface HistoryEntry {
  readonly document: TepstDocument
  /** 編集後の選択範囲（Redo で復元する） */
  readonly selection: EditorSelection | undefined
  /** 編集前の選択範囲（Undo で復元する）。まとめた段では最初の `commit` の値 */
  readonly selectionBefore: EditorSelection | undefined
}

/**
 * この時間より短い間隔の変更は Undo の 1 段にまとめる。
 * エディタの通知は 150ms の debounce なので、打鍵ごとに段が分かれないように、それより長くする。
 * prosemirror-history の `newGroupDelay` の既定値と同じ値にした。
 */
const GROUP_DELAY_MS = 500

/** Undo できる段の上限。prosemirror-history の `depth` の既定値と同じ */
const MAX_UNDO_DEPTH = 100

export const createDocStore = (options: DocStoreOptions): DocStore => {
  const now = options.now ?? Date.now
  const listeners = new Set<(info: LoadInfo) => void>()
  const flushers = new Set<() => void>()

  let current: HistoryEntry = { document: options.document, selection: undefined, selectionBefore: undefined }
  let past: HistoryEntry[] = []
  let future: HistoryEntry[] = []
  let file: FileHandle | null = options.file ?? null
  let assets: AssetStoreHandle | null = options.assets ?? null
  let savedDocument: TepstDocument = options.document
  // 保存で書く画像を変えてから、まだ保存していないか（`markAssetsChanged`）
  let hasUnsavedAssetChanges = false
  // 直前の commit の段に、次の commit をまとめてよいか
  let isGroupOpen = false
  let lastCommitAt = Number.NEGATIVE_INFINITY
  // エディタが復元すべき選択範囲（`DocState.selection`）。段の `selection` とは別に、操作ごとに決める
  let restore: EditorSelection | undefined

  const toState = (): DocState => ({
    document: current.document,
    selection: restore,
    file,
    assets,
    isDirty: hasUnsavedAssetChanges || !isSameDocumentContent(current.document, savedDocument),
    canUndo: past.length > 0,
    canRedo: future.length > 0,
  })

  let snapshot = toState()

  const emit = (info?: LoadInfo): void => {
    snapshot = toState()
    // 通知の途中で購読の解除があっても残りの通知が崩れないように、写しを回す
    for (const listener of [...listeners]) {
      listener(info)
    }
  }

  const flush = (): void => {
    for (const flushPending of [...flushers]) {
      flushPending()
    }
    // flush の後の変更は別の段にする。保存の書き出しを待つ間の編集を、保存した文書の段にまとめないため
    isGroupOpen = false
  }

  return {
    getSnapshot: () => snapshot,
    subscribe: (listener) => {
      listeners.add(listener)
      return () => {
        listeners.delete(listener)
      }
    },
    commit: (document, commitOptions = {}) => {
      if (document === current.document) {
        return
      }
      const time = now()
      const isGrouped = isGroupOpen && commitOptions.isIsolated !== true && time - lastCommitAt < GROUP_DELAY_MS
      const next: HistoryEntry = {
        document,
        selection: commitOptions.selection,
        selectionBefore: isGrouped ? current.selectionBefore : commitOptions.selectionBefore,
      }
      if (!isGrouped) {
        past = [...past, current].slice(-MAX_UNDO_DEPTH)
      }
      current = next
      restore = next.selection
      future = []
      isGroupOpen = commitOptions.isIsolated !== true
      lastCommitAt = time
      emit()
    },
    undo: () => {
      flush()
      const previous = past.at(-1)
      if (previous === undefined) {
        return
      }
      past = past.slice(0, -1)
      future = [...future, current]
      // 取り消す段（今の段）の編集前の選択範囲を戻す
      restore = current.selectionBefore
      current = previous
      isGroupOpen = false
      emit()
    },
    redo: () => {
      flush()
      const next = future.at(-1)
      if (next === undefined) {
        return
      }
      future = future.slice(0, -1)
      past = [...past, current]
      current = next
      restore = next.selection
      isGroupOpen = false
      emit()
    },
    load: (document, nextFile, nextAssets) => {
      // 前の文書の待っている変更を、新しい文書の履歴に混ぜないために先に流す
      flush()
      current = { document, selection: undefined, selectionBefore: undefined }
      restore = undefined
      past = []
      future = []
      file = nextFile
      assets = nextAssets
      savedDocument = document
      hasUnsavedAssetChanges = false
      isGroupOpen = false
      emit('load')
    },
    setAssets: (nextAssets) => {
      assets = nextAssets
      emit()
    },
    markAssetsChanged: () => {
      hasUnsavedAssetChanges = true
      emit()
    },
    markSaved: (savedFile, document, savedAssets) => {
      file = savedFile
      assets = savedAssets
      savedDocument = document
      // 画像の変更は、保存の Action と直列にして付けるので、書き出した保存に含まれている
      hasUnsavedAssetChanges = false
      // 保存した時点を Undo の段の境目にする。保存した状態へ Undo で戻れるようにするため。
      // 書き出しの間の編集は、書き出す前の flush で段が分かれているので、その段は閉じなくてよい
      // 書き出した文書は `toSavedDocument` で正規化してあり、参照は今の文書と違うので、内容で比べる
      if (isSameDocumentContent(document, current.document)) {
        isGroupOpen = false
      }
      emit()
    },
    flush,
    attachEditor: (flushPending) => {
      flushers.add(flushPending)
      return () => {
        flushers.delete(flushPending)
      }
    },
  }
}
