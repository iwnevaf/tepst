// 初版: Claude Code / claude-opus-5-5 / 2026-11-06 (#184)
import fc from 'fast-check'
import { describe, expect, it } from 'vitest'

import { TEXT_MARK_ORDER, isInline } from './ast-nodes'
import { normalizeInlines } from './normal-form'
import { rawDocumentArbitrary, rawInlinesArbitrary } from './test-arbitraries'
import { bodyContent, inlineContent } from './test-content'
import { createTestDocument } from './test-document'
import { normalizeDocument, toProseMirrorContent } from './tiptap-adapter'
import { ATOM_BLOCK } from './tiptap-schema'

import type { BlockNode, InlineNode, TepstDocument } from '@tepst/platform'

const link = (url: string, children: InlineNode[]): InlineNode => ({ type: 'link', url, children })

/**
 * 05 §4.2 のエディタの正規形の条件を、`normalizeInlines` とは別に書いたもの。
 * 正規化の実装の誤りを、正規化の結果どうしの比較だけでは見逃すので、条件を直接確かめる
 */
const normalFormViolations = (inlines: readonly InlineNode[], path = '', isDisplayAllowed = false): string[] =>
  inlines.flatMap((node, index): string[] => {
    const at = `${path}[${String(index)}]`
    const previous = inlines[index - 1]
    const violations: string[] = []
    if (isInline(node, 'math')) {
      if (node.display === false) {
        violations.push(`${at}: 省略できる display: false`)
      }
      if (!isDisplayAllowed && node.display === true) {
        violations.push(`${at}: 段落の直下以外に display: true`)
      }
    }
    if (isInline(node, 'text')) {
      if (node.text === '') {
        violations.push(`${at}: 空のテキスト`)
      }
      if (node.marks !== undefined) {
        const ranks = node.marks.map((mark) => TEXT_MARK_ORDER.indexOf(mark))
        if (ranks.length === 0 || ranks.some((rank, i) => i > 0 && rank <= (ranks[i - 1] ?? -1))) {
          violations.push(`${at}: マークが空か、順序・重複が正規形でない`)
        }
      }
      if (previous !== undefined && isInline(previous, 'text')) {
        if (JSON.stringify(previous.marks ?? []) === JSON.stringify(node.marks ?? [])) {
          violations.push(`${at}: マークの同じテキストが隣り合う`)
        }
      }
    }
    if (isInline(node, 'link')) {
      const isTextOnly = (children: readonly InlineNode[]) =>
        children.length > 0 && children.every((child) => isInline(child, 'text'))
      if (
        previous !== undefined &&
        isInline(previous, 'link') &&
        previous.url === node.url &&
        isTextOnly(previous.children) &&
        isTextOnly(node.children)
      ) {
        violations.push(`${at}: 結合できるリンクが隣り合う`)
      }
      violations.push(...normalFormViolations(node.children, `${at}.children`))
    }
    if (isInline(node, 'footnote')) {
      violations.push(...normalFormViolations(node.content, `${at}.content`))
    }
    if (isInline(node, 'pluginInline')) {
      if (node.children?.length === 0 || (node.attrs !== undefined && Object.keys(node.attrs).length === 0)) {
        violations.push(`${at}: 空の children か attrs`)
      }
      violations.push(...normalFormViolations(node.children ?? [], `${at}.children`))
    }
    return violations
  })

describe('normalizeInlines', () => {
  it('空のテキストを捨て、マークを宣言順に並べて重複を除き、空の marks を書かない', () => {
    expect(
      normalizeInlines([
        { type: 'text', text: '' },
        { type: 'text', text: 'a', marks: ['code', 'bold', 'bold'] },
        { type: 'text', text: 'b', marks: [] },
      ]),
    ).toEqual([
      { type: 'text', text: 'a', marks: ['bold', 'code'] },
      { type: 'text', text: 'b' },
    ])
  })

  it('マークの同じ隣り合うテキストを、空のテキストを挟んでも結合する', () => {
    expect(
      normalizeInlines([
        { type: 'text', text: 'a', marks: ['italic', 'bold'] },
        { type: 'text', text: '' },
        { type: 'text', text: 'b', marks: ['bold', 'italic'] },
        { type: 'text', text: 'c' },
      ]),
    ).toEqual([
      { type: 'text', text: 'ab', marks: ['bold', 'italic'] },
      { type: 'text', text: 'c' },
    ])
  })

  it('URL の同じ隣り合うリンクを結合し、境目のテキストも結合する', () => {
    expect(
      normalizeInlines([
        link('u', [{ type: 'text', text: 'a' }]),
        link('u', [
          { type: 'text', text: 'b' },
          { type: 'text', text: 'c', marks: ['bold'] },
        ]),
        link('v', [{ type: 'text', text: 'd' }]),
      ]),
    ).toEqual([
      link('u', [
        { type: 'text', text: 'ab' },
        { type: 'text', text: 'c', marks: ['bold'] },
      ]),
      link('v', [{ type: 'text', text: 'd' }]),
    ])
  })

  it('空のリンクとテキスト以外を含むリンクは結合しない（空のリンクは URL を表示するため、atom に取り込まないため）', () => {
    const inlines: InlineNode[] = [
      link('u', [{ type: 'text', text: 'a' }]),
      link('u', []),
      link('u', [{ type: 'text', text: 'b' }]),
      link('u', [{ type: 'hardBreak' }]),
      link('u', [{ type: 'text', text: 'c' }]),
    ]
    expect(normalizeInlines(inlines)).toEqual(inlines)
  })

  it('中身が空のテキストだけのリンクは、空のリンクになる（Rust の write_canonical と同じ）', () => {
    expect(normalizeInlines([link('u', [{ type: 'text', text: '' }])])).toEqual([link('u', [])])
  })

  it('脚注とプラグインのインラインの中も正規化し、空の attrs・children を書かない', () => {
    const unmerged: InlineNode[] = [
      { type: 'text', text: 'a' },
      { type: 'text', text: 'b' },
    ]
    expect(
      normalizeInlines([
        { type: 'footnote', content: unmerged },
        { type: 'pluginInline', plugin: 'p', node: 'n', attrs: { k: 1 }, children: unmerged },
        { type: 'pluginInline', plugin: 'p', node: 'n', attrs: {}, children: [{ type: 'text', text: '' }] },
      ]),
    ).toEqual([
      { type: 'footnote', content: [{ type: 'text', text: 'ab' }] },
      { type: 'pluginInline', plugin: 'p', node: 'n', attrs: { k: 1 }, children: [{ type: 'text', text: 'ab' }] },
      { type: 'pluginInline', plugin: 'p', node: 'n' },
    ])
  })

  it('未知のノードと形の壊れた既知のノードは元のまま保つ', () => {
    const inlines: InlineNode[] = [
      { type: 'futureInline', children: [{ type: 'text', text: '' }] },
      { type: 'text', text: 'a', color: 'red' },
      { type: 'text', text: 'a', color: 'red' },
    ]
    expect(normalizeInlines(inlines)).toEqual(inlines)
  })

  it('数式の display: false を省略し、段落直下以外では display: true も落とす', () => {
    const inlineWithFalse: InlineNode = { type: 'math', id: 'm-1', display: false, syntax: 'typst', src: 'a' }
    const displayMath: InlineNode = { type: 'math', id: 'm-2', display: true, syntax: 'typst', src: 'b' }
    const expectedInline = (id: string, src: string): InlineNode => ({ type: 'math', id, syntax: 'typst', src })

    expect(normalizeInlines([inlineWithFalse, displayMath])).toEqual([
      expectedInline('m-1', 'a'),
      expectedInline('m-2', 'b'),
    ])
    expect(
      normalizeInlines(
        [
          inlineWithFalse,
          displayMath,
          { type: 'footnote', content: [displayMath] },
          { type: 'link', url: 'https://example.com', children: [displayMath] },
          { type: 'pluginInline', plugin: 'p', node: 'n', children: [displayMath] },
        ],
        { allowDisplay: true },
      ),
    ).toEqual([
      expectedInline('m-1', 'a'),
      displayMath,
      { type: 'footnote', content: [expectedInline('m-2', 'b')] },
      { type: 'link', url: 'https://example.com', children: [expectedInline('m-2', 'b')] },
      { type: 'pluginInline', plugin: 'p', node: 'n', children: [expectedInline('m-2', 'b')] },
    ])
  })

  it('結果は正規形の条件を満たし、もう一度正規化しても変わらない（冪等）', () => {
    fc.assert(
      fc.property(rawInlinesArbitrary, (inlines) => {
        const normalized = normalizeInlines(inlines)
        expect(normalFormViolations(normalized)).toEqual([])
        expect(normalizeInlines(normalized)).toEqual(normalized)
      }),
    )
  })
})

describe('normalizeInlines の内容', () => {
  it('正規化しても内容（1 文字ごとの文字・マーク・リンク先と、テキスト以外のノード）は変わらない', () => {
    fc.assert(
      fc.property(rawInlinesArbitrary, (inlines) => {
        expect(inlineContent(normalizeInlines(inlines))).toEqual(inlineContent(inlines))
      }),
    )
  })
})

describe('normalizeDocument', () => {
  it('空の文字ブロックを再帰的に落とし、空になった引用・リスト・項目も落とす。項目の先頭の段落と atom の中は残す（#193 の決定 5）', () => {
    const empty = (id: string): BlockNode => ({ type: 'paragraph', id, children: [{ type: 'text', text: '' }] })
    const text = (id: string, value: string): BlockNode => ({
      type: 'paragraph',
      id,
      children: [{ type: 'text', text: value }],
    })
    const nested: BlockNode = { type: 'bulletList', id: 'l-3', items: [{ id: 'i-5', children: [text('p-9', 'b')] }] }
    const atomQuote: BlockNode = { type: 'blockquote', id: 'q-3', children: [] }
    const table: BlockNode = {
      type: 'table',
      id: 't-1',
      rows: [{ id: 'row-1', cells: [{ id: 'cell-1', children: [empty('cp-1')] }] }],
    }
    const document = {
      ...createTestDocument([]),
      body: [
        empty('p-1'),
        { type: 'heading', id: 'h-1', level: 1, children: [] },
        // 改行だけの段落も中身が無い（PR #247 のレビュー）
        {
          type: 'paragraph',
          id: 'p-11',
          children: [{ type: 'hardBreak' }, { type: 'text', text: '' }, { type: 'hardBreak' }],
        },
        {
          type: 'paragraph',
          id: 'p-12',
          children: [
            { type: 'math', id: 'm-1', display: false, syntax: 'typst', src: 'a' },
            { type: 'math', id: 'm-2', display: true, syntax: 'typst', src: 'b' },
          ],
        },
        {
          type: 'heading',
          id: 'h-2',
          level: 1,
          children: [
            { type: 'math', id: 'm-3', display: false, syntax: 'typst', src: 'c' },
            { type: 'math', id: 'm-4', display: true, syntax: 'typst', src: 'd' },
          ],
        },
        { type: 'codeBlock', id: 'c-1', src: '' },
        {
          type: 'blockquote',
          id: 'q-1',
          children: [empty('p-2'), { type: 'blockquote', id: 'q-2', children: [empty('p-3')] }],
        },
        {
          type: 'bulletList',
          id: 'l-1',
          items: [
            { id: 'i-1', children: [empty('p-4')] },
            { id: 'i-2', children: [empty('p-5'), empty('p-6')] },
            { id: 'i-3', children: [empty('p-7'), nested] },
          ],
        },
        { type: 'orderedList', id: 'l-2', items: [{ id: 'i-4', children: [empty('p-8')] }] },
        atomQuote,
        table,
        text('p-10', 'a'),
      ],
    } satisfies TepstDocument

    expect(normalizeDocument(document).body).toEqual([
      {
        type: 'paragraph',
        id: 'p-12',
        children: [
          { type: 'math', id: 'm-1', syntax: 'typst', src: 'a' },
          { type: 'math', id: 'm-2', display: true, syntax: 'typst', src: 'b' },
        ],
      },
      {
        type: 'heading',
        id: 'h-2',
        level: 1,
        children: [
          { type: 'math', id: 'm-3', syntax: 'typst', src: 'c' },
          { type: 'math', id: 'm-4', syntax: 'typst', src: 'd' },
        ],
      },
      {
        type: 'bulletList',
        id: 'l-1',
        items: [{ id: 'i-3', children: [{ type: 'paragraph', id: 'p-7', children: [] }, nested] }],
      },
      atomQuote,
      { ...table, rows: [{ id: 'row-1', cells: [{ id: 'cell-1', children: [] }] }] },
      text('p-10', 'a'),
    ])
  })

  it('冪等で、内容を変えず、atom になるブロックは変えない', () => {
    fc.assert(
      fc.property(rawDocumentArbitrary, (document) => {
        const normalized = normalizeDocument(document)
        expect(normalizeDocument(normalized)).toEqual(normalized)
        expect(bodyContent(normalized.body)).toEqual(bodyContent(document.body))
        const content = toProseMirrorContent(document).content ?? []
        // 空のブロックが落ちると位置がずれるので、atom は元の本文にそのまま（同じ参照で）あることを確かめる
        for (const [index, block] of normalized.body.entries()) {
          if (content[index]?.type === ATOM_BLOCK) {
            expect(document.body).toContain(block)
          }
        }
      }),
    )
  }, 15_000)
})
