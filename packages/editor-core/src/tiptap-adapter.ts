// 初版: Claude Code / claude-opus-5-5 / 2026-11-03 (#111)
//
// TepstDocument ⇄ ProseMirror の変換と、Tiptap のスキーマ（04 §4.1）。
// 編集できるブロックは `BLOCK_KINDS` に並べ、インラインは tiptap-inline.ts が受け持つ。
// 入れ子のブロック（引用・リスト）のスキーマは Tiptap の標準（引用は `block+`、項目は `paragraph block*`）にし、
// 標準に合わない形（`items: []`・空の項目・先頭が段落でない項目・空の引用）は atom にする（#112 の決定 1）。
// Enter・Backspace・Tab の動作と、分割したときの `id` の継ぎ方は tiptap-block-keymap.ts が受け持つ。
// それ以外のノード（まだ編集できないブロック・未知のノードなど）は、編集できない atom として元のデータを
// そのまま持ち、往復で失わない。AST に戻すときは正規形（05 §4.2）で書き出す。
// 正規形は空の文字ブロックを持たない（#193 の決定 5）。空の段落・見出し・表題（改行だけのものを含む）・コードブロックは落とし、空になった引用・リスト・項目も落とす。
// 項目の先頭の段落は、項目にほかの中身があれば空でも残す（スキーマが `paragraph block*` で、先頭を落とすと形が変わるため）。

import { Extension, InputRule, Node, nodeInputRule, wrappingInputRule } from '@tiptap/core'
import { Plugin, PluginKey } from '@tiptap/pm/state'

import { isBlock, isInline, isListItem, isParagraphAlign } from './ast-nodes'
import { createBlockId } from './block-id'
import { normalizeInlines } from './normal-form'
import { normalizeAstTableShape } from './table-shape'
import {
  BLOCKQUOTE,
  BULLET_LIST,
  CODE_BLOCK,
  HEADING,
  HORIZONTAL_RULE,
  LIST_ITEM,
  ORDERED_LIST,
  PAGE_BREAK,
  TITLE,
  createBlockKeymapExtension,
  createTableBoundaryKeymapExtension,
} from './tiptap-block-keymap'
import { createEmptyBlockExtension } from './tiptap-empty-blocks'
import { FIGURE, FIGURE_CAPTION, createFigureExtension, createFigureNodes, readFigureAttrs } from './tiptap-figure'
import { fromInlineContent, inlineExtensions, toInlineContent } from './tiptap-inline'
import { RAW_TYPST, createRawTypstNode, readRawTypstAttrs } from './tiptap-raw-typst'
import {
  ATOM_BLOCK,
  createAtomNode,
  hiddenAttribute,
  htmlAttribute,
  keepInputRuleUndoable,
  nodeHtmlSpec,
  readAtomNode,
  readAttr,
  readId,
  toAtomContent,
} from './tiptap-schema'
import {
  TABLE,
  TABLE_CELL,
  TABLE_ROW,
  createTableNormalizationExtension,
  keepCellSelection,
  readTableNumber,
  tableExtensions,
} from './tiptap-table'
import { createTableEditingExtension } from './tiptap-table-editing'
import { createTableHeaderExtension } from './tiptap-table-header'

import type { BlockOf } from './ast-nodes'
import type { RunAsHistoryStep } from './tiptap-block-keymap'
import type { FigureViewOptions } from './tiptap-figure'
import type { TableChangeRejection } from './tiptap-table'
import type { BlockNode, InlineNode, ListItem, TepstDocument } from '@tepst/platform'
import type { AnyExtension, Attribute, JSONContent } from '@tiptap/core'
import type { NodeType, Node as ProseMirrorNode } from '@tiptap/pm/model'

/** ブロックの `id` を作る関数 */
export type CreateBlockId = () => string

/** ブロックの変換が、子のブロックを変換・正規化するために使う関数。入れ子のブロック（引用・リスト）が使う */
interface BlockConverter {
  readonly isInTable: boolean
  readonly createId: CreateBlockId
  readonly cellBlocks: () => BlockConverter
  readonly toBlocksContent: (blocks: readonly BlockNode[]) => JSONContent[]
  readonly fromBlocksContent: (parent: ProseMirrorNode) => BlockNode[]
  readonly normalizeBlocks: (blocks: readonly BlockNode[]) => BlockNode[]
}

/**
 * 編集できるブロックの種類 1 つ分の定義。ブロックを足すときは、この形で `BLOCK_KINDS` に足す。
 * AST の `type` と ProseMirror のノードの名前は同じにする
 */
interface BlockKind {
  /** AST の `type` と ProseMirror のノードの名前 */
  readonly name: string
  /** Tiptap のノード。リストの項目（`listItem`）のように、AST のブロックではないノードも一緒に置ける */
  readonly extensions: readonly AnyExtension[]
  /**
   * `id` を持つ ProseMirror のノードの名前（`id` の振り直しの対象にする）。
   * リストの項目（`listItem`）のように、AST のブロックではないノードも入れる
   */
  readonly idNodeNames: readonly string[]
  /** 編集できる形なら Tiptap の内容にする。編集できない形（未知のキーを持つなど）なら `undefined` を返し、atom にさせる */
  readonly toContent: (block: BlockNode, converter: BlockConverter) => JSONContent | undefined
  /** ProseMirror のノードを AST に戻す */
  readonly fromNode: (node: ProseMirrorNode, converter: BlockConverter) => BlockNode
  /**
   * ブロックの中を正規形（05 §4.2）にする。`toContent` が編集できる形と見たブロックだけを正規化し、atom になる形は
   * そのまま返す。空の文字ブロックと、中身が空になった入れ子のブロックは `undefined` にして落とさせる（#193 の決定 5）。
   * 往復の性質テストの基準（`normalizeDocument`）に使う。中を正規化せず、空にもならないブロックは省く
   */
  readonly normalize?: (block: BlockNode, converter: BlockConverter) => BlockNode | undefined
}

/**
 * ブロックの `id` の属性。HTML には書かず、貼り付けた HTML からも読まない（ブロックの id のプラグインが振る）。
 * 分割した側には引き継がない（`keepOnSplit: false`）。オフセット 0 で分けたときの継ぎ方は tiptap-block-keymap.ts が直す
 */
const idAttribute = (): Record<string, Partial<Attribute>> => ({
  id: { default: null, keepOnSplit: false, ...hiddenAttribute },
})

/**
 * テキストブロックの型を替える入力規則（見出し・コードブロック）。Tiptap の標準の `textblockTypeInputRule` と同じ動作で、
 * 元のブロックの `id` を引き継ぐ（型を替えても `id` を保つ。05 §4.3）。`id` を保つので、ブロックの id のプラグインが
 * 文書を替えず、規則の直後の Backspace（`undoInputRule`）で打った文字に戻せる
 */
const textblockTypeInputRuleKeepingId = (config: {
  readonly find: RegExp
  readonly type: NodeType
  readonly getAttributes: (match: RegExpMatchArray) => Record<string, unknown>
}): InputRule =>
  new InputRule({
    find: config.find,
    handler: ({ state, range, match }) => {
      const $start = state.doc.resolve(range.from)
      if (!$start.node(-1).canReplaceWith($start.index(-1), $start.indexAfter(-1), config.type)) {
        return null
      }
      const id = readAttr($start.parent, 'id')
      state.tr
        .delete(range.from, range.to)
        .setBlockType(range.from, range.from, config.type, { ...config.getAttributes(match), id })
      return undefined
    },
  })

// ---------------------------------------------------------------------------
// 段落
// ---------------------------------------------------------------------------

const paragraphExtension = Node.create({
  name: 'paragraph',
  group: 'block',
  content: 'inline*',
  addAttributes: () => ({
    ...idAttribute(),
    align: {
      default: null,
      ...htmlAttribute((attributes) => {
        const align: unknown = attributes.align
        return isParagraphAlign(align) ? { style: `text-align: ${align}` } : {}
      }),
    },
  }),
  ...nodeHtmlSpec(
    () => [{ tag: 'p' }],
    (props) => ['p', props.HTMLAttributes, 0],
  ),
})

/**
 * 正規化したインラインの並びが、中身を持たないか。改行（`hardBreak`）だけの並びも中身が無いと見なす（Shift+Enter だけの段落で
 * 縦の空きを作らせない。PR #247 のレビュー）。エディタの側の判定（tiptap-empty-blocks.ts の `isEmptyTextblock`）と同じ
 */
const hasNoContent = (inlines: readonly InlineNode[]): boolean =>
  inlines.every((inline) => isInline(inline, 'hardBreak'))

/** 段落の中を正規化する。空になっても落とさない（リストの項目の先頭の段落に使う） */
const normalizeParagraph = (block: BlockOf<'paragraph'>): BlockOf<'paragraph'> => ({
  ...block,
  children: normalizeInlines(block.children, { allowDisplay: true }),
})

const paragraphKind: BlockKind = {
  name: 'paragraph',
  extensions: [paragraphExtension],
  idNodeNames: ['paragraph'],
  toContent: (block) => {
    if (!isBlock(block, 'paragraph')) {
      return undefined
    }
    const content = toInlineContent(block.children, { allowDisplay: true })
    return {
      type: 'paragraph',
      attrs: { id: block.id, align: block.align ?? null },
      ...(content.length > 0 ? { content } : {}),
    }
  },
  fromNode: (node): BlockOf<'paragraph'> => {
    const align = readAttr(node, 'align')
    return {
      type: 'paragraph',
      id: readId(node),
      ...(isParagraphAlign(align) ? { align } : {}),
      children: fromInlineContent(node),
    }
  },
  normalize: (block) => {
    if (!isBlock(block, 'paragraph')) {
      return block
    }
    const normalized = normalizeParagraph(block)
    return hasNoContent(normalized.children) ? undefined : normalized
  },
}

// ---------------------------------------------------------------------------
// 引用
// ---------------------------------------------------------------------------

const blockquoteExtension = Node.create({
  name: BLOCKQUOTE,
  group: 'block',
  // Tiptap の標準（`@tiptap/extension-blockquote`）と同じ。空の引用は表せないので atom にする
  content: 'block+',
  defining: true,
  addAttributes: idAttribute,
  // Tiptap の標準（`@tiptap/extension-blockquote`）の入力規則: `> `
  addInputRules() {
    return [wrappingInputRule({ find: /^\s*>\s$/, type: this.type })]
  },
  ...nodeHtmlSpec(
    () => [{ tag: 'blockquote' }],
    (props) => ['blockquote', props.HTMLAttributes, 0],
  ),
})

/** 編集できる形の引用か。中が空の引用は Tiptap の標準のスキーマ（`block+`）で表せない */
const isEditableBlockquote = (block: BlockNode): block is BlockOf<'blockquote'> =>
  isBlock(block, 'blockquote') && block.children.length > 0

const blockquoteKind: BlockKind = {
  name: 'blockquote',
  extensions: [blockquoteExtension],
  idNodeNames: ['blockquote'],
  toContent: (block, { toBlocksContent }) =>
    isEditableBlockquote(block)
      ? { type: 'blockquote', attrs: { id: block.id }, content: toBlocksContent(block.children) }
      : undefined,
  fromNode: (node, { fromBlocksContent }): BlockOf<'blockquote'> => ({
    type: 'blockquote',
    id: readId(node),
    children: fromBlocksContent(node),
  }),
  normalize: (block, { normalizeBlocks }) => {
    if (!isEditableBlockquote(block)) {
      return block
    }
    // 中の空のブロックを落として空になった引用は、引用ごと落とす
    const children = normalizeBlocks(block.children)
    return children.length > 0 ? { ...block, children } : undefined
  },
}

// ---------------------------------------------------------------------------
// リスト（箇条書き・番号付き）
// ---------------------------------------------------------------------------

const bulletListExtension = Node.create({
  name: BULLET_LIST,
  // `list` は Tiptap の `toggleList` がリストを見分けるのに使う
  group: 'block list',
  content: `${LIST_ITEM}+`,
  addAttributes: idAttribute,
  // Tiptap の標準（`@tiptap/extension-list`）の入力規則: `- `・`+ `・`* `
  addInputRules() {
    return [wrappingInputRule({ find: /^\s*([-+*])\s$/, type: this.type })]
  },
  ...nodeHtmlSpec(
    () => [{ tag: 'ul' }],
    (props) => ['ul', props.HTMLAttributes, 0],
  ),
})

/**
 * 番号付きリスト。構造は箇条書きと同じで、項目（`listItem`）も共有する。AST に開始番号が無いので、`start` は持たない
 * （入力規則 `3. ` でも 1 から始まる）
 */
const orderedListExtension = Node.create({
  name: ORDERED_LIST,
  group: 'block list',
  content: `${LIST_ITEM}+`,
  addAttributes: idAttribute,
  // Tiptap の標準の入力規則: `1. `（数字とピリオド）
  addInputRules() {
    return [wrappingInputRule({ find: /^(\d+)\.\s$/, type: this.type })]
  },
  ...nodeHtmlSpec(
    () => [{ tag: 'ol' }],
    (props) => ['ol', props.HTMLAttributes, 0],
  ),
})

/** リストの項目。箇条書きと番号付きリストで同じノードを使う */
const listItemExtension = Node.create({
  name: LIST_ITEM,
  // Tiptap の標準（`@tiptap/extension-list-item`）と同じ。空の項目・先頭が段落でない項目は表せないので、リストごと atom にする
  content: 'paragraph block*',
  defining: true,
  addAttributes: idAttribute,
  ...nodeHtmlSpec(
    () => [{ tag: 'li' }],
    (props) => ['li', props.HTMLAttributes, 0],
  ),
})

/**
 * 編集できる形の項目か。先頭のブロックが編集できる段落でなければならない（`paragraph block*`）。
 * 段落は `isBlock` を通れば編集できる（`paragraphKind.toContent`）
 */
const isEditableListItem = (item: unknown): item is ListItem => {
  if (!isListItem(item)) {
    return false
  }
  const [first] = item.children
  return first !== undefined && isBlock(first, 'paragraph')
}

type ListType = 'bulletList' | 'orderedList'

/** 編集できる形のリストか。項目が無いリスト（`items: []`）は Tiptap の標準のスキーマ（`listItem+`）で表せない */
const isEditableList = (block: BlockNode, type: ListType): block is BlockOf<ListType> =>
  isBlock(block, type) && block.items.length > 0 && block.items.every(isEditableListItem)

/** 箇条書きと番号付きリストの定義。違いは名前と拡張だけである */
const createListKind = (name: ListType, extension: AnyExtension): BlockKind => ({
  name,
  extensions: [extension, listItemExtension],
  idNodeNames: [name, LIST_ITEM],
  toContent: (block, { toBlocksContent }) =>
    isEditableList(block, name)
      ? {
          type: name,
          attrs: { id: block.id },
          content: block.items.map((item) => ({
            type: LIST_ITEM,
            attrs: { id: item.id },
            content: toBlocksContent(item.children),
          })),
        }
      : undefined,
  fromNode: (node, { fromBlocksContent }): BlockOf<ListType> => {
    const items: ListItem[] = []
    node.forEach((item) => {
      items.push({ id: readId(item), children: fromBlocksContent(item) })
    })
    return { type: name, id: readId(node), items }
  },
  normalize: (block, { normalizeBlocks }) => {
    if (!isEditableList(block, name)) {
      return block
    }
    const items = block.items.flatMap((item): ListItem[] => {
      const [head, ...rest] = item.children
      // 編集できる項目の先頭は段落である（`isEditableListItem`）。先頭の段落は、項目にほかの中身があれば空でも残す
      if (head === undefined || !isBlock(head, 'paragraph')) {
        return [item]
      }
      const normalizedHead = normalizeParagraph(head)
      const tail = normalizeBlocks(rest)
      // 中身の無い項目は落とす
      return hasNoContent(normalizedHead.children) && tail.length === 0
        ? []
        : [{ ...item, children: [normalizedHead, ...tail] }]
    })
    // 項目がすべて落ちたリストは、リストごと落とす
    return items.length > 0 ? { ...block, items } : undefined
  },
})

const bulletListKind = createListKind('bulletList', bulletListExtension)
const orderedListKind = createListKind('orderedList', orderedListExtension)

// ---------------------------------------------------------------------------
// 表題
// ---------------------------------------------------------------------------

// 個数と位置は制限しない（#482）。入力規則は持たず、command（`toggleTitle`）だけで切り替える。
// HTML では `h1`（見出し 1）と取り違えないよう、印を付けた `div` で表す
const titleExtension = Node.create({
  name: TITLE,
  group: 'block',
  content: 'inline*',
  defining: true,
  addAttributes: idAttribute,
  ...nodeHtmlSpec(
    () => [{ tag: 'div[data-tepst-title]' }],
    (props) => ['div', { ...props.HTMLAttributes, class: 'tepst-title', 'data-tepst-title': '' }, 0],
  ),
})

const titleKind: BlockKind = {
  name: 'title',
  extensions: [titleExtension],
  idNodeNames: [TITLE],
  toContent: (block) => {
    if (!isBlock(block, 'title')) {
      return undefined
    }
    const content = toInlineContent(block.children)
    return { type: TITLE, attrs: { id: block.id }, ...(content.length > 0 ? { content } : {}) }
  },
  fromNode: (node): BlockOf<'title'> => ({ type: 'title', id: readId(node), children: fromInlineContent(node) }),
  normalize: (block) => {
    if (!isBlock(block, 'title')) {
      return block
    }
    const children = normalizeInlines(block.children)
    return hasNoContent(children) ? undefined : { ...block, children }
  },
}

// ---------------------------------------------------------------------------
// 見出し
// ---------------------------------------------------------------------------

const HEADING_LEVELS: readonly number[] = [1, 2, 3, 4, 5, 6]

/** 見出しの階層を読む。範囲外・数でない値は 1 にする（`level` は AST・入力規則・HTML の `h1`〜`h6` だけが入れる） */
const readHeadingLevel = (node: ProseMirrorNode): number => {
  const level = readAttr(node, 'level')
  return typeof level === 'number' && HEADING_LEVELS.includes(level) ? level : 1
}

const headingExtension = Node.create({
  name: HEADING,
  group: 'block',
  content: 'inline*',
  defining: true,
  addAttributes: () => ({
    ...idAttribute(),
    // 階層は `h1`〜`h6` の要素の名前で表すので、属性としては HTML に書かない
    level: { default: 1, ...hiddenAttribute },
  }),
  // Tiptap の標準（`@tiptap/extension-heading`）の入力規則: `# `〜`###### `
  addInputRules() {
    return [
      textblockTypeInputRuleKeepingId({
        find: /^(#{1,6})\s$/,
        type: this.type,
        getAttributes: (match) => ({ level: match[1]?.length ?? 1 }),
      }),
    ]
  },
  ...nodeHtmlSpec(
    () => HEADING_LEVELS.map((level) => ({ tag: `h${String(level)}`, attrs: { level } })),
    (props) => [`h${String(readHeadingLevel(props.node))}`, props.HTMLAttributes, 0],
  ),
})

const headingKind: BlockKind = {
  name: 'heading',
  extensions: [headingExtension],
  idNodeNames: [HEADING],
  toContent: (block) => {
    if (!isBlock(block, 'heading')) {
      return undefined
    }
    const content = toInlineContent(block.children)
    return {
      type: HEADING,
      attrs: { id: block.id, level: block.level },
      ...(content.length > 0 ? { content } : {}),
    }
  },
  fromNode: (node): BlockOf<'heading'> => ({
    type: 'heading',
    id: readId(node),
    level: readHeadingLevel(node),
    children: fromInlineContent(node),
  }),
  normalize: (block) => {
    if (!isBlock(block, 'heading')) {
      return block
    }
    const children = normalizeInlines(block.children)
    return hasNoContent(children) ? undefined : { ...block, children }
  },
}

// ---------------------------------------------------------------------------
// コードブロック
// ---------------------------------------------------------------------------

const codeBlockExtension = Node.create({
  name: CODE_BLOCK,
  group: 'block',
  // 中身は文字列だけで、マークは付けない（AST の `src` は文字列）。`code: true` なので Enter は改行になる（tiptap-block-keymap.ts）
  content: 'text*',
  marks: '',
  code: true,
  defining: true,
  whitespace: 'pre',
  addAttributes: () => ({
    ...idAttribute(),
    language: { default: null, ...hiddenAttribute },
  }),
  // Tiptap の標準（`@tiptap/extension-code-block`）の入力規則: ``` ```lang ```・`~~~lang`（言語は小文字の英字だけ）
  addInputRules() {
    const getAttributes = (match: RegExpMatchArray): Record<string, unknown> => ({ language: match[1] ?? null })
    return [
      textblockTypeInputRuleKeepingId({ find: /^```([a-z]+)?[\s\n]$/, type: this.type, getAttributes }),
      textblockTypeInputRuleKeepingId({ find: /^~~~([a-z]+)?[\s\n]$/, type: this.type, getAttributes }),
    ]
  },
  ...nodeHtmlSpec(
    () => [{ tag: 'pre', preserveWhitespace: 'full' }],
    () => ['pre', ['code', 0]],
  ),
})

const codeBlockKind: BlockKind = {
  name: 'codeBlock',
  extensions: [codeBlockExtension],
  idNodeNames: [CODE_BLOCK],
  toContent: (block) =>
    isBlock(block, 'codeBlock')
      ? {
          type: CODE_BLOCK,
          attrs: { id: block.id, language: block.language ?? null },
          ...(block.src !== '' ? { content: [{ type: 'text', text: block.src }] } : {}),
        }
      : undefined,
  fromNode: (node): BlockOf<'codeBlock'> => {
    const language = readAttr(node, 'language')
    return {
      type: 'codeBlock',
      id: readId(node),
      ...(typeof language === 'string' ? { language } : {}),
      src: node.textContent,
    }
  },
  // 空のコードブロックは落とす。中の文字列は正規化しない
  normalize: (block) => (isBlock(block, 'codeBlock') && block.src === '' ? undefined : block),
}

// ---------------------------------------------------------------------------
// 水平線・改ページ
// ---------------------------------------------------------------------------

type LeafBlockType = 'horizontalRule' | 'pageBreak'

/** Tiptap の標準（`@tiptap/extension-horizontal-rule`）の入力規則: `---`・`—-`・`___ `・`*** ` */
const HORIZONTAL_RULE_INPUT = /^(?:---|—-|___\s|\*\*\*\s)$/

/** 中身を持たないブロック（水平線・改ページ）の定義。ノードの選択で選べ、Backspace・Delete で消せる */
const createLeafKind = (name: LeafBlockType, extension: AnyExtension): BlockKind => ({
  name,
  extensions: [extension],
  idNodeNames: [name],
  toContent: (block) => (isBlock(block, name) ? { type: name, attrs: { id: block.id } } : undefined),
  fromNode: (node): BlockOf<LeafBlockType> => ({ type: name, id: readId(node) }),
})

const horizontalRuleExtension = Node.create({
  name: HORIZONTAL_RULE,
  group: 'block',
  addAttributes: idAttribute,
  addInputRules() {
    return [nodeInputRule({ find: HORIZONTAL_RULE_INPUT, type: this.type })]
  },
  ...nodeHtmlSpec(
    () => [{ tag: 'hr' }],
    (props) => ['hr', props.HTMLAttributes],
  ),
})

const pageBreakExtension = Node.create({
  name: PAGE_BREAK,
  group: 'block',
  addAttributes: idAttribute,
  ...nodeHtmlSpec(
    () => [{ tag: 'div[data-tepst-page-break]' }],
    (props) => ['div', { ...props.HTMLAttributes, class: 'tepst-page-break', 'data-tepst-page-break': '' }],
  ),
})

const horizontalRuleKind = createLeafKind('horizontalRule', horizontalRuleExtension)
const pageBreakKind = createLeafKind('pageBreak', pageBreakExtension)

/** セル内の表は atom なので、中の文字ブロックは保ち、表の形だけを直す。 */
const normalizeTableAtom = (block: BlockNode, createId: CreateBlockId): BlockNode | undefined => {
  const childrenOf = (children: BlockNode[]): BlockNode[] =>
    children.flatMap((child) => {
      const normalized = normalizeTableAtom(child, createId)
      return normalized === undefined ? [] : [normalized]
    })
  if (isBlock(block, TABLE)) {
    const normalized = normalizeAstTableShape(block, createId)
    if (normalized === undefined) {
      return undefined
    }
    const result: BlockOf<'table'> = {
      type: TABLE,
      ...normalized,
      rows: normalized.rows.map((row) => ({
        ...row,
        cells: row.cells.map((cell) => ({ ...cell, children: childrenOf(cell.children) })),
      })),
    }
    return isJsonEqual(block, result) ? block : result
  }
  if (isBlock(block, BLOCKQUOTE)) {
    return { ...block, children: childrenOf(block.children) }
  }
  if ((isBlock(block, BULLET_LIST) || isBlock(block, ORDERED_LIST)) && block.items.every(isListItem)) {
    return { ...block, items: block.items.map((item) => ({ ...item, children: childrenOf(item.children) })) }
  }
  return block
}

const tableKind: BlockKind = {
  name: TABLE,
  extensions: tableExtensions(idAttribute),
  idNodeNames: [TABLE, TABLE_ROW, TABLE_CELL],
  toContent: (block, converter) => {
    if (converter.isInTable || !isBlock(block, TABLE)) {
      return undefined
    }
    const cellBlocks = converter.cellBlocks()
    return {
      type: TABLE,
      attrs: { id: block.id, headerRows: block.headerRows ?? 0, headerColumns: block.headerColumns ?? 0 },
      content: block.rows.map((row) => ({
        type: TABLE_ROW,
        attrs: { id: row.id },
        content: row.cells.map((cell) => ({
          type: TABLE_CELL,
          attrs: { id: cell.id, colspan: cell.colSpan ?? 1, rowspan: cell.rowSpan ?? 1 },
          content:
            cell.children.length > 0
              ? cellBlocks.toBlocksContent(cell.children)
              : [{ type: 'paragraph', attrs: { id: converter.createId() } }],
        })),
      })),
    }
  },
  fromNode: (node, converter) => {
    const rows: BlockOf<'table'>['rows'] = []
    const cellBlocks = converter.cellBlocks()
    node.forEach((row) => {
      const cells: BlockOf<'table'>['rows'][number]['cells'] = []
      row.forEach((cell) => {
        cells.push({
          id: readId(cell),
          colSpan: readTableNumber(cell, 'colspan', 1),
          rowSpan: readTableNumber(cell, 'rowspan', 1),
          children: cellBlocks.fromBlocksContent(cell),
        })
      })
      rows.push({ id: readId(row), cells })
    })
    return {
      type: TABLE,
      id: readId(node),
      headerRows: readTableNumber(node, 'headerRows', 0),
      headerColumns: readTableNumber(node, 'headerColumns', 0),
      rows,
    }
  },
  normalize: (block, converter) => {
    if (!isBlock(block, TABLE)) {
      return block
    }
    if (converter.isInTable) {
      return normalizeTableAtom(block, converter.createId)
    }
    const normalized = normalizeAstTableShape(block, converter.createId)
    if (normalized === undefined) {
      return undefined
    }
    const cellBlocks = converter.cellBlocks()
    return {
      type: TABLE,
      ...normalized,
      rows: normalized.rows.map((row) => ({
        ...row,
        cells: row.cells.map((cell) => ({ ...cell, children: cellBlocks.normalizeBlocks(cell.children) })),
      })),
    }
  },
}

const rawTypstKind: BlockKind = {
  name: RAW_TYPST,
  extensions: [createRawTypstNode(idAttribute)],
  idNodeNames: [RAW_TYPST],
  toContent: (block) =>
    isBlock(block, RAW_TYPST) ? { type: RAW_TYPST, attrs: { id: block.id, src: block.src } } : undefined,
  fromNode: (node): BlockOf<'rawTypst'> => ({ type: RAW_TYPST, id: readId(node), src: readRawTypstAttrs(node).src }),
}

// ---------------------------------------------------------------------------
// 図
// ---------------------------------------------------------------------------

/**
 * 図の中を正規化する。キャプションを正規形にし、中身の無いキャプション（空のテキスト・改行だけ）は `[]` にする（キャプション無しの
 * 唯一の表し方。#487 の 5）。既定値の `align`（`center`）は書かない（05 §2）。図そのものは落とさない（`undefined` を返さない）
 */
const normalizeFigure = (block: BlockOf<'figure'>): BlockOf<'figure'> => {
  const { align, ...rest } = block
  const caption = normalizeInlines(block.caption)
  return {
    ...rest,
    ...(align === undefined || align === 'center' ? {} : { align }),
    caption: hasNoContent(caption) ? [] : caption,
  }
}

const figureKind: BlockKind = {
  name: FIGURE,
  // NodeView の画像の URL と文言は `createTepstExtensions` が渡す
  extensions: [],
  idNodeNames: [FIGURE],
  toContent: (block) => {
    if (!isBlock(block, FIGURE)) {
      return undefined
    }
    // キャプションが空（中身の無いもの）なら、キャプションのノードを作らない（#487 の 5）。別行数式は置けない
    const caption = toInlineContent(block.caption)
    const hasCaption = !hasNoContent(normalizeInlines(block.caption))
    return {
      type: FIGURE,
      attrs: { id: block.id, asset: block.asset, width: block.width ?? null, align: block.align ?? null },
      ...(hasCaption
        ? { content: [{ type: FIGURE_CAPTION, ...(caption.length > 0 ? { content: caption } : {}) }] }
        : {}),
    }
  },
  fromNode: (node): BlockOf<'figure'> => {
    const { asset, width, align } = readFigureAttrs(node)
    const caption = node.firstChild
    return normalizeFigure({
      type: FIGURE,
      id: readId(node),
      asset,
      ...(width === null ? {} : { width }),
      ...(align === null ? {} : { align }),
      // 空のキャプション（編集中に残したもの）は、AST では `[]` になる
      caption: caption === null ? [] : fromInlineContent(caption),
    })
  },
  normalize: (block) => (isBlock(block, FIGURE) ? normalizeFigure(block) : block),
}

/** 編集できるブロックの種類 */
const BLOCK_KINDS: readonly BlockKind[] = [
  paragraphKind,
  headingKind,
  titleKind,
  blockquoteKind,
  bulletListKind,
  orderedListKind,
  codeBlockKind,
  horizontalRuleKind,
  pageBreakKind,
  tableKind,
  rawTypstKind,
  figureKind,
]

/** ブロックの種類の名前（Tiptap のノードの名前と同じ）。ブロックの入力規則を有効にする拡張の名前に使う */
export const BLOCK_KIND_NAMES: readonly string[] = BLOCK_KINDS.map((kind) => kind.name)

const BLOCK_KINDS_BY_NAME: ReadonlyMap<string, BlockKind> = new Map(BLOCK_KINDS.map((kind) => [kind.name, kind]))

// ---------------------------------------------------------------------------
// TepstDocument → ProseMirror
// ---------------------------------------------------------------------------

// 入れ子のブロックの変換が子の変換に自分を使うので、`converter` 自身を渡す
const createConverter = (createId: CreateBlockId, isInTable = false): BlockConverter => {
  const converter: BlockConverter = {
    isInTable,
    createId,
    cellBlocks: () => (isInTable ? converter : createConverter(createId, true)),
    toBlocksContent: (blocks) =>
      blocks.map(
        (block) => BLOCK_KINDS_BY_NAME.get(block.type)?.toContent(block, converter) ?? toAtomContent(ATOM_BLOCK, block),
      ),
    fromBlocksContent: (parent) => {
      const blocks: BlockNode[] = []
      parent.forEach((node) => {
        if (node.type.name === ATOM_BLOCK) {
          blocks.push(readAtomNode(node))
          return
        }
        const kind = BLOCK_KINDS_BY_NAME.get(node.type.name)
        if (kind === undefined) {
          throw new Error(`ブロックに変換できないノード（${node.type.name}）`)
        }
        blocks.push(kind.fromNode(node, converter))
      })
      return blocks
    },
    normalizeBlocks: (blocks) =>
      blocks.flatMap((block) => {
        const normalize = BLOCK_KINDS_BY_NAME.get(block.type)?.normalize
        if (normalize === undefined) {
          return [block]
        }
        const normalized = normalize(block, converter)
        return normalized === undefined ? [] : [normalized]
      }),
  }
  return converter
}

/**
 * 文書の本文を Tiptap の内容（`setContent` に渡す形）にする。先に正規形にするので、空の文字ブロックは表示しない
 * （編集中の空のブロックは選択のある 1 つだけにする。#193 の決定 1）
 */
export const toProseMirrorContent = (document: TepstDocument, createId: CreateBlockId = createBlockId): JSONContent => {
  const converter = createConverter(createId)
  const content = converter.toBlocksContent(converter.normalizeBlocks(document.body))
  // ProseMirror の doc は空にできない（`block+`）。空の本文は、表示のために空の段落を 1 つ置く（AST には書き出さない）。
  // 最初から `id` を付ける。打った文字と一緒に `id` を振ると段落の DOM が作り直され、変換が途切れる（#470）
  return { type: 'doc', content: content.length > 0 ? content : [{ type: 'paragraph', attrs: { id: createId() } }] }
}

/**
 * 文書の本文を、アダプタが書き出すのと同じ正規形にする（`BLOCK_KINDS` の `normalize` を使う）。
 * 正規形でない文書の往復（AST → ProseMirror → AST）の結果はこれと同じになる。atom になるブロックは変えない
 */
export const normalizeDocument = (document: TepstDocument): TepstDocument => ({
  ...document,
  body: createConverter(createBlockId).normalizeBlocks(document.body),
})

// ---------------------------------------------------------------------------
// ProseMirror → TepstDocument
// ---------------------------------------------------------------------------

/**
 * ProseMirror の文書を TepstDocument にする。本文以外（`meta`・`settings` など）は `base` から引き継ぐ。
 * 編集できるブロックの中は正規形（05 §4.2）で書き出す。編集中の空の文字ブロック（選択のあるもの）も落とす（#193 の決定 5）
 */
export const fromProseMirror = (
  doc: ProseMirrorNode,
  base: TepstDocument,
  createId: CreateBlockId = createBlockId,
): TepstDocument => {
  const converter = createConverter(createId)
  return { ...base, body: converter.normalizeBlocks(converter.fromBlocksContent(doc)) }
}

/** JSON の値として等しいか（オブジェクトのキーの順序は問わない） */
const isJsonEqual = (a: unknown, b: unknown): boolean => {
  if (a === b) {
    return true
  }
  if (Array.isArray(a) || Array.isArray(b)) {
    return (
      Array.isArray(a) &&
      Array.isArray(b) &&
      a.length === b.length &&
      a.every((value, index) => isJsonEqual(value, b[index]))
    )
  }
  if (typeof a !== 'object' || typeof b !== 'object' || a === null || b === null) {
    return false
  }
  const aEntries = Object.entries(a).filter(([, value]) => value !== undefined)
  const bRecord = new Map(Object.entries(b).filter(([, value]) => value !== undefined))
  return aEntries.length === bRecord.size && aEntries.every(([key, value]) => isJsonEqual(value, bRecord.get(key)))
}

/**
 * 2 つの文書が、正規形（05 §4.2）にすると同じ内容か。未保存の判定と、エディタが変更を DocStore に入れるかの判定に使う
 * （#193 の決定 7）。空のブロックを足して消しただけの文書・打って消しただけの文書は、同じ内容になる
 */
export const isSameDocumentContent = (a: TepstDocument, b: TepstDocument): boolean =>
  a === b || isJsonEqual(normalizeDocument(a), normalizeDocument(b))

// ---------------------------------------------------------------------------
// スキーマ
// ---------------------------------------------------------------------------

const docNode = Node.create({
  name: 'doc',
  topNode: true,
  content: 'block+',
})

const ID_NODE_NAMES: ReadonlySet<string> = new Set([...BLOCK_KINDS.flatMap((kind) => kind.idNodeNames), 'math'])

/**
 * ブロックの `id` が無いか重複していたら振り直す（分割・貼り付け・リストや引用の持ち上げで起きる）。
 * 正本の `id` は重複させない（05 §2）。入れ子のブロックとリストの項目も、文書の順（親が子より先）にたどり、
 * 重複したら先に現れたものが `id` を保つ
 */
const createBlockIdExtension = (createId: CreateBlockId): AnyExtension =>
  Extension.create({
    name: 'tepstBlockId',
    addProseMirrorPlugins: () => [
      new Plugin({
        key: new PluginKey('tepstBlockId'),
        appendTransaction: (transactions, _oldState, newState) => {
          if (!transactions.some((transaction) => transaction.docChanged)) {
            return null
          }
          const seen = new Set<string>()
          const { tr } = newState
          newState.doc.descendants((node, position) => {
            if (ID_NODE_NAMES.has(node.type.name)) {
              const id = readAttr(node, 'id')
              if (typeof id === 'string' && !seen.has(id)) {
                seen.add(id)
              } else {
                const nextId = createId()
                seen.add(nextId)
                tr.setNodeAttribute(position, 'id', nextId)
              }
            }
            // コードブロックと atom の中にはノードが無いので、たどらない
            return !node.isAtom && node.type.name !== CODE_BLOCK
          })
          if (!tr.docChanged) {
            return null
          }
          // `id` の属性だけを変えるので、セルの範囲の選択は同じセルのまま（tiptap-table.ts）
          keepCellSelection(tr, newState.selection)
          keepInputRuleUndoable(transactions, newState, tr)
          return tr
        },
      }),
    ],
  })

/** `createTepstExtensions` の、表の command・図の表示などの設定 */
export interface TepstExtensionOptions {
  readonly onTableChangeRejected?: (reason: TableChangeRejection) => void
  readonly runAsHistoryStep?: RunAsHistoryStep
  /** 図の NodeView の画像の URL と文言 */
  readonly figure?: FigureViewOptions
  /** IME の変換中か（ProseMirror の `view.composing` より早く立つ判定）。空のキャプションを変換中に消さないために使う */
  readonly isComposing?: () => boolean
}

/**
 * 構造化エディタの Tiptap の拡張。`StarterKit` などの既製の拡張は使わず、AST と対応を取れるものだけを置く
 * （理由は 04 §4.2。Tiptap の履歴の拡張は入れない。履歴は DocStore が持つ）
 */
export const createTepstExtensions = (
  createId: CreateBlockId,
  { onTableChangeRejected, runAsHistoryStep, figure = {}, isComposing }: TepstExtensionOptions = {},
): AnyExtension[] => [
  docNode,
  // 箇条書きと番号付きリストは同じ `listItem` を置くので、同じ拡張を 2 回入れない
  ...new Set(BLOCK_KINDS.flatMap((kind) => kind.extensions)),
  ...createFigureNodes(idAttribute, () => figure),
  createFigureExtension(isComposing),
  ...inlineExtensions(idAttribute),
  createAtomNode(ATOM_BLOCK),
  createBlockKeymapExtension(runAsHistoryStep),
  // ブロックのキーより後ろに置き、そのキーマップより先に呼ばれるようにする（セルの範囲の選択の Enter・Backspace・Delete を先に扱う）
  createTableEditingExtension(runAsHistoryStep),
  // 優先度が低いので、並びによらず、Tiptap の既定の Keymap も含めたほかのキーマップの後に呼ばれる
  createTableBoundaryKeymapExtension(),
  createTableNormalizationExtension(createId, onTableChangeRejected),
  createTableHeaderExtension(),
  createBlockIdExtension(createId),
  createEmptyBlockExtension(isComposing),
]
