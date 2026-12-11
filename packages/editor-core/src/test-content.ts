// 初版: Claude Code / claude-opus-5-5 / 2026-11-06 (#184)
// 正規化と往復で「内容」が変わらないことを確かめるための射影（テストからだけ使う。PR #188 のレビューの指摘 1）。
//
// 正規化の結果どうしを比べるだけでは、正規化が中身を捨てても気づけない。そこで、正規化で変わってよいもの（テキストの区切り・
// マークの並び・リンクの区切り・空のテキスト・空の `attrs`・`children`）を消した射影を作り、前後で比べる。
// 射影は、1 文字ごとの（文字・マークの集合・囲むリンクの URL）と、テキスト以外のノードの並びである。
// `normal-form.ts` の関数は使わず、別に書く（同じ誤りを射影にも持ち込まないため）。

import { isBlock, isInline, isListItem } from './ast-nodes'

import type { BlockNode, InlineNode } from '@tepst/platform'

/** インラインの並びの射影。`links` は囲むリンクの URL（外から順） */
export const inlineContent = (inlines: readonly InlineNode[], links: readonly string[] = []): string[] =>
  inlines.flatMap((node): string[] => {
    if (isInline(node, 'text')) {
      const marks = [...new Set(node.marks ?? [])].toSorted()
      // 書記素ではなくコードポイントで分ける。テキストを結合すると、境目の書記素はまとまり方が変わることがあるため
      return Array.from(node.text, (char) => JSON.stringify(['char', char, marks, links]))
    }
    if (isInline(node, 'link')) {
      const inner = inlineContent(node.children, [...links, node.url])
      // 空のリンクは Typst では URL を表示するので、中身が無いこと自体が内容である
      return inner.length > 0 ? inner : [JSON.stringify(['emptyLink', [...links, node.url]])]
    }
    if (isInline(node, 'footnote')) {
      return [JSON.stringify(['footnote', links]), ...inlineContent(node.content), 'end']
    }
    if (isInline(node, 'pluginInline')) {
      const attrs = node.attrs !== undefined && Object.keys(node.attrs).length > 0 ? node.attrs : null
      return [
        JSON.stringify(['pluginInline', node.plugin, node.node, attrs, links]),
        ...inlineContent(node.children ?? []),
        'end',
      ]
    }
    if (isInline(node, 'math')) {
      return [JSON.stringify([node.type, node.id, node.display === true, node.syntax, node.src, links])]
    }
    // 改行・未知のノード・形の壊れたノードは、そのまま
    return [JSON.stringify(['node', node, links])]
  })

/**
 * ブロックの射影。段落は `id`・`align` と中身の射影、見出しは `id`・`level` と中身の射影、引用・リストは `id` と子の射影（`end` で閉じる）、
 * ほかのブロック（コードブロック・水平線・改ページ・atom になるもの）はそのまま。
 * エディタで atom になる形（`items: []`・空の項目など）の引用・リストも構造として射影する。atom が元のまま保たれることは、
 * 射影ではなく往復のテスト（`toEqual(normalizeDocument(document))`）で確かめる。
 * 中身の無いブロック（空の段落・見出し・表題・コードブロックと、中身が無い引用・リスト・項目）は内容を持たないので射影しない
 * （正規形は空の文字ブロックを持たない。#193 の決裁 5）。atom の中も同じに射影するので、atom は前後で同じ射影になる
 */
/** リンクの外の改行の射影。改行だけの段落・見出し・表題は中身が無い（正規形で落ちる） */
const HARD_BREAK_TOKEN = JSON.stringify(['node', { type: 'hardBreak' }, []])

const hasContent = (inner: readonly string[]): boolean => inner.some((token) => token !== HARD_BREAK_TOKEN)

const blockContent = (block: BlockNode): string[] => {
  const container = (header: unknown, inner: readonly string[]): string[] =>
    inner.length > 0 ? [JSON.stringify(header), ...inner, 'end'] : []
  if (isBlock(block, 'paragraph')) {
    const inner = inlineContent(block.children)
    return hasContent(inner) ? [JSON.stringify(['paragraph', block.id, block.align ?? null]), ...inner] : []
  }
  if (isBlock(block, 'heading')) {
    const inner = inlineContent(block.children)
    return hasContent(inner) ? [JSON.stringify(['heading', block.id, block.level]), ...inner] : []
  }
  if (isBlock(block, 'title')) {
    const inner = inlineContent(block.children)
    return hasContent(inner) ? [JSON.stringify(['title', block.id]), ...inner] : []
  }
  if (isBlock(block, 'codeBlock') && block.src === '') {
    return []
  }
  if (isBlock(block, 'figure')) {
    // 図は中身が無くても内容である（画像）。中身の無いキャプションは、キャプション無し（`[]`）と同じ。`align` の既定値は中央
    const inner = inlineContent(block.caption)
    return [
      JSON.stringify(['figure', block.id, block.asset, block.width ?? null, block.align ?? 'center']),
      ...(hasContent(inner) ? inner : []),
      'end',
    ]
  }
  if (block.type === 'table' && Array.isArray(block.rows)) {
    const rows: readonly { id: string; cells: { id: string; children: BlockNode[] }[] }[] = block.rows
    return [
      JSON.stringify(['table', block.id]),
      ...rows.flatMap((row) =>
        row.cells.flatMap((cell) => container(['tableCell', row.id, cell.id], cell.children.flatMap(blockContent))),
      ),
      'end',
    ]
  }
  if (isBlock(block, 'blockquote')) {
    return container(['blockquote', block.id], block.children.flatMap(blockContent))
  }
  if ((isBlock(block, 'bulletList') || isBlock(block, 'orderedList')) && block.items.every(isListItem)) {
    return container(
      [block.type, block.id],
      block.items.flatMap((item) => container(['listItem', item.id], item.children.flatMap(blockContent))),
    )
  }
  return [JSON.stringify(block)]
}

/** 本文の射影。最上位のブロックごとに分ける。中身の無いブロックは除く */
export const bodyContent = (body: readonly BlockNode[]): string[][] =>
  body.map(blockContent).filter((content) => content.length > 0)
