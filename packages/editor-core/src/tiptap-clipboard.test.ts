// 初版: Claude Code / Haiku 5.5 / 2026-11-23 (#371)
// @vitest-environment happy-dom
import { Editor } from '@tiptap/core'
import { NodeSelection, TextSelection } from '@tiptap/pm/state'
import { CellSelection } from '@tiptap/pm/tables'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { isClipboardAst } from './ast-nodes'
import { createDocStore } from './doc-store'
import { mountStructuredEditor } from './structured-editor'
import { createTestDocument } from './test-document'
import { findCellPos } from './test-table-editor'
import { TEPST_MIME } from './tiptap-clipboard'

import type { StructuredEditor } from './structured-editor'
import type { TepstDocument } from '@tepst/platform'
import type { Node as ProseMirrorNode } from '@tiptap/pm/model'

const inline = { type: 'math', id: 'm-inline', src: ' x ^ 2 ', syntax: 'latex-gui' } as const
const mathDocument: TepstDocument = {
  ...createTestDocument([]),
  body: [
    { type: 'paragraph', id: 'p-1', children: [{ type: 'text', text: 'a' }, inline, { type: 'text', text: 'b' }] },
    { type: 'paragraph', id: 'p-2', children: [{ type: 'text', text: 'c' }] },
  ],
}

const handles: StructuredEditor[] = []

/** 画像の置き場。図と、図を含む atom は、同じ置き場の文書にだけ貼れる（#493） */
const ASSETS = { id: 'test-assets' } as const

const mountWithStore = (document = mathDocument) => {
  const store = createDocStore({ document, now: () => 0, assets: ASSETS })
  const element = window.document.createElement('div')
  window.document.body.append(element)
  let nextId = 0
  const handle = mountStructuredEditor(element, store, {
    onMathOpen: vi.fn(),
    createBlockId: () => `new-${String(++nextId)}`,
  })
  handles.push(handle)
  const editor: unknown = Reflect.get(element.querySelector('.ProseMirror') ?? {}, 'editor')
  if (!(editor instanceof Editor)) throw new TypeError('Tiptap のエディタが取り付けられていない')
  return { editor, store }
}

const mount = (document = mathDocument): Editor => mountWithStore(document).editor

afterEach(() => {
  for (const handle of handles.splice(0)) handle.destroy()
  window.document.body.replaceChildren()
})

const select = (editor: Editor, from: number, to = from): void => {
  editor.view.dispatch(editor.state.tr.setSelection(TextSelection.create(editor.state.doc, from, to)))
}

/** エディタの DOM イベントを通し、クリップボードに書いた値で貼り付ける */
const clipboardEvent = (editor: Editor, type: 'copy' | 'cut' | 'paste', clipboardData = new DataTransfer()) => {
  const event = new Event(type, { bubbles: true, cancelable: true })
  Object.defineProperty(event, 'clipboardData', { value: clipboardData })
  editor.view.dom.dispatchEvent(event)
  expect(event.defaultPrevented).toBe(true)
  return clipboardData
}

const copyToHtml = (editor: Editor, from: number, to: number, type: 'copy' | 'cut' = 'copy'): string => {
  select(editor, from, to)
  return clipboardEvent(editor, type).getData('text/html')
}

const mathNodes = (editor: Editor): ProseMirrorNode[] => {
  const found: ProseMirrorNode[] = []
  editor.state.doc.descendants((node) => {
    if (node.type.name === 'math') found.push(node)
  })
  return found
}

const mathPosition = (editor: Editor): number => {
  const [node] = mathNodes(editor)
  if (node === undefined) throw new Error('数式が無い')
  let position = -1
  editor.state.doc.descendants((child, pos) => {
    if (child === node) position = pos
  })
  return position
}

describe('コピーした数式の貼り付け（#371）', () => {
  it('前後の文字と数式を元より前に貼っても、元の数式が ID を保つ', () => {
    const editor = mount()
    const position = mathPosition(editor)
    const html = copyToHtml(editor, position - 1, position + 2)

    select(editor, 1)
    editor.view.pasteHTML(html)

    expect(editor.state.doc.firstChild?.textContent).toBe('abab')
    expect(mathNodes(editor).map((node) => node.attrs)).toMatchObject([
      { id: 'new-1', src: inline.src, syntax: inline.syntax, copy: null },
      { id: inline.id, src: inline.src, syntax: inline.syntax, copy: null },
    ])
  })

  it('別文書への初回の貼り付けでは数式の ID を保ち、繰り返すと新しい側だけ振り直す', () => {
    const display = { ...inline, display: true } as const
    const source = mount({
      ...mathDocument,
      body: [{ type: 'paragraph', id: 'p-1', children: [display] }],
    })
    const destination = mount(createTestDocument(['c']))
    const position = mathPosition(source)
    const html = copyToHtml(source, position, position + 1)

    select(destination, 1)
    destination.view.pasteHTML(html)
    select(destination, 1)
    destination.view.pasteHTML(html)

    expect(mathNodes(destination).map((node) => node.attrs)).toMatchObject([
      { id: 'new-1', display: true, src: inline.src, syntax: inline.syntax, copy: null },
      { id: inline.id, display: true, src: inline.src, syntax: inline.syntax, copy: null },
    ])
  })

  it('数式を切り取って別の位置に貼っても ID を保つ', () => {
    const editor = mount()
    const position = mathPosition(editor)
    const html = copyToHtml(editor, position, position + 1, 'cut')
    expect(mathNodes(editor)).toHaveLength(0)

    select(editor, 1)
    editor.view.pasteHTML(html)
    expect(mathNodes(editor).map((node) => node.attrs)).toMatchObject([
      { id: inline.id, src: inline.src, syntax: inline.syntax, copy: null },
    ])
  })

  it('別の範囲をドラッグしても直前のコピーを貼り付けられる', () => {
    const editor = mount()
    const position = mathPosition(editor)
    const html = copyToHtml(editor, position, position + 1)
    select(editor, 1, 2)
    vi.spyOn(editor.view, 'posAtCoords').mockReturnValue({ pos: 1, inside: 0 })
    const dataTransfer = new DataTransfer()
    const dragStart = new MouseEvent('dragstart', { bubbles: true, cancelable: true })
    Object.defineProperty(dragStart, 'dataTransfer', { value: dataTransfer })
    editor.view.dom.dispatchEvent(dragStart)
    expect(dataTransfer.getData('text/plain')).toBe('a')
    editor.view.dom.dispatchEvent(new Event('dragend', { bubbles: true }))

    select(editor, 1)
    editor.view.pasteHTML(html)
    expect(mathNodes(editor)).toHaveLength(2)
  })

  it('古いコピーや一致しない印の HTML からは数式を作らない', () => {
    const editor = mount()
    const forged = '<span data-tepst-copy="000000000000000000000000:0" contenteditable="false">forged</span>'
    const position = mathPosition(editor)
    const stale = copyToHtml(editor, position, position + 1)
    copyToHtml(editor, 1, 2)

    editor.view.dispatch(editor.state.tr.setSelection(TextSelection.atEnd(editor.state.doc)))
    editor.view.pasteHTML(stale)
    editor.view.pasteHTML(forged)

    expect(mathNodes(editor).map((node) => node.attrs)).toMatchObject([{ id: inline.id, src: inline.src }])
  })
})

describe('クリップボードの形式と編集できない atom（#371）', () => {
  const linkedMath = { type: 'link', url: 'https://example.org', children: [inline] } as const
  const block = {
    type: 'bulletList',
    id: 'list',
    items: [{ id: 'item', children: [{ type: 'heading', id: 'heading', level: 2, children: [linkedMath] }] }],
  } as const

  it('独自形式を優先し、直前のコピーでなくても書式と数式の属性を別文書に戻す', () => {
    const source = mount({
      ...mathDocument,
      body: [{ type: 'paragraph', id: 'p-1', children: [{ type: 'text', text: 'a', marks: ['bold'] }, inline] }],
    })
    const destination = mount(createTestDocument(['c']))
    select(source, 1, 3)
    const data = clipboardEvent(source, 'copy')
    expect(data.getData('text/plain')).toBe(String.raw`a\( x ^ 2 \)`)
    expect(data.getData('text/html')).toContain(String.raw`\( x ^ 2 \)`)
    // メモリの記録を更新し、HTML を別の内容に変えても独自形式で復元する。
    copyToHtml(source, 1, 2)
    data.setData('text/html', '<p>fallback</p>')

    select(destination, 1)
    clipboardEvent(destination, 'paste', data)
    expect(destination.state.doc.firstChild?.firstChild?.marks.map((mark) => mark.type.name)).toEqual(['bold'])
    expect(mathNodes(destination).map((node) => node.attrs)).toMatchObject([
      { id: inline.id, src: inline.src, syntax: inline.syntax, copy: null },
    ])
  })

  it('HTML の印から編集できないインラインを復元し、貼り付け側の中の数式だけ ID を変える', () => {
    const editor = mount({
      ...mathDocument,
      body: [{ type: 'paragraph', id: 'p-1', children: [{ type: 'text', text: 'a' }, linkedMath] }],
    })
    const html = copyToHtml(editor, 1, 3)
    select(editor, 1)
    editor.view.pasteHTML(html)
    const paragraph = editor.state.doc.firstChild
    expect(paragraph?.child(1).attrs.node).toEqual({ ...linkedMath, children: [{ ...inline, id: 'new-1' }] })
    expect(paragraph?.child(3).attrs.node).toEqual(linkedMath)
  })

  it('独自形式だけの切り取りを貼ると、ブロック atom と入れ子の ID が元のまま戻る', () => {
    const editor = mount({
      ...mathDocument,
      body: [block, { type: 'paragraph', id: 'p-2', children: [{ type: 'text', text: 'c' }] }],
    })
    editor.view.dispatch(editor.state.tr.setSelection(NodeSelection.create(editor.state.doc, 0)))
    const data = clipboardEvent(editor, 'cut')
    expect(data.getData('text/plain')).toBe(String.raw`\( x ^ 2 \)`)
    expect(editor.state.doc.firstChild?.type.name).toBe('paragraph')
    copyToHtml(editor, 1, 2)
    const privateOnly = new DataTransfer()
    privateOnly.setData(TEPST_MIME, data.getData(TEPST_MIME))

    editor.view.dispatch(editor.state.tr.setSelection(TextSelection.atStart(editor.state.doc)))
    clipboardEvent(editor, 'paste', privateOnly)
    expect(editor.state.doc.firstChild?.type.name).toBe('tepstAtomBlock')
    expect(editor.state.doc.firstChild?.attrs.node).toEqual(block)
  })

  it('読めない独自形式は HTML に戻し、印が無い HTML は数式ソースの文字として貼る', () => {
    const editor = mount(createTestDocument(['c']))
    const data = new DataTransfer()
    data.setData(TEPST_MIME, '{"version":2}')
    data.setData('text/html', '<p><strong>a</strong><span>$x$</span></p>')
    data.setData('text/plain', 'plain')
    select(editor, 1)
    clipboardEvent(editor, 'paste', data)
    expect(mathNodes(editor)).toHaveLength(0)
    expect(editor.state.doc.textContent).toBe('a$x$c')
    expect(editor.state.doc.firstChild?.firstChild?.marks.map((mark) => mark.type.name)).toEqual(['bold'])
  })

  it('独自形式と HTML がなければ、元の数式の構文のままプレーンテキストで貼る', () => {
    const typst = { ...inline, syntax: 'typst', src: 'x', display: true } as const
    const source = mount({ ...mathDocument, body: [{ type: 'paragraph', id: 'p-1', children: [typst] }] })
    select(source, 1, 2)
    const data = clipboardEvent(source, 'copy')
    expect(data.getData('text/plain')).toBe('$ x $')
    const textOnly = new DataTransfer()
    textOnly.setData('text/plain', data.getData('text/plain'))
    const destination = mount(createTestDocument(['c']))
    select(destination, 1)
    clipboardEvent(destination, 'paste', textOnly)
    expect(destination.state.doc.textContent).toBe('$ x $c')
    expect(mathNodes(destination)).toHaveLength(0)
  })
})

describe('レビューで指摘されたコピー・貼り付けの境界（#371）', () => {
  it('数式の有無にかかわらず強制改行を残し、行内 Typst の区切りを保つ', () => {
    const editor = mount({
      ...mathDocument,
      body: [
        {
          type: 'paragraph',
          id: 'p-1',
          children: [
            { type: 'text', text: 'a' },
            { type: 'hardBreak' },
            { type: 'text', text: 'b' },
            { ...inline, syntax: 'typst', src: ' x ' },
          ],
        },
      ],
    })
    select(editor, 1, 4)
    expect(clipboardEvent(editor, 'copy').getData('text/plain')).toBe('a\nb')
    select(editor, 1, 5)
    const data = clipboardEvent(editor, 'copy')
    expect(data.getData('text/plain')).toBe('a\nb$x$')
    expect(data.getData('text/html')).toContain('$x$')
    expect(mathNodes(editor)[0]?.attrs.src).toBe(' x ')
  })

  it('引用を選んでコピーしても、文字の手前に区切りの空行を入れない', () => {
    const editor = mount({
      ...mathDocument,
      body: [
        {
          type: 'blockquote',
          id: 'quote',
          children: [
            {
              type: 'paragraph',
              id: 'p-1',
              children: [{ type: 'text', text: 'a' }, { type: 'hardBreak' }, { ...inline, syntax: 'typst', src: 'x' }],
            },
          ],
        },
      ],
    })
    editor.commands.selectAll()
    expect(clipboardEvent(editor, 'copy').getData('text/plain')).toBe('a\n$x$')
  })

  it('未知のブロックと編集できないブロック内の図は、貼る側の ID だけを振り直す', () => {
    const nested = { type: 'futureBlock', id: 'meta-id' } as const
    const unknown = { type: 'futureBlock', id: 'future-id', payload: { nested } } as const
    const figure = { type: 'figure', id: 'figure-id', asset: 'assets/image.png', caption: [inline] } as const
    const plugin = { type: 'pluginBlock', id: 'plugin-id', plugin: 'example', node: 'box', children: [figure] } as const
    const editor = mount({ ...mathDocument, body: [unknown, plugin, ...createTestDocument(['c']).body] })
    editor.commands.selectAll()
    const data = clipboardEvent(editor, 'copy')
    editor.view.dispatch(editor.state.tr.setSelection(TextSelection.atEnd(editor.state.doc)))
    clipboardEvent(editor, 'paste', data)

    const atoms: unknown[] = []
    editor.state.doc.descendants((node) => {
      if (node.type.name === 'tepstAtomBlock') atoms.push(node.attrs.node)
    })
    expect(atoms).toEqual([
      unknown,
      plugin,
      { ...unknown, id: 'new-1' },
      { ...plugin, id: 'new-2', children: [{ ...figure, id: 'new-3', caption: [{ ...inline, id: 'new-4' }] }] },
    ])
  })

  it('表の貼り付けは範囲内で置き換わる数式の ID を保ち、範囲外に残る数式と衝突したら振り直す', () => {
    const editor = mount({
      ...mathDocument,
      body: [
        {
          type: 'table',
          id: 'table',
          rows: [
            {
              id: 'row',
              cells: [
                { id: 'left', children: [{ type: 'paragraph', id: 'p-1', children: [inline] }] },
                { id: 'right', children: [{ type: 'paragraph', id: 'p-2', children: [{ type: 'text', text: 'b' }] }] },
              ],
            },
          ],
        },
      ],
    })
    const selectCell = (id: string): void => {
      const { doc } = editor.state
      editor.view.dispatch(editor.state.tr.setSelection(CellSelection.create(doc, findCellPos(doc, id))))
    }
    selectCell('left')
    const data = clipboardEvent(editor, 'copy')
    clipboardEvent(editor, 'paste', data)
    expect(mathNodes(editor).map((node): unknown => node.attrs.id)).toEqual([inline.id])

    selectCell('right')
    clipboardEvent(editor, 'paste', data)
    const [original, pasted] = mathNodes(editor)
    expect(original?.attrs.id).toBe(inline.id)
    expect(pasted?.attrs.id).toEqual(expect.any(String))
    expect(pasted?.attrs.id).not.toBe(inline.id)
  })

  it.each([
    ['廃止されたブロック数式', { type: 'mathBlock' }, 'block'],
    ['廃止されたインライン数式', { type: 'mathInline' }, 'inline'],
    ['必須の値が無い既知ノード', { type: 'link', children: [] }, 'inline'],
    ['置き場所の違う既知ノード', { type: 'paragraph', id: 'p', children: [] }, 'inline'],
    ['子ノードの形が不正な既知ノード', { type: 'footnote', content: [{ type: 'text' }] }, 'inline'],
    [
      'RawTypst を含むブロック',
      {
        type: 'pluginBlock',
        id: 'p',
        plugin: 'example',
        node: 'box',
        children: [{ type: 'rawTypst', id: 'r', src: 'サンプル' }],
      },
      'block',
    ],
  ] as const)('%s を外部の atom の AST に受け入れない', (_label, ast, kind) => {
    expect(isClipboardAst(ast, kind)).toBe(false)
  })

  it('他の実行環境から受け取った形の壊れた atom は、標準 HTML に戻す', () => {
    const source = mount({
      ...mathDocument,
      body: [
        { type: 'paragraph', id: 'p-1', children: [{ type: 'footnote', content: [{ type: 'text', text: 'note' }] }] },
      ],
    })
    select(source, 1, 2)
    const data = clipboardEvent(source, 'copy')
    const payload: unknown = JSON.parse(data.getData(TEPST_MIME))
    expect(payload).toMatchObject({ atoms: [{ name: 'tepstAtomInline', data: { type: 'footnote' } }] })
    data.setData(TEPST_MIME, data.getData(TEPST_MIME).replace('"content":[', '"unexpected":['))
    data.setData('text/html', '<p>fallback</p>')
    // 別のコピーで記録を変え、クリップボードの AST を検査する経路に入る。
    const target = mount(createTestDocument(['c']))
    copyToHtml(target, 1, 2)
    select(target, 1)
    clipboardEvent(target, 'paste', data)
    expect(target.state.doc.firstChild?.firstChild?.isText).toBe(true)
    expect(target.state.doc.textContent).toBe('fallbackc')
  })

  it('脚注と図のキャプションは文字の区切りと強制改行を保つ', () => {
    const caption = [
      { type: 'text', text: 'a' },
      { type: 'text', text: 'b', marks: ['bold'] },
      { type: 'hardBreak' },
      { type: 'text', text: 'c' },
    ] as const
    const editor = mount({
      ...mathDocument,
      body: [
        {
          type: 'pluginBlock',
          id: 'p',
          plugin: 'example',
          node: 'box',
          children: [
            { type: 'paragraph', id: 'p-1', children: [{ type: 'footnote', content: caption }] },
            { type: 'figure', id: 'f-1', asset: 'assets/sample.png', caption },
          ],
        },
      ],
    })
    editor.commands.selectAll()
    expect(clipboardEvent(editor, 'copy').getData('text/plain')).toBe('ab\nc\nab\nc')
  })

  it('印と記録が異なる独自形式は、標準の HTML に戻る', () => {
    const source = mount()
    const position = mathPosition(source)
    select(source, position, position + 1)
    const data = clipboardEvent(source, 'copy')
    const payload = data.getData(TEPST_MIME)
    const damaged = payload.replace(/([a-f0-9]{24}):0/u, '$1:1')
    expect(damaged).not.toBe(payload)
    data.setData(TEPST_MIME, damaged)
    data.setData('text/html', '<p><strong>fallback</strong></p>')
    const target = mount(createTestDocument(['c']))
    clipboardEvent(target, 'paste', data)
    expect(target.state.doc.textContent).toBe('fallbackc')
    expect(mathNodes(target)).toHaveLength(0)
  })

  it.each([
    ['読み取りで無視する要素', (html: string) => `<object>${html}</object>`],
    ['読み取り範囲の外側', (html: string) => `<div data-pm-slice="0 0 -1 []"><p>本文</p></div><div>${html}</div>`],
  ] as const)('%s の印は、標準 HTML に戻る', (_label, wrap) => {
    const source = mount()
    const position = mathPosition(source)
    select(source, position, position + 1)
    const data = clipboardEvent(source, 'copy')
    const payload: unknown = JSON.parse(data.getData(TEPST_MIME))
    if (typeof payload !== 'object' || payload === null || !('html' in payload) || typeof payload.html !== 'string') {
      throw new TypeError('クリップボードの HTML が無い')
    }
    data.setData(TEPST_MIME, JSON.stringify({ ...payload, html: wrap(payload.html) }))
    data.setData('text/html', '<p>fallback</p>')
    const target = mount(createTestDocument(['c']))
    clipboardEvent(target, 'paste', data)
    expect(target.state.doc.textContent).toBe('fallbackc')
    expect(mathNodes(target)).toHaveLength(0)
  })

  it('標準 HTML が無いときは、通常の貼り付けと同じように URI リストを文字で貼る', () => {
    const source = mount()
    const position = mathPosition(source)
    select(source, position, position + 1)
    const copied = clipboardEvent(source, 'copy')
    const payload: unknown = JSON.parse(copied.getData(TEPST_MIME))
    if (typeof payload !== 'object' || payload === null || !('html' in payload) || typeof payload.html !== 'string') {
      throw new TypeError('クリップボードの HTML が無い')
    }
    const data = new DataTransfer()
    data.setData(TEPST_MIME, JSON.stringify({ ...payload, html: `<object>${payload.html}</object>` }))
    data.setData('text/uri-list', 'https://example.org/a\r\nhttps://example.org/b')
    const target = mount(createTestDocument(['c']))
    clipboardEvent(target, 'paste', data)
    expect(target.state.doc.textContent).toBe('https://example.org/a https://example.org/bc')
    expect(mathNodes(target)).toHaveLength(0)
  })

  it('外から RawTypst を含む atom を貼る場合、標準 HTML に戻る', () => {
    const source = mount({
      ...mathDocument,
      body: [
        {
          type: 'pluginBlock',
          id: 'container',
          plugin: 'example',
          node: 'box',
          children: [{ type: 'rawTypst', id: 'raw', src: '見本文字' }],
        },
      ],
    })
    source.commands.selectAll()
    const data = clipboardEvent(source, 'copy')
    expect(data.getData(TEPST_MIME)).toContain('rawTypst')
    data.setData('text/html', '<p>fallback</p>')
    const target = mount(createTestDocument(['c']))
    copyToHtml(target, 1, 2)
    select(target, 1)
    clipboardEvent(target, 'paste', data)
    expect(target.state.doc.firstChild?.type.name).toBe('paragraph')
    expect(target.state.doc.textContent).toBe('fallbackc')
  })

  it('切り取った atom と元の選択範囲が Undo で戻る', () => {
    const { editor, store } = mountWithStore()
    const position = mathPosition(editor)
    select(editor, position, position + 1)
    clipboardEvent(editor, 'cut')
    store.flush()
    expect(mathNodes(editor)).toHaveLength(0)
    store.undo()
    expect(mathNodes(editor).map((node): unknown => node.attrs.id)).toEqual([inline.id])
    expect([editor.state.selection.from, editor.state.selection.to]).toEqual([position, position + 1])
  })
})
