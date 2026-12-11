// 初版: Claude Code / claude-opus-5-5 / 2026-11-06 (#184)
// AST ⇄ ProseMirror の変換。エディタを作らず、Tiptap の拡張から作ったスキーマで確かめる
import { getSchema } from '@tiptap/core'
import fc from 'fast-check'
import { describe, expect, it } from 'vitest'

import { TEXT_MARK_ORDER, isBlock, isListItem } from './ast-nodes'
import { normalDocumentArbitrary, rawDocumentArbitrary } from './test-arbitraries'
import { bodyContent } from './test-content'
import { createTestDocument } from './test-document'
import { createTepstExtensions, fromProseMirror, normalizeDocument, toProseMirrorContent } from './tiptap-adapter'
import { TEXT_MARK_DEFINITIONS } from './tiptap-inline'

import type { BlockNode, InlineNode, ListItem, TepstDocument, TextMark } from '@tepst/platform'
import type { JSONContent } from '@tiptap/core'

const schema = getSchema(
  createTepstExtensions(() => {
    throw new Error('変換では id を作らない')
  }),
)

const toNode = (document: TepstDocument) => {
  const node = schema.nodeFromJSON(toProseMirrorContent(document))
  // スキーマに合わない内容（置けないマーク・空のテキストなど）なら投げる
  node.check()
  return node
}

const roundTrip = (document: TepstDocument): TepstDocument => fromProseMirror(toNode(document), document)

const documentWith = (children: InlineNode[]): TepstDocument => ({
  ...createTestDocument([]),
  body: [{ type: 'paragraph', id: 'p-1', children }],
})

/** 段落の中身の Tiptap の内容 */
const paragraphContent = (children: InlineNode[]): JSONContent[] | undefined =>
  toProseMirrorContent(documentWith(children)).content?.[0]?.content

const text = (value: string, marks?: TextMark[]): InlineNode =>
  marks === undefined ? { type: 'text', text: value } : { type: 'text', text: value, marks }

const link = (url: string, children: InlineNode[]): InlineNode => ({ type: 'link', url, children })

const atom = (node: InlineNode): JSONContent => ({ type: 'tepstAtomInline', attrs: { node } })

describe('TEXT_MARK_DEFINITIONS', () => {
  it('マークの定義は正規形の順（05 §4.2）に並び、重複しない', () => {
    const names = TEXT_MARK_DEFINITIONS.map((definition) => definition.name)
    expect(names).toEqual(TEXT_MARK_ORDER.filter((mark) => names.includes(mark)))
    expect(new Set(names).size).toBe(names.length)
  })
})

describe('toProseMirrorContent', () => {
  it('太字のテキスト・改行・リンクを、Tiptap のテキストとマークにする', () => {
    expect(
      paragraphContent([
        text('a', ['bold']),
        { type: 'hardBreak' },
        link('https://a.example/', [text('b'), text('c', ['bold'])]),
      ]),
    ).toEqual([
      { type: 'text', text: 'a', marks: [{ type: 'bold' }] },
      { type: 'hardBreak' },
      { type: 'text', text: 'b', marks: [{ type: 'link', attrs: { url: 'https://a.example/' } }] },
      {
        type: 'text',
        text: 'c',
        marks: [{ type: 'link', attrs: { url: 'https://a.example/' } }, { type: 'bold' }],
      },
    ])
  })

  it('マークで表せないリンク（空・テキスト以外を含む・入れ子）は atom にする', () => {
    const nodes: InlineNode[] = [
      link('u', []),
      link('u', [text('a'), { type: 'hardBreak' }]),
      link('u', [{ type: 'math', id: 'm-1', syntax: 'typst', src: 'x' }]),
      link('u', [link('v', [text('a')])]),
    ]
    for (const node of nodes) {
      expect(paragraphContent([node])).toEqual([atom(node)])
    }
  })

  it('未知のマークを持つテキストは atom にし、それを含むリンクはリンクごと atom にする', () => {
    // 将来の版のマーク。型は TextMark だが、読み込んだ文書には入りうる
    const shadow = text('a', ['bold', 'shadow' as TextMark])
    const linked = link('u', [text('b'), shadow])
    expect(paragraphContent([shadow, linked])).toEqual([atom(shadow), atom(linked)])
    expect(roundTrip(documentWith([shadow, linked]))).toEqual(documentWith([shadow, linked]))
  })

  it('数式は専用の atom にし、脚注・プラグイン・未知や形の壊れたインラインは汎用の atom にする', () => {
    const nodes: InlineNode[] = [
      { type: 'math', id: 'm-2', syntax: 'typst', src: 'x', future: true },
      { type: 'footnote', content: [text('注')] },
      { type: 'pluginInline', plugin: 'p', node: 'n' },
      { type: 'futureInline', payload: 1 },
      { type: 'text', text: 'a', color: 'red' },
    ]
    expect(paragraphContent([{ type: 'math', id: 'm-1', syntax: 'latex', src: 'x^2' }, ...nodes])).toEqual([
      { type: 'math', attrs: { id: 'm-1', display: false, syntax: 'latex', src: 'x^2' } },
      ...nodes.map(atom),
    ])
  })

  it('正規形でない並びは正規化してから変換する', () => {
    expect(
      paragraphContent([
        text(''),
        text('a', ['bold', 'bold']),
        text('b', ['bold']),
        text('c', []),
        { type: 'footnote', content: [text('x'), text('y')] },
      ]),
    ).toEqual([
      { type: 'text', text: 'ab', marks: [{ type: 'bold' }] },
      { type: 'text', text: 'c' },
      atom({ type: 'footnote', content: [text('xy')] }),
    ])
  })
})

describe('入れ子のブロック（引用・箇条書きリスト）', () => {
  const paragraph = (id: string, value: string): BlockNode => ({ type: 'paragraph', id, children: [text(value)] })
  const item = (id: string, ...children: BlockNode[]): ListItem => ({ id, children })
  const bulletList = (id: string, ...items: ListItem[]): BlockNode => ({ type: 'bulletList', id, items })
  const blockquote = (id: string, ...children: BlockNode[]): BlockNode => ({ type: 'blockquote', id, children })
  const contentOf = (body: BlockNode[]) => toProseMirrorContent({ ...createTestDocument([]), body }).content
  const atomBlock = (node: BlockNode): JSONContent => ({ type: 'tepstAtomBlock', attrs: { node } })
  const paragraphContent = (id: string, value: string): JSONContent => ({
    type: 'paragraph',
    attrs: { id, align: null },
    content: [{ type: 'text', text: value }],
  })

  it('引用・リスト・項目を、id を持つ Tiptap のノードにする', () => {
    const body = [
      blockquote(
        'q-1',
        bulletList('l-1', item('i-1', paragraph('p-1', 'a'), blockquote('q-2', paragraph('p-2', 'b')))),
      ),
    ]
    expect(contentOf(body)).toEqual([
      {
        type: 'blockquote',
        attrs: { id: 'q-1' },
        content: [
          {
            type: 'bulletList',
            attrs: { id: 'l-1' },
            content: [
              {
                type: 'listItem',
                attrs: { id: 'i-1' },
                content: [
                  paragraphContent('p-1', 'a'),
                  { type: 'blockquote', attrs: { id: 'q-2' }, content: [paragraphContent('p-2', 'b')] },
                ],
              },
            ],
          },
        ],
      },
    ])
  })

  it('標準のスキーマに合わない形は、それを含むいちばん内側のブロックごと atom にする', () => {
    const hr: BlockNode = { type: 'horizontalRule', id: 'hr-1' }
    const broken: BlockNode[] = [
      bulletList('l-1'),
      bulletList('l-2', item('i-1', paragraph('p-1', 'a')), item('i-2')),
      bulletList('l-3', item('i-3', hr, paragraph('p-2', 'b'))),
      bulletList('l-4', item('i-4', bulletList('l-5', item('i-5', paragraph('p-3', 'c'))))),
      // 先頭の段落の形が壊れている（段落が atom になる）
      bulletList('l-6', item('i-6', { type: 'paragraph', id: 'p-4', children: [], indent: 1 })),
      // 項目が余分なキー（`type`）を持つ
      { type: 'bulletList', id: 'l-7', items: [{ type: 'listItem', id: 'i-7', children: [paragraph('p-5', 'd')] }] },
      blockquote('q-1'),
      { type: 'blockquote', id: 'q-2', children: [paragraph('p-6', 'e')], cite: 'x' },
    ]
    expect(contentOf(broken)).toEqual(broken.map(atomBlock))

    // 編集できる引用の中の、合わない形のリストは、リストだけを atom にする
    const inner = bulletList('l-8')
    expect(contentOf([blockquote('q-3', inner, paragraph('p-7', 'f'))])?.[0]?.content).toEqual([
      atomBlock(inner),
      paragraphContent('p-7', 'f'),
    ])
  })

  it('入れ子のブロックと atom の形は往復で変わらない', () => {
    const body: BlockNode[] = [
      bulletList(
        'l-1',
        item('i-1', paragraph('p-1', 'a'), bulletList('l-2', item('i-2', paragraph('p-2', 'b'), blockquote('q-1')))),
        item('i-3', paragraph('p-3', 'c'), { type: 'futureBlock', payload: 1 }),
      ),
      blockquote('q-2', blockquote('q-3', paragraph('p-4', 'd')), bulletList('l-3')),
    ]
    const document = { ...createTestDocument([]), body }
    expect(roundTrip(document)).toEqual(document)
  })

  it('正規形でない入れ子のブロックは、中を正規化して書き出す', () => {
    const raw: BlockNode = { type: 'paragraph', id: 'p-1', children: [text('a'), text(''), text('b')] }
    const document = { ...createTestDocument([]), body: [blockquote('q-1', bulletList('l-1', item('i-1', raw)))] }
    expect(roundTrip(document).body).toEqual([
      blockquote('q-1', bulletList('l-1', item('i-1', paragraph('p-1', 'ab')))),
    ])
  })

  it('図は asset・width・align・caption・id を値を変えずに往復し、中身の無いキャプションはキャプションのノードを作らない', () => {
    const body: BlockNode[] = [
      { type: 'figure', id: 'f-1', asset: 'assets/a.png', width: '60%', align: 'left', caption: [text('猫')] },
      // width の無い図・規則に合わない width・assets/ の直下でない asset
      { type: 'figure', id: 'f-2', asset: 'images/sub/b.svg', caption: [] },
      { type: 'figure', id: 'f-3', asset: '', width: '1em + 2pt', align: 'right', caption: [] },
    ]
    const document = { ...createTestDocument([]), body }
    expect(roundTrip(document)).toEqual(document)

    const empty = (caption: InlineNode[]): TepstDocument => ({
      ...createTestDocument([]),
      body: [{ type: 'figure', id: 'f-1', asset: 'assets/a.png', align: 'center', caption }],
    })
    for (const caption of [[], [text('')], [{ type: 'hardBreak' }, { type: 'hardBreak' }]] satisfies InlineNode[][]) {
      expect(toProseMirrorContent(empty(caption)).content?.[0]).toEqual({
        type: 'figure',
        // 正規形にしてから変換するので、既定値の中央は属性にも残らない
        attrs: { id: 'f-1', asset: 'assets/a.png', width: null, align: null },
      })
      // 既定値の中央は書かない
      expect(roundTrip(empty(caption)).body).toEqual([
        { type: 'figure', id: 'f-1', asset: 'assets/a.png', caption: [] },
      ])
    }
  })

  it('キャプションの別行数式は、インラインの数式にする（キャプションは別行数式を持てない）', () => {
    const math = { type: 'math', id: 'm-1', display: true, syntax: 'typst', src: 'x' } as const
    const document: TepstDocument = {
      ...createTestDocument([]),
      body: [{ type: 'figure', id: 'f-1', asset: 'assets/a.png', caption: [math] }],
    }
    expect(roundTrip(document).body).toEqual([
      {
        type: 'figure',
        id: 'f-1',
        asset: 'assets/a.png',
        caption: [{ type: 'math', id: 'm-1', syntax: 'typst', src: 'x' }],
      },
    ])
  })

  it('未知のキー・規則に合わない align を持つ図は atom にし、そのまま往復する', () => {
    const body: BlockNode[] = [
      { type: 'figure', id: 'f-1', asset: 'a', caption: [], future: 1 },
      { type: 'figure', id: 'f-2', asset: 'a', caption: [], align: 'top' },
    ]
    const document = { ...createTestDocument([]), body }
    expect(toProseMirrorContent(document).content?.map((node) => node.type)).toEqual([
      'tepstAtomBlock',
      'tepstAtomBlock',
    ])
    expect(roundTrip(document)).toEqual(document)
  })

  it('RawTypst ブロックは id・#・改行・前後の空白・空文字のまま往復する', () => {
    const body: BlockNode[] = [
      { type: 'rawTypst', id: 'raw-1', src: '  #let x = 1\n#x  ' },
      { type: 'rawTypst', id: 'raw-2', src: ' \r\n#text[a]\r\n ' },
      { type: 'rawTypst', id: 'raw-3', src: '' },
    ]
    const document = { ...createTestDocument([]), body }
    expect(roundTrip(document)).toEqual(document)
  })
})

/** 本文のブロックを、入れ子の中まで文書の順に並べる */
const flattenBlocks = (blocks: readonly BlockNode[]): BlockNode[] =>
  blocks.flatMap((block) => {
    if (isBlock(block, 'blockquote')) {
      return [block, ...flattenBlocks(block.children)]
    }
    if (isBlock(block, 'bulletList') || isBlock(block, 'orderedList')) {
      return [
        block,
        ...block.items.flatMap((listItem) => (isListItem(listItem) ? flattenBlocks(listItem.children) : [])),
      ]
    }
    return [block]
  })

/** 生成した文書に現れる入れ子と atom の形の名前 */
const shapesOf = (document: TepstDocument): string[] => {
  const content = toProseMirrorContent(document).content ?? []
  const atoms = document.body.flatMap((block, index) =>
    content[index]?.type === 'tepstAtomBlock' ? [`atom:${block.type}`] : [],
  )
  const nested = flattenBlocks(document.body).flatMap((block): string[] => {
    if (isBlock(block, 'blockquote')) {
      return [
        ...(block.children.length === 0 ? ['empty quote'] : []),
        ...(block.children.some((child) => child.type === 'bulletList') ? ['list in quote'] : []),
      ]
    }
    if (isBlock(block, 'bulletList') || isBlock(block, 'orderedList')) {
      return [
        ...(block.items.length === 0 ? ['empty list'] : []),
        ...(block.type === 'orderedList' ? ['ordered list'] : []),
        ...block.items.flatMap((listItem) => [
          listItem.children.length === 0 ? 'empty item' : `item starts with ${listItem.children[0]?.type ?? ''}`,
          ...(listItem.children.some((child) => child.type === 'blockquote') ? ['quote in item'] : []),
          ...(listItem.children.some((child) => child.type === 'bulletList') ? ['nested list'] : []),
        ]),
      ]
    }
    // 編集できる見出し・表題・コードブロック・水平線・改ページ（見出しの階層が範囲外のものは atom になるので、ここには来ない）
    return isBlock(block, 'heading') ||
      isBlock(block, 'title') ||
      isBlock(block, 'codeBlock') ||
      block.type === 'horizontalRule' ||
      block.type === 'pageBreak' ||
      block.type === 'table' ||
      block.type === 'rawTypst' ||
      isBlock(block, 'figure')
      ? [`editable:${block.type}`, ...(isBlock(block, 'figure') && block.caption.length === 0 ? ['no caption'] : [])]
      : []
  })
  return [...atoms, ...nested]
}

describe('fast-check の生成器', () => {
  it('入れ子（引用の中のリスト・リストの中の引用・入れ子のリスト）と、atom になる形を作る', () => {
    const found = new Set(fc.sample(rawDocumentArbitrary, { numRuns: 3000, seed: 1 }).flatMap(shapesOf))
    expect([...found]).toEqual(
      expect.arrayContaining([
        'atom:blockquote',
        'atom:bulletList',
        'atom:heading',
        'editable:table',
        'atom:figure',
        'editable:figure',
        'no caption',
        'editable:rawTypst',
        'atom:pluginBlock',
        'atom:futureBlock',
        'ordered list',
        'editable:heading',
        'editable:title',
        'editable:codeBlock',
        'editable:horizontalRule',
        'editable:pageBreak',
        'list in quote',
        'quote in item',
        'nested list',
        'empty quote',
        'empty list',
        'empty item',
        'item starts with paragraph',
        'item starts with heading',
      ]),
    )
  }, 15_000)
})

describe('fromProseMirror', () => {
  const linkMark = (url: unknown) => schema.marks.link?.create({ url }) ?? schema.mark('link')

  it('別行数式のうち、段落直下でリンクの無い式だけを別行として書き出す', () => {
    const inline = { type: 'math', id: 'm-1', syntax: 'typst', src: 'a^2' } as const
    const display = { ...inline, display: true }
    const linked = { ...display, id: 'm-2' }
    const headingMath = { ...display, id: 'm-3' }
    const titleMath = { ...display, id: 'm-4' }
    const doc = schema.nodeFromJSON({
      type: 'doc',
      content: [
        {
          type: 'paragraph',
          attrs: { id: 'p-1' },
          content: [
            { type: 'math', attrs: display },
            { type: 'math', attrs: linked, marks: [{ type: 'link', attrs: { url: 'https://a.example/' } }] },
          ],
        },
        {
          type: 'heading',
          attrs: { id: 'h-1', level: 1 },
          content: [{ type: 'math', attrs: headingMath }],
        },
        { type: 'title', attrs: { id: 't-1' }, content: [{ type: 'math', attrs: titleMath }] },
      ],
    })
    expect(fromProseMirror(doc, documentWith([])).body).toEqual([
      { type: 'paragraph', id: 'p-1', children: [display, { ...inline, id: linked.id }] },
      { type: 'heading', id: 'h-1', level: 1, children: [{ ...inline, id: headingMath.id }] },
      { type: 'title', id: 't-1', children: [{ ...inline, id: titleMath.id }] },
    ])
  })

  it('リンクのマークの付いた続きのテキストを 1 つのリンクにし、URL が変わる所で分ける', () => {
    const paragraph = schema.nodes.paragraph?.create({ id: 'p-1' }, [
      schema.text('a', [linkMark('u')]),
      schema.text('b', [linkMark('u'), schema.mark('bold')]),
      schema.text('c', [linkMark('v')]),
      schema.text('d'),
    ])
    const doc = schema.topNodeType.create(null, paragraph)

    expect(fromProseMirror(doc, documentWith([])).body).toEqual([
      {
        type: 'paragraph',
        id: 'p-1',
        children: [link('u', [text('a'), text('b', ['bold'])]), link('v', [text('c')]), text('d')],
      },
    ])
  })

  it('改行と atom に付いたマークは読まず、そこでリンクを分ける。URL の無いリンクのマークは外す', () => {
    const footnote: InlineNode = { type: 'footnote', content: [] }
    const paragraph = schema.nodes.paragraph?.create({ id: 'p-1' }, [
      schema.text('a', [linkMark('u')]),
      schema.nodes.hardBreak?.create(null, null, [linkMark('u'), schema.mark('bold')]) ?? schema.text('?'),
      schema.text('b', [linkMark('u')]),
      schema.nodes.tepstAtomInline?.create({ node: footnote }, null, [schema.mark('bold')]) ?? schema.text('?'),
      schema.text('c', [linkMark(null)]),
    ])
    const doc = schema.topNodeType.create(null, paragraph)

    expect(fromProseMirror(doc, documentWith([])).body).toEqual([
      {
        type: 'paragraph',
        id: 'p-1',
        children: [link('u', [text('a')]), { type: 'hardBreak' }, link('u', [text('b')]), footnote, text('c')],
      },
    ])
  })
})

describe('往復（AST → ProseMirror → AST）', () => {
  it('太字・改行・リンクと atom を含む段落が変わらない', () => {
    const document = documentWith([
      text('a'),
      text('b', ['bold']),
      { type: 'hardBreak' },
      link('https://a.example/', [text('c', ['bold']), text('d')]),
      link('https://b.example/', [text('e')]),
      link('', [text('空の URL')]),
      link('https://a.example/', []),
      text('f', ['italic']),
      { type: 'math', id: 'm-1', syntax: 'typst', src: 'a^2' },
    ])
    expect(roundTrip(document)).toEqual(document)
  })

  it('表題は、どこに何個あっても、中のインラインごと往復で変わらない', () => {
    const document = documentWith([
      {
        type: 'title',
        id: 't-1',
        children: [
          text('a'),
          { type: 'math', id: 'm-1', syntax: 'typst', src: 'x' },
          { type: 'hardBreak' },
          { type: 'text', text: 'b', marks: ['bold'] },
        ],
      },
      { type: 'blockquote', id: 'q-1', children: [{ type: 'title', id: 't-2', children: [text('c')] }] },
      { type: 'title', id: 't-3', children: [text('d')] },
    ])
    expect(roundTrip(document)).toEqual(document)
  })

  it('編集できない段落とブロックは atom として元のまま保つ', () => {
    const body: BlockNode[] = [
      { type: 'paragraph', id: 'p-1', children: [], indent: 1 },
      { type: 'heading', id: 'h-1', level: 7, children: [text('a'), text('a')] },
      { type: 'futureBlock', payload: { a: 1 } },
    ]
    const document = { ...createTestDocument([]), body }
    expect(roundTrip(document)).toEqual(document)
  })

  it('正規形の文書は往復で変わらない', () => {
    fc.assert(
      fc.property(normalDocumentArbitrary, (document) => {
        expect(roundTrip(document)).toEqual(document)
      }),
      { numRuns: 300 },
    )
  }, 15_000)

  it('正規形でない文書は、往復すると正規化した文書になる', () => {
    fc.assert(
      fc.property(rawDocumentArbitrary, (document) => {
        expect(roundTrip(document)).toEqual(normalizeDocument(document))
      }),
      { numRuns: 300 },
    )
  }, 15_000)

  it('往復しても内容（段落の id・揃えと、1 文字ごとの文字・マーク・リンク先、テキスト以外のノード）は変わらない', () => {
    fc.assert(
      fc.property(rawDocumentArbitrary, (document) => {
        expect(bodyContent(roundTrip(document).body)).toEqual(bodyContent(document.body))
      }),
      { numRuns: 300 },
    )
  }, 15_000)
})
