// 初版: Claude Code / claude-opus-5-5 / 2026-11-06 (#184)
//
// AST（`@tepst/platform` の生成された型）の既知のノードを、具体的な型に絞る型ガード。
// 生成された `BlockNode`・`InlineNode` は未知のノード（`{ type: string; [key: string]: unknown }`）を含むので、
// `type` を比べるだけでは絞れず、形の壊れた既知のノードも型検査を通る（PR #155 のレビュー）。
// ここではフィールドの形まで確かめる。子の並び（`children` など）は配列であることだけを確かめ、
// 要素はそれを読む側が同じガードで確かめる（入れ子を 1 回でたどり切るため）。
// 形の検査の正本は Rust の `load` で、ここはエディタが「知っている形か」を見分けるためだけに使う（02 §8 の 2）。

import { isAstTableShape } from './table-shape'

import type {
  BlockNode,
  FigureAlign,
  InlineNode,
  ListItem,
  MathSyntax,
  ParagraphAlign,
  TextMark,
} from '@tepst/platform'

/**
 * テキストのマークの順位（05 §4.2。Rust の `TextMark` の宣言順）。正規形のマークはこの順に並ぶ。
 * `TextMark` のすべての値を持つことを型で確かめる。Rust の宣言を並べ替えたり足したりしたら、ここも同時に替える
 */
const TEXT_MARK_RANK: { readonly [M in TextMark]: number } = { bold: 0, italic: 1, underline: 2, strike: 3, code: 4 }

const TEXT_MARKS: ReadonlySet<string> = new Set(Object.keys(TEXT_MARK_RANK))

/** テキストのマークを正規形の順に並べたもの */
export const TEXT_MARK_ORDER: readonly TextMark[] = Object.keys(TEXT_MARK_RANK)
  .filter((mark): mark is TextMark => TEXT_MARKS.has(mark))
  .toSorted((a, b) => TEXT_MARK_RANK[a] - TEXT_MARK_RANK[b])

const MATH_SYNTAXES: ReadonlySet<string> = new Set<MathSyntax>(['typst', 'latex', 'latex-gui'])
const PARAGRAPH_ALIGNS: ReadonlySet<string> = new Set<ParagraphAlign>(['left', 'center', 'right', 'justify'])
const FIGURE_ALIGNS: ReadonlySet<string> = new Set<FigureAlign>(['left', 'center', 'right'])

/** 既知のインラインの `type` */
export type KnownInlineType = 'text' | 'math' | 'hardBreak' | 'footnote' | 'link' | 'pluginInline'

/** `type` が `T` の既知のインライン */
export type InlineOf<T extends KnownInlineType> = Extract<InlineNode, { readonly type: T }>

/**
 * 型ガードを持つブロックの `type`。エディタで編集できるブロックを足すとき（#187 など）に、
 * ここと `BLOCK_SHAPES` に足す
 */
export type GuardedBlockType =
  | 'paragraph'
  | 'title'
  | 'blockquote'
  | 'bulletList'
  | 'orderedList'
  | 'heading'
  | 'codeBlock'
  | 'horizontalRule'
  | 'pageBreak'
  | 'table'
  | 'rawTypst'
  | 'figure'
  | 'pluginBlock'

/** `type` が `T` の既知のブロック */
export type BlockOf<T extends GuardedBlockType> = Extract<BlockNode, { readonly type: T }>

type Fields = Readonly<Record<string, unknown>>

const isRecord = (value: unknown): value is Fields =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

/** `required` のキーをすべて持ち、ほかには `optional` のキーだけを持つか（Rust の `deny_unknown_fields` に当たる） */
const hasKeys = (node: Fields, required: readonly string[], optional: readonly string[] = []): boolean =>
  required.every((key) => key in node) &&
  Object.keys(node).every((key) => key === 'type' || required.includes(key) || optional.includes(key))

const isOptional = (value: unknown, check: (value: unknown) => boolean): boolean => value === undefined || check(value)

const isString = (value: unknown): value is string => typeof value === 'string'

const isBoolean = (value: unknown): value is boolean => typeof value === 'boolean'

/** 見出しの階層の範囲（Rust の `HeadingBlock` は 1 から 6 でなければ読めない） */
const isHeadingLevel = (value: unknown): value is number =>
  typeof value === 'number' && Number.isInteger(value) && value >= 1 && value <= 6

/** `TextMark` の値か */
export const isTextMark = (value: unknown): value is TextMark => isString(value) && TEXT_MARKS.has(value)

/** `ParagraphAlign` の値か */
export const isParagraphAlign = (value: unknown): value is ParagraphAlign =>
  isString(value) && PARAGRAPH_ALIGNS.has(value)

/** `FigureAlign` の値か */
export const isFigureAlign = (value: unknown): value is FigureAlign => isString(value) && FIGURE_ALIGNS.has(value)

const isTextMarks = (value: unknown): boolean => Array.isArray(value) && value.every(isTextMark)

/** 既知のインラインの形。`type` は呼ぶ前に確かめてある */
const INLINE_SHAPES: { readonly [T in KnownInlineType]: (node: Fields) => boolean } = {
  text: (node) => hasKeys(node, ['text'], ['marks']) && isString(node.text) && isOptional(node.marks, isTextMarks),
  math: (node) =>
    hasKeys(node, ['id', 'syntax', 'src'], ['display']) &&
    isString(node.id) &&
    isOptional(node.display, isBoolean) &&
    isString(node.syntax) &&
    MATH_SYNTAXES.has(node.syntax) &&
    isString(node.src),
  hardBreak: (node) => hasKeys(node, []),
  footnote: (node) => hasKeys(node, ['content']) && Array.isArray(node.content),
  link: (node) => hasKeys(node, ['url', 'children']) && isString(node.url) && Array.isArray(node.children),
  pluginInline: (node) =>
    hasKeys(node, ['plugin', 'node'], ['attrs', 'children']) &&
    isString(node.plugin) &&
    isString(node.node) &&
    isOptional(node.attrs, isRecord) &&
    isOptional(node.children, Array.isArray),
}

const isTableCell = (value: unknown): boolean =>
  isRecord(value) &&
  !('type' in value) &&
  hasKeys(value, ['id', 'children'], ['colSpan', 'rowSpan']) &&
  isString(value.id) &&
  Array.isArray(value.children) &&
  isOptional(value.colSpan, isNumber) &&
  isOptional(value.rowSpan, isNumber)

const isNumber = (value: unknown): value is number => typeof value === 'number'

const isTableRow = (value: unknown): boolean =>
  isRecord(value) &&
  !('type' in value) &&
  hasKeys(value, ['id', 'cells']) &&
  isString(value.id) &&
  Array.isArray(value.cells) &&
  value.cells.every(isTableCell)

/** 型ガードを持つブロックの形。`type` は呼ぶ前に確かめてある */
const BLOCK_SHAPES: { readonly [T in GuardedBlockType]: (node: Fields) => boolean } = {
  pluginBlock: (node) =>
    hasKeys(node, ['id', 'plugin', 'node'], ['attrs', 'children']) &&
    isString(node.id) &&
    isString(node.plugin) &&
    isString(node.node) &&
    isOptional(node.attrs, isRecord) &&
    isOptional(node.children, Array.isArray),
  paragraph: (node) =>
    hasKeys(node, ['id', 'children'], ['align']) &&
    isString(node.id) &&
    isOptional(node.align, isParagraphAlign) &&
    Array.isArray(node.children),
  title: (node) => hasKeys(node, ['id', 'children']) && isString(node.id) && Array.isArray(node.children),
  blockquote: (node) => hasKeys(node, ['id', 'children']) && isString(node.id) && Array.isArray(node.children),
  bulletList: (node) => hasKeys(node, ['id', 'items']) && isString(node.id) && Array.isArray(node.items),
  orderedList: (node) => hasKeys(node, ['id', 'items']) && isString(node.id) && Array.isArray(node.items),
  heading: (node) =>
    hasKeys(node, ['id', 'level', 'children']) &&
    isString(node.id) &&
    isHeadingLevel(node.level) &&
    Array.isArray(node.children),
  codeBlock: (node) =>
    hasKeys(node, ['id', 'src'], ['language']) &&
    isString(node.id) &&
    isString(node.src) &&
    isOptional(node.language, isString),
  horizontalRule: (node) => hasKeys(node, ['id']) && isString(node.id),
  pageBreak: (node) => hasKeys(node, ['id']) && isString(node.id),
  table: (node) =>
    hasKeys(node, ['id', 'rows'], ['headerRows', 'headerColumns']) &&
    isString(node.id) &&
    Array.isArray(node.rows) &&
    node.rows.every(isTableRow) &&
    isOptional(node.headerRows, isNumber) &&
    isOptional(node.headerColumns, isNumber),
  rawTypst: (node) => hasKeys(node, ['id', 'src']) && isString(node.id) && isString(node.src),
  // `width` と `asset` の値は検査しない（05 §2）。表示の前に形を確かめるのは NodeView（tiptap-figure.ts）である
  figure: (node) =>
    hasKeys(node, ['id', 'asset', 'caption'], ['width', 'align']) &&
    isString(node.id) &&
    isString(node.asset) &&
    isOptional(node.width, isString) &&
    isOptional(node.align, isFigureAlign) &&
    Array.isArray(node.caption),
}

/**
 * `node` が `type` の既知のインラインで、形が正しいか。
 * 形の壊れたノード（余分なキー・型の違う値）は偽になるので、呼ぶ側は未知のノードと同じように扱う
 */
export const isInline = <T extends KnownInlineType>(node: InlineNode, type: T): node is InlineOf<T> =>
  node.type === type && INLINE_SHAPES[type](node)

/** `node` が `type` の既知のブロックで、形が正しいか（`isInline` と同じ考え方） */
export const isBlock = <T extends GuardedBlockType>(node: BlockNode, type: T): node is BlockOf<T> =>
  node.type === type && BLOCK_SHAPES[type](node)

/**
 * `value` がリストの項目（`ListItem`）の形か。項目はブロックではないので `type` を持たない（持てば形が壊れている）。
 * `children` の要素は読む側が `isBlock` で確かめる
 */
export const isListItem = (value: unknown): value is ListItem =>
  isRecord(value) &&
  Object.keys(value).every((key) => key === 'id' || key === 'children') &&
  isString(value.id) &&
  Array.isArray(value.children)

// クリップボードに入った AST は本文の外から来るので、既知の型は位置と子の形まで確かめる。
const isKnownInline = (type: string): type is KnownInlineType => Object.hasOwn(INLINE_SHAPES, type)
const isKnownBlock = (type: string): type is GuardedBlockType => Object.hasOwn(BLOCK_SHAPES, type)
// tepst-model の DEPRECATED_NODE_TYPES と同じ。未知型としては取り込まない。
const deprecatedNodeTypes: ReadonlySet<string> = new Set(['mathBlock', 'mathInline'])

const isInlineSequence = (value: unknown, canDisplay = false): boolean =>
  Array.isArray(value) && value.every((node: unknown) => isClipboardInline(node, canDisplay))

const isClipboardInline = (value: unknown, canDisplay: boolean): boolean => {
  if (!isRecord(value) || typeof value.type !== 'string' || isKnownBlock(value.type)) return false
  const { type } = value
  if (!isKnownInline(type)) return !deprecatedNodeTypes.has(type)
  if (!INLINE_SHAPES[type](value)) return false
  switch (type) {
    case 'math':
      return canDisplay || value.display !== true
    case 'link':
      return isInlineSequence(value.children)
    case 'footnote':
      return isInlineSequence(value.content)
    case 'pluginInline':
      return value.children === undefined || isInlineSequence(value.children)
    default:
      return true
  }
}

const isBlockSequence = (value: unknown): boolean => Array.isArray(value) && value.every(isClipboardBlock)

const isClipboardBlock = (value: unknown): boolean => {
  if (!isRecord(value) || typeof value.type !== 'string' || isKnownInline(value.type)) return false
  const { type } = value
  if (!isKnownBlock(type)) return !deprecatedNodeTypes.has(type)
  const node = { ...value, type }
  if (!isBlock(node, type)) return false
  switch (type) {
    case 'rawTypst':
      return false
    case 'paragraph':
      return isInlineSequence(value.children, true)
    case 'title':
    case 'heading':
      return isInlineSequence(value.children)
    case 'figure':
      return isInlineSequence(value.caption)
    case 'blockquote':
      return isBlockSequence(value.children)
    case 'pluginBlock':
      return value.children === undefined || isBlockSequence(value.children)
    case 'bulletList':
    case 'orderedList':
      return (
        Array.isArray(value.items) &&
        value.items.every((item: unknown) => isListItem(item) && isBlockSequence(item.children))
      )
    case 'table':
      return (
        isBlock(node, 'table') &&
        isAstTableShape(node) &&
        node.rows.every((row) => row.cells.every((cell) => cell.children.every(isClipboardBlock)))
      )
    default:
      return true
  }
}

export const isClipboardAst = (value: unknown, kind: 'block' | 'inline'): boolean =>
  kind === 'block' ? isClipboardBlock(value) : isClipboardInline(value, false)
