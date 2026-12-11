// 初版: Claude Code / claude-opus-5-5 / 2026-11-06 (#184)
import { describe, expect, it } from 'vitest'

import { TEXT_MARK_ORDER, isBlock, isInline, isListItem } from './ast-nodes'

import type { BlockNode, InlineNode } from '@tepst/platform'

describe('TEXT_MARK_ORDER', () => {
  it('Rust の TextMark の宣言順（05 §4.2）に並ぶ', () => {
    expect(TEXT_MARK_ORDER).toEqual(['bold', 'italic', 'underline', 'strike', 'code'])
  })
})

describe('isInline', () => {
  it('形の正しい既知のインラインを受け付け、その型に絞る', () => {
    const text: InlineNode = { type: 'text', text: 'a', marks: ['bold'] }
    expect(isInline(text, 'text')).toBe(true)
    if (isInline(text, 'text')) {
      // 型が絞れていれば `text` と `marks` を読める
      expect([text.text, text.marks]).toEqual(['a', ['bold']])
    }
    const accepted: readonly [InlineNode, Parameters<typeof isInline>[1]][] = [
      [{ type: 'text', text: '' }, 'text'],
      [{ type: 'hardBreak' }, 'hardBreak'],
      [{ type: 'math', id: 'm', syntax: 'latex-gui', src: 'x' }, 'math'],
      [{ type: 'math', id: 'm', display: true, syntax: 'typst', src: 'x' }, 'math'],
      [{ type: 'footnote', content: [] }, 'footnote'],
      [{ type: 'link', url: 'https://a.example/', children: [] }, 'link'],
      [{ type: 'pluginInline', plugin: 'p', node: 'n' }, 'pluginInline'],
      [{ type: 'pluginInline', plugin: 'p', node: 'n', attrs: { a: 1 }, children: [] }, 'pluginInline'],
    ]
    for (const [node, type] of accepted) {
      expect(isInline(node, type), JSON.stringify(node)).toBe(true)
    }
  })

  it('type の違うノード・形の壊れたノード・未知のキーを持つノードは受け付けない', () => {
    // PR #155 のレビューの例。生成された型では型検査を通ってしまう
    const rejected: readonly [InlineNode, Parameters<typeof isInline>[1]][] = [
      [{ type: 'hardBreak' }, 'text'],
      [{ type: 'text' }, 'text'],
      [{ type: 'text', text: 1 }, 'text'],
      [{ type: 'text', text: 'a', marks: ['bold', 'shadow'] }, 'text'],
      [{ type: 'text', text: 'a', marks: 'bold' }, 'text'],
      [{ type: 'text', text: 'a', color: 'red' }, 'text'],
      [{ type: 'hardBreak', count: 2 }, 'hardBreak'],
      [{ type: 'math', id: 'm', syntax: 'asciimath', src: 'x' }, 'math'],
      [{ type: 'math', syntax: 'typst', src: 'x' }, 'math'],
      [{ type: 'math', id: 'm', display: 'true', syntax: 'typst', src: 'x' }, 'math'],
      [{ type: 'link', url: 'https://a.example/' }, 'link'],
      [{ type: 'link', url: 1, children: [] }, 'link'],
      [{ type: 'footnote', content: 'x' }, 'footnote'],
      [{ type: 'pluginInline', plugin: 'p', node: 'n', attrs: [] }, 'pluginInline'],
    ]
    for (const [node, type] of rejected) {
      expect(isInline(node, type), JSON.stringify(node)).toBe(false)
    }
  })
})

describe('isBlock', () => {
  it('形の正しい段落だけを受け付ける', () => {
    const accepted: BlockNode[] = [
      { type: 'paragraph', id: 'p', children: [] },
      { type: 'paragraph', id: 'p', align: 'justify', children: [] },
    ]
    const rejected: BlockNode[] = [
      { type: 'paragraph' },
      { type: 'paragraph', id: 1, children: 'x' },
      { type: 'paragraph', id: 'p', align: 'middle', children: [] },
      { type: 'paragraph', id: 'p', children: [], indent: 1 },
      { type: 'note', id: 'p', children: [] },
      { type: 'heading', id: 'h', level: 1, children: [] },
    ]
    expect(accepted.map((block) => isBlock(block, 'paragraph'))).toEqual([true, true])
    expect(rejected.map((block) => isBlock(block, 'paragraph'))).toEqual(rejected.map(() => false))
  })

  it('引用と箇条書きリストは形だけを確かめる（中が空でも受け付ける。編集できるかはアダプタが決める）', () => {
    expect(isBlock({ type: 'blockquote', id: 'q', children: [] }, 'blockquote')).toBe(true)
    expect(isBlock({ type: 'bulletList', id: 'l', items: [] }, 'bulletList')).toBe(true)
    const rejected: readonly [BlockNode, 'blockquote' | 'bulletList'][] = [
      [{ type: 'blockquote', id: 'q' }, 'blockquote'],
      [{ type: 'blockquote', id: 1, children: [] }, 'blockquote'],
      [{ type: 'blockquote', id: 'q', children: [], cite: 'x' }, 'blockquote'],
      [{ type: 'bulletList', id: 'l', children: [] }, 'bulletList'],
      [{ type: 'bulletList', id: 'l', items: {} }, 'bulletList'],
      [{ type: 'orderedList', id: 'l', items: [] }, 'bulletList'],
    ]
    for (const [node, type] of rejected) {
      expect(isBlock(node, type), JSON.stringify(node)).toBe(false)
    }
  })
})

describe('isBlock（表題）', () => {
  it('形が正しいものだけを受け付ける（階層・揃えは持たない）', () => {
    const rejected: BlockNode[] = [
      { type: 'title', id: 't' },
      { type: 'title', id: 1, children: [] },
      { type: 'title', id: 't', children: 'x' },
      { type: 'title', id: 't', level: 1, children: [] },
      { type: 'title', id: 't', align: 'left', children: [] },
      { type: 'heading', id: 't', level: 1, children: [] },
    ]
    expect(isBlock({ type: 'title', id: 't', children: [] }, 'title')).toBe(true)
    expect(rejected.map((block) => isBlock(block, 'title'))).toEqual(rejected.map(() => false))
  })
})

describe('isBlock（見出し・番号付きリスト・コードブロック・水平線・改ページ）', () => {
  it('形が正しいものだけを受け付ける（見出しの階層は 1 から 6 の整数）', () => {
    const accepted: readonly [
      BlockNode,
      'heading' | 'orderedList' | 'codeBlock' | 'horizontalRule' | 'pageBreak' | 'rawTypst',
    ][] = [
      [{ type: 'heading', id: 'h', level: 1, children: [] }, 'heading'],
      [{ type: 'heading', id: 'h', level: 6, children: [] }, 'heading'],
      [{ type: 'orderedList', id: 'l', items: [] }, 'orderedList'],
      [{ type: 'codeBlock', id: 'c', src: '' }, 'codeBlock'],
      [{ type: 'codeBlock', id: 'c', language: 'rust', src: 'a' }, 'codeBlock'],
      [{ type: 'horizontalRule', id: 'r' }, 'horizontalRule'],
      [{ type: 'pageBreak', id: 'b' }, 'pageBreak'],
      [{ type: 'rawTypst', id: 'x', src: '' }, 'rawTypst'],
      [{ type: 'rawTypst', id: 'x', src: '#let a = 1\n#a' }, 'rawTypst'],
    ]
    const rejected: readonly [
      BlockNode,
      'heading' | 'orderedList' | 'codeBlock' | 'horizontalRule' | 'pageBreak' | 'rawTypst',
    ][] = [
      [{ type: 'heading', id: 'h', level: 0, children: [] }, 'heading'],
      [{ type: 'heading', id: 'h', level: 7, children: [] }, 'heading'],
      [{ type: 'heading', id: 'h', level: 1.5, children: [] }, 'heading'],
      [{ type: 'heading', id: 'h', level: '1', children: [] }, 'heading'],
      [{ type: 'heading', id: 'h', children: [] }, 'heading'],
      [{ type: 'orderedList', id: 'l', items: [], start: 3 }, 'orderedList'],
      [{ type: 'bulletList', id: 'l', items: [] }, 'orderedList'],
      [{ type: 'codeBlock', id: 'c' }, 'codeBlock'],
      [{ type: 'codeBlock', id: 'c', src: 1 }, 'codeBlock'],
      [{ type: 'codeBlock', id: 'c', language: 1, src: '' }, 'codeBlock'],
      [{ type: 'horizontalRule', id: 'r', style: 'dashed' }, 'horizontalRule'],
      [{ type: 'pageBreak' }, 'pageBreak'],
      [{ type: 'rawTypst', id: 'x' }, 'rawTypst'],
      [{ type: 'rawTypst', id: 1, src: '' }, 'rawTypst'],
      [{ type: 'rawTypst', id: 'x', src: 1 }, 'rawTypst'],
      [{ type: 'rawTypst', id: 'x', src: '', extra: true }, 'rawTypst'],
    ]
    for (const [node, type] of accepted) {
      expect(isBlock(node, type), JSON.stringify(node)).toBe(true)
    }
    for (const [node, type] of rejected) {
      expect(isBlock(node, type), JSON.stringify(node)).toBe(false)
    }
  })
})

describe('isBlock（図）', () => {
  it('id・asset・caption を持ち、width は文字列、align は left・center・right のものだけを受け付ける', () => {
    const base = { type: 'figure', id: 'f-1', asset: 'assets/a.png', caption: [] }
    expect(isBlock(base, 'figure')).toBe(true)
    expect(isBlock({ ...base, width: 'abc', align: 'center' }, 'figure')).toBe(true)
    expect(isBlock({ ...base, width: 50 }, 'figure')).toBe(false)
    expect(isBlock({ ...base, align: 'justify' }, 'figure')).toBe(false)
    expect(isBlock({ ...base, caption: null }, 'figure')).toBe(false)
    expect(isBlock({ ...base, extra: 1 }, 'figure')).toBe(false)
    expect(isBlock({ type: 'figure', id: 'f-1', caption: [] }, 'figure')).toBe(false)
  })
})

describe('isListItem', () => {
  it('id と children だけを持つ項目を受け付け、type などの余分なキーを持つものは受け付けない', () => {
    expect(isListItem({ id: 'i', children: [] })).toBe(true)
    const rejected: unknown[] = [
      null,
      [],
      { id: 'i' },
      { id: 1, children: [] },
      { id: 'i', children: {} },
      { type: 'listItem', id: 'i', children: [] },
    ]
    expect(rejected.map((value) => isListItem(value))).toEqual(rejected.map(() => false))
  })
})
