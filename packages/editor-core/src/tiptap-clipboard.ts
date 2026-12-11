// 初版: Claude Code / Haiku 5.5 / 2026-11-23 (#371)

import { getTextSerializersFromSchema } from '@tiptap/core'
import { Fragment, Slice } from '@tiptap/pm/model'
import { CellSelection } from '@tiptap/pm/tables'

import { isClipboardAst, isInline } from './ast-nodes'
import { createBlockId } from './block-id'
import { FIGURE, FIGURE_CAPTION } from './figure-names'
import { replacedTableCells } from './tiptap-table-paste'

import type { Node as ProseMirrorNode } from '@tiptap/pm/model'
import type { EditorState } from '@tiptap/pm/state'
import type { EditorView } from '@tiptap/pm/view'

export const MATH_NAME = 'math'
export const ATOM_BLOCK = 'tepstAtomBlock'
export const ATOM_INLINE = 'tepstAtomInline'
export const COPY_ATTR = 'data-tepst-copy'
export const TEPST_MIME = 'application/x-tepst-clipboard+json'
/** 図のコピーの印（コピーの ID と図の番号）。図の値は HTML に書かず、同じ実行環境の直前のコピーの記録から戻す（#493） */
export const FIGURE_COPY_ATTR = 'data-tepst-figure-copy'

type Fields = Readonly<Record<string, unknown>>
type AtomName = typeof MATH_NAME | typeof ATOM_BLOCK | typeof ATOM_INLINE

interface CopiedAtom {
  readonly name: AtomName
  readonly data: Fields
}

interface CopyRecord {
  readonly id: string
  readonly atoms: readonly CopiedAtom[]
}

/** コピーした図の値。HTML にも独自形式にも書かず、この実行環境のメモリにだけ持つ（#493） */
interface CopiedFigure {
  readonly id: unknown
  readonly asset: string
  readonly width: unknown
  readonly align: unknown
}

/** 直前のコピー・切り取りの記録 */
interface LastCopy extends CopyRecord {
  readonly figures: readonly CopiedFigure[]
  /**
   * コピーした文書の画像の置き場（`DocState.assets` の ID）。図と、図を含む atom は、同じ置き場の文書にだけ戻す
   * （別の文書には画像の無い図を作らない）。置き場の無い文書（`null`）からは戻さない
   */
  readonly scope: string | null
}

interface ClipboardPayload extends CopyRecord {
  readonly version: 1
  readonly html: string
}

// HTML に印だけが残ったときは、同じ実行環境の直前のコピー・切り取りを使う。
let lastCopy: LastCopy | undefined
let richPaste: { readonly event: ClipboardEvent; readonly record: CopyRecord } | undefined

const isRecord = (value: unknown): value is Fields =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

const atomName = (name: unknown): name is AtomName => name === MATH_NAME || name === ATOM_BLOCK || name === ATOM_INLINE

const createCopyId = (): string =>
  Array.from(crypto.getRandomValues(new Uint8Array(12)), (byte) => byte.toString(16).padStart(2, '0')).join('')

const mapAtoms = (slice: Slice, change: (node: ProseMirrorNode, name: AtomName) => ProseMirrorNode): Slice => {
  const map = (fragment: Fragment): Fragment => {
    const children: ProseMirrorNode[] = []
    fragment.forEach((child) => {
      const { name } = child.type
      if (atomName(name)) children.push(change(child, name))
      else children.push(child.content.size > 0 ? child.copy(map(child.content)) : child)
    })
    return Fragment.fromArray(children)
  }
  return new Slice(map(slice.content), slice.openStart, slice.openEnd)
}

/** 図（中身のキャプションの中も）を `change` で置き換える。図の中の atom は `mapAtoms` が扱う */
const mapFigures = (slice: Slice, change: (node: ProseMirrorNode) => ProseMirrorNode): Slice => {
  const map = (fragment: Fragment): Fragment => {
    const children: ProseMirrorNode[] = []
    fragment.forEach((child) => {
      const mapped = child.content.size > 0 ? child.copy(map(child.content)) : child
      children.push(child.type.name === FIGURE ? change(mapped) : mapped)
    })
    return Fragment.fromArray(children)
  }
  const content = map(slice.content)
  // 開いた端の図を段落にすると、開いた深さが変わる。置ける深さまでにする
  const max = Slice.maxOpen(content)
  return new Slice(content, Math.min(slice.openStart, max.openStart), Math.min(slice.openEnd, max.openEnd))
}

const recordCopy = (slice: Slice, scope: string | null): Slice => {
  const id = createCopyId()
  const atoms: CopiedAtom[] = []
  const figures: CopiedFigure[] = []
  const withAtoms = mapAtoms(slice, (node, name) => {
    const { id: nodeId, display, syntax, src, node: ast } = node.attrs as Fields
    const data = name === MATH_NAME ? { type: MATH_NAME, id: nodeId, display, syntax, src } : ast
    if (!isRecord(data)) return node
    const copy = `${id}:${String(atoms.push({ name, data }) - 1)}`
    return node.type.create({ ...node.attrs, copy }, node.content, node.marks)
  })
  const copied = mapFigures(withAtoms, (node) => {
    const { id: nodeId, asset, width, align } = node.attrs as Fields
    if (typeof asset !== 'string') return node
    const figureCopy = `${id}:${String(figures.push({ id: nodeId, asset, width, align }) - 1)}`
    return node.type.create({ ...node.attrs, figureCopy }, node.content, node.marks)
  })
  lastCopy = { id, atoms, figures, scope }
  return copied
}

const COPY_ID_PATTERN = /^[0-9a-f]{24}$/
const COPY_PATTERN = /^([0-9a-f]{24}):(0|[1-9]\d*)$/

// JSON の深さを先に抑え、既知の AST の子だけを型に沿って検査する。
const hasSupportedDepth = (value: unknown, depth = 0): boolean => {
  if (depth > 128) return false
  if (Array.isArray(value)) return value.every((child: unknown) => hasSupportedDepth(child, depth + 1))
  return !isRecord(value) || Object.values(value).every((child) => hasSupportedDepth(child, depth + 1))
}

const isCopiedAtom = (value: unknown): value is CopiedAtom => {
  if (!isRecord(value) || !atomName(value.name) || !isRecord(value.data) || typeof value.data.type !== 'string') {
    return false
  }
  if (value.name === MATH_NAME) return isInline({ ...value.data, type: value.data.type }, MATH_NAME)
  return hasSupportedDepth(value.data) && isClipboardAst(value.data, value.name === ATOM_BLOCK ? 'block' : 'inline')
}

const copiedAtomIndex = (copy: string, record: CopyRecord): number | undefined => {
  const match = COPY_PATTERN.exec(copy)
  if (match === null || match[1] !== record.id) return undefined
  const index = Number(match[2])
  return record.atoms[index] === undefined ? undefined : index
}

const hasValidSliceContext = (template: HTMLTemplateElement, view: EditorView): boolean =>
  [...template.content.querySelectorAll('[data-pm-slice]')].every((element) => {
    const value = element.getAttribute('data-pm-slice') ?? ''
    const match = /^(\d{1,3}) (\d{1,3})(?: -([1-9]\d?))? (.*)$/u.exec(value)
    if (match?.[4] === undefined) return false
    const context: unknown = JSON.parse(match[4])
    const { nodes } = view.state.schema
    return (
      Array.isArray(context) &&
      context.length % 2 === 0 &&
      context.length <= 256 &&
      context.every((entry: unknown, index) => {
        if (index % 2 === 1) return entry === null || isRecord(entry)
        // ProseMirror はこの文脈を HTML の読み取り規則を通さずに戻す。文脈の中に atom は置けない。
        return typeof entry === 'string' && Object.hasOwn(nodes, entry) && nodes[entry]?.isLeaf === false
      })
    )
  })

// ProseMirror が実際に貼る断片に、読み取れた印がすべて揃っているかを確かめる。
const hasRestoredAtoms = (slice: Slice, record: CopyRecord): boolean => {
  const indices: number[] = []
  slice.content.descendants((node) => {
    const copy: unknown = node.attrs.copy
    if (typeof copy !== 'string') return
    const index = copiedAtomIndex(copy, record)
    if (index !== undefined) indices.push(index)
  })
  return indices.length === record.atoms.length && indices.every((index, position) => index === position)
}

/** すべての印が記録と順序どおりに対応し、atom を含む文脈を外から組み立てない。 */
const hasValidClipboardHtml = (record: ClipboardPayload, view: EditorView): boolean => {
  const template = view.dom.ownerDocument.createElement('template')
  template.innerHTML = record.html
  const markers = [...template.content.querySelectorAll(`[${COPY_ATTR}]`)]
  return (
    markers.length === record.atoms.length &&
    markers.every((element, index) => {
      const atom = record.atoms[index]
      const tag = atom?.name === ATOM_BLOCK ? 'div' : 'span'
      return element.localName === tag && copiedAtomIndex(element.getAttribute(COPY_ATTR) ?? '', record) === index
    }) &&
    hasValidSliceContext(template, view)
  )
}

const readPayload = (value: string, view: EditorView): ClipboardPayload | undefined => {
  if (value === '') return undefined
  try {
    const parsed: unknown = JSON.parse(value)
    if (!isRecord(parsed)) return undefined
    const { version, html, id, atoms } = parsed
    if (
      version === 1 &&
      typeof html === 'string' &&
      html !== '' &&
      typeof id === 'string' &&
      COPY_ID_PATTERN.test(id)
    ) {
      if (!Array.isArray(atoms) || atoms.length === 0) return undefined
      const original = lastCopy?.id === id ? lastCopy : undefined
      if (original?.atoms.length === atoms.length) {
        const payload: ClipboardPayload = { version, html, id, atoms: original.atoms }
        if (hasValidClipboardHtml(payload, view)) return payload
      } else if (original === undefined && atoms.every(isCopiedAtom)) {
        const payload: ClipboardPayload = { version, html, id, atoms }
        if (hasValidClipboardHtml(payload, view)) return payload
      }
    }
  } catch {
    // 他のアプリや古い版のデータは、通常の HTML・テキストの貼り付けに任せる。
  }
  return undefined
}

/** HTML の印から、同じ型で記録した atom の属性を返す */
export const copiedAtomAttrs = (name: AtomName, element: HTMLElement | string): Fields | false => {
  if (typeof element === 'string') return false
  const copy = element.getAttribute(COPY_ATTR)
  if (copy === null) return false
  const record = richPaste?.event.currentTarget == null ? lastCopy : richPaste.record
  if (record === undefined) return false
  const index = copiedAtomIndex(copy, record)
  const atom = index === undefined ? undefined : record.atoms[index]
  if (atom?.name !== name) return false
  if (name !== MATH_NAME) return { node: atom.data, copy }
  const { id, display, syntax, src } = atom.data
  return { id, display, syntax, src, copy }
}

export const copyHtmlAttrs = (node: ProseMirrorNode): Readonly<Record<string, string>> => {
  const copy: unknown = node.attrs.copy
  return typeof copy === 'string' ? { [COPY_ATTR]: copy } : {}
}

/**
 * 図の HTML の印から、直前のコピー・切り取りで記録した図の属性を返す。`asset` などは HTML から読まない（#493）。
 * 別の文書（別の置き場）への貼り付けかは、貼り付けの変換（`transformPasted`）が確かめる
 */
export const copiedFigureAttrs = (element: HTMLElement | string): Fields | false => {
  if (typeof element === 'string' || lastCopy === undefined) return false
  const figureCopy = element.getAttribute(FIGURE_COPY_ATTR)
  const match = figureCopy === null ? null : COPY_PATTERN.exec(figureCopy)
  if (match === null || match[1] !== lastCopy.id) return false
  const figure = lastCopy.figures[Number(match[2])]
  if (figure === undefined) return false
  const { id, asset, width, align } = figure
  return { id, asset, width, align, figureCopy }
}

export const figureCopyHtmlAttrs = (node: ProseMirrorNode): Readonly<Record<string, string>> => {
  const figureCopy: unknown = node.attrs.figureCopy
  return typeof figureCopy === 'string' ? { [FIGURE_COPY_ATTR]: figureCopy } : {}
}

/** AST の値の中に図があるか（atom の中の図。型の分からない値の中もたどる） */
const containsFigure = (value: unknown, depth = 0): boolean => {
  if (depth > 128) return true
  if (Array.isArray(value)) return value.some((child: unknown) => containsFigure(child, depth + 1))
  if (!isRecord(value)) return false
  return value.type === FIGURE || Object.values(value).some((child) => containsFigure(child, depth + 1))
}

/**
 * 貼り付けた HTML の `data-pm-slice` の文脈（ProseMirror が HTML の読み取り規則を通さずに作る親のノード）から、図とキャプションを外す。
 * キャプションの一部をコピーすると、文脈に図の属性（`asset` など）が入る。HTML に書かれた `asset` で図を作らない（#493）。
 * 文脈を外すと、キャプションの文字は段落の文字として貼られる
 */
const withoutFigureContext = (html: string, view: EditorView): string => {
  if (!html.includes('data-pm-slice')) return html
  const template = view.dom.ownerDocument.createElement('template')
  template.innerHTML = html
  let isChanged = false
  for (const element of template.content.querySelectorAll('[data-pm-slice]')) {
    const value = element.getAttribute('data-pm-slice') ?? ''
    const context = /^\d+ \d+(?: -\d+)? (.*)$/u.exec(value)?.[1] ?? ''
    if (context.includes(`"${FIGURE}"`) || context.includes(`"${FIGURE_CAPTION}"`)) {
      element.removeAttribute('data-pm-slice')
      isChanged = true
    }
  }
  return isChanged ? template.innerHTML : html
}

export const mathClipboardText = ({ display, syntax, src }: Fields): string => {
  if (typeof src !== 'string') return ''
  if (syntax !== 'typst') return display === true ? `\\[${src}\\]` : `\\(${src}\\)`
  return display === true ? `$ ${src} $` : `$${src.trim()}$`
}

// 型が既知の AST の子だけをたどる。プラグイン等が持つ任意の値は変更しない。
const astChildren: ReadonlyMap<unknown, readonly [string, boolean]> = new Map([
  ['figure', ['caption', true]],
  ['footnote', ['content', false]],
  ['link', ['children', false]],
  ['pluginInline', ['children', false]],
  ['paragraph', ['children', true]],
  ['title', ['children', true]],
  ['heading', ['children', true]],
  ['blockquote', ['children', true]],
  ['pluginBlock', ['children', true]],
  ['bulletList', ['items', true]],
  ['orderedList', ['items', true]],
  ['table', ['rows', true]],
  ['codeBlock', ['', true]],
  ['rawTypst', ['', true]],
  ['horizontalRule', ['', true]],
  ['pageBreak', ['', true]],
  [MATH_NAME, ['', true]],
])

const astContainerChildren = new Map([
  ['rows', 'cells'],
  ['cells', 'children'],
  ['items', 'children'],
])

export const atomClipboardText = (value: unknown, container?: string): string => {
  if (!isRecord(value)) return ''
  const { type } = value
  if (type === MATH_NAME) return mathClipboardText(value)
  if (type === 'text' && typeof value.text === 'string') return value.text
  if (type === 'hardBreak') return '\n'
  const key = container ?? astChildren.get(type)?.[0]
  const children = key === undefined ? undefined : value[key]
  if (key !== undefined && Array.isArray(children)) {
    const childContainer = astContainerChildren.get(key)
    const shouldSeparateBlocks =
      childContainer !== undefined || container !== undefined || type === 'blockquote' || type === 'pluginBlock'
    const text = children
      .map((child: unknown) => atomClipboardText(child, childContainer))
      .join(shouldSeparateBlocks ? '\n' : '')
    if (text !== '') return text
  }
  return typeof type === 'string' ? `[${type}]` : ''
}

const mapAstIds = (
  node: Fields,
  mapId: (id: string) => string,
  container?: string,
  shouldKeepOpaqueBlockId = false,
): Fields => {
  const shape = container === undefined ? astChildren.get(node.type) : ([container, true] as const)
  if (shape === undefined) {
    if (!shouldKeepOpaqueBlockId || typeof node.id !== 'string') return node
    const id = mapId(node.id)
    return id === node.id ? node : { ...node, id }
  }
  const [key, hasId] = shape
  const id = hasId && typeof node.id === 'string' ? mapId(node.id) : node.id
  const children = node[key]
  if (key !== '' && Array.isArray(children)) {
    const childContainer = astContainerChildren.get(key)
    const changed = children.map((child: unknown) =>
      isRecord(child) ? mapAstIds(child, mapId, childContainer) : child,
    )
    if (changed.some((child, index) => child !== children[index]))
      return { ...node, ...(id === node.id ? {} : { id }), [key]: changed }
  }
  return id === node.id ? node : { ...node, id }
}

/** 貼り付けの範囲を置き換えた後にも残る ID。セル選択ではセル自体の ID は残る。 */
const remainingIds = (state: EditorState, slice: Slice): Set<string> => {
  const { doc, selection } = state
  const ids = new Set<string>()
  const replaced = replacedTableCells(state, slice)
  const ranges = replaced !== undefined || selection instanceof CellSelection ? [] : selection.ranges
  doc.descendants((node, position) => {
    if (ranges.some(({ $from, $to }) => position >= $from.pos && position + node.nodeSize <= $to.pos)) return false
    const { id, node: ast } = node.attrs as Fields
    if (typeof id === 'string') ids.add(id)
    if ((node.type.name === ATOM_BLOCK || node.type.name === ATOM_INLINE) && isRecord(ast)) {
      mapAstIds(
        ast,
        (astId) => {
          ids.add(astId)
          return astId
        },
        undefined,
        node.type.name === ATOM_BLOCK,
      )
    }
    return replaced?.has(position) !== true
  })
  return ids
}

interface TepstClipboard {
  readonly copyOrCut: (view: EditorView, event: ClipboardEvent) => boolean
  readonly notePaste: (view: EditorView, event: ClipboardEvent) => boolean
  readonly handlePaste: (view: EditorView, event: ClipboardEvent) => boolean
  readonly transformCopied: (slice: Slice) => Slice
  readonly transformPastedHtml: (html: string, view: EditorView) => string
  readonly transformPasted: (slice: Slice, view: EditorView) => Slice
  readonly clipboardTextSerializer: (slice: Slice, view: EditorView) => string
}

/**
 * `assetScope` は、今の文書の画像の置き場の ID（無ければ `null`）。図のコピー・貼り付けで、同じ文書かを見分ける（#493）
 */
export const createTepstClipboard = (createId: () => string, assetScope: () => string | null): TepstClipboard => {
  let copyEvent: ClipboardEvent | undefined
  let pasteEvent: ClipboardEvent | undefined
  let rejectedPaste: ClipboardEvent | undefined

  return {
    copyOrCut: (view: EditorView, event: ClipboardEvent): boolean => {
      if (view.state.selection.empty) return false
      copyEvent = event
      const data = event.clipboardData
      if (data == null || (event.type === 'cut' && !view.editable)) return false
      const { dom, text } = view.serializeForClipboard(view.state.selection.content())
      const html = dom.innerHTML
      data.clearData()
      data.setData('text/html', html)
      data.setData('text/plain', text)
      if (lastCopy !== undefined && lastCopy.atoms.length > 0) {
        try {
          // 図の記録と置き場の ID は、クリップボード（ほかのアプリ・別のウィンドウ）に書かない
          const payload: ClipboardPayload = { version: 1, html, id: lastCopy.id, atoms: lastCopy.atoms }
          data.setData(TEPST_MIME, JSON.stringify(payload))
        } catch {
          // 独自形式が使えない環境でも標準形式でコピーする。
        }
      }
      event.preventDefault()
      if (event.type === 'cut') {
        view.dispatch(view.state.tr.deleteSelection().scrollIntoView().setMeta('uiEvent', 'cut'))
      }
      return true
    },
    notePaste: (view: EditorView, event: ClipboardEvent): boolean => {
      rejectedPaste = undefined
      const data = event.clipboardData
      if (data == null || view.composing || !view.editable) return false
      pasteEvent = event
      // 独自形式しかない場合も、ProseMirror の貼り付け処理を通す。
      if (data.getData('text/html') !== '' || view.state.selection.$from.parent.type.spec.code === true) return false
      const payload = readPayload(data.getData(TEPST_MIME), view)
      if (payload === undefined || !view.pasteHTML(payload.html, event)) return false
      event.preventDefault()
      return true
    },
    handlePaste: (view: EditorView, event: ClipboardEvent): boolean => {
      if (event !== rejectedPaste) return false
      rejectedPaste = undefined
      // 標準形式は通常の貼り付けと同じ処理に通す。独自形式を選び直さない。
      pasteEvent = undefined
      const data = event.clipboardData
      if (data == null) return true
      const html = data.getData('text/html')
      if (html !== '' && view.pasteHTML(html, event)) return true
      // ProseMirror の標準貼り付けと同じテキスト形式を読む。
      const text =
        data.getData('text/plain') || data.getData('Text') || data.getData('text/uri-list').replace(/\r?\n/gu, ' ')
      if (text !== '') view.pasteText(text, event)
      return true
    },
    transformCopied: (slice: Slice): Slice => {
      // ProseMirror はドラッグでもこの変換を使う。copy/cut のイベント中だけ記録する。
      const event = copyEvent
      copyEvent = undefined
      return event?.currentTarget == null ? slice : recordCopy(slice, assetScope())
    },
    transformPastedHtml: (html: string, view: EditorView): string => {
      if (pasteEvent?.currentTarget == null) return withoutFigureContext(html, view)
      const payload = readPayload(pasteEvent.clipboardData?.getData(TEPST_MIME) ?? '', view)
      if (payload === undefined) return withoutFigureContext(html, view)
      richPaste = { event: pasteEvent, record: payload }
      return withoutFigureContext(payload.html, view)
    },
    transformPasted: (slice: Slice, view: EditorView): Slice => {
      const activePaste = richPaste
      richPaste = undefined
      if (
        activePaste !== undefined &&
        activePaste.event === pasteEvent &&
        !hasRestoredAtoms(slice, activePaste.record)
      ) {
        rejectedPaste = activePaste.event
        return Slice.empty
      }
      let ids: Set<string> | undefined
      const remap = (id: string): string => {
        ids ??= remainingIds(view.state, slice)
        let nextId = ids.has(id) ? createId() : id
        while (ids.has(nextId)) nextId = createBlockId()
        ids.add(nextId)
        return nextId
      }
      // 図と、図を含む atom は、同じ置き場の文書の直前のコピーからだけ戻す。別の文書では、図をキャプションの文字の段落にし、
      // atom を空の段落にする（画像の無い図を作らない。空の段落は選択が外へ出ると消える）
      const scope = assetScope()
      const isSameDocument = (copy: string): boolean =>
        lastCopy !== undefined &&
        lastCopy.scope !== null &&
        lastCopy.scope === scope &&
        COPY_PATTERN.exec(copy)?.[1] === lastCopy.id
      const { paragraph } = view.state.schema.nodes
      const withFigures = mapFigures(slice, (node) => {
        const { figureCopy, id } = node.attrs as Fields
        if (typeof figureCopy !== 'string') return node
        if (!isSameDocument(figureCopy)) {
          return paragraph?.create(null, node.firstChild?.content ?? null) ?? node
        }
        const attrs = { id: typeof id === 'string' ? remap(id) : null, figureCopy: null }
        return node.type.create({ ...node.attrs, ...attrs }, node.content, node.marks)
      })
      return mapAtoms(withFigures, (node, name) => {
        const { copy, id, node: ast } = node.attrs as Fields
        if (typeof copy !== 'string') return node
        if (name === ATOM_BLOCK && containsFigure(ast) && !isSameDocument(copy) && paragraph !== undefined) {
          return paragraph.create()
        }
        const attrs =
          name === MATH_NAME
            ? { id: typeof id === 'string' ? remap(id) : null }
            : { node: isRecord(ast) ? mapAstIds(ast, remap, undefined, name === ATOM_BLOCK) : ast }
        return node.type.create({ ...node.attrs, ...attrs, copy: null }, node.content, node.marks)
      })
    },
    clipboardTextSerializer: (slice: Slice, view: EditorView): string => {
      // atom が関係しないコピー・ドラッグは Tiptap の通常の文字列化に任せる。
      const record = lastCopy
      if (record === undefined || record.atoms.length === 0) return ''
      const result = { hasCopiedAtom: false, leafTexts: [] as string[] }
      const { content } = slice
      const range = { from: 0, to: content.size }
      const renderText = getTextSerializersFromSchema(view.state.schema)
      const root = view.state.doc.copy(content)
      root.nodesBetween(range.from, range.to, (node, pos, parent, index) => {
        if (!node.isLeaf || node.isText) return
        const copy: unknown = node.attrs.copy
        if (typeof copy === 'string' && copiedAtomIndex(copy, record) !== undefined) {
          result.hasCopiedAtom = true
          const text = node.type.name === MATH_NAME ? mathClipboardText(node.attrs) : atomClipboardText(node.attrs.node)
          result.leafTexts.push(text)
          return
        }
        const render = renderText[node.type.name]
        result.leafTexts.push(
          render !== undefined && parent !== null
            ? render({ node, pos, parent, index, range })
            : (node.type.spec.leafText?.(node) ?? ''),
        )
      })
      if (!result.hasCopiedAtom) return ''
      // 文字ブロックの間だけを区切る。引用などの外枠で余計な空行を入れない。
      let leaf = 0
      return content.textBetween(range.from, range.to, '\n\n', () => result.leafTexts[leaf++] ?? '')
    },
  }
}
