// 初版: Claude Code / Opus 5.5 / 2026-12-04 (#493)
// @vitest-environment happy-dom
// 画像のドロップ・貼り付け（#493。04 §4.6）: 通知（`onImageFiles`）と場所の追跡（`FigurePlace`）、場所への挿入、文字・HTML との選び方、
// IME の変換中の扱い。図のコピー・切り取り・貼り付け（同じ文書だけで戻す）
import { Editor } from '@tiptap/core'
import { NodeSelection, TextSelection } from '@tiptap/pm/state'
import { CellSelection } from '@tiptap/pm/tables'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { createDocStore } from './doc-store'
import { mountStructuredEditor } from './structured-editor'
import { createTestDocument } from './test-document'
import { findCellPos } from './test-table-editor'
import { TEPST_MIME } from './tiptap-clipboard'

import type { DocStore } from './doc-store'
import type { ImageFilesRequest } from './figure-editing'
import type { StructuredEditor, StructuredEditorOptions } from './structured-editor'
import type { AssetStoreHandle, BlockNode, InlineNode, TepstDocument } from '@tepst/platform'

const ASSETS: AssetStoreHandle = { id: 'assets-a' }
const OTHER_ASSETS: AssetStoreHandle = { id: 'assets-b' }

const editors: StructuredEditor[] = []

const documentOf = (body: BlockNode[]): TepstDocument => ({ ...createTestDocument([]), body })

const paragraph = (id: string, text: string): BlockNode => ({
  type: 'paragraph',
  id,
  children: text === '' ? [] : [{ type: 'text', text }],
})

const text = (value: string): InlineNode => ({ type: 'text', text: value })

const mount = (
  body: BlockNode[],
  options: StructuredEditorOptions = {},
  assets: AssetStoreHandle | null = ASSETS,
  hasImageFiles = true,
): { store: DocStore; editor: Editor; handle: StructuredEditor; requests: ImageFilesRequest[] } => {
  const store = createDocStore({ document: documentOf(body), assets })
  let nextId = 0
  const requests: ImageFilesRequest[] = []
  const element = window.document.createElement('div')
  window.document.body.append(element)
  const handle = mountStructuredEditor(element, store, {
    createBlockId: () => `new-${String(++nextId)}`,
    notifyDelayMs: 0,
    ...(hasImageFiles
      ? {
          onImageFiles: (request: ImageFilesRequest) => {
            requests.push(request)
          },
        }
      : {}),
    ...options,
  })
  editors.push(handle)
  const editor: unknown = Reflect.get(element.querySelector('.ProseMirror') ?? {}, 'editor')
  if (!(editor instanceof Editor)) throw new TypeError('Tiptap のエディタが取り付けられていない')
  return { store, editor, handle, requests }
}

afterEach(() => {
  for (const handle of editors.splice(0)) handle.destroy()
  window.document.body.replaceChildren()
})

const png = (name = 'a.png'): File => new File(['png'], name, { type: 'image/png' })

const select = (editor: Editor, from: number, to = from): void => {
  editor.view.dispatch(editor.state.tr.setSelection(TextSelection.create(editor.state.doc, from, to)))
}

/** 貼り付けのイベントをエディタに送る。既定の動作を止めたかを返す */
const paste = (editor: Editor, data: DataTransfer): boolean => {
  const event = new Event('paste', { bubbles: true, cancelable: true })
  Object.defineProperty(event, 'clipboardData', { value: data })
  editor.view.dom.dispatchEvent(event)
  return event.defaultPrevented
}

const copy = (editor: Editor, type: 'copy' | 'cut' = 'copy'): DataTransfer => {
  const data = new DataTransfer()
  const event = new Event(type, { bubbles: true, cancelable: true })
  Object.defineProperty(event, 'clipboardData', { value: data })
  editor.view.dom.dispatchEvent(event)
  return data
}

/** ドロップのイベントを送る。座標から位置への変換は、happy-dom に配置が無いので `position` を返させる */
const drop = (editor: Editor, data: DataTransfer, position: number): boolean => {
  vi.spyOn(editor.view, 'posAtCoords').mockReturnValue({ pos: position, inside: -1 })
  const event = new Event('drop', { bubbles: true, cancelable: true })
  Object.defineProperty(event, 'dataTransfer', { value: data })
  Object.defineProperty(event, 'clientX', { value: 0 })
  Object.defineProperty(event, 'clientY', { value: 0 })
  editor.view.dom.dispatchEvent(event)
  return event.defaultPrevented
}

const transferOf = (files: readonly File[], strings: Readonly<Record<string, string>> = {}): DataTransfer => {
  const data = new DataTransfer()
  for (const file of files) data.items.add(file)
  for (const [type, value] of Object.entries(strings)) data.setData(type, value)
  return data
}

/** 文書のブロックの種類と、図の `asset`・段落の文字 */
const outline = (editor: Editor): string[] => {
  const result: string[] = []
  editor.state.doc.forEach((node) => {
    if (node.type.name === 'figure') result.push(`figure:${String(node.attrs.asset)}:${node.textContent}`)
    else result.push(`${node.type.name}:${node.textContent}`)
  })
  return result
}

const figureIds = (editor: Editor): unknown[] => {
  const ids: unknown[] = []
  editor.state.doc.descendants((node) => {
    if (node.type.name === 'figure') ids.push(node.attrs.id)
  })
  return ids
}

describe('画像の貼り付け', () => {
  it('画像だけのクリップボードは、ファイルと選択の場所を通知する。場所に入れた図は、続けて入れる図がその後ろに並ぶ', () => {
    const { editor, handle, requests, store } = mount([paragraph('p', 'abcd')])
    select(editor, 3)
    const files = [png('1.png'), png('2.png')]
    expect(paste(editor, transferOf(files))).toBe(true)
    expect(requests).toHaveLength(1)
    const [request] = requests
    if (request === undefined) throw new Error('通知が無い')
    expect(request.files).toEqual(files)
    // 通知だけで、文書は変えない
    expect(outline(editor)).toEqual(['paragraph:abcd'])

    expect(handle.insertFigure({ asset: 'assets/1.png' }, request.place)).not.toBe(false)
    expect(handle.insertFigure({ asset: 'assets/2.png' }, request.place)).not.toBe(false)
    expect(handle.hasFigurePlace(request.place)).toBe(true)
    expect(outline(editor)).toEqual(['paragraph:ab', 'figure:assets/1.png:', 'figure:assets/2.png:', 'paragraph:cd'])
    // 最後に入れた図を選ぶ。1 枚ごとに Undo の 1 段
    expect(editor.state.selection).toBeInstanceOf(NodeSelection)
    expect(editor.state.doc.nodeAt(editor.state.selection.from)?.attrs.asset).toBe('assets/2.png')
    store.undo()
    expect(outline(editor)).toEqual(['paragraph:ab', 'figure:assets/1.png:', 'paragraph:cd'])

    // Undo で文書を作り直したので、場所は無くなっている
    expect(handle.hasFigurePlace(request.place)).toBe(false)
    handle.releaseFigurePlace(request.place)
    expect(handle.hasFigurePlace(request.place)).toBe(false)
    expect(handle.insertFigure({ asset: 'assets/3.png' }, request.place)).toBe(false)
  })

  it('通知の後の編集をまたいで場所を追う。範囲の選択は、その範囲を図で置き換える', () => {
    const { editor, handle, requests } = mount([paragraph('p', 'abcdef')])
    select(editor, 3, 5)
    paste(editor, transferOf([png()]))
    const place = requests[0]?.place
    if (place === undefined) throw new Error('通知が無い')
    // 取り込みを待つ間に、前に文字を打つ
    editor.view.dispatch(editor.state.tr.insertText('XY', 1))
    expect(handle.insertFigure({ asset: 'assets/a.png' }, place)).not.toBe(false)
    expect(outline(editor)).toEqual(['paragraph:XYab', 'figure:assets/a.png:', 'paragraph:ef'])
    expect(handle.hasFigurePlace(place)).toBe(true)
    handle.releaseFigurePlace(place)
    expect(handle.hasFigurePlace(place)).toBe(false)
  })

  it('文書を作り直した（開く・Undo）後は、場所が無くなり入れない', () => {
    const { editor, handle, requests, store } = mount([paragraph('p', 'abc')])
    select(editor, 2)
    paste(editor, transferOf([png()]))
    const place = requests[0]?.place
    if (place === undefined) throw new Error('通知が無い')
    store.load(documentOf([paragraph('q', 'xyz')]), null, ASSETS)
    expect(handle.hasFigurePlace(place)).toBe(false)
    expect(handle.insertFigure({ asset: 'assets/a.png' }, place)).toBe(false)
    expect(outline(editor)).toEqual(['paragraph:xyz'])
  })

  it('文字か Tepst の独自形式があれば、画像は採らず文字・HTML を貼る（表計算・ワープロのコピー）', () => {
    const { editor, requests } = mount([paragraph('p', 'ab')])
    select(editor, 2)
    paste(editor, transferOf([png()], { 'text/plain': 'cell', 'text/html': '<table><tr><td>cell</td></tr></table>' }))
    expect(requests).toEqual([])
    expect(editor.state.doc.textContent).toContain('cell')

    paste(editor, transferOf([png()], { [TEPST_MIME]: '{}', 'text/html': '<p>x</p>' }))
    expect(requests).toEqual([])
  })

  it('画像でないファイルだけなら扱わない', () => {
    const { editor, requests } = mount([paragraph('p', 'ab')])
    select(editor, 2)
    paste(editor, transferOf([new File(['x'], 'a.pdf', { type: 'application/pdf' })]))
    expect(requests).toEqual([])
  })

  it('IME の変換中は、既定の動作を止めて何もしない', () => {
    const { editor, requests } = mount([paragraph('p', 'ab')])
    select(editor, 2)
    editor.view.dom.dispatchEvent(new Event('compositionstart', { bubbles: true }))
    expect(paste(editor, transferOf([png()]))).toBe(true)
    expect(requests).toEqual([])
  })

  it('呼び出し側（onImageFiles）が無ければ、画像の貼り付けを扱わない', () => {
    const { editor, requests } = mount([paragraph('p', 'ab')], {}, ASSETS, false)
    select(editor, 2)
    paste(editor, transferOf([png()]))
    expect(requests).toEqual([])
    expect(outline(editor)).toEqual(['paragraph:ab'])
  })

  it('セルの範囲の選択では、左上のセルの中身の末尾に入れる', () => {
    const cell = (id: string, value: string) => ({ id, children: [paragraph(`${id}-p`, value)] })
    const table: BlockNode = {
      type: 'table',
      id: 't',
      headerRows: 0,
      headerColumns: 0,
      rows: [
        { id: 'r1', cells: [cell('a', 'A'), cell('b', 'B')] },
        { id: 'r2', cells: [cell('c', 'C'), cell('d', 'D')] },
      ],
    }
    const { editor, handle, requests } = mount([table])
    const { doc } = editor.state
    editor.view.dispatch(
      editor.state.tr.setSelection(CellSelection.create(doc, findCellPos(doc, 'a'), findCellPos(doc, 'd'))),
    )
    paste(editor, transferOf([png()]))
    const place = requests[0]?.place
    if (place === undefined) throw new Error('通知が無い')
    expect(handle.insertFigure({ asset: 'assets/a.png' }, place)).not.toBe(false)
    const first = editor.state.doc.nodeAt(findCellPos(editor.state.doc, 'a'))
    expect(first?.childCount).toBe(2)
    expect(first?.lastChild?.type.name).toBe('figure')
    expect(editor.state.doc.textContent).toBe('ABCD')
  })
})

describe('画像のドロップ', () => {
  it('画像のファイルはドロップした位置に近いブロックの境目に入れるよう通知し、画像でないファイルは無視する', () => {
    const { editor, handle, requests } = mount([paragraph('p', 'ab'), paragraph('q', 'cd')])
    const files = [png(), new File(['x'], 'a.pdf', { type: 'application/pdf' })]
    // 段落 `ab` の中
    expect(drop(editor, transferOf(files), 2)).toBe(true)
    expect(requests[0]?.files.map((file) => file.name)).toEqual(['a.png'])
    const place = requests[0]?.place
    if (place === undefined) throw new Error('通知が無い')
    expect(handle.insertFigure({ asset: 'assets/a.png' }, place)).not.toBe(false)
    // 段落を分けない
    expect(outline(editor).filter((line) => line.startsWith('paragraph'))).toEqual(['paragraph:ab', 'paragraph:cd'])
    expect(outline(editor)).toContain('figure:assets/a.png:')
  })

  it('画像の無いファイルのドロップと、呼び出し側が無いときも、既定の動作（ファイルへの移動）を止める', () => {
    const { editor, requests } = mount([paragraph('p', 'ab')])
    expect(drop(editor, transferOf([new File(['x'], 'a.pdf', { type: 'application/pdf' })]), 1)).toBe(true)
    expect(requests).toEqual([])

    const other = mount([paragraph('p', 'ab')], {}, ASSETS, false)
    expect(drop(other.editor, transferOf([png()]), 1)).toBe(true)
    expect(outline(other.editor)).toEqual(['paragraph:ab'])
  })

  it('ファイルの無いドロップ（文字）は ProseMirror に任せる', () => {
    const { editor, requests } = mount([paragraph('p', 'ab')])
    drop(editor, transferOf([], { 'text/plain': 'zz' }), 2)
    expect(requests).toEqual([])
  })
})

describe('図のコピー・切り取り・貼り付け', () => {
  const figureDoc = (): BlockNode[] => [
    { type: 'figure', id: 'f', asset: 'assets/x.png', width: '30%', align: 'left', caption: [text('cap')] },
    paragraph('p', 'end'),
  ]

  const selectFigure = (editor: Editor): void => {
    editor.view.dispatch(editor.state.tr.setSelection(NodeSelection.create(editor.state.doc, 0)))
  }

  it('同じ文書では、コピーした図を記録から戻す。重なった ID は貼る側を振り直す', () => {
    const { editor } = mount(figureDoc())
    selectFigure(editor)
    const data = copy(editor)
    // HTML に asset を書かない
    expect(data.getData('text/html')).not.toContain('assets/x.png')
    select(editor, editor.state.doc.content.size - 1)
    paste(editor, data)
    const figures: Record<string, unknown>[] = []
    editor.state.doc.descendants((node) => {
      if (node.type.name === 'figure') figures.push({ ...node.attrs, caption: node.textContent })
    })
    expect(figures).toEqual([
      { id: 'f', asset: 'assets/x.png', width: '30%', align: 'left', figureCopy: null, caption: 'cap' },
      { id: 'new-1', asset: 'assets/x.png', width: '30%', align: 'left', figureCopy: null, caption: 'cap' },
    ])
  })

  it('切り取って貼ると、ID を保つ', () => {
    const { editor } = mount(figureDoc())
    selectFigure(editor)
    const data = copy(editor, 'cut')
    expect(figureIds(editor)).toEqual([])
    select(editor, editor.state.doc.content.size - 1)
    paste(editor, data)
    expect(figureIds(editor)).toEqual(['f'])
  })

  it('別の文書（別の置き場・置き場の無い文書）には図を貼らず、キャプションの文字を段落にする', () => {
    const { editor, store } = mount(figureDoc())
    selectFigure(editor)
    const data = copy(editor)
    store.load(documentOf([paragraph('q', 'other')]), null, OTHER_ASSETS)
    select(editor, editor.state.doc.content.size - 1)
    paste(editor, data)
    expect(figureIds(editor)).toEqual([])
    expect(editor.state.doc.textContent).toContain('cap')

    store.load(documentOf([paragraph('q', 'other')]), null, null)
    select(editor, editor.state.doc.content.size - 1)
    paste(editor, data)
    expect(figureIds(editor)).toEqual([])
  })

  it('置き場の無い文書でコピーした図は戻さない', () => {
    const { editor } = mount(figureDoc(), {}, null)
    selectFigure(editor)
    const data = copy(editor)
    select(editor, editor.state.doc.content.size - 1)
    paste(editor, data)
    expect(figureIds(editor)).toEqual(['f'])
  })

  it('図を含む編集できないブロックも、別の文書には貼らない', () => {
    const inner = { type: 'figure', id: 'inner', asset: 'assets/x.png', caption: [] } as const
    const plugin = { type: 'pluginBlock', id: 'pb', plugin: 'example', node: 'box', children: [inner] } as BlockNode
    const { editor, store } = mount([plugin, paragraph('p', 'end')])
    editor.view.dispatch(editor.state.tr.setSelection(NodeSelection.create(editor.state.doc, 0)))
    const data = copy(editor)
    store.load(documentOf([paragraph('q', 'other')]), null, OTHER_ASSETS)
    select(editor, editor.state.doc.content.size - 1)
    paste(editor, data)
    let atoms = 0
    editor.state.doc.descendants((node) => {
      if (node.type.name === 'tepstAtomBlock') atoms += 1
    })
    expect(atoms).toBe(0)
  })

  it('外から来た HTML の図（印の偽造・<img>・図の文脈）からは図を作らない', () => {
    const { editor } = mount(figureDoc())
    selectFigure(editor)
    const data = copy(editor)
    const html = data.getData('text/html')
    select(editor, editor.state.doc.content.size - 1)
    // 印の ID を書き換えたもの
    paste(
      editor,
      transferOf([], {
        'text/html': html.replace(
          /data-tepst-figure-copy="[^"]*"/u,
          'data-tepst-figure-copy="000000000000000000000000:0"',
        ),
      }),
    )
    // ふつうの画像
    paste(
      editor,
      transferOf([], { 'text/html': '<figure><img src="file:///x.png"><figcaption>ext</figcaption></figure>' }),
    )
    // キャプションの中をコピーしたときの文脈（図の属性）を持つ HTML
    const context = JSON.stringify(['figure', { asset: 'assets/evil.png' }, 'figureCaption', null])
    paste(editor, transferOf([], { 'text/html': `<figcaption data-pm-slice='1 1 ${context}'>ctx</figcaption>` }))
    expect(figureIds(editor)).toEqual(['f'])
    expect(editor.state.doc.textContent).toContain('ext')
    expect(editor.state.doc.textContent).toContain('ctx')
  })

  it('キャプションの途中から後ろの段落までをコピーして別の文書に貼ると、文字だけが入る', () => {
    const { editor, store } = mount(figureDoc())
    // キャプション `cap` の `ap` から、段落 `end` の `en` まで
    select(editor, 3, 10)
    const data = copy(editor)
    store.load(documentOf([paragraph('q', 'xy')]), null, OTHER_ASSETS)
    select(editor, 2)
    paste(editor, data)
    expect(figureIds(editor)).toEqual([])
    expect(outline(editor)).toEqual(['paragraph:xap', 'paragraph:eny'])
  })

  it('キャプションの中の文字をコピーして段落に貼ると、文字だけが入る', () => {
    const { editor } = mount(figureDoc())
    // キャプション `cap` の `ap`
    select(editor, 3, 5)
    const data = copy(editor)
    select(editor, editor.state.doc.content.size - 1)
    paste(editor, data)
    expect(figureIds(editor)).toEqual(['f'])
    expect(outline(editor)).toEqual(['figure:assets/x.png:cap', 'paragraph:endap'])
  })
})
