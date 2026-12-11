// 初版: Claude Code / Opus 5.5 / 2026-12-02 (#491)
// @vitest-environment happy-dom
// 図（#491。04 §4.3.1）: NodeView の画像の URL と表示、キャプションの編集と空になったときの扱い（#487 の 5）、境界のキー、
// IME の変換中の扱い、command（挿入・更新・キャプションの追加）と Undo、入れ子の中の図
import { Editor } from '@tiptap/core'
import { NodeSelection, TextSelection } from '@tiptap/pm/state'
import { CellSelection } from '@tiptap/pm/tables'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { createDocStore } from './doc-store'
import { mountStructuredEditor } from './structured-editor'
import { createTestDocument } from './test-document'
import { FIGURE, FIGURE_CAPTION } from './tiptap-figure'

import type { AssetUrlSource } from './asset-urls'
import type { DocStore } from './doc-store'
import type { FigureTarget } from './figure-editing'
import type { StructuredEditor, StructuredEditorOptions } from './structured-editor'
import type { BlockNode, InlineNode, TepstDocument } from '@tepst/platform'

const DELAY_MS = 150

const editors: StructuredEditor[] = []

const documentOf = (body: BlockNode[]): TepstDocument => ({ ...createTestDocument([]), body })

const paragraph = (id: string, text: string): BlockNode => ({
  type: 'paragraph',
  id,
  children: text === '' ? [] : [{ type: 'text', text }],
})

const figure = (id: string, caption: InlineNode[] = [], extra: Partial<Record<string, unknown>> = {}): BlockNode => ({
  type: 'figure',
  id,
  asset: 'assets/a.png',
  caption,
  ...extra,
})

const text = (value: string): InlineNode => ({ type: 'text', text: value })

/** 借りた URL を手で解決できる、偽の画像の URL の貸し手 */
const createImages = () => {
  const leases: {
    asset: string
    resolve: (url: string | null) => void
    reject: (error: unknown) => void
    release: ReturnType<typeof vi.fn>
  }[] = []
  const source: AssetUrlSource = {
    acquire: (asset) => {
      let resolve: (url: string | null) => void = () => undefined
      let reject: (error: unknown) => void = () => undefined
      const url = new Promise<string | null>((onResolve, onReject) => {
        resolve = onResolve
        reject = onReject
      })
      const release = vi.fn()
      leases.push({ asset, resolve, reject, release })
      return { url, release }
    },
  }
  /** 返されていない（表示している図が持っている）もの。Tiptap は取り付けのときに NodeView を一度作り直すので、返したものを除く */
  const active = () => leases.filter((lease) => lease.release.mock.calls.length === 0)
  return { source, leases, active }
}

const mount = (body: BlockNode[], options: StructuredEditorOptions = {}) => {
  const store = createDocStore({ document: documentOf(body) })
  let nextId = 0
  const createBlockId = vi.fn(() => {
    nextId += 1
    return `new-${String(nextId)}`
  })
  const element = window.document.createElement('div')
  window.document.body.append(element)
  const handle = mountStructuredEditor(element, store, { createBlockId, notifyDelayMs: DELAY_MS, ...options })
  editors.push(handle)
  const editor: unknown = Reflect.get(element.querySelector('.ProseMirror') ?? {}, 'editor')
  if (!(editor instanceof Editor)) throw new TypeError('Tiptap のエディタが取り付けられていない')
  return { store, editor, handle, element }
}

const bodyOf = (store: DocStore): BlockNode[] => {
  vi.advanceTimersByTime(DELAY_MS)
  return store.getSnapshot().document.body
}

const press = (editor: Editor, key: string, init: KeyboardEventInit = {}): boolean => {
  const event = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...init })
  editor.view.dom.dispatchEvent(event)
  return event.defaultPrevented
}

/** 1 文字ずつ、ブラウザの入力と同じく `handleTextInput` を通して打つ */
const typeText = (editor: Editor, value: string): void => {
  for (const char of value) {
    const { from, to } = editor.state.selection
    const insert = () => editor.state.tr.insertText(char, from, to)
    const isHandled = editor.view.someProp('handleTextInput', (handle) => handle(editor.view, from, to, char, insert))
    if (isHandled !== true) editor.view.dispatch(insert())
  }
}

/** カーソルの前の 1 文字を消す（ブラウザの既定の Backspace に当たる。キーの `keydown` ではキーマップしか動かないため） */
const deleteBackward = (editor: Editor): void => {
  const { from } = editor.state.selection
  editor.commands.deleteRange({ from: from - 1, to: from })
}

/** 中身が `value` の文字ブロックの `offset` 文字目にカーソルを置く */
const placeCursor = (editor: Editor, value: string, offset = 0): void => {
  let position: number | undefined
  editor.state.doc.descendants((node, nodePosition) => {
    if (position === undefined && node.isTextblock && node.textContent === value) position = nodePosition + 1 + offset
    return position === undefined
  })
  if (position === undefined) throw new Error(`「${value}」の文字ブロックが無い`)
  editor.view.dispatch(editor.state.tr.setSelection(TextSelection.create(editor.state.doc, position)))
}

/** 文書の中の `n` 番目（0 から）の図の位置 */
const figurePosition = (editor: Editor, n = 0): number => {
  const positions: number[] = []
  editor.state.doc.descendants((node, position) => {
    if (node.type.name === FIGURE) positions.push(position)
    return true
  })
  const position = positions[n]
  if (position === undefined) throw new Error('図が無い')
  return position
}

const isFigureSelected = (editor: Editor, n = 0): boolean =>
  editor.state.selection instanceof NodeSelection && editor.state.selection.from === figurePosition(editor, n)

const captionCount = (editor: Editor): number => {
  let count = 0
  editor.state.doc.descendants((node) => {
    if (node.type.name === FIGURE_CAPTION) count += 1
    return true
  })
  return count
}

const selectFigure = (editor: Editor, n = 0): void => {
  editor.view.dispatch(editor.state.tr.setSelection(NodeSelection.create(editor.state.doc, figurePosition(editor, n))))
}

const targetOf = (handle: StructuredEditor, editor: Editor, n = 0): FigureTarget => {
  selectFigure(editor, n)
  const target = handle.selectedFigure()
  if (target === undefined) throw new Error('図の対象が無い')
  return target
}

/** 監視を始めるとすぐに「見えている」と知らせる `IntersectionObserver`（happy-dom のものは知らせない） */
class VisibleObserver {
  readonly #callback: IntersectionObserverCallback
  constructor(callback: IntersectionObserverCallback) {
    this.#callback = callback
  }
  observe(): void {
    this.#callback([{ isIntersecting: true } as IntersectionObserverEntry], this as unknown as IntersectionObserver)
  }
  disconnect(): void {
    // 何もしない
  }
  unobserve(): void {
    // 何もしない
  }
}

beforeEach(() => {
  vi.useFakeTimers()
  vi.stubGlobal('IntersectionObserver', VisibleObserver)
})

afterEach(() => {
  for (const handle of editors.splice(0)) handle.destroy()
  window.document.body.innerHTML = ''
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  vi.useRealTimers()
})

describe('図の NodeView', () => {
  it('注入した URL の画像を出し、キャプションの文字列を alt にし、幅と配置を反映する', async () => {
    const images = createImages()
    const { element } = mount(
      [figure('f-1', [text('猫'), { type: 'text', text: 'の写真', marks: ['bold'] }], { width: '60%', align: 'left' })],
      { assetUrls: images.source, figureLabels: { loading: '読み込み中', missing: '画像が無い' } },
    )
    const dom = element.querySelector<HTMLElement>('.tepst-figure')
    const image = element.querySelector<HTMLImageElement>('.tepst-figure__image')
    const frame = element.querySelector<HTMLElement>('.tepst-figure__frame')
    expect(images.active().map((lease) => lease.asset)).toEqual(['assets/a.png'])
    expect(dom?.dataset.state).toBe('loading')
    expect(element.querySelector('.tepst-figure__placeholder')?.textContent).toBe('読み込み中')

    images.active()[0]?.resolve('blob:image-1')
    await vi.waitFor(() => {
      expect(dom?.dataset.state).toBe('loaded')
    })
    expect(image?.getAttribute('src')).toBe('blob:image-1')
    expect(image?.alt).toBe('猫の写真')
    expect(frame?.style.width).toBe('60%')
    expect(frame?.style.marginLeft).toBe('0px')
    expect(frame?.style.marginRight).toBe('auto')
    expect(dom?.dataset.align).toBe('left')
    expect(element.querySelector('figcaption.tepst-figure__caption strong')?.textContent).toBe('の写真')
  })

  it('形の合わない幅は style に入れず、元の大きさで出す。配置を省けば中央', () => {
    const { element } = mount([figure('f-1', [], { width: 'calc(100% - 1px); color: red' })])
    const frame = element.querySelector<HTMLElement>('.tepst-figure__frame')
    expect(frame?.style.width).toBe('')
    expect(frame?.style.marginLeft).toBe('auto')
    expect(frame?.style.marginRight).toBe('auto')
    // キャプションの無い図は、キャプションの置き場を隠す
    expect(element.querySelector<HTMLElement>('.tepst-figure__captions')?.hidden).toBe(true)
    expect(element.querySelector('figcaption')).toBeNull()
  })

  it('文言を差し替えると、表示中の図の文言も替わる。破棄した図は文言の通知を受けない（#492）', async () => {
    const images = createImages()
    const { handle, element } = mount([figure('f-1'), paragraph('p-1', 'a'), figure('f-2')], {
      assetUrls: images.source,
      figureLabels: { loading: '読み込み中', missing: '画像が無い' },
    })
    images.active()[1]?.resolve(null)
    const texts = (): (string | null)[] =>
      [...element.querySelectorAll('.tepst-figure__placeholder')].map((placeholder) => placeholder.textContent)
    await vi.waitFor(() => {
      expect(texts()).toEqual(['読み込み中', '画像が無い'])
    })

    handle.setFigureLabels({ loading: 'Loading', missing: 'Missing' })
    expect(texts()).toEqual(['Loading', 'Missing'])
    // 省いた文言は空にする
    handle.setFigureLabels({ missing: 'Not found' })
    expect(texts()).toEqual(['', 'Not found'])

    handle.destroy()
    expect(() => {
      handle.setFigureLabels({ loading: 'after destroy' })
    }).not.toThrow()
  })

  it('URL が無い・読めない画像は「画像が無い」を出す。URL の貸し手が無ければ要求しない', async () => {
    const images = createImages()
    const { element } = mount([figure('f-1'), paragraph('p-1', 'a'), figure('f-2')], {
      assetUrls: images.source,
      figureLabels: { missing: '画像が無い' },
    })
    const [first, second] = images.active()
    first?.resolve(null)
    second?.reject({ code: 'IO', message: 'x' })
    await vi.waitFor(() => {
      expect([...element.querySelectorAll<HTMLElement>('.tepst-figure')].map((dom) => dom.dataset.state)).toEqual([
        'missing',
        'missing',
      ])
    })
    expect(element.querySelector('.tepst-figure__placeholder')?.textContent).toBe('画像が無い')

    const { element: other } = mount([figure('f-3')])
    expect(other.querySelector<HTMLElement>('.tepst-figure')?.dataset.state).toBe('missing')
  })

  it('URL は得られても画像として読めなければ「画像が無い」を出す。差し替えた後の古い画像の失敗は無視する', async () => {
    const images = createImages()
    const { editor, element } = mount([figure('f-1')], {
      assetUrls: images.source,
      figureLabels: { missing: '画像が無い' },
    })
    const dom = element.querySelector<HTMLElement>('.tepst-figure')
    const image = element.querySelector<HTMLImageElement>('.tepst-figure__image')
    images.active()[0]?.resolve('blob:broken')
    await vi.waitFor(() => {
      expect(dom?.dataset.state).toBe('loaded')
    })
    image?.dispatchEvent(new Event('error'))
    expect(dom?.dataset.state).toBe('missing')
    expect(element.querySelector('.tepst-figure__placeholder')?.textContent).toBe('画像が無い')

    // asset を替えると借り直し、新しい URL が届くまでの古い画像の失敗は無視する
    editor.view.dispatch(editor.state.tr.setNodeAttribute(figurePosition(editor), 'asset', 'assets/b.png'))
    expect(images.active().map((lease) => lease.asset)).toEqual(['assets/b.png'])
    expect(dom?.dataset.state).toBe('loading')
    image?.dispatchEvent(new Event('error'))
    expect(dom?.dataset.state).toBe('loading')
    images.active()[0]?.resolve('blob:good')
    await vi.waitFor(() => {
      expect(dom?.dataset.state).toBe('loaded')
    })
  })

  it('見えるまで URL を要求しない。破棄の後に届いた URL は捨て、借りた URL を返す', async () => {
    const observers: { callback: IntersectionObserverCallback; disconnect: ReturnType<typeof vi.fn> }[] = []
    vi.stubGlobal(
      'IntersectionObserver',
      class {
        readonly disconnect = vi.fn()
        constructor(callback: IntersectionObserverCallback) {
          observers.push({ callback, disconnect: this.disconnect })
        }
        observe(): void {
          // 画面に入ったかは、テストが `callback` を呼んで知らせる
        }
        unobserve(): void {
          // 何もしない
        }
      },
    )
    const images = createImages()
    const { handle, element } = mount([figure('f-1')], { assetUrls: images.source })
    expect(images.leases).toHaveLength(0)

    const observer = observers.at(-1)
    observer?.callback([{ isIntersecting: true } as IntersectionObserverEntry], {} as IntersectionObserver)
    expect(images.leases).toHaveLength(1)
    expect(observer?.disconnect).toHaveBeenCalled()

    const image = element.querySelector<HTMLImageElement>('.tepst-figure__image')
    handle.destroy()
    editors.splice(editors.indexOf(handle), 1)
    expect(images.leases[0]?.release).toHaveBeenCalledTimes(1)
    images.leases[0]?.resolve('blob:late')
    await Promise.resolve()
    expect(image?.getAttribute('src')).toBeNull()
  })

  it('Undo で図が作り直されたら URL を借り直し、消えた図の URL を返す', () => {
    const images = createImages()
    const { store, editor, handle } = mount([paragraph('p-1', 'a'), figure('f-1')], {
      assetUrls: images.source,
    })
    expect(images.active()).toHaveLength(1)
    selectFigure(editor)
    press(editor, 'Backspace')
    expect(bodyOf(store)).toEqual([paragraph('p-1', 'a')])
    expect(images.active()).toHaveLength(0)

    handle.runCommand('undo')
    expect(store.getSnapshot().document.body).toEqual([paragraph('p-1', 'a'), figure('f-1')])
    expect(images.active().map((lease) => lease.asset)).toEqual(['assets/a.png'])
  })
})

describe('図の往復と、周りの編集', () => {
  it('キャプションを書式・インライン数式も含めて編集でき、AST の caption になる', () => {
    const { store, editor, handle } = mount([figure('f-1', [text('図')])])
    placeCursor(editor, '図', 1)
    typeText(editor, 'の')
    editor.view.dispatch(
      editor.state.tr.setSelection(
        TextSelection.create(editor.state.doc, editor.state.selection.from - 1, editor.state.selection.from),
      ),
    )
    expect(handle.runCommand('toggleBold')).toBe(true)
    editor.view.dispatch(
      editor.state.tr.setSelection(TextSelection.create(editor.state.doc, editor.state.selection.to)),
    )
    expect(handle.canRunCommand('insertMathInline')).toBe(true)
    // 別行数式はキャプションに置けない
    expect(handle.canRunCommand('insertMathDisplay')).toBe(false)
    handle.runCommand({ type: 'insertMathInline', syntax: 'typst' })
    const [result] = bodyOf(store)
    expect(result).toMatchObject({
      type: 'figure',
      id: 'f-1',
      asset: 'assets/a.png',
      caption: [text('図'), { type: 'text', text: 'の', marks: ['bold'] }, { type: 'math', src: '', syntax: 'typst' }],
    })
  })

  it('引用・リスト・表のセルの中の図と、文書の先頭・末尾の図を往復で保ち、周りの編集でも失わない', () => {
    const body: BlockNode[] = [
      figure('f-0', [], { width: '30mm', align: 'right' }),
      { type: 'blockquote', id: 'q-1', children: [paragraph('p-1', 'q'), figure('f-1', [text('引用')])] },
      {
        type: 'bulletList',
        id: 'l-1',
        items: [{ id: 'i-1', children: [paragraph('p-2', 'item'), figure('f-2')] }],
      },
      {
        type: 'table',
        id: 't-1',
        rows: [
          {
            id: 'r-1',
            cells: [
              { id: 'c-1', children: [figure('f-3')] },
              { id: 'c-2', children: [paragraph('p-3', 'セル')] },
            ],
          },
        ],
      },
      paragraph('p-4', 'end'),
      figure('f-4', [text('末尾')], { asset: 'images/x.png', width: 'abc' }),
    ]
    const { store, editor } = mount(body)
    placeCursor(editor, 'q', 1)
    typeText(editor, '!')
    placeCursor(editor, 'セル', 2)
    typeText(editor, '!')
    const after = bodyOf(store)
    expect(after[3]).toEqual({
      type: 'table',
      id: 't-1',
      rows: [
        {
          id: 'r-1',
          cells: [
            { id: 'c-1', children: [figure('f-3')] },
            { id: 'c-2', children: [paragraph('p-3', 'セル!')] },
          ],
        },
      ],
    })
    expect(after[0]).toEqual(body[0])
    expect(after[1]).toEqual({
      type: 'blockquote',
      id: 'q-1',
      children: [paragraph('p-1', 'q!'), figure('f-1', [text('引用')])],
    })
    expect(after[2]).toEqual(body[2])
    expect(after[5]).toEqual(body[5])
  })

  it('既定値の align（center）は書かず、ほかの値は変えずに往復する', () => {
    const { store, editor } = mount([figure('f-1', [], { align: 'center' }), paragraph('p-1', 'a')])
    placeCursor(editor, 'a', 1)
    typeText(editor, 'b')
    expect(bodyOf(store)).toEqual([figure('f-1'), paragraph('p-1', 'ab')])
  })

  it('キャプションの無い図が、選択の出入り・別の場所の編集・Undo/Redo・開き直しの後も画像ごと残る（文書のただ 1 つのブロックも）', () => {
    const { store, editor, handle } = mount([figure('f-1')])
    // 選べる位置は図だけなので、文書全体ではなく図を選ぶ
    expect(isFigureSelected(editor)).toBe(true)
    typeText(editor, 'x')
    expect(editor.state.doc.childCount).toBe(1)
    press(editor, 'Enter')
    typeText(editor, 'a')
    const typed = bodyOf(store)
    expect(typed).toEqual([figure('f-1'), { ...paragraph('', 'a'), id: expect.any(String) }])
    handle.runCommand('undo')
    expect(store.getSnapshot().document.body).toEqual([figure('f-1')])
    handle.runCommand('redo')
    expect(store.getSnapshot().document.body).toEqual(typed)

    store.load(documentOf([figure('f-1')]), { id: 'file', name: 'a.tepst' }, { id: 'assets' })
    expect(editor.state.doc.childCount).toBe(1)
    expect(isFigureSelected(editor)).toBe(true)
  })

  it('引用・リスト・セルの中のキャプションの無い図が、選択の出入り・別の場所の編集・Undo/Redo・開き直しの後も残る', () => {
    const body: BlockNode[] = [
      { type: 'blockquote', id: 'q-1', children: [paragraph('p-1', 'q'), figure('f-1')] },
      { type: 'bulletList', id: 'l-1', items: [{ id: 'i-1', children: [paragraph('p-2', 'item'), figure('f-2')] }] },
      {
        type: 'table',
        id: 't-1',
        rows: [{ id: 'r-1', cells: [{ id: 'c-1', children: [figure('f-3')] }] }],
      },
      paragraph('p-3', 'end'),
    ]
    const { store, editor, handle } = mount(body)
    for (const n of [0, 1, 2]) {
      selectFigure(editor, n)
      placeCursor(editor, 'end', 3)
    }
    typeText(editor, '!')
    const edited = [...body.slice(0, 3), paragraph('p-3', 'end!')]
    expect(bodyOf(store)).toEqual(edited)
    handle.runCommand('undo')
    expect(store.getSnapshot().document.body).toEqual(body)
    handle.runCommand('redo')
    expect(store.getSnapshot().document.body).toEqual(edited)
    store.load(documentOf(body), { id: 'file', name: 'a.tepst' }, { id: 'assets' })
    placeCursor(editor, 'q', 1)
    typeText(editor, '?')
    expect(bodyOf(store)).toEqual([
      { type: 'blockquote', id: 'q-1', children: [paragraph('p-1', 'q?'), figure('f-1')] },
      ...body.slice(1),
    ])
  })

  it('貼り付けた HTML の img・figure からは図を作らない', () => {
    const { store, editor } = mount([paragraph('p-1', 'a')])
    placeCursor(editor, 'a', 1)
    editor.view.pasteHTML(
      '<figure><img src="https://example.com/x.png"><figcaption>cap</figcaption></figure><img src="y.png">',
    )
    const body = bodyOf(store)
    expect(JSON.stringify(body)).not.toContain('figure')
    expect(JSON.stringify(body)).toContain('cap')
  })

  it('表のセルの結合で、キャプションの無い図を落とさない', () => {
    const { store, editor, handle } = mount([
      {
        type: 'table',
        id: 't-1',
        rows: [
          {
            id: 'r-1',
            cells: [
              { id: 'c-1', children: [paragraph('p-1', 'a')] },
              { id: 'c-2', children: [figure('f-1')] },
            ],
          },
        ],
      },
    ])
    const cellPositions: number[] = []
    editor.state.doc.descendants((node, position) => {
      if (node.type.name === 'tableCell') cellPositions.push(position)
      return true
    })
    const [first, second] = cellPositions
    if (first === undefined || second === undefined) throw new Error('セルが無い')
    editor.view.dispatch(editor.state.tr.setSelection(CellSelection.create(editor.state.doc, first, second)))
    expect(handle.runCommand('mergeCells')).toBe(true)
    expect(bodyOf(store)).toEqual([
      {
        type: 'table',
        id: 't-1',
        rows: [{ id: 'r-1', cells: [{ id: 'c-1', colSpan: 2, children: [paragraph('p-1', 'a'), figure('f-1')] }] }],
      },
    ])
  })
})

describe('キャプションの追加と、空になったときの扱い（#487 の 5）', () => {
  it('足したキャプションに入力できる。足しただけで外へ出ると跡が残らず、履歴も増えない', () => {
    const { store, editor, handle } = mount([figure('f-1'), paragraph('p-1', 'a')])
    const target = targetOf(handle, editor)
    expect(handle.addFigureCaption(target)).toBe(true)
    expect(editor.state.selection.$from.parent.type.name).toBe(FIGURE_CAPTION)
    expect(handle.readFigure(target)).toMatchObject({ hasCaption: true })

    placeCursor(editor, 'a', 1)
    expect(captionCount(editor)).toBe(0)
    expect(bodyOf(store)).toEqual([figure('f-1'), paragraph('p-1', 'a')])
    expect(store.getSnapshot().canUndo).toBe(false)

    expect(handle.addFigureCaption(target)).toBe(true)
    typeText(editor, '猫')
    expect(bodyOf(store)).toEqual([figure('f-1', [text('猫')]), paragraph('p-1', 'a')])
    // あれば中へ移るだけ
    placeCursor(editor, 'a', 0)
    expect(handle.addFigureCaption(target)).toBe(true)
    expect(captionCount(editor)).toBe(1)
    expect(editor.state.selection.$from.parentOffset).toBe(1)
  })

  it('中身を全部消すと、すぐにキャプションだけが消えて図を選ぶ。Undo で戻る', () => {
    const { store, editor, handle } = mount([figure('f-1', [text('ab')]), paragraph('p-1', 'z')])
    placeCursor(editor, 'ab', 2)
    deleteBackward(editor)
    expect(captionCount(editor)).toBe(1)
    deleteBackward(editor)
    expect(captionCount(editor)).toBe(0)
    expect(isFigureSelected(editor)).toBe(true)
    expect(bodyOf(store)).toEqual([figure('f-1'), paragraph('p-1', 'z')])

    handle.runCommand('undo')
    expect(store.getSnapshot().document.body).toEqual([figure('f-1', [text('ab')]), paragraph('p-1', 'z')])
  })

  it('消した後の押し続けた Backspace・Delete と、続けて打った文字で図を消さない。押し直した Backspace では消す', () => {
    const { store, editor } = mount([paragraph('p-0', 'y'), figure('f-1', [text('a')]), paragraph('p-1', 'z')])
    placeCursor(editor, 'a', 1)
    deleteBackward(editor)
    expect(isFigureSelected(editor)).toBe(true)
    expect(press(editor, 'Backspace', { repeat: true })).toBe(true)
    expect(press(editor, 'Delete', { repeat: true })).toBe(true)
    typeText(editor, 'q')
    expect(bodyOf(store)).toEqual([paragraph('p-0', 'y'), figure('f-1'), paragraph('p-1', 'z')])

    press(editor, 'Backspace')
    expect(bodyOf(store)).toEqual([paragraph('p-0', 'y'), paragraph('p-1', 'z')])
  })

  it('IME の変換中は空のキャプションを消さず、変換を取り消して空になったら、変換の後に消す', async () => {
    const { store, editor } = mount([figure('f-1', [text('a')]), paragraph('p-1', 'z')])
    const dom = editor.view.dom
    placeCursor(editor, 'a', 0)
    editor.view.dispatch(editor.state.tr.setSelection(TextSelection.create(editor.state.doc, 2, 3)))
    // 範囲を選んで変換を始めると、選んだ文字が消える
    dom.dispatchEvent(new CompositionEvent('compositionstart', { data: '' }))
    editor.view.dispatch(editor.state.tr.deleteSelection().setMeta('composition', 1))
    expect(captionCount(editor)).toBe(1)
    editor.view.dispatch(editor.state.tr.insertText('に').setMeta('composition', 1))
    editor.view.dispatch(editor.state.tr.delete(2, 3).setMeta('composition', 1))
    expect(captionCount(editor)).toBe(1)

    dom.dispatchEvent(new CompositionEvent('compositionend', { data: '' }))
    await Promise.resolve()
    expect(captionCount(editor)).toBe(0)
    expect(isFigureSelected(editor)).toBe(true)
    expect(bodyOf(store)).toEqual([figure('f-1'), paragraph('p-1', 'z')])
  })

  it('足したばかりのキャプションで変換を取り消しても、キャプションは残る', async () => {
    const { editor, handle } = mount([figure('f-1'), paragraph('p-1', 'z')])
    handle.addFigureCaption(targetOf(handle, editor))
    const dom = editor.view.dom
    dom.dispatchEvent(new CompositionEvent('compositionstart', { data: '' }))
    editor.view.dispatch(editor.state.tr.insertText('ね').setMeta('composition', 1))
    editor.view.dispatch(editor.state.tr.delete(2, 3).setMeta('composition', 1))
    dom.dispatchEvent(new CompositionEvent('compositionend', { data: '' }))
    await Promise.resolve()
    expect(captionCount(editor)).toBe(1)
    expect(editor.state.selection.$from.parent.type.name).toBe(FIGURE_CAPTION)
  })

  it('選んだ図は、IME の変換で置き換わらない', () => {
    const { store, editor } = mount([figure('f-1'), paragraph('p-1', 'z')])
    selectFigure(editor)
    const { from, to } = editor.state.selection
    editor.view.dispatch(editor.state.tr.insertText('に', from, to).setMeta('composition', 1))
    expect(bodyOf(store)).toEqual([figure('f-1'), paragraph('p-1', 'z')])
  })
})

describe('図の境界のキー', () => {
  it('キャプションの Enter は、図の後ろに段落を作って移る（セルの中でも）', () => {
    const { store, editor } = mount([
      figure('f-1', [text('cap')]),
      {
        type: 'table',
        id: 't-1',
        rows: [{ id: 'r-1', cells: [{ id: 'c-1', children: [figure('f-2', [text('cell')])] }] }],
      },
    ])
    placeCursor(editor, 'cap', 1)
    expect(press(editor, 'Enter')).toBe(true)
    typeText(editor, 'x')
    placeCursor(editor, 'cell', 4)
    press(editor, 'Enter')
    typeText(editor, 'y')
    const body = bodyOf(store)
    expect(body[0]).toEqual(figure('f-1', [text('cap')]))
    expect(body[1]).toEqual(paragraph('new-1', 'x'))
    expect(JSON.stringify(body[2])).toContain('"text":"y"')
    expect(JSON.stringify(body[2])).toContain('"text":"cell"')
  })

  it('キャプションの先頭の Backspace・末尾の Delete・隣のブロックからの結合で、図もキャプションも失わない', () => {
    const { store, editor } = mount([paragraph('p-0', 'a'), figure('f-1', [text('cap')]), paragraph('p-1', 'b')])
    placeCursor(editor, 'cap', 0)
    expect(press(editor, 'Backspace')).toBe(true)
    placeCursor(editor, 'cap', 3)
    expect(press(editor, 'Delete')).toBe(true)
    // 図の直後の段落の先頭の Backspace・直前の段落の末尾の Delete は、図を選ぶ
    placeCursor(editor, 'b', 0)
    expect(press(editor, 'Backspace')).toBe(true)
    expect(isFigureSelected(editor)).toBe(true)
    placeCursor(editor, 'a', 1)
    expect(press(editor, 'Delete')).toBe(true)
    expect(isFigureSelected(editor)).toBe(true)
    expect(bodyOf(store)).toEqual([paragraph('p-0', 'a'), figure('f-1', [text('cap')]), paragraph('p-1', 'b')])
  })

  it('引用・リストの端にある図へ、隣の段落の Delete・Backspace で中身を結合しない（図を選ぶ）', () => {
    const quote: BlockNode = { type: 'blockquote', id: 'q-1', children: [figure('f-1', [text('cap')])] }
    const list: BlockNode = {
      type: 'bulletList',
      id: 'l-1',
      items: [{ id: 'i-1', children: [paragraph('p-1', 'item'), figure('f-2', [text('cap2')])] }],
    }
    const body = [paragraph('p-0', 'a'), quote, list, paragraph('p-2', 'b')]
    const { store, editor } = mount(body)
    placeCursor(editor, 'a', 1)
    expect(press(editor, 'Delete')).toBe(true)
    expect(isFigureSelected(editor, 0)).toBe(true)
    placeCursor(editor, 'b', 0)
    expect(press(editor, 'Backspace')).toBe(true)
    expect(isFigureSelected(editor, 1)).toBe(true)
    expect(bodyOf(store)).toEqual(body)
  })

  it('上下の矢印は、最初・最後の表示の行なら、行の中のどの列からでも隣のキャプションの無い図を選ぶ', () => {
    const { editor } = mount([paragraph('p-0', 'abcd'), figure('f-1'), paragraph('p-1', 'efgh')])
    const endOfTextblock = vi.spyOn(editor.view, 'endOfTextblock').mockReturnValue(true)
    placeCursor(editor, 'abcd', 2)
    expect(press(editor, 'ArrowDown')).toBe(true)
    expect(isFigureSelected(editor)).toBe(true)
    placeCursor(editor, 'efgh', 2)
    expect(press(editor, 'ArrowUp')).toBe(true)
    expect(isFigureSelected(editor)).toBe(true)
    // 最初・最後の行でなければ、ブラウザの既定に任せる
    endOfTextblock.mockReturnValue(false)
    placeCursor(editor, 'abcd', 2)
    press(editor, 'ArrowDown')
    expect(isFigureSelected(editor)).toBe(false)
    // 左右は、文字ブロックの端でなければ図を選ばない
    endOfTextblock.mockRestore()
    placeCursor(editor, 'abcd', 2)
    press(editor, 'ArrowRight')
    expect(isFigureSelected(editor)).toBe(false)
  })

  it('macOS の削除キーの別名（Ctrl-d・Ctrl-h など）でも、引用の端の図に結合せず、押し続けで図を消さない', () => {
    vi.spyOn(window.navigator, 'platform', 'get').mockReturnValue('MacIntel')
    const quote: BlockNode = { type: 'blockquote', id: 'q-1', children: [figure('f-1', [text('cap')])] }
    const body = [paragraph('p-0', 'a'), quote, paragraph('p-1', 'b')]
    const { store, editor } = mount(body)
    for (const init of [
      { key: 'd', ctrlKey: true },
      { key: 'd', altKey: true },
      { key: 'Delete', altKey: true },
    ]) {
      placeCursor(editor, 'a', 1)
      expect(press(editor, init.key, init), JSON.stringify(init)).toBe(true)
      expect(isFigureSelected(editor), JSON.stringify(init)).toBe(true)
    }
    for (const init of [
      { key: 'h', ctrlKey: true },
      { key: 'Backspace', altKey: true },
    ]) {
      placeCursor(editor, 'b', 0)
      expect(press(editor, init.key, init), JSON.stringify(init)).toBe(true)
      expect(isFigureSelected(editor), JSON.stringify(init)).toBe(true)
    }
    expect(press(editor, 'd', { ctrlKey: true, repeat: true })).toBe(true)
    expect(press(editor, 'h', { ctrlKey: true, repeat: true })).toBe(true)
    expect(bodyOf(store)).toEqual(body)
  })

  it('キャプションの端の矢印で、隣のキャプションの無い図を選ぶ', () => {
    const { editor } = mount([figure('f-1', [text('cap')]), figure('f-2'), figure('f-3', [text('cap3')])])
    placeCursor(editor, 'cap', 3)
    expect(press(editor, 'ArrowRight')).toBe(true)
    expect(isFigureSelected(editor, 1)).toBe(true)
    placeCursor(editor, 'cap3', 0)
    expect(press(editor, 'ArrowLeft')).toBe(true)
    expect(isFigureSelected(editor, 1)).toBe(true)
  })

  it('書式の command（見出し・リスト・引用・コードブロック・表題）で、キャプションと図を失わない', () => {
    const { store, editor, handle } = mount([figure('f-1', [text('cap')])])
    for (const command of [
      'toggleHeading1',
      'toggleBulletList',
      'toggleOrderedList',
      'toggleBlockquote',
      'toggleCodeBlock',
      'toggleTitle',
      'setParagraph',
      'alignRight',
    ] as const) {
      placeCursor(editor, 'cap', 1)
      handle.runCommand(command)
      expect(editor.state.doc.firstChild?.type.name, command).toBe(FIGURE)
    }
    expect(bodyOf(store)).toEqual([figure('f-1', [text('cap')])])
  })

  it('図の選択中の Backspace・Delete は図を消す。Enter は後ろに段落を作る', () => {
    const { store, editor } = mount([paragraph('p-0', 'a'), figure('f-1'), figure('f-2'), paragraph('p-1', 'b')])
    selectFigure(editor, 0)
    press(editor, 'Enter')
    typeText(editor, 'c')
    selectFigure(editor, 0)
    press(editor, 'Delete')
    selectFigure(editor, 0)
    press(editor, 'Backspace')
    expect(bodyOf(store)).toEqual([paragraph('p-0', 'a'), paragraph('new-1', 'c'), paragraph('p-1', 'b')])
  })

  it('矢印で、キャプションの無い図を選んで前後へ出られる', () => {
    const { editor } = mount([paragraph('p-0', 'a'), figure('f-1'), paragraph('p-1', 'b')])
    placeCursor(editor, 'a', 1)
    expect(press(editor, 'ArrowRight')).toBe(true)
    expect(isFigureSelected(editor)).toBe(true)
    placeCursor(editor, 'b', 0)
    expect(press(editor, 'ArrowLeft')).toBe(true)
    expect(isFigureSelected(editor)).toBe(true)
  })

  it('文書の末尾の図を選んだ状態で右・下矢印を押すと、後ろに空の段落ができてカーソルが移り、Undo の 1 段で戻る（#540）', () => {
    for (const key of ['ArrowRight', 'ArrowDown']) {
      for (const initial of [
        [figure('f-1')],
        [paragraph('p-0', 'a'), figure('f-1')],
        [paragraph('p-0', 'a'), figure('f-1', [text('cap')])],
      ]) {
        const { store, editor, handle } = mount(initial)
        selectFigure(editor)
        expect(press(editor, key), key).toBe(true)
        expect(editor.state.doc.childCount).toBe(initial.length + 1)
        const { selection } = editor.state
        expect(selection).toBeInstanceOf(TextSelection)
        expect(selection.empty).toBe(true)
        expect(selection.$from.parent.type.name).toBe('paragraph')
        expect(selection.$from.parent.content.size).toBe(0)

        typeText(editor, '追記')
        const expected = [...initial, paragraph('new-1', '追記')]
        expect(bodyOf(store)).toEqual(expected)

        expect(handle.runCommand('undo')).toBe(true)
        expect(store.getSnapshot().document.body).toEqual(initial)
        if (initial.length === 1) expect(isFigureSelected(editor)).toBe(true)
        expect(handle.runCommand('redo')).toBe(true)
        expect(store.getSnapshot().document.body).toEqual(expected)
      }
    }
  })

  it('末尾の図から作った空の段落で文字を打たずに図へ戻ると、空の段落が消えて履歴も残らない（#540）', () => {
    for (const initial of [[figure('f-1')], [paragraph('p-0', 'a'), figure('f-1')]]) {
      const { store, editor } = mount(initial)
      selectFigure(editor)
      expect(press(editor, 'ArrowRight')).toBe(true)
      expect(editor.state.doc.childCount).toBe(initial.length + 1)

      // 空の段落を作っただけでは AST に入らず、Undo の履歴も増えない
      store.flush()
      expect(store.getSnapshot().document.body).toEqual(initial)
      expect(store.getSnapshot().canUndo).toBe(false)

      expect(press(editor, 'ArrowLeft')).toBe(true)
      expect(isFigureSelected(editor)).toBe(true)
      expect(editor.state.doc.childCount).toBe(initial.length)
      expect(bodyOf(store)).toEqual(initial)
      expect(store.getSnapshot().canUndo).toBe(false)
    }

    // キャプションのある図でも、文字を打たずにキャプションへ戻ると空の段落が消える
    const withCaption = [figure('f-1', [text('cap')])]
    const { store, editor } = mount(withCaption)
    selectFigure(editor)
    expect(press(editor, 'ArrowRight')).toBe(true)
    expect(editor.state.doc.childCount).toBe(2)
    placeCursor(editor, 'cap', 3)
    expect(editor.state.doc.childCount).toBe(1)
    expect(bodyOf(store)).toEqual(withCaption)
    expect(store.getSnapshot().canUndo).toBe(false)
  })

  it('文書の先頭の図を選んだ状態で左・上矢印を押すと、前に空の段落ができ、未入力で戻ると消える（#540）', () => {
    for (const key of ['ArrowLeft', 'ArrowUp']) {
      for (const initial of [
        [figure('f-1')],
        [figure('f-1'), paragraph('p-1', 'b')],
        [figure('f-1', [text('cap')]), paragraph('p-1', 'b')],
      ]) {
        const { store, editor, handle } = mount(initial)
        selectFigure(editor)
        expect(press(editor, key), key).toBe(true)
        expect(editor.state.doc.childCount).toBe(initial.length + 1)
        const { selection } = editor.state
        expect(selection).toBeInstanceOf(TextSelection)
        expect(selection.empty).toBe(true)
        expect(selection.$from.index(0)).toBe(0)
        expect(selection.$from.parent.type.name).toBe('paragraph')
        expect(selection.$from.parent.content.size).toBe(0)

        typeText(editor, '先頭')
        const expected = [paragraph('new-1', '先頭'), ...initial]
        expect(bodyOf(store)).toEqual(expected)
        expect(handle.runCommand('undo')).toBe(true)
        expect(store.getSnapshot().document.body).toEqual(initial)
        if (initial.length === 1) expect(isFigureSelected(editor)).toBe(true)
      }
    }

    // キャプションの無い先頭の図へ → で戻ると空の段落が消える
    const { store, editor } = mount([figure('f-1')])
    selectFigure(editor)
    expect(press(editor, 'ArrowLeft')).toBe(true)
    expect(editor.state.doc.childCount).toBe(2)
    expect(press(editor, 'ArrowRight')).toBe(true)
    expect(isFigureSelected(editor)).toBe(true)
    expect(editor.state.doc.childCount).toBe(1)
    expect(bodyOf(store)).toEqual([figure('f-1')])
    expect(store.getSnapshot().canUndo).toBe(false)
  })

  it('前後にブロックや別の図があるときは、矢印で新しい段落を作らない（#540）', () => {
    const surrounded = mount([paragraph('p-0', 'a'), figure('f-1'), paragraph('p-1', 'b')])
    for (const [key, keyCode] of [
      ['ArrowRight', 39],
      ['ArrowDown', 40],
    ] as const) {
      selectFigure(surrounded.editor)
      expect(press(surrounded.editor, key, { keyCode }), key).toBe(true)
      expect(surrounded.editor.state.doc.childCount, key).toBe(3)
      const { selection } = surrounded.editor.state
      expect(selection).toBeInstanceOf(TextSelection)
      expect(selection.$from.parent.attrs.id).toBe('p-1')
      expect(selection.$from.parentOffset).toBe(0)
    }
    for (const [key, keyCode] of [
      ['ArrowLeft', 37],
      ['ArrowUp', 38],
    ] as const) {
      selectFigure(surrounded.editor)
      expect(press(surrounded.editor, key, { keyCode }), key).toBe(true)
      expect(surrounded.editor.state.doc.childCount, key).toBe(3)
      const { selection } = surrounded.editor.state
      expect(selection).toBeInstanceOf(TextSelection)
      expect(selection.$from.parent.attrs.id).toBe('p-0')
      expect(selection.$from.parentOffset).toBe(1)
    }

    const consecutive = mount([figure('f-1'), figure('f-2')])
    selectFigure(consecutive.editor, 0)
    expect(press(consecutive.editor, 'ArrowRight')).toBe(true)
    expect(isFigureSelected(consecutive.editor, 1)).toBe(true)
    expect(consecutive.editor.state.doc.childCount).toBe(2)
    expect(press(consecutive.editor, 'ArrowRight')).toBe(true)
    expect(consecutive.editor.state.doc.childCount).toBe(3)

    expect(press(consecutive.editor, 'ArrowLeft')).toBe(true)
    expect(isFigureSelected(consecutive.editor, 1)).toBe(true)
    expect(consecutive.editor.state.doc.childCount).toBe(2)
    expect(press(consecutive.editor, 'ArrowLeft')).toBe(true)
    expect(isFigureSelected(consecutive.editor, 0)).toBe(true)
    expect(consecutive.editor.state.doc.childCount).toBe(2)
    expect(press(consecutive.editor, 'ArrowLeft')).toBe(true)
    expect(consecutive.editor.state.doc.childCount).toBe(3)
  })

  it('IME の変換中と修飾キー付きの矢印では空の段落を作らない（#540）', async () => {
    const { editor } = mount([paragraph('p-0', 'a'), figure('f-1')])
    const dom = editor.view.dom
    selectFigure(editor)
    for (const init of [{ shiftKey: true }, { ctrlKey: true }, { altKey: true }, { metaKey: true }]) {
      expect(press(editor, 'ArrowRight', init)).toBe(false)
      expect(press(editor, 'ArrowLeft', init)).toBe(false)
      expect(editor.state.doc.childCount).toBe(2)
    }

    placeCursor(editor, 'a', 1)
    dom.dispatchEvent(new CompositionEvent('compositionstart', { data: '' }))
    selectFigure(editor)
    expect(press(editor, 'ArrowRight')).toBe(false)
    expect(press(editor, 'ArrowLeft')).toBe(false)
    expect(editor.state.doc.childCount).toBe(2)
    dom.dispatchEvent(new CompositionEvent('compositionend', { data: '' }))
    await Promise.resolve()
    vi.runAllTimers()

    expect(press(editor, 'ArrowRight', { isComposing: true })).toBe(false)
    expect(editor.state.doc.childCount).toBe(2)

    expect(press(editor, 'ArrowRight')).toBe(true)
    expect(editor.state.doc.childCount).toBe(3)
  })

  it('引用・リスト項目の端の図では同じ親の中に空の段落を作り、表のセルの中ではセルの外に出る（#540）', () => {
    const quoteTail = mount([{ type: 'blockquote', id: 'q-1', children: [paragraph('p-1', 'q'), figure('f-1')] }])
    selectFigure(quoteTail.editor)
    expect(press(quoteTail.editor, 'ArrowRight')).toBe(true)
    expect(quoteTail.editor.state.selection.$from.node(1).type.name).toBe('blockquote')
    expect(quoteTail.editor.state.selection.$from.parent.type.name).toBe('paragraph')
    expect(quoteTail.editor.state.selection.$from.index(1)).toBe(2)
    expect(press(quoteTail.editor, 'ArrowLeft')).toBe(true)
    expect(isFigureSelected(quoteTail.editor)).toBe(true)
    expect(quoteTail.editor.state.doc.firstChild?.childCount).toBe(2)

    const quoteHead = mount([{ type: 'blockquote', id: 'q-1', children: [figure('f-1')] }])
    selectFigure(quoteHead.editor)
    expect(press(quoteHead.editor, 'ArrowLeft')).toBe(true)
    expect(quoteHead.editor.state.selection.$from.node(1).type.name).toBe('blockquote')
    expect(quoteHead.editor.state.selection.$from.index(1)).toBe(0)

    const quoteNotEnd = mount([
      { type: 'blockquote', id: 'q-1', children: [paragraph('p-1', 'q'), figure('f-1')] },
      paragraph('p-2', 'after'),
    ])
    selectFigure(quoteNotEnd.editor)
    expect(press(quoteNotEnd.editor, 'ArrowRight')).toBe(true)
    expect(quoteNotEnd.editor.state.selection.$from.node(1).type.name).toBe('blockquote')
    expect(quoteNotEnd.editor.state.selection.$from.parent.type.name).toBe('paragraph')
    expect(quoteNotEnd.editor.state.selection.$from.index(1)).toBe(2)
    expect(press(quoteNotEnd.editor, 'ArrowLeft')).toBe(true)
    expect(isFigureSelected(quoteNotEnd.editor)).toBe(true)
    expect(quoteNotEnd.editor.state.doc.firstChild?.childCount).toBe(2)

    const quoteNotStart = mount([
      paragraph('p-0', 'before'),
      { type: 'blockquote', id: 'q-1', children: [figure('f-1')] },
    ])
    selectFigure(quoteNotStart.editor)
    expect(press(quoteNotStart.editor, 'ArrowLeft')).toBe(true)
    expect(quoteNotStart.editor.state.selection.$from.node(1).type.name).toBe('blockquote')
    expect(quoteNotStart.editor.state.selection.$from.index(1)).toBe(0)

    const listTail = mount([
      {
        type: 'bulletList',
        id: 'l-1',
        items: [
          { id: 'i-1', children: [paragraph('p-1', 'item'), figure('f-1')] },
          { id: 'i-2', children: [paragraph('p-2', 'next')] },
        ],
      },
    ])
    selectFigure(listTail.editor)
    expect(press(listTail.editor, 'ArrowRight')).toBe(true)
    expect(listTail.editor.state.selection.$from.node(2).type.name).toBe('listItem')
    expect(listTail.editor.state.selection.$from.parent.type.name).toBe('paragraph')
    expect(listTail.editor.state.selection.$from.index(2)).toBe(2)

    const tableCell = mount([
      { type: 'table', id: 't-1', rows: [{ id: 'r-1', cells: [{ id: 'c-1', children: [figure('f-1')] }] }] },
    ])
    selectFigure(tableCell.editor)
    expect(press(tableCell.editor, 'ArrowRight')).toBe(true)
    expect(tableCell.editor.state.doc.childCount).toBe(2)
    expect(tableCell.editor.state.selection.$from.depth).toBe(1)
    expect(tableCell.editor.state.selection.$from.index(0)).toBe(1)
    // 文字を打たずにセルの図へ戻ると、表の後ろの空の段落は消える
    selectFigure(tableCell.editor)
    expect(tableCell.editor.state.doc.childCount).toBe(1)
    expect(press(tableCell.editor, 'ArrowLeft')).toBe(true)
    expect(tableCell.editor.state.doc.childCount).toBe(2)
    expect(tableCell.editor.state.selection.$from.depth).toBe(1)
    expect(tableCell.editor.state.selection.$from.index(0)).toBe(0)
  })
})

describe('図の command', () => {
  it('挿入・更新が Undo・Redo の独立した 1 段になり、無変更の更新は履歴を増やさない', () => {
    const { store, editor, handle } = mount([paragraph('p-1', 'ab')])
    placeCursor(editor, 'ab', 2)
    typeText(editor, 'c')
    expect(handle.canInsertFigure()).toBe(true)
    const target = handle.insertFigure({ asset: 'assets/b.png' })
    if (target === false) throw new Error('図を挿入できない')
    expect(isFigureSelected(editor)).toBe(true)
    expect(store.getSnapshot().document.body).toEqual([
      paragraph('p-1', 'abc'),
      { type: 'figure', id: 'new-1', asset: 'assets/b.png', width: '50%', caption: [] },
    ])
    expect(handle.readFigure(target)).toEqual({
      asset: 'assets/b.png',
      width: '50%',
      align: null,
      hasCaption: false,
    })

    expect(handle.updateFigure(target, { width: '80%', align: 'right' })).toBe(true)
    expect(store.getSnapshot().document.body[1]).toEqual({
      type: 'figure',
      id: 'new-1',
      asset: 'assets/b.png',
      width: '80%',
      align: 'right',
      caption: [],
    })
    const commit = vi.spyOn(store, 'commit')
    expect(handle.updateFigure(target, { width: '80%', align: 'right' })).toBe(true)
    vi.advanceTimersByTime(DELAY_MS)
    expect(commit).not.toHaveBeenCalled()

    // 幅を消すと元の大きさ、中央は書かない
    expect(handle.updateFigure(target, { width: null, align: 'center' })).toBe(true)
    expect(store.getSnapshot().document.body[1]).toEqual({
      type: 'figure',
      id: 'new-1',
      asset: 'assets/b.png',
      caption: [],
    })

    handle.runCommand('undo')
    expect(store.getSnapshot().document.body[1]).toMatchObject({ width: '80%', align: 'right' })
    handle.runCommand('undo')
    expect(store.getSnapshot().document.body[1]).toMatchObject({ width: '50%' })
    handle.runCommand('undo')
    expect(store.getSnapshot().document.body).toEqual([paragraph('p-1', 'abc')])
    expect(handle.hasFigure(target)).toBe(false)
    expect(handle.updateFigure(target, { width: '10%' })).toBe(false)
    handle.runCommand('redo')
    expect(store.getSnapshot().document.body[1]).toMatchObject({ type: 'figure', width: '50%' })
  })

  it('キャプションの中で挿入すると、キャプションを分けずにその図の後ろに置く', () => {
    const { store, editor, handle } = mount([figure('f-1', [text('abcd')])])
    placeCursor(editor, 'abcd', 2)
    const target = handle.insertFigure({ asset: 'assets/b.png' })
    expect(target).not.toBe(false)
    expect(isFigureSelected(editor, 1)).toBe(true)
    expect(store.getSnapshot().document.body).toEqual([
      figure('f-1', [text('abcd')]),
      { type: 'figure', id: 'new-1', asset: 'assets/b.png', width: '50%', caption: [] },
    ])
  })

  it('IME の変換中は、図の command を実行しない', () => {
    const { editor, handle } = mount([figure('f-1'), paragraph('p-1', 'a')])
    const target = targetOf(handle, editor)
    placeCursor(editor, 'a', 1)
    editor.view.dom.dispatchEvent(new CompositionEvent('compositionstart', { data: '' }))
    expect(handle.canInsertFigure()).toBe(false)
    expect(handle.insertFigure({ asset: 'assets/b.png' })).toBe(false)
    expect(handle.updateFigure(target, { width: '10%' })).toBe(false)
    expect(handle.addFigureCaption(target)).toBe(false)
  })

  it('キャプションの中の選択でも、その図を対象にできる', () => {
    const { editor, handle } = mount([figure('f-1', [text('cap')])])
    placeCursor(editor, 'cap', 1)
    const target = handle.selectedFigure()
    expect(target).toBeDefined()
    if (target === undefined) return
    expect(handle.readFigure(target)).toMatchObject({ asset: 'assets/a.png', hasCaption: true })
  })
})

/** 図の画像をクリックする（ProseMirror の位置の判定は happy-dom で動かないので、図の位置に当たったことにする） */
const clickFigureImage = (editor: Editor, n = 0): void => {
  const position = figurePosition(editor, n)
  const image = (editor.view.nodeDOM(position) as HTMLElement | null)?.querySelector('.tepst-figure__image')
  if (!(image instanceof HTMLElement)) throw new TypeError('図の画像の要素が無い')
  const locate = vi.spyOn(editor.view, 'posAtCoords').mockReturnValue({ pos: position, inside: position })
  image.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, button: 0 }))
  image.dispatchEvent(new MouseEvent('mouseup', { bubbles: true, button: 0 }))
  locate.mockRestore()
}

describe('図の編集パネルを開く合図（#494）', () => {
  it('画像のクリックで図を選び、onFigureOpen に対象を渡す。文書は変えない', () => {
    const onFigureOpen = vi.fn<(target: FigureTarget) => void>()
    const { store, editor, handle } = mount([paragraph('p-0', 'a'), figure('f-1', [text('cap')])], { onFigureOpen })
    clickFigureImage(editor)
    expect(isFigureSelected(editor)).toBe(true)
    expect(onFigureOpen).toHaveBeenCalledTimes(1)
    expect(onFigureOpen.mock.calls[0]?.[0]).toBe(handle.selectedFigure())
    expect(bodyOf(store)).toEqual([paragraph('p-0', 'a'), figure('f-1', [text('cap')])])
  })

  it('図を選んで Enter で onFigureOpen を呼び、段落を作らない。Mod-Enter は後ろに段落を作って移る', () => {
    const onFigureOpen = vi.fn<(target: FigureTarget) => void>()
    const { store, editor } = mount([figure('f-1')], { onFigureOpen })
    selectFigure(editor)
    expect(press(editor, 'Enter')).toBe(true)
    expect(onFigureOpen).toHaveBeenCalledTimes(1)
    expect(editor.state.doc.childCount).toBe(1)

    press(editor, 'Enter', { ctrlKey: true, keyCode: 13 })
    expect(onFigureOpen).toHaveBeenCalledTimes(1)
    typeText(editor, 'b')
    expect(bodyOf(store)).toEqual([figure('f-1'), { ...paragraph('', 'b'), id: expect.any(String) }])
  })

  it('キャプションの中のクリック・Enter では開かない', () => {
    const onFigureOpen = vi.fn<(target: FigureTarget) => void>()
    const { editor } = mount([figure('f-1', [text('cap')]), paragraph('p-1', 'b')], { onFigureOpen })
    placeCursor(editor, 'cap', 1)
    press(editor, 'Enter')
    expect(onFigureOpen).not.toHaveBeenCalled()
  })

  it('IME の変換中は、画像のクリック・Enter で開かない', async () => {
    const onFigureOpen = vi.fn<(target: FigureTarget) => void>()
    const { editor, handle } = mount([paragraph('p-0', 'a'), figure('f-1')], { onFigureOpen })
    const dom = editor.view.dom
    placeCursor(editor, 'a', 1)
    dom.dispatchEvent(new CompositionEvent('compositionstart', { data: '' }))
    expect(handle.isComposing()).toBe(true)
    clickFigureImage(editor)
    expect(isFigureSelected(editor)).toBe(false)
    selectFigure(editor)
    expect(press(editor, 'Enter', { isComposing: true })).toBe(false)
    expect(onFigureOpen).not.toHaveBeenCalled()
    expect(editor.state.doc.childCount).toBe(2)

    placeCursor(editor, 'a', 1)
    dom.dispatchEvent(new CompositionEvent('compositionend', { data: '' }))
    await Promise.resolve()
    clickFigureImage(editor)
    expect(onFigureOpen).toHaveBeenCalledTimes(1)
  })

  it('本文のコンテキストに、図そのものかキャプションの中の選択を isFigureSelected として出す', () => {
    const { editor, handle } = mount([figure('f-1', [text('cap')]), paragraph('p-1', 'b')])
    selectFigure(editor)
    expect(handle.getContext()).toMatchObject({ isFigureSelected: true, isRawTypstSelected: false })
    placeCursor(editor, 'cap', 1)
    expect(handle.getContext()).toMatchObject({ isFigureSelected: true })
    placeCursor(editor, 'b', 0)
    expect(handle.getContext()).toMatchObject({ isFigureSelected: false })
  })
})

describe('図だけの文書（#494）', () => {
  it('キャプションの無い図だけの文書でも、キャプションを足して入力でき、幅の更新で図を変えない', () => {
    const { store, editor, handle } = mount([figure('f-1')])
    const target = targetOf(handle, editor)
    expect(handle.updateFigure(target, { width: '60%' })).toBe(true)
    expect(handle.addFigureCaption(target)).toBe(true)
    expect(captionCount(editor)).toBe(1)
    expect(editor.state.selection.$from.parent.type.name).toBe(FIGURE_CAPTION)
    typeText(editor, 'cap')
    expect(bodyOf(store)).toEqual([figure('f-1', [text('cap')], { width: '60%' })])
  })
})

describe('図の編集パネルの入口の細目（#494 のレビュー）', () => {
  it('表のセルの中で図を選んで Mod-Enter を押すと、行を足さずにセルの中の図の後ろに段落を作る', () => {
    const { store, editor } = mount([
      {
        type: 'table',
        id: 't-1',
        rows: [{ id: 'r-1', cells: [{ id: 'c-1', children: [figure('f-1')] }] }],
      },
    ])
    selectFigure(editor)
    press(editor, 'Enter', { ctrlKey: true, keyCode: 13 })
    typeText(editor, 'b')
    expect(bodyOf(store)).toEqual([
      {
        type: 'table',
        id: 't-1',
        rows: [
          {
            id: 'r-1',
            cells: [{ id: 'c-1', children: [figure('f-1'), { ...paragraph('', 'b'), id: expect.any(String) }] }],
          },
        ],
      },
    ])
  })

  it('キャプションのクリックでは開かない（キャプションの中にカーソルを置くだけ）', () => {
    const onFigureOpen = vi.fn<(target: FigureTarget) => void>()
    const { editor } = mount([paragraph('p-0', 'a'), figure('f-1', [text('cap')])], { onFigureOpen })
    const captionPosition = figurePosition(editor) + 1
    const caption = editor.view.dom.querySelector('.tepst-figure__caption')
    if (!(caption instanceof HTMLElement)) throw new TypeError('キャプションの要素が無い')
    const locate = vi
      .spyOn(editor.view, 'posAtCoords')
      .mockReturnValue({ pos: captionPosition + 2, inside: captionPosition })
    caption.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, button: 0 }))
    caption.dispatchEvent(new MouseEvent('mouseup', { bubbles: true, button: 0 }))
    locate.mockRestore()
    expect(onFigureOpen).not.toHaveBeenCalled()
    expect(isFigureSelected(editor)).toBe(false)
  })

  it('右クリックが図の画像に当たると図を選び、isFigureSelected を返す', () => {
    const { editor, handle } = mount([paragraph('p-0', 'a'), figure('f-1')])
    placeCursor(editor, 'a', 1)
    const position = figurePosition(editor)
    const point = { left: 10, top: 20 }
    const locate = vi.spyOn(editor.view, 'posAtCoords').mockReturnValue({ pos: position, inside: position })
    expect(handle.getContext(point)).toMatchObject({ point, isFigureSelected: true, isRawTypstSelected: false })
    locate.mockRestore()
    expect(isFigureSelected(editor)).toBe(true)
  })

  it('selectFigure は、キャプションの中の選択から図そのものを選ぶ。変換中と、消えた対象では選ばない', () => {
    const { editor, handle } = mount([figure('f-1', [text('cap')]), paragraph('p-1', 'b')])
    placeCursor(editor, 'cap', 1)
    const target = handle.selectedFigure()
    if (target === undefined) throw new Error('図の対象が無い')
    expect(handle.selectFigure(target)).toBe(true)
    expect(isFigureSelected(editor)).toBe(true)

    placeCursor(editor, 'b', 0)
    editor.view.dom.dispatchEvent(new CompositionEvent('compositionstart', { data: '' }))
    expect(handle.selectFigure(target)).toBe(false)
    editor.view.dom.dispatchEvent(new CompositionEvent('compositionend', { data: '' }))

    editor.view.dispatch(editor.state.tr.delete(0, editor.state.doc.child(0).nodeSize))
    expect(handle.selectFigure(target)).toBe(false)
  })
})
