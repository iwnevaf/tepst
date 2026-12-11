// 初版: Claude Code / claude-opus-5-5 / 2026-11-06 (#184)
//
// エディタの正規形（05 §4.2）への正規化。アダプタ（tiptap-adapter.ts）は、ProseMirror から AST に戻すときに
// これを通して、正規形で書き出す。往復の性質（AST → ProseMirror → AST で変わらない）は正規形の文書について成り立つ。
// ここはインラインの並び（と、その中のリンク・脚注・プラグインのインラインの中身）を正規化する。ブロックの中をどう正規化するかは、
// tiptap-adapter.ts の `BLOCK_KINDS` の `normalize` に、ブロックの種類ごとに書く（#187 が足す）。

import { TEXT_MARK_ORDER, isInline } from './ast-nodes'

import type { InlineOf } from './ast-nodes'
import type { InlineNode, TextMark } from '@tepst/platform'

/** マークを正規形の順に並べ、重複を除く */
export const normalizeMarks = (marks: readonly TextMark[]): TextMark[] =>
  TEXT_MARK_ORDER.filter((mark) => marks.includes(mark))

const hasSameMarks = (a: readonly TextMark[], b: readonly TextMark[]): boolean =>
  a.length === b.length && a.every((mark, index) => mark === b[index])

/** テキストを作る。マークが無ければ `marks` を書かない（`marks: []` は正規形ではない） */
export const textNode = (text: string, marks: readonly TextMark[] = []): InlineOf<'text'> =>
  marks.length > 0 ? { type: 'text', text, marks: [...marks] } : { type: 'text', text }

/**
 * 隣のリンクと結合できるリンクか。中身が空でなく、テキストだけのもの。
 * 空のリンクは Typst では URL を表示するので、中身のあるリンクと結合すると見た目が変わる。
 * テキスト以外を含むリンクはエディタでは atom なので、編集できるリンクを atom に取り込まないように結合しない
 */
export const isMergeableLink = (node: InlineNode): node is InlineOf<'link'> =>
  isInline(node, 'link') && node.children.length > 0 && node.children.every((child) => isInline(child, 'text'))

/** 1 つのノードの中を正規化する。空のテキストは `undefined` にして捨てさせる */
const normalizeInline = (node: InlineNode, isDisplayAllowed: boolean): InlineNode | undefined => {
  if (isInline(node, 'text')) {
    return node.text === '' ? undefined : textNode(node.text, normalizeMarks(node.marks ?? []))
  }
  if (isInline(node, 'link')) {
    return { type: 'link', url: node.url, children: normalizeInlines(node.children) }
  }
  if (isInline(node, 'footnote')) {
    return { type: 'footnote', content: normalizeInlines(node.content) }
  }
  if (isInline(node, 'pluginInline')) {
    // 空の `attrs`・`children` は書かない（Rust の `skip_serializing_if` と同じ）
    const { attrs, children, ...rest } = node
    const normalizedChildren = normalizeInlines(children ?? [])
    return {
      ...rest,
      ...(attrs !== undefined && Object.keys(attrs).length > 0 ? { attrs } : {}),
      ...(normalizedChildren.length > 0 ? { children: normalizedChildren } : {}),
    }
  }
  if (isInline(node, 'math')) {
    const { id, syntax, src } = node
    // 既定の `display: false` と段落直下以外の `display: true` は正規形で落とす（05 §2・ADR-0011）
    return isDisplayAllowed && node.display === true
      ? { type: 'math', id, display: true, syntax, src }
      : { type: 'math', id, syntax, src }
  }
  // 改行・未知のノード・形の壊れた既知のノードは、元のまま保つ
  return node
}

/** 隣り合う 2 つのノードを 1 つにできれば、結合したノードを返す */
const merge = (previous: InlineNode, next: InlineNode): InlineNode | undefined => {
  if (isInline(previous, 'text') && isInline(next, 'text')) {
    const marks = previous.marks ?? []
    return hasSameMarks(marks, next.marks ?? []) ? textNode(previous.text + next.text, marks) : undefined
  }
  if (isMergeableLink(previous) && isMergeableLink(next) && previous.url === next.url) {
    // 境目のテキストも結合する
    return { type: 'link', url: previous.url, children: normalizeInlines([...previous.children, ...next.children]) }
  }
  return undefined
}

/**
 * インラインの並びを正規形にする（05 §4.2）。
 * 空のテキストを捨て、マークを並べ替え、マークの同じ隣り合うテキストと、URL の同じ隣り合うリンクを結合する。
 * `allowDisplay: true`（段落直下）のときだけ数式の `display: true` を保ち、それ以外は `display` を省略する。
 * 正規化は冪等である（正規形の並びを渡すと、同じ内容の並びが返る）
 */
export const normalizeInlines = (
  inlines: readonly InlineNode[],
  options: { readonly allowDisplay?: boolean } = {},
): InlineNode[] => {
  const isDisplayAllowed = options.allowDisplay ?? false
  const out: InlineNode[] = []
  for (const inline of inlines) {
    const node = normalizeInline(inline, isDisplayAllowed)
    if (node === undefined) {
      continue
    }
    const previous = out.at(-1)
    const merged = previous === undefined ? undefined : merge(previous, node)
    if (merged === undefined) {
      out.push(node)
    } else {
      out[out.length - 1] = merged
    }
  }
  return out
}
