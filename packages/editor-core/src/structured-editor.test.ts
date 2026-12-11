// 初版: Claude Code / claude-opus-5-5 / 2026-11-03 (#111)
// @vitest-environment happy-dom
import { Editor } from '@tiptap/core'
import { NodeSelection } from '@tiptap/pm/state'
import { CellSelection } from '@tiptap/pm/tables'
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest'

import { isBlock } from './ast-nodes'
import { createDocStore } from './doc-store'
import { mountStructuredEditor } from './structured-editor'
import { createTestDocument } from './test-document'
import { readTableNotation } from './test-table-notation'

import type { DocStore } from './doc-store'
import type { StructuredEditor, StructuredEditorOptions } from './structured-editor'
import type { BlockNode, InlineNode, MathRenderResult, TepstDocument } from '@tepst/platform'

const DELAY_MS = 150

const editors: StructuredEditor[] = []

const mount = (document: TepstDocument, renderMath?: NonNullable<StructuredEditorOptions['renderMath']>) => {
  let nextId = 0
  const createBlockId = vi.fn(() => {
    nextId += 1
    return `new-${String(nextId)}`
  })
  const store = createDocStore({ document })
  const element = window.document.createElement('div')
  window.document.body.append(element)
  const handle = mountStructuredEditor(element, store, {
    createBlockId,
    ...(renderMath === undefined ? {} : { renderMath }),
  })
  editors.push(handle)
  // テストから Tiptap を操作するために、Tiptap が DOM に付ける参照から取り出す
  const editor: unknown = Reflect.get(element.querySelector('.ProseMirror') ?? {}, 'editor')
  if (!(editor instanceof Editor)) {
    throw new TypeError('Tiptap のエディタが取り付けられていない')
  }
  return { store, element, editor, handle, createBlockId }
}

beforeEach(() => {
  vi.useFakeTimers()
})

afterEach(() => {
  for (const handle of editors.splice(0)) {
    handle.destroy()
  }
  window.document.body.innerHTML = ''
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

const paragraph = (id: string, text: string): BlockNode => ({
  type: 'paragraph',
  id,
  children: [{ type: 'text', text }],
})

/** 本文の先頭の段落の中身 */
const firstParagraphChildren = (store: DocStore): InlineNode[] | undefined => {
  const [block] = store.getSnapshot().document.body
  return block !== undefined && isBlock(block, 'paragraph') ? block.children : undefined
}

/** 1 文字ずつ、ブラウザの入力と同じく `handleTextInput`（入力規則）を通して打つ */
const typeText = (editor: Editor, value: string): void => {
  for (const char of value) {
    const { from, to } = editor.state.selection
    const insert = () => editor.state.tr.insertText(char, from, to)
    const isHandled = editor.view.someProp('handleTextInput', (handle) => handle(editor.view, from, to, char, insert))
    if (isHandled !== true) {
      editor.view.dispatch(editor.state.tr.insertText(char, from, to))
    }
  }
}

describe('本文のコンテキストメニューの選択（#305）', () => {
  const point = { left: 40, top: 60 }

  it('座標から選択外の数式を選び、別の場所を押すとカーソルを移す', () => {
    const { editor, handle, store } = mount({
      ...createTestDocument([]),
      body: [
        {
          type: 'paragraph',
          id: 'p-1',
          children: [
            { type: 'text', text: 'abc' },
            { type: 'math', id: 'm-1', src: 'x', syntax: 'typst' },
            { type: 'text', text: 'def' },
          ],
        },
      ],
    })
    editor.commands.setTextSelection({ from: 1, to: 2 })
    const hit = vi.spyOn(editor.view, 'posAtCoords').mockReturnValue({ pos: 4, inside: 4 })
    expect(handle.getContext(point)).toMatchObject({ point, isMathSelected: true, hasTextSelection: false })
    expect(editor.state.selection).toBeInstanceOf(NodeSelection)
    const selection = editor.state.selection
    expect(handle.getContext(point)?.isMathSelected).toBe(true)
    expect(editor.state.selection).toBe(selection)

    hit.mockReturnValue({ pos: 6, inside: 0 })
    expect(handle.getContext(point)?.isMathSelected).toBe(false)
    expect(editor.state.selection).toMatchObject({ from: 6, to: 6 })
    expect(store.getSnapshot()).toMatchObject({ isDirty: false, canUndo: false })
  })

  it('同じキャレット位置を返す選択内外の文字を、座標から区別する', () => {
    const { editor, handle } = mount(createTestDocument(['abcd']))
    editor.commands.setTextSelection({ from: 2, to: 4 })
    const range = window.document.createRange()
    const rects = [new DOMRect(20, 50, 20, 20)]
    vi.spyOn(range, 'getClientRects').mockReturnValue(
      Object.assign(rects, { item: (index: number) => rects[index] ?? null }),
    )
    const createRange = vi.spyOn(window.document, 'createRange').mockReturnValue(range)
    onTestFinished(() => {
      createRange.mockRestore()
    })
    vi.spyOn(editor.view, 'posAtCoords').mockReturnValue({ pos: 4, inside: 0 })

    expect(handle.getContext({ left: 39, top: 60 })?.hasTextSelection).toBe(true)
    expect(editor.state.selection).toMatchObject({ from: 2, to: 4 })
    expect(handle.getContext({ left: 41, top: 60 })?.hasTextSelection).toBe(false)
    expect(editor.state.selection).toMatchObject({ from: 4, to: 4 })
  })

  it('選択したセルの矩形を保ち、矩形の外のセルではカーソルを移す', () => {
    const { table } = readTableNotation(['| a | b | c |', '| d | e | f |'].join('\n'))
    const { editor, handle } = mount({ ...createTestDocument([]), body: [table] })
    const cellPositions: number[] = []
    editor.state.doc.descendants((node, pos) => {
      if (node.type.name === 'tableCell') cellPositions.push(pos)
    })
    const [a, , c, , e] = cellPositions
    if (a === undefined || c === undefined || e === undefined) throw new Error('表のセルが無い')

    const selection = CellSelection.create(editor.state.doc, a, e)
    editor.view.dispatch(editor.state.tr.setSelection(selection))
    const hit = vi.spyOn(editor.view, 'posAtCoords').mockReturnValue({ pos: e + 2, inside: e + 1 })
    expect(handle.getContext(point)).toMatchObject({ isInTable: true, hasTextSelection: false })
    expect(editor.state.selection).toBe(selection)

    hit.mockReturnValue({ pos: c + 2, inside: c + 1 })
    expect(handle.getContext(point)?.isInTable).toBe(true)
    expect(editor.state.selection).toMatchObject({ from: c + 2, to: c + 2 })
  })
})

describe('mountStructuredEditor', () => {
  it('DocStore の文書を表示する。取り付けただけでは文書を変えない', () => {
    const { store, element } = mount(createTestDocument(['一つ目', '二つ目']))

    expect([...element.querySelectorAll('p')].map((p) => p.textContent)).toEqual(['一つ目', '二つ目'])
    vi.advanceTimersByTime(1000)
    expect(store.getSnapshot()).toMatchObject({ isDirty: false, canUndo: false })
  })

  it('編集は 150ms の debounce の後に DocStore に入る', () => {
    const { store, editor } = mount(createTestDocument(['abc']))
    const listener = vi.fn()
    store.subscribe(listener)

    editor.commands.insertContentAt(4, 'd')
    editor.commands.insertContentAt(5, 'e')
    vi.advanceTimersByTime(DELAY_MS - 1)
    expect(listener).not.toHaveBeenCalled()

    vi.advanceTimersByTime(1)
    expect(listener).toHaveBeenCalledOnce()
    expect(store.getSnapshot()).toMatchObject({
      document: createTestDocument(['abcde']),
      selection: { anchor: 6, head: 6 },
      isDirty: true,
    })
  })

  it('Undo/Redo で DocStore の文書と選択範囲をエディタに戻す', () => {
    const { store, editor, element } = mount(createTestDocument(['abc']))
    editor.commands.setTextSelection(2)
    editor.commands.insertContentAt(4, 'd')

    // 待っている変更は Undo の前に入る。Undo は編集の前の選択範囲（2）に戻る
    store.undo()
    expect(element.querySelector('p')?.textContent).toBe('abc')
    expect(editor.state.selection.anchor).toBe(2)

    store.redo()
    expect(element.querySelector('p')?.textContent).toBe('abcd')
    expect(editor.state.selection.anchor).toBe(5)
  })

  it('Undo/Redo のコマンドと履歴の連携で DocStore の Undo/Redo を呼び、editor-core 単体では Ctrl+Z を横取りしない', () => {
    const { handle, store, editor } = mount(createTestDocument(['abc']))
    editor.commands.insertContentAt(4, 'd')
    vi.advanceTimersByTime(DELAY_MS)

    const ctrlZ = new KeyboardEvent('keydown', { key: 'z', ctrlKey: true, bubbles: true, cancelable: true })
    editor.view.dom.dispatchEvent(ctrlZ)
    expect(ctrlZ.defaultPrevented).toBe(false)
    expect(store.getSnapshot().document).toEqual(createTestDocument(['abcd']))

    expect(handle.runCommand('undo')).toBe(true)
    expect(store.getSnapshot().document).toEqual(createTestDocument(['abc']))

    expect(handle.runCommand('redo')).toBe(true)
    expect(store.getSnapshot().document).toEqual(createTestDocument(['abcd']))
  })

  it('段落を分けると、新しい側に新しい id を振り、元の側は id を保つ', () => {
    const { store, editor } = mount(createTestDocument(['abcd']))

    editor.commands.setTextSelection(3)
    editor.commands.splitBlock()
    vi.advanceTimersByTime(DELAY_MS)

    expect(store.getSnapshot().document.body).toEqual([
      paragraph('019a3000-0000-7000-8000-000000000000', 'ab'),
      paragraph('new-1', 'cd'),
    ])
  })

  it('画面内に入った式だけを要求し、要求は一度だけ送る', async () => {
    type Entry = Pick<IntersectionObserverEntry, 'target' | 'isIntersecting'>
    let onIntersection: ((entries: readonly Entry[]) => void) | undefined
    const observe = vi.fn()
    const unobserve = vi.fn()
    vi.stubGlobal(
      'IntersectionObserver',
      class {
        readonly observe = observe
        readonly unobserve = unobserve
        readonly disconnect = vi.fn()
        constructor(notify: (entries: readonly Entry[]) => void) {
          onIntersection = notify
        }
      },
    )
    const renderMath = vi
      .fn<NonNullable<StructuredEditorOptions['renderMath']>>()
      .mockResolvedValue({ type: 'failed', diagnostics: [] })
    const { element } = mount(
      {
        ...createTestDocument([]),
        body: ['x', 'y'].map((src, index) => ({
          type: 'paragraph',
          id: `p-${String(index)}`,
          children: [{ type: 'math', id: src, display: true, src, syntax: 'typst' }],
        })),
      },
      renderMath,
    )
    const [outside, inside] = element.querySelectorAll('.tepst-math')
    expect(outside).toBeDefined()
    expect(inside).toBeDefined()
    expect(observe).toHaveBeenCalledTimes(2)
    expect(renderMath).not.toHaveBeenCalled()
    if (outside === undefined || inside === undefined) throw new Error('数式が表示されていない')
    onIntersection?.([
      { target: outside, isIntersecting: false },
      { target: inside, isIntersecting: true },
    ])
    onIntersection?.([{ target: inside, isIntersecting: true }])
    await vi.advanceTimersByTimeAsync(0)
    expect(unobserve).toHaveBeenCalledExactlyOnceWith(inside)
    expect(renderMath).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ src: 'y', mode: 'display' }))
  })

  it('空のインライン数式と別行数式の枠を表示し、組版を要求しない', async () => {
    vi.stubGlobal('IntersectionObserver', undefined)
    const renderMath = vi.fn<NonNullable<StructuredEditorOptions['renderMath']>>()
    const { element } = mount(
      {
        ...createTestDocument([]),
        body: [
          {
            type: 'paragraph',
            id: 'p-1',
            children: [
              { type: 'math', id: 'm-1', src: '', syntax: 'typst' },
              { type: 'math', id: 'm-2', display: true, src: '', syntax: 'latex' },
            ],
          },
        ],
      },
      renderMath,
    )

    await vi.advanceTimersByTimeAsync(0)
    expect(renderMath).not.toHaveBeenCalled()
    expect(element.querySelector('.tepst-math--inline.tepst-math--empty > .tepst-math__content')).not.toBeNull()
    expect(element.querySelector('.tepst-math--display.tepst-math--empty > .tepst-math__content')).not.toBeNull()
    expect(element.querySelector('.tepst-math--failed, .tepst-math__image')).toBeNull()
  })

  it('数式の設定が変わると描き直し、古い結果と取り外された NodeView の結果は捨てる', async () => {
    vi.stubGlobal('IntersectionObserver', undefined)
    const responses: ((result: MathRenderResult) => void)[] = []
    const renderMath = vi.fn<NonNullable<StructuredEditorOptions['renderMath']>>(
      () => new Promise((resolve) => responses.push(resolve)),
    )
    const base = createTestDocument([])
    const doc: TepstDocument = {
      ...base,
      body: [{ type: 'paragraph', id: 'p-1', children: [{ type: 'math', id: 'm-1', src: 'x', syntax: 'typst' }] }],
    }
    const { store, element } = mount(doc, renderMath)
    await vi.advanceTimersByTimeAsync(0)
    expect(renderMath).toHaveBeenLastCalledWith({
      src: 'x',
      syntax: 'typst',
      mode: 'inline',
      style: { size: '10.5pt', font: ['XITS', 'Noto Serif JP'], lang: 'ja', leading: '1.0em' },
    })
    const oldMath = element.querySelector('.tepst-math')
    expect(oldMath?.textContent).toBe('x')

    const next = {
      ...doc,
      settings: {
        ...doc.settings,
        text: { ...doc.settings.text, size: '21pt', font: ['XITS'], lang: 'en', leading: '2.0em' },
      },
    }
    store.load(next, null, null)
    await vi.advanceTimersByTimeAsync(0)
    expect(renderMath).toHaveBeenLastCalledWith({
      src: 'x',
      syntax: 'typst',
      mode: 'inline',
      style: { size: '21pt', font: ['XITS'], lang: 'en', leading: '2.0em' },
    })
    const failure: MathRenderResult = { type: 'failed', diagnostics: [] }
    responses[0]?.(failure)
    await vi.advanceTimersByTimeAsync(0)
    expect(element.querySelector('.tepst-math--failed')).toBeNull()

    store.load(base, null, null)
    responses[1]?.(failure)
    await vi.advanceTimersByTimeAsync(0)
    expect(oldMath?.classList.contains('tepst-math--failed')).toBe(false)
    expect(element.querySelector('.tepst-math')).toBeNull()
    expect(store.getSnapshot()).toMatchObject({ isDirty: false, canUndo: false })
  })

  it('式のエラー、エンジンの停止、不正な寸法でも安全なソースの表示を保つ', async () => {
    vi.stubGlobal('IntersectionObserver', undefined)
    const renderMath = vi
      .fn<NonNullable<StructuredEditorOptions['renderMath']>>()
      .mockResolvedValueOnce({
        type: 'failed',
        diagnostics: [{ severity: 'error', message: '未知の変数', hints: [] }],
      })
      .mockRejectedValueOnce(new Error('engine stopped'))
      .mockResolvedValueOnce({ type: 'rendered', svg: '<svg/>', widthPt: Number.NaN, heightPt: 1, baselinePt: 1 })
    const base = createTestDocument([])
    const sources = ['<svg onload="throw 1">', 'x+y', 'z']
    const { element, store } = mount(
      {
        ...base,
        body: sources.map((src, index) => ({
          type: 'paragraph',
          id: `p-${String(index)}`,
          children: [{ type: 'math', id: String(index), display: true, src, syntax: 'typst' }],
        })),
      },
      renderMath,
    )
    await vi.advanceTimersByTimeAsync(0)
    const views = [...element.querySelectorAll<HTMLElement>('.tepst-math--failed')]
    expect(views.map((view) => view.textContent)).toEqual(sources)
    expect(views[0]?.title).toBe('未知の変数')
    expect(element.querySelectorAll('svg, img.tepst-math__image')).toHaveLength(0)
    expect(store.getSnapshot()).toMatchObject({ isDirty: false, canUndo: false })
  })

  it('ディスプレイ数式・未知のブロック・脚注のデータを、周りを編集しても保つ', () => {
    const math: BlockNode = {
      type: 'paragraph',
      id: 'pm-1',
      children: [{ type: 'math', id: 'm-1', display: true, syntax: 'typst', src: 'a^2' }],
    }
    const unknown: BlockNode = { type: 'futureBlock', payload: { a: 1 } }
    const footnote: InlineNode = { type: 'footnote', content: [{ type: 'text', text: '注' }] }
    const withFootnote: BlockNode = {
      type: 'paragraph',
      id: 'p-1',
      children: [{ type: 'text', text: 'x' }, footnote],
    }
    const base = createTestDocument([])
    const { store, editor, element } = mount({ ...base, body: [math, unknown, withFootnote] })
    expect(element.querySelectorAll('.tepst-atom')).toHaveLength(2)
    expect(element.querySelector('.tepst-math--display')?.textContent).toBe('a^2')

    // 段落の先頭（テキストの x の前）に打つ
    const paragraphStart = editor.state.doc.child(0).nodeSize + editor.state.doc.child(1).nodeSize + 1
    editor.commands.insertContentAt(paragraphStart, 'y')
    vi.advanceTimersByTime(DELAY_MS)

    expect(store.getSnapshot().document.body).toEqual([
      math,
      unknown,
      {
        type: 'paragraph',
        id: 'p-1',
        children: [{ type: 'text', text: 'yx' }, footnote],
      },
    ])
  })

  it('toggleBold コマンドで選択範囲を太字にし、AST のマークにする', () => {
    const { handle, store, editor, element } = mount(createTestDocument(['abcd']))

    editor.commands.setTextSelection({ from: 2, to: 4 })
    expect(handle.runCommand('toggleBold')).toBe(true)
    vi.advanceTimersByTime(DELAY_MS)

    expect(element.querySelector('strong')?.textContent).toBe('bc')
    expect(firstParagraphChildren(store)).toEqual([
      { type: 'text', text: 'a' },
      { type: 'text', text: 'bc', marks: ['bold'] },
      { type: 'text', text: 'd' },
    ])

    // もう一度実行すると外れ、テキストは 1 つに戻る（正規形）
    expect(handle.runCommand('toggleBold')).toBe(true)
    vi.advanceTimersByTime(DELAY_MS)
    expect(firstParagraphChildren(store)).toEqual([{ type: 'text', text: 'abcd' }])
  })

  it('太字・斜体・下線・取り消し線・コードのコマンドを組み合わせると、正規形の順になる', () => {
    const { handle, store, editor, element } = mount(createTestDocument(['abc']))

    editor.commands.setTextSelection({ from: 1, to: 4 })
    // 正規形と逆の順に付ける。`code` は他のマークと組み合わせられる（excludes が空）
    expect(handle.runCommand('toggleCode')).toBe(true)
    expect(handle.runCommand('toggleStrike')).toBe(true)
    expect(handle.runCommand('toggleUnderline')).toBe(true)
    expect(handle.runCommand('toggleItalic')).toBe(true)
    expect(handle.runCommand('toggleBold')).toBe(true)
    vi.advanceTimersByTime(DELAY_MS)

    expect(element.querySelector('code')).not.toBeNull()
    expect(firstParagraphChildren(store)).toEqual([
      { type: 'text', text: 'abc', marks: ['bold', 'italic', 'underline', 'strike', 'code'] },
    ])

    expect(handle.runCommand('toggleCode')).toBe(true)
    vi.advanceTimersByTime(DELAY_MS)
    expect(firstParagraphChildren(store)).toEqual([
      { type: 'text', text: 'abc', marks: ['bold', 'italic', 'underline', 'strike'] },
    ])
  })

  it('Markdown 風の入力規則（Tiptap の標準と同じ）で、太字・斜体・取り消し線・コードにする', () => {
    const { store, editor } = mount(createTestDocument(['']))
    const type = (value: string): void => {
      typeText(editor, value)
    }

    type('**a** *b* ~~c~~ `d` __e__ _f_')
    vi.advanceTimersByTime(DELAY_MS)

    expect(firstParagraphChildren(store)).toEqual([
      { type: 'text', text: 'a', marks: ['bold'] },
      { type: 'text', text: ' ' },
      { type: 'text', text: 'b', marks: ['italic'] },
      { type: 'text', text: ' ' },
      { type: 'text', text: 'c', marks: ['strike'] },
      { type: 'text', text: ' ' },
      { type: 'text', text: 'd', marks: ['code'] },
      { type: 'text', text: ' ' },
      { type: 'text', text: 'e', marks: ['bold'] },
      { type: 'text', text: ' ' },
      { type: 'text', text: 'f', marks: ['italic'] },
    ])
  })

  it('入力規則で変換した直後の Backspace で、変換前の文字列に戻る。コードの中と単語の途中では変換しない', () => {
    const { store, editor } = mount(createTestDocument(['']))

    typeText(editor, '**a**')
    editor.view.dom.dispatchEvent(new KeyboardEvent('keydown', { key: 'Backspace', bubbles: true }))
    vi.advanceTimersByTime(DELAY_MS)
    expect(firstParagraphChildren(store)).toEqual([{ type: 'text', text: '**a**' }])

    // コードの中では規則が働かない（`code: true`）
    editor.commands.setContent('')
    editor.commands.toggleMark('code')
    typeText(editor, '~~b~~')
    // 単語の途中の `_` では変換しない
    editor.commands.toggleMark('code')
    typeText(editor, ' snake_case_name')
    vi.advanceTimersByTime(DELAY_MS)
    expect(firstParagraphChildren(store)).toEqual([
      { type: 'text', text: '~~b~~', marks: ['code'] },
      { type: 'text', text: ' snake_case_name' },
    ])
  })

  it('貼り付けた HTML の斜体・下線・取り消し線・コードを読む', () => {
    const { store, editor } = mount(createTestDocument(['']))

    editor.commands.insertContentAt(
      1,
      '<em>a</em><i style="font-style: normal">b</i><u>c</u><s>d</s><del>e</del><code>f</code>' +
        '<span style="text-decoration: underline line-through">g</span>',
    )
    vi.advanceTimersByTime(DELAY_MS)

    expect(firstParagraphChildren(store)).toEqual([
      { type: 'text', text: 'a', marks: ['italic'] },
      { type: 'text', text: 'b' },
      { type: 'text', text: 'c', marks: ['underline'] },
      { type: 'text', text: 'de', marks: ['strike'] },
      { type: 'text', text: 'f', marks: ['code'] },
      { type: 'text', text: 'g', marks: ['underline', 'strike'] },
    ])
  })

  it('リンクの中で打つとリンクに入り、リンクの末尾で打つとリンクの外になる', () => {
    const base = createTestDocument([])
    const document: TepstDocument = {
      ...base,
      body: [
        {
          type: 'paragraph',
          id: 'p-1',
          children: [{ type: 'link', url: 'https://a.example/', children: [{ type: 'text', text: 'ab' }] }],
        },
      ],
    }
    const { store, editor, element } = mount(document)
    expect(element.querySelector('a')?.dataset.tepstUrl).toBe('https://a.example/')
    // 編集の画面でリンク先に移らないように `href` は書かない
    expect(element.querySelector('a')?.hasAttribute('href')).toBe(false)

    editor.commands.setTextSelection(2)
    editor.commands.insertContent('x')
    editor.commands.setTextSelection(5)
    editor.commands.insertContent('y')
    vi.advanceTimersByTime(DELAY_MS)

    expect(firstParagraphChildren(store)).toEqual([
      { type: 'link', url: 'https://a.example/', children: [{ type: 'text', text: 'axb' }] },
      { type: 'text', text: 'y' },
    ])
  })

  it('貼り付けた HTML の太字とリンクを読み、空の href からはリンクを作らない', () => {
    const { store, editor } = mount(createTestDocument(['']))

    editor.commands.insertContentAt(
      1,
      '<b>a</b><span style="font-weight: 700">b</span><b style="font-weight: normal">c</b>' +
        '<a href="https://a.example/">d</a><a href="">e</a>',
    )
    vi.advanceTimersByTime(DELAY_MS)

    expect(firstParagraphChildren(store)).toEqual([
      { type: 'text', text: 'ab', marks: ['bold'] },
      { type: 'text', text: 'c' },
      { type: 'link', url: 'https://a.example/', children: [{ type: 'text', text: 'd' }] },
      { type: 'text', text: 'e' },
    ])
  })

  it('貼り付けた HTML の、許さないスキーム・相対パス・# のリンクは、リンクにせずテキストだけを残す', () => {
    const { store, editor } = mount(createTestDocument(['']))

    editor.commands.insertContentAt(
      1,
      '<a href="javascript:alert(1)">a</a><a href="/wiki/Foo">b</a><a href="#top">c</a>' +
        '<a href="www.example.com">d</a><a href="data:text/html,x">e</a><a data-tepst-url="file:///x">f</a>' +
        '<a href=" MAILTO:a@example.com ">g</a>',
    )
    vi.advanceTimersByTime(DELAY_MS)

    expect(firstParagraphChildren(store)).toEqual([
      { type: 'text', text: 'abcdef' },
      { type: 'link', url: 'MAILTO:a@example.com', children: [{ type: 'text', text: 'g' }] },
    ])
  })

  it('setLink は許すスキームの URL だけでリンクを付ける', () => {
    const { store, editor } = mount(createTestDocument(['abcd']))

    editor.commands.setTextSelection({ from: 2, to: 3 })
    expect(editor.commands.setLink('javascript:alert(1)')).toBe(false)
    expect(editor.commands.setLink('#top')).toBe(false)
    expect(editor.commands.setLink(' https://a.example/ ')).toBe(true)
    vi.advanceTimersByTime(DELAY_MS)

    expect(firstParagraphChildren(store)).toEqual([
      { type: 'text', text: 'a' },
      { type: 'link', url: 'https://a.example/', children: [{ type: 'text', text: 'b' }] },
      { type: 'text', text: 'cd' },
    ])
  })

  it('URL の無いリンクのマークは付けたそばから外し、表示と AST を食い違わせない', () => {
    const { store, editor, element } = mount(createTestDocument(['abcd']))

    editor.commands.setTextSelection({ from: 2, to: 4 })
    editor.commands.setMark('link')
    vi.advanceTimersByTime(DELAY_MS)

    expect(element.querySelector('a')).toBeNull()
    expect(firstParagraphChildren(store)).toEqual([{ type: 'text', text: 'abcd' }])
  })

  it('改行と atom を含む範囲を太字にしても、改行と atom にはマークを残さない', () => {
    const base = createTestDocument([])
    const footnote: InlineNode = { type: 'footnote', content: [] }
    const document: TepstDocument = {
      ...base,
      body: [
        { type: 'paragraph', id: 'p-1', children: [{ type: 'text', text: 'a' }, { type: 'hardBreak' }, footnote] },
      ],
    }
    const { store, editor } = mount(document)

    editor.commands.selectAll()
    editor.commands.toggleMark('bold')
    vi.advanceTimersByTime(DELAY_MS)

    const marksOfLeaves: string[][] = []
    editor.state.doc.descendants((node) => {
      if (node.isInline && !node.isText) {
        marksOfLeaves.push(node.marks.map((mark) => mark.type.name))
      }
    })
    expect(marksOfLeaves).toEqual([[], []])
    expect(firstParagraphChildren(store)).toEqual([
      { type: 'text', text: 'a', marks: ['bold'] },
      { type: 'hardBreak' },
      footnote,
    ])
  })

  it('空の本文は空のまま表示し、打つと id のある段落になる', () => {
    const { store, editor } = mount(createTestDocument([]))
    vi.advanceTimersByTime(1000)
    expect(store.getSnapshot().isDirty).toBe(false)
    expect(store.getSnapshot().document.body).toEqual([])
    // 打つ前から id を持ち、打っても段落の DOM を作り直さない（変換を途切れさせないため。#470）
    expect(editor.state.doc.firstChild?.attrs.id).toBe('new-1')
    const element = editor.view.dom.querySelector('p')

    editor.commands.insertContentAt(1, 'a')
    vi.advanceTimersByTime(DELAY_MS)

    expect(editor.view.dom.querySelector('p')).toBe(element)
    expect(store.getSnapshot().document.body).toEqual([paragraph('new-1', 'a')])
  })

  it('外から load した文書をエディタに表示する', () => {
    const { store, element } = mount(createTestDocument(['前']))

    store.load(createTestDocument(['開いた']), { id: 'file-1', name: 'a.tepst' }, { id: 'assets' })

    expect(element.querySelector('p')?.textContent).toBe('開いた')
  })

  it('変換中の変更は流さず、compositionend の後に Undo の 1 段として流す', () => {
    const { store, editor } = mount(createTestDocument(['a']))
    const dom = editor.view.dom

    dom.dispatchEvent(new CompositionEvent('compositionstart', { data: '' }))
    expect(editor.view.composing).toBe(true)
    editor.commands.insertContentAt(2, 'に')
    vi.advanceTimersByTime(1000)
    expect(store.getSnapshot().canUndo).toBe(false)

    dom.dispatchEvent(new CompositionEvent('compositionend', { data: 'に' }))
    vi.advanceTimersByTime(1000)

    expect(store.getSnapshot().document).toEqual(createTestDocument(['aに']))
    store.undo()
    expect(store.getSnapshot().document).toEqual(createTestDocument(['a']))
  })

  it('compositionend が届かなくても、変換中でない打鍵か blur で確定した文字列を流す（観測 4）', () => {
    for (const signal of ['keydown', 'blur'] as const) {
      const { store, editor } = mount(createTestDocument(['a']))
      const dom = editor.view.dom

      dom.dispatchEvent(new CompositionEvent('compositionstart', { data: '' }))
      editor.commands.insertContentAt(2, 'に')
      vi.advanceTimersByTime(1000)
      expect(store.getSnapshot().canUndo).toBe(false)

      dom.dispatchEvent(
        signal === 'keydown'
          ? new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true })
          : new FocusEvent('blur'),
      )
      vi.advanceTimersByTime(DELAY_MS)

      expect(store.getSnapshot().document).toEqual(createTestDocument(['aに']))
    }
  })

  it('beforeinput の historyUndo・historyRedo で DocStore の Undo/Redo を呼び、ブラウザの既定の Undo を止める', () => {
    const { store, editor } = mount(createTestDocument(['abc']))
    editor.commands.insertContentAt(4, 'd')

    const undo = new InputEvent('beforeinput', { inputType: 'historyUndo', cancelable: true, bubbles: true })
    editor.view.dom.dispatchEvent(undo)
    expect(undo.defaultPrevented).toBe(true)
    expect(store.getSnapshot().document).toEqual(createTestDocument(['abc']))

    editor.view.dom.dispatchEvent(
      new InputEvent('beforeinput', { inputType: 'historyRedo', cancelable: true, bubbles: true }),
    )
    expect(store.getSnapshot().document).toEqual(createTestDocument(['abcd']))
  })

  it('変換中の undo コマンドと historyUndo は DocStore の Undo を呼ばず、historyUndo のブラウザの既定も止める', () => {
    const { handle, store, editor } = mount(createTestDocument(['abc']))
    editor.commands.insertContentAt(4, 'd')
    vi.advanceTimersByTime(DELAY_MS)
    const dom = editor.view.dom
    dom.dispatchEvent(new CompositionEvent('compositionstart', { data: '' }))

    const undo = new InputEvent('beforeinput', { inputType: 'historyUndo', cancelable: true, bubbles: true })
    dom.dispatchEvent(undo)

    expect(handle.canRunCommand('undo')).toBe(false)
    expect(handle.runCommand('undo')).toBe(false)
    expect(undo.defaultPrevented).toBe(true)
    expect(store.getSnapshot()).toMatchObject({ document: createTestDocument(['abcd']), canRedo: false })
  })

  it('Android の IME の打鍵（key=Unidentified・isComposing=false）では変換中の印を下ろさない', () => {
    const { store, editor } = mount(createTestDocument(['a']))
    const dom = editor.view.dom
    dom.dispatchEvent(new CompositionEvent('compositionstart', { data: '' }))

    dom.dispatchEvent(new KeyboardEvent('keydown', { key: 'Unidentified', bubbles: true }))
    editor.commands.insertContentAt(2, 'に')
    vi.advanceTimersByTime(1000)

    expect(store.getSnapshot().canUndo).toBe(false)
  })

  it('印を誤って下ろしても、変換が続いていれば compositionupdate で立て直す', () => {
    const { store, editor } = mount(createTestDocument(['a']))
    const dom = editor.view.dom
    dom.dispatchEvent(new CompositionEvent('compositionstart', { data: '' }))
    // 変換を残したままフォーカスが外れ、戻ってきて変換を続ける
    dom.dispatchEvent(new FocusEvent('blur'))
    dom.dispatchEvent(new CompositionEvent('compositionupdate', { data: 'に' }))

    editor.commands.insertContentAt(2, 'に')
    vi.advanceTimersByTime(1000)
    expect(store.getSnapshot().canUndo).toBe(false)

    dom.dispatchEvent(new CompositionEvent('compositionend', { data: 'に' }))
    vi.advanceTimersByTime(DELAY_MS)
    expect(store.getSnapshot().document).toEqual(createTestDocument(['aに']))
  })

  it('変換中に外から文書が替わったら、作り直す前の変更を流さない', () => {
    const { store, editor } = mount(createTestDocument(['前']))
    const dom = editor.view.dom
    dom.dispatchEvent(new CompositionEvent('compositionstart', { data: '' }))
    editor.commands.insertContentAt(2, 'に')

    const opened = createTestDocument(['開いた'])
    store.load(opened, null, null)
    dom.dispatchEvent(new CompositionEvent('compositionend', { data: 'に' }))
    vi.advanceTimersByTime(1000)

    expect(store.getSnapshot()).toMatchObject({ document: opened, isDirty: false, canUndo: false })
  })

  it('既定の id は 05 §4.3 の生成器（印のある UUIDv7）で作る', () => {
    const store = createDocStore({ document: createTestDocument(['ab']) })
    const element = window.document.createElement('div')
    window.document.body.append(element)
    editors.push(mountStructuredEditor(element, store))
    const editor: unknown = Reflect.get(element.querySelector('.ProseMirror') ?? {}, 'editor')
    if (!(editor instanceof Editor)) {
      throw new TypeError('Tiptap のエディタが取り付けられていない')
    }

    editor.commands.setTextSelection(2)
    editor.commands.splitBlock()
    store.flush()

    const [, created] = store.getSnapshot().document.body
    expect(created?.id).toMatch(/^[\da-f]{8}-[\da-f]{4}-7[\da-f]{3}-[89ab][\da-f]{3}-[\da-f]{12}$/)
    // 先頭の 48 ビットは作った時刻（偽のタイマーの Date.now()）
    expect(String(created?.id).replace('-', '').slice(0, 12)).toBe(Date.now().toString(16).padStart(12, '0'))
  })

  it('取り外すと待っている変更を入れ、DocStore から離れる', () => {
    const { store, editor, handle, element } = mount(createTestDocument(['a']))
    editor.commands.insertContentAt(2, 'b')

    handle.destroy()
    editors.splice(0)

    expect(store.getSnapshot().document).toEqual(createTestDocument(['ab']))
    store.undo()
    expect(element.querySelector('.ProseMirror')).toBeNull()
  })

  it('内容か選択範囲が変わるたびに、debounce を待たず onEditorChange を呼ぶ', () => {
    const onEditorChange = vi.fn()
    const store = createDocStore({ document: createTestDocument(['abc']) })
    const element = window.document.createElement('div')
    window.document.body.append(element)
    const handle = mountStructuredEditor(element, store, { onEditorChange })
    editors.push(handle)
    const editor: unknown = Reflect.get(element.querySelector('.ProseMirror') ?? {}, 'editor')
    if (!(editor instanceof Editor)) {
      throw new TypeError('Tiptap のエディタが取り付けられていない')
    }
    onEditorChange.mockClear()

    editor.commands.setTextSelection(2)
    expect(onEditorChange).toHaveBeenCalled()

    onEditorChange.mockClear()
    editor.commands.insertContentAt(2, 'x')
    expect(onEditorChange).toHaveBeenCalled()
    expect(store.getSnapshot().isDirty).toBe(false)
  })

  it('変換の開始と確定でも、transaction を待たずに onEditorChange を呼ぶ（Undo を実行できるかが変わるため）', async () => {
    const onEditorChange = vi.fn()
    const store = createDocStore({ document: createTestDocument(['abc']) })
    const element = window.document.createElement('div')
    window.document.body.append(element)
    const handle = mountStructuredEditor(element, store, { onEditorChange })
    editors.push(handle)
    const editor: unknown = Reflect.get(element.querySelector('.ProseMirror') ?? {}, 'editor')
    if (!(editor instanceof Editor)) {
      throw new TypeError('Tiptap のエディタが取り付けられていない')
    }
    // 既に取り消せる状態にしておく
    editor.commands.insertContentAt(2, 'x')
    store.flush()
    expect(handle.canRunCommand('undo')).toBe(true)

    editor.view.dom.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true }))
    onEditorChange.mockClear()
    await Promise.resolve()
    expect(onEditorChange).toHaveBeenCalled()
    expect(handle.canRunCommand('undo')).toBe(false)

    onEditorChange.mockClear()
    editor.view.dom.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true }))
    await Promise.resolve()
    expect(onEditorChange).toHaveBeenCalled()
    expect(handle.canRunCommand('undo')).toBe(true)
  })

  it('focus はフォーカスを戻し、選択範囲を変えない', () => {
    const { editor, handle } = mount(createTestDocument(['abc']))
    editor.commands.setTextSelection({ from: 2, to: 3 })
    const before = editor.state.selection

    handle.focus()

    expect(editor.view.hasFocus()).toBe(true)
    expect(editor.state.selection.eq(before)).toBe(true)
  })
})
