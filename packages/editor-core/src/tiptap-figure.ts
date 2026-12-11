// 初版: Claude Code / Opus 5.5 / 2026-12-02 (#491)
//
// 図（`figure`。画像とキャプション）のノード・NodeView・キー（04 §4.3.1）。
//
// - 図は画像の属性（`asset`・`width`・`align`）を持ち、中身はキャプションのノード（`figureCaption`）0 個か 1 個である。図そのものを
//   テキストブロックにすると、段落・見出しへの変換で画像が消えるので、キャプションを子のノードにする（#491）。
// - キャプションの無い図は、子のノードを持たない（iwnevaf 決定 / 2026-12-01 / 会話、#487 の 5）。AST の `caption: []` に当たる。
// - 図とキャプションは `isolating` にする。結合・持ち上げ・書式の command が、図の境界を越えて中身を動かさない。
// - キャプションが空になったときの扱い（すぐ消す・足したばかりなら残す・IME の変換中は消さない）は tiptap-empty-blocks.ts が受け持つ。
//   ここでは、足したばかりのキャプションの位置（`figureCaptionFreshKey`）を持つ。
// - NodeView は DOM を直接扱う（04 §4.3）。画像の URL は注入した `AssetUrlSource`（asset-urls.ts。#490）から借り、見えている間だけ持つ。

import { Extension, Node } from '@tiptap/core'
import { NodeSelection, Plugin, PluginKey, Selection, TextSelection } from '@tiptap/pm/state'

import { isFigureAlign } from './ast-nodes'
import { FIGURE, FIGURE_CAPTION } from './figure-names'
import { MAC_BACKSPACE_KEYS, MAC_DELETE_KEYS, isApplePlatform } from './platform-keys'
import { FIGURE_COPY_ATTR, copiedFigureAttrs, figureCopyHtmlAttrs } from './tiptap-clipboard'
import { hiddenAttribute, nodeHtmlSpec, readAttr } from './tiptap-schema'
import { TABLE, TABLE_CELL } from './tiptap-table'

import type { AssetUrlLease, AssetUrlSource } from './asset-urls'
import type { FigureAlign } from '@tepst/platform'
import type { AnyExtension, Attribute } from '@tiptap/core'
import type { Node as ProseMirrorNode, ResolvedPos } from '@tiptap/pm/model'
import type { EditorState, Transaction } from '@tiptap/pm/state'
import type { EditorView } from '@tiptap/pm/view'

export { FIGURE, FIGURE_CAPTION } from './figure-names'

/** 図の属性。`width`・`align` は AST に無ければ `null` */
export interface FigureAttrs {
  readonly asset: string
  readonly width: string | null
  readonly align: FigureAlign | null
}

/** `node` が図か */
export const isFigureNode = (node: ProseMirrorNode | null | undefined): boolean => node?.type.name === FIGURE

/** `node` が図のキャプションか */
export const isFigureCaption = (node: ProseMirrorNode | null | undefined): boolean => node?.type.name === FIGURE_CAPTION

/** 図の属性を読む。`asset` が文字列でなければ例外を投げる（AST からも command からも文字列しか入れない） */
export const readFigureAttrs = (node: ProseMirrorNode): FigureAttrs => {
  const asset = readAttr(node, 'asset')
  const width = readAttr(node, 'width')
  const align = readAttr(node, 'align')
  if (typeof asset !== 'string') {
    throw new Error('図のノードに asset が無い')
  }
  return { asset, width: typeof width === 'string' ? width : null, align: isFigureAlign(align) ? align : null }
}

/** 選択範囲が図 1 つを選んでいれば、その `NodeSelection` を返す */
const selectedFigure = (selection: Selection): NodeSelection | undefined =>
  selection instanceof NodeSelection && isFigureNode(selection.node) ? selection : undefined

/**
 * Tiptap の `clearDocument`（文書全体を選んだ変更で中身が空になると、ブロックを段落に戻す）を止める印。
 * キャプションの無い図だけの文書では、図を選ぶと文書全体を選んだことになり、空のキャプションや空の段落を足したときに
 * 空の文書とみなされて発火しうるため、図の変更にこの印を付ける（#494・#540）
 */
export const PREVENT_CLEAR_DOCUMENT = 'preventClearDocument'

/**
 * 表示に使える幅。数と単位（`%`・`pt`・`mm`・`cm`・`in`）の形のものだけを CSS の幅にし、ほかの値（`em` や式など）は使わない
 * （元の大きさで表示する）。`%` は本文の幅に対する割合で、CSS の `%` も図の親（本文の幅）に対する割合になる。値は `style` に入れる前に
 * ここで形を確かめる（AST の `width` は検査されていないため。05 §2）
 */
const figureWidthStyle = (width: string | null): string | undefined =>
  width !== null && /^(?:\d+(?:\.\d+)?|\.\d+)(?:%|pt|mm|cm|in)$/u.test(width) ? width : undefined

/** 図の NodeView に出す文言（04 §7 の i18n は呼び出し側が持つ） */
export interface FigureLabels {
  /** 画像を読んでいる間に出す */
  readonly loading: string
  /** 画像が無い・読めないときに出す */
  readonly missing: string
}

/** 図の NodeView の文言の出どころ。言語を切り替えたら、表示中の図の文言も替える（#492） */
export interface FigureLabelSource {
  readonly current: () => FigureLabels
  /** 文言が替わったら呼ぶ。返り値で登録を外す */
  readonly subscribe: (listener: () => void) => () => void
}

export interface FigureViewOptions {
  /** 画像の URL。無ければ画像を出さず、`missing` の文言を出す */
  readonly images?: AssetUrlSource
  readonly labels?: FigureLabelSource
}

const DEFAULT_LABELS: FigureLabels = { loading: '', missing: '' }

/** 文言を差し替えられる出どころを作る。省いた文言は空にする */
export const createFigureLabelSource = (
  initial: Partial<FigureLabels> = {},
): FigureLabelSource & { readonly set: (labels: Partial<FigureLabels>) => void } => {
  let labels: FigureLabels = { ...DEFAULT_LABELS, ...initial }
  const listeners = new Set<() => void>()
  return {
    current: () => labels,
    subscribe: (listener) => {
      listeners.add(listener)
      return () => {
        listeners.delete(listener)
      }
    },
    set: (next) => {
      const merged = { ...DEFAULT_LABELS, ...next }
      if (merged.loading === labels.loading && merged.missing === labels.missing) return
      labels = merged
      for (const listener of [...listeners]) listener()
    },
  }
}

/** 図の DOM が画面に入ったら `onVisible` を 1 回呼ぶ。`IntersectionObserver` が無い環境では、すぐに呼ぶ */
const observeVisible = (element: HTMLElement, onVisible: () => void): (() => void) => {
  // `globalThis.document` と同じく、実行環境のものを使う（tiptap-raw-typst.ts）
  if (typeof globalThis.IntersectionObserver !== 'function') {
    onVisible()
    return () => undefined
  }
  const observer = new globalThis.IntersectionObserver((entries) => {
    if (entries.some((entry) => entry.isIntersecting)) {
      observer.disconnect()
      onVisible()
    }
  })
  observer.observe(element)
  return () => {
    observer.disconnect()
  }
}

type ImageState = 'loading' | 'loaded' | 'missing'

/** 画像の代わりに出す文言 */
const PLACEHOLDER_TEXT: { readonly [S in ImageState]: (labels: FigureLabels) => string } = {
  loading: (labels) => labels.loading,
  loaded: () => '',
  missing: (labels) => labels.missing,
}

/**
 * 図の NodeView。画像の部分は編集できない DOM で、キャプションは `contentDOM` に出す（キャプションが無ければ隠す）。
 * 画像の URL は、図が画面に入ったときに借り、`asset` が替わったとき・破棄のときに返す。返した後に届いた URL は捨てる
 */
const createFigureView = (node: ProseMirrorNode, options: FigureViewOptions) => {
  const document = globalThis.document
  const labels = (): FigureLabels => options.labels?.current() ?? DEFAULT_LABELS
  const dom = document.createElement('figure')
  dom.className = 'tepst-figure'
  dom.dataset.tepstFigure = ''

  const frame = document.createElement('div')
  frame.className = 'tepst-figure__frame'
  frame.contentEditable = 'false'
  frame.style.maxWidth = '100%'

  const image = document.createElement('img')
  image.className = 'tepst-figure__image'
  image.draggable = false
  image.style.display = 'block'
  image.style.maxWidth = '100%'

  const placeholder = document.createElement('div')
  placeholder.className = 'tepst-figure__placeholder'

  const captions = document.createElement('div')
  captions.className = 'tepst-figure__captions'

  frame.append(image, placeholder)
  dom.append(frame, captions)

  let current = node
  let lease: AssetUrlLease | undefined
  let leasedAsset: string | undefined
  // URL の要求ごとに増やす。古い要求の結果（替わった `asset`・破棄の後）を捨てるために使う
  let generation = 0
  // いま `img` に入れている URL。`error` が今の画像のものかを見分ける
  let shownUrl: string | undefined
  let stopObserving: (() => void) | undefined
  let isVisible = false
  let shownState: ImageState = 'loading'

  const showState = (state: ImageState): void => {
    shownState = state
    dom.dataset.state = state
    image.hidden = state !== 'loaded'
    placeholder.hidden = state === 'loaded'
    placeholder.textContent = PLACEHOLDER_TEXT[state](labels())
  }
  // 言語の切り替えで、表示中の文言を替える
  const stopLabels = options.labels?.subscribe(() => {
    placeholder.textContent = PLACEHOLDER_TEXT[shownState](labels())
  })

  const releaseImage = (): void => {
    generation += 1
    shownUrl = undefined
    lease?.release()
    lease = undefined
    leasedAsset = undefined
    image.removeAttribute('src')
  }

  const requestImage = (asset: string): void => {
    releaseImage()
    if (options.images === undefined) {
      showState('missing')
      return
    }
    const requested = generation
    leasedAsset = asset
    lease = options.images.acquire(asset)
    showState('loading')
    void showWhenLoaded(lease.url, requested)
  }

  /** 借りた URL が届いたら表示する。届く前に返した（`asset` が替わった・破棄した）ものは捨てる */
  const showWhenLoaded = async (url: Promise<string | null>, requested: number): Promise<void> => {
    let loaded: string | null
    try {
      loaded = await url
    } catch {
      loaded = null
    }
    if (requested !== generation) return
    if (loaded === null) {
      showState('missing')
      return
    }
    shownUrl = loaded
    image.src = loaded
    showState('loaded')
  }

  // URL は得られても、画像として読めない（壊れたファイルなど）ときは「画像が無い」にする。差し替え・解放の後の古い URL の失敗は無視する
  image.addEventListener('error', () => {
    if (shownUrl !== undefined && image.getAttribute('src') === shownUrl) showState('missing')
  })

  const sync = (next: ProseMirrorNode): void => {
    current = next
    const { asset, width, align } = readFigureAttrs(next)
    const cssWidth = figureWidthStyle(width)
    frame.style.width = cssWidth ?? ''
    image.style.width = cssWidth === undefined ? '' : '100%'
    const resolvedAlign = align ?? 'center'
    dom.dataset.align = resolvedAlign
    // 画像とキャプションをまとめて寄せる（03 §2.6）
    frame.style.marginLeft = resolvedAlign === 'left' ? '0' : 'auto'
    frame.style.marginRight = resolvedAlign === 'right' ? '0' : 'auto'
    captions.style.textAlign = resolvedAlign
    captions.hidden = next.childCount === 0
    image.alt = next.textContent
    if (isVisible && asset !== leasedAsset) requestImage(asset)
  }

  showState('loading')
  sync(node)
  stopObserving = observeVisible(dom, () => {
    isVisible = true
    stopObserving = undefined
    requestImage(readFigureAttrs(current).asset)
  })

  return {
    dom,
    // eslint-disable-next-line @typescript-eslint/naming-convention -- ProseMirror の NodeView の名前
    contentDOM: captions,
    update: (next: ProseMirrorNode): boolean => {
      if (next.type !== current.type) return false
      sync(next)
      return true
    },
    // 画像の部分（URL の差し替え・表示の切り替え）は文書の変更ではない
    ignoreMutation: (mutation: { readonly target: globalThis.Node; readonly type: string }): boolean =>
      mutation.type !== 'selection' && !captions.contains(mutation.target),
    destroy: (): void => {
      stopObserving?.()
      stopObserving = undefined
      stopLabels?.()
      releaseImage()
    },
  }
}

/**
 * 図とキャプションのノードを作る。貼り付けた HTML の `<img>`・`<figure>`・`<figcaption>` からは作らない（外部の画像を読まない）。
 * エディタの中でコピー・切り取りした図だけは、HTML の印（`data-tepst-figure-copy`）から直前のコピーの記録を引いて戻す（#493。
 * 04 §4.6）。`asset` などの値は HTML から読まない。キャプションは、戻した図の中の `<figcaption>` だけから作る
 */
export const createFigureNodes = (
  idAttribute: () => Record<string, Partial<Attribute>>,
  viewOptions: () => FigureViewOptions,
): AnyExtension[] => [
  Node.create({
    name: FIGURE,
    group: 'block',
    content: `${FIGURE_CAPTION}?`,
    isolating: true,
    selectable: true,
    draggable: false,
    addAttributes: () => ({
      ...idAttribute(),
      asset: { default: '', ...hiddenAttribute },
      width: { default: null, ...hiddenAttribute },
      align: { default: null, ...hiddenAttribute },
      // コピー・切り取りの間だけ付く印（tiptap-clipboard.ts）。文書には残らない
      figureCopy: { default: null, ...hiddenAttribute },
    }),
    ...nodeHtmlSpec(
      () => [{ tag: `figure[${FIGURE_COPY_ATTR}]`, getAttrs: (element) => copiedFigureAttrs(element) }],
      ({ node }) => ['figure', { class: 'tepst-figure', 'data-tepst-figure': '', ...figureCopyHtmlAttrs(node) }, 0],
    ),
    addNodeView:
      () =>
      ({ node }) =>
        createFigureView(node, viewOptions()),
  }),
  Node.create({
    name: FIGURE_CAPTION,
    // 別行数式は置けない（`tepst-model` の `deserialize_non_display_inlines`）。`display` は tiptap-math.ts が段落の外で外す
    content: 'inline*',
    isolating: true,
    defining: true,
    ...nodeHtmlSpec(
      () => [{ tag: 'figcaption', context: `${FIGURE}/` }],
      (props) => ['figcaption', { ...props.HTMLAttributes, class: 'tepst-figure__caption' }, 0],
    ),
  }),
]

// ---------------------------------------------------------------------------
// 足したばかりのキャプション
// ---------------------------------------------------------------------------

/** 足したばかりのキャプションの位置を、図の command が transaction に付ける印 */
const FRESH_CAPTION_META = 'tepstFreshFigureCaption'

/**
 * 足したばかりで、まだ一度も中身を持っていないキャプションの位置（無ければ `undefined`）。
 * 空のキャプションは、これが選択を含む間だけ残す（tiptap-empty-blocks.ts）
 */
export const figureCaptionFreshKey = new PluginKey<number | undefined>('tepstFigureCaptionFresh')

/** `tr` で足したキャプション（位置 `position`）を、足したばかりのものとして印を付ける */
export const markFreshFigureCaption = (tr: Transaction, position: number): Transaction =>
  tr.setMeta(FRESH_CAPTION_META, position)

/** 確定した（IME の変換中でない）状態で、キャプションが中身を持っているか */
const hasCaptionContent = (doc: ProseMirrorNode, position: number): boolean => {
  const node = doc.nodeAt(position)
  return isFigureCaption(node) && node !== null && node.content.size > 0
}

const createFreshCaptionPlugin = (): Plugin<number | undefined> =>
  new Plugin<number | undefined>({
    key: figureCaptionFreshKey,
    state: {
      init: () => undefined,
      apply: (tr, value, oldState) => {
        const marked: unknown = tr.getMeta(FRESH_CAPTION_META)
        if (typeof marked === 'number') return marked
        if (value === undefined || !tr.docChanged) return value
        const mapped = tr.mapping.mapResult(value, 1)
        if (mapped.deleted || !isFigureCaption(tr.doc.nodeAt(mapped.pos))) return undefined
        // IME の変換中の文字は数えない（変換を取り消すと、一度も入力していないのと同じになる）。確定した中身を一度でも持ったら、
        // もう足したばかりではない（中身があったキャプションは、空になったらすぐ消す。#487 の 5）
        if (tr.getMeta('composition') !== undefined) return mapped.pos
        const hasHadContent = hasCaptionContent(oldState.doc, value) || hasCaptionContent(tr.doc, mapped.pos)
        return hasHadContent ? undefined : mapped.pos
      },
    },
  })

// ---------------------------------------------------------------------------
// キー
// ---------------------------------------------------------------------------

/**
 * ブロックの境目の位置 `position` から `direction` の向きに、キャプションの無い図があればその位置を返す。
 * 引用・リストの中には入り、外へは出る。文字ブロック・atom・表・キャプションのある図・セル（`isolating`）の端で止まる。
 * キャプションの無い図はカーソルを置ける中身が無いので、ProseMirror の矢印は飛ばしてしまう。その代わりに図を選ぶのに使う
 */
const captionlessFigureAcross = (doc: ProseMirrorNode, position: number, direction: -1 | 1): number | undefined => {
  let $pos: ResolvedPos = doc.resolve(position)
  for (;;) {
    const node = direction === 1 ? $pos.nodeAfter : $pos.nodeBefore
    if (node === null) {
      if ($pos.depth === 0 || $pos.parent.type.spec.isolating === true) return undefined
      $pos = doc.resolve(direction === 1 ? $pos.after() : $pos.before())
      continue
    }
    if (isFigureNode(node)) {
      if (node.childCount > 0) return undefined
      return direction === 1 ? $pos.pos : $pos.pos - node.nodeSize
    }
    if (node.isTextblock || node.isAtom || node.type.name === TABLE) return undefined
    $pos = doc.resolve(direction === 1 ? $pos.pos + 1 : $pos.pos - 1)
  }
}

/**
 * `Selection.findFrom`（文字の位置に限らない）と同じく `$pos` から `direction` の向きに最も近い選択を探し、途中にキャプションの無い図が
 * あれば、その図の選択を返す。キャプションの無い図は atom ではなく、カーソルを置ける中身も無いので、ProseMirror の `findFrom` は飛ばす。
 * 表のセルの端の選択（tiptap-table-editing.ts・tiptap-table-structure.ts）が、図だけのセルを飛ばさないために使う
 */
export const findSelectionFrom = ($pos: ResolvedPos, direction: -1 | 1): Selection | null => {
  const found = Selection.findFrom($pos, direction)
  const { doc } = $pos
  const [from, to] = direction === 1 ? [$pos.pos, found?.from ?? doc.content.size] : [found?.to ?? 0, $pos.pos]
  let figure: number | undefined
  if (from < to) {
    doc.nodesBetween(from, to, (node, position) => {
      const isInRange = position >= from && position + node.nodeSize <= to
      if (isFigureNode(node) && node.childCount === 0 && isInRange) {
        // 向きに沿って最も近いもの（前向きなら最初、後ろ向きなら最後）
        if (direction === 1) figure ??= position
        else figure = position
      }
      return !node.isTextblock
    })
  }
  return figure === undefined ? found : NodeSelection.create(doc, figure)
}

/** 選択（カーソルか、ブロックの `NodeSelection`）から `direction` の向きに出たところの、ブロックの境目の位置 */
const boundaryFrom = (selection: Selection, direction: -1 | 1): number | undefined => {
  if (selection instanceof NodeSelection) {
    if (!selection.node.isBlock) return undefined
    return direction === 1 ? selection.to : selection.from
  }
  const { $head, empty: isEmpty } = selection
  if (!isEmpty || !$head.parent.isTextblock || $head.depth === 0) return undefined
  const isAtEdge = direction === 1 ? $head.parentOffset === $head.parent.content.size : $head.parentOffset === 0
  return isAtEdge ? textblockBoundary($head, direction) : undefined
}

/**
 * `$head` を含む文字ブロックの `direction` の側の、ブロックの境目の位置。キャプションの中なら、図の外の境目にする
 * （図は `isolating` なので、キャプションの外で探索が止まる）
 */
const textblockBoundary = ($head: ResolvedPos, direction: -1 | 1): number | undefined => {
  if ($head.depth === 0) return undefined
  const depth = isFigureCaption($head.parent) ? $head.depth - 1 : $head.depth
  return direction === 1 ? $head.after(depth) : $head.before(depth)
}

/** 矢印キーの向き。左右は文字ブロックの端、上下は表示の行の端で判定する */
const ARROWS: ReadonlyMap<string, { readonly direction: -1 | 1; readonly vertical: 'up' | 'down' | undefined }> =
  new Map([
    ['ArrowLeft', { direction: -1, vertical: undefined }],
    ['ArrowUp', { direction: -1, vertical: 'up' }],
    ['ArrowRight', { direction: 1, vertical: undefined }],
    ['ArrowDown', { direction: 1, vertical: 'down' }],
  ] as const)

/** 矢印で、隣のキャプションの無い図を選ぶ。当てはまらなければ `false`（ProseMirror とブラウザの既定に任せる） */
const selectFigureByArrow = (view: EditorView, event: KeyboardEvent): boolean => {
  const arrow = ARROWS.get(event.key)
  if (arrow === undefined || event.shiftKey || event.altKey || event.ctrlKey || event.metaKey) return false
  const { state } = view
  // 上下は、カーソルが文字ブロックの最初（最後）の表示の行にあれば、行の中のどの列からでも移る（`endOfTextblock` は表示の行で判定する）。
  // 左右は、文字ブロックの先頭（末尾）にあるときだけ
  const isVerticalEdge =
    arrow.vertical !== undefined &&
    !(state.selection instanceof NodeSelection) &&
    state.selection.empty &&
    state.selection.$head.parent.isTextblock &&
    view.endOfTextblock(arrow.vertical)
  const isTextVertical = arrow.vertical !== undefined && !(state.selection instanceof NodeSelection)
  let boundary: number | undefined
  if (isVerticalEdge) boundary = textblockBoundary(state.selection.$head, arrow.direction)
  else if (!isTextVertical) boundary = boundaryFrom(state.selection, arrow.direction)
  if (boundary === undefined) return false
  const figure = captionlessFigureAcross(state.doc, boundary, arrow.direction)
  if (figure === undefined) return false
  view.dispatch(state.tr.setSelection(NodeSelection.create(state.doc, figure)).scrollIntoView())
  return true
}

/** `$pos` が表のセルの中にあるか（循環参照を避けるため tiptap-table-structure.ts は import しない） */
const isInTableCell = ($pos: ResolvedPos): boolean => {
  for (let depth = $pos.depth; depth > 0; depth -= 1) {
    if ($pos.node(depth).type.name === TABLE_CELL) return true
  }
  return false
}

/**
 * 図を選んだ状態（`NodeSelection`）で矢印を押したとき、図と同じ親（文書・引用・リスト項目）の中にその向きの隣のブロックが
 * 無ければ（先頭での左・上、末尾での右・下）、図の前・後ろに空の段落を作ってカーソルを移す（04 §4.3.1。表の §4.7.7 と同じ）。
 * 表のセルの中では表のキーの規則（tiptap-table-editing.ts）に任せ、セルの中に段落を作らない（04 §4.7.7）。
 * 作った空の段落は §4.2 の空の文字ブロックで、文字を打たずに出ると消える（tiptap-empty-blocks.ts）
 */
const exitFigureByArrow = (view: EditorView, event: KeyboardEvent): boolean => {
  if (!view.editable) return false
  const arrow = ARROWS.get(event.key)
  if (arrow === undefined || event.shiftKey || event.altKey || event.ctrlKey || event.metaKey) return false
  const { state } = view
  const figure = selectedFigure(state.selection)
  if (figure === undefined) return false
  const position = arrow.direction === 1 ? figure.to : figure.from
  const $edge = state.doc.resolve(position)
  const neighbor = arrow.direction === 1 ? $edge.nodeAfter : $edge.nodeBefore
  if (isInTableCell($edge) || neighbor !== null) return false
  const { paragraph } = state.schema.nodes
  const index = $edge.index()
  if (paragraph === undefined || !$edge.parent.canReplaceWith(index, index, paragraph)) return false
  const tr = state.tr.insert(position, paragraph.create()).setMeta(PREVENT_CLEAR_DOCUMENT, true)
  view.dispatch(tr.setSelection(TextSelection.create(tr.doc, position + 1)).scrollIntoView())
  return true
}

/**
 * キャプションの Enter は、図の後ろに段落を作って移る（キャプションを分けない）。セルの中でも同じ
 */
const enterInCaption = (state: EditorState, dispatch: ((tr: Transaction) => void) | undefined): boolean => {
  const { $from } = state.selection
  if (!isFigureCaption($from.parent) || !$from.sameParent(state.selection.$to)) return false
  const paragraph = state.schema.nodes.paragraph
  const after = $from.after(-1)
  const $after = state.doc.resolve(after)
  if (paragraph === undefined || !$after.parent.canReplaceWith($after.index(), $after.index(), paragraph)) return true
  if (dispatch !== undefined) {
    // 範囲を選んでいても消さない（キャプションの文字を Enter で消さない）。`id` はブロックの id のプラグインが振る
    const tr = state.tr.insert(after, paragraph.create())
    dispatch(tr.setSelection(TextSelection.create(tr.doc, after + 1)).scrollIntoView())
  }
  return true
}

/** キャプションの先頭の Backspace・末尾の Delete は何もしない（図の外の中身と結合しない。図もキャプションも消さない） */
const isAtCaptionEdge = (selection: Selection, direction: -1 | 1): boolean => {
  const { $from, empty: isEmpty } = selection
  if (!isEmpty || !isFigureCaption($from.parent)) return false
  return direction === -1 ? $from.parentOffset === 0 : $from.parentOffset === $from.parent.content.size
}

/**
 * `node`（位置 `position`）の、`direction` の側の端（前向きなら先頭、後ろ向きなら末尾）の子をたどった先にある図の位置。
 * 文字ブロック・atom・表で止まる。ProseMirror の結合（`deleteBarrier` の `textblockAt`）は `isolating` を見ずに端の子をたどるので、
 * 引用やリストの端にある図のキャプションへ、隣の段落の中身を結合してしまう。その手前で図を見つけるのに使う
 */
const figureAtEdge = (node: ProseMirrorNode, position: number, direction: -1 | 1): number | undefined => {
  let current = node
  let at = position
  for (;;) {
    if (isFigureNode(current)) return at
    if (current.isTextblock || current.isAtom || current.type.name === TABLE) return undefined
    const child = direction === 1 ? current.firstChild : current.lastChild
    if (child === null) return undefined
    at = direction === 1 ? at + 1 : at + current.nodeSize - 1 - child.nodeSize
    current = child
  }
}

/**
 * 図の直後のブロックの先頭の Backspace・直前のブロックの末尾の Delete は、図を選ぶ（中身を図に結合しない・キャプションに入れない）。
 * 隣のブロックが引用・リストで、その端に図があるときも同じにする
 */
const selectFigureAcrossCut = (
  state: EditorState,
  dispatch: ((tr: Transaction) => void) | undefined,
  direction: -1 | 1,
): boolean => {
  const { $from, empty: isEmpty } = state.selection
  const isAtEdge = direction === -1 ? $from.parentOffset === 0 : $from.parentOffset === $from.parent.content.size
  if (!isEmpty || !$from.parent.isTextblock || !isAtEdge) return false
  for (let depth = $from.depth; depth > 0; depth -= 1) {
    const parent = $from.node(depth - 1)
    const index = $from.index(depth - 1) + direction
    if (index >= 0 && index < parent.childCount) {
      const node = parent.child(index)
      const position = direction === -1 ? $from.before(depth) - node.nodeSize : $from.after(depth)
      const figure = figureAtEdge(node, position, direction)
      if (figure === undefined) return false
      if (dispatch !== undefined) {
        dispatch(state.tr.setSelection(NodeSelection.create(state.doc, figure)).scrollIntoView())
      }
      return true
    }
    if (parent.type.spec.isolating === true) return false
  }
  return false
}

/** 押し続けで図を消さない、削除のキーか（macOS・iOS の別名を含む） */
const isDeleteKeyEvent = (event: KeyboardEvent): boolean => {
  if (event.key === 'Backspace' || event.key === 'Delete') return true
  if (!isApplePlatform()) return false
  const key = event.key.toLowerCase()
  return (event.ctrlKey && (key === 'h' || key === 'd')) || (event.altKey && key === 'd')
}

/**
 * 図のキーとガード。ほかのキーマップより先に呼ばれるよう、優先度を上げる。
 *
 * - 選んだ図は、押し続けた Backspace・Delete（`event.repeat`）では消さない。キャプションを消した直後に、押し続けたキーで図まで消さないため。
 * - 選んだ図に文字を打っても、IME で変換しても、図を置き換えない（ProseMirror の既定では、ノードの選択に打つと置き換わる。#487 の 5）。
 */
export const createFigureExtension = (isComposing: () => boolean = () => false): AnyExtension =>
  Extension.create({
    name: 'tepstFigure',
    priority: 1000,
    addKeyboardShortcuts() {
      const { editor } = this
      const whenNotComposing = (run: () => boolean) => (): boolean => !editor.view.composing && !isComposing() && run()
      const backspace = whenNotComposing(
        () =>
          isAtCaptionEdge(editor.state.selection, -1) ||
          selectFigureAcrossCut(editor.state, editor.view.dispatch.bind(editor.view), -1),
      )
      const forwardDelete = whenNotComposing(
        () =>
          isAtCaptionEdge(editor.state.selection, 1) ||
          selectFigureAcrossCut(editor.state, editor.view.dispatch.bind(editor.view), 1),
      )
      // キーの名前が 10 §3.2 の命名に合わないので、組で書く
      const shortcuts: [string, () => boolean][] = [
        ['Enter', whenNotComposing(() => enterInCaption(editor.state, editor.view.dispatch.bind(editor.view)))],
        ['Backspace', backspace],
        ['Mod-Backspace', backspace],
        ['Shift-Backspace', backspace],
        ['Delete', forwardDelete],
        ['Mod-Delete', forwardDelete],
        // macOS・iOS では、Tiptap の既定の Keymap が削除のキーに別名を足す。同じキーで図を守る
        ...(isApplePlatform() ? MAC_BACKSPACE_KEYS.map((key): [string, () => boolean] => [key, backspace]) : []),
        ...(isApplePlatform() ? MAC_DELETE_KEYS.map((key): [string, () => boolean] => [key, forwardDelete]) : []),
      ]
      return Object.fromEntries(shortcuts)
    },
    addProseMirrorPlugins: () => [
      createFreshCaptionPlugin(),
      new Plugin({
        key: new PluginKey('tepstFigureGuard'),
        props: {
          handleKeyDown: (view, event) => {
            if (view.composing || isComposing() || event.isComposing) return false
            if (isDeleteKeyEvent(event) && event.repeat && selectedFigure(view.state.selection) !== undefined)
              return true
            return selectFigureByArrow(view, event) || exitFigureByArrow(view, event)
          },
          // 選んだ図に打った文字は捨てる（図を置き換えない）
          handleTextInput: (view) => selectedFigure(view.state.selection) !== undefined,
        },
        // IME の変換で、選んだ図が置き換わる変更を止める（変換の文字は `handleTextInput` を通らない）。
        // ProseMirror は変換の transaction に `composition` の印を付ける。ほかの変更（Undo の作り直し・command）は止めない
        filterTransaction: (tr, state) => {
          const selection = selectedFigure(state.selection)
          if (selection === undefined || !tr.docChanged || tr.getMeta('composition') === undefined) return true
          return !tr.mapping.mapResult(selection.from, 1).deleted
        },
      }),
    ],
  })
