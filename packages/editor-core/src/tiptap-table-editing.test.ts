// @vitest-environment happy-dom
// 初版: Claude Code / Opus 5.5 / 2026-11-28 (#451)
//
// 表の中のキー操作（04 §4.7.7）のうち、Tab・Shift+Tab（tiptap-table-keys.test.ts）の残り。
// 矢印・Shift+矢印・マウスのドラッグ・Backspace・Delete・セルの範囲の選択での入力と貼り付け（§4.7.9）・Enter・Shift+Enter・Mod+A。
//
// - 上下の矢印の「最初・最後の行か」はレイアウトで決まる（ProseMirror の `endOfTextblock`）。happy-dom にはレイアウトが無いので、
//   上下の矢印のテストでは `endOfTextblock` を差し替えて、行の端にいるかを決める。実際のレイアウトでの確認は E2E（#148）で行う。
// - 記法の `*` はカーソルのあるセルだけを表すので、セルの中の位置（先頭か末尾か）は `expectCursorAt` で確かめる。

import { AllSelection, NodeSelection, TextSelection } from '@tiptap/pm/state'
import { CellSelection } from '@tiptap/pm/tables'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { isBlock } from './ast-nodes'
import {
  cellTextBounds,
  currentCellId,
  destroyMountedEditors,
  documentWithBody,
  documentWithTable,
  findCellPos,
  firstTable,
  mountEditor,
  mountNotation,
  notation,
  notationOf,
  placeCursorAtCellEnd,
  placeCursorAtCellStart,
} from './test-table-editor'
import { readTableNotation } from './test-table-notation'

import type { MountedTableEditor, Table } from './test-table-editor'
import type { BlockNode } from '@tepst/platform'
import type { Editor } from '@tiptap/core'

afterEach(() => {
  vi.restoreAllMocks()
  destroyMountedEditors()
})

/** キーを押す。既定の動作を止めたか（ProseMirror がキーを扱ったか）を返す */
const press = (editor: Editor, key: string, init: KeyboardEventInit = {}): boolean => {
  const event = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...init })
  editor.view.dom.dispatchEvent(event)
  return event.defaultPrevented
}

const paragraph = (id: string, text: string): BlockNode => ({
  type: 'paragraph',
  id,
  children: text === '' ? [] : [{ type: 'text', text }],
})

const tableOf = (...lines: string[]): Table => readTableNotation(lines.join('\n')).table

/** 上下の矢印で、カーソルが行の端（最初・最後の行）にいるかを決める（happy-dom にはレイアウトが無いため） */
const setAtLineEdge = (editor: Editor, isAtEdge: boolean): void => {
  vi.spyOn(editor.view, 'endOfTextblock').mockReturnValue(isAtEdge)
}

/** カーソルが、セルの中の文字を打てる最初（`start`）・最後（`end`）の位置にあるか */
const expectCursorAt = (editor: Editor, cellId: string, edge: 'start' | 'end'): void => {
  const { selection } = editor.state
  const bounds = cellTextBounds(editor.state.doc, cellId)
  expect(selection).toBeInstanceOf(TextSelection)
  expect(selection.empty).toBe(true)
  expect(currentCellId(editor)).toBe(cellId)
  expect(selection.from).toBe(edge === 'start' ? bounds?.start : bounds?.end)
}

/** 文書も選択も変わっていないか */
const expectUnchanged = (editor: Editor, run: () => void): void => {
  const { doc, selection } = editor.state
  run()
  expect(editor.state.doc.eq(doc)).toBe(true)
  expect(editor.state.selection.eq(selection)).toBe(true)
}

/** ProseMirror の文書の、最上位のブロックの型の並び */
const topLevelTypes = (editor: Editor): string[] => {
  const types: string[] = []
  editor.state.doc.forEach((node) => types.push(node.type.name))
  return types
}

describe('矢印: セルの端で隣のセルへ移る', () => {
  it('セルの末尾の右で、次のセルの先頭へ移る', () => {
    const context = mountNotation(notation('| *a | bc |'))
    expect(press(context.editor, 'ArrowRight')).toBe(true)
    expectCursorAt(context.editor, 'c1-2', 'start')
  })

  it('行の最後のセルの末尾の右で、次の行の最初のセルの先頭へ移る（文書の順）', () => {
    const context = mountNotation(notation('| a | *b |', '| c | d |'))
    expect(press(context.editor, 'ArrowRight')).toBe(true)
    expectCursorAt(context.editor, 'c2-1', 'start')
  })

  it('セルの先頭の左で、前のセルの末尾へ移る', () => {
    const context = mountNotation(notation('| ab | c |', '| d | e |'))
    placeCursorAtCellStart(context.editor, 'c2-1')
    expect(press(context.editor, 'ArrowLeft')).toBe(true)
    expectCursorAt(context.editor, 'c1-2', 'end')
  })

  it('結合したセルを飛ばさず、文書の順（行ごとに左から）で移る', () => {
    const context = mountNotation(notation('| a | *b |', '| ^ | c |'))
    expect(press(context.editor, 'ArrowRight')).toBe(true)
    expectCursorAt(context.editor, 'c2-2', 'start')
  })

  it('セルの中ほどでは扱わない（ブラウザの既定で文字を移る）', () => {
    const context = mountNotation(notation('| ab | c |'))
    context.editor.commands.setTextSelection((cellTextBounds(context.editor.state.doc, 'c1-1')?.start ?? 0) + 1)
    expectUnchanged(context.editor, () => {
      expect(press(context.editor, 'ArrowRight')).toBe(false)
      expect(press(context.editor, 'ArrowLeft')).toBe(false)
    })
  })

  it('セルの中の最後でないブロックの末尾では扱わない（同じセルの次のブロックへは既定で移る）', () => {
    const context = mountEditor(
      documentWithTable({
        type: 'table',
        id: 't',
        rows: [
          {
            id: 'r',
            cells: [
              { id: 'c1', children: [paragraph('p1', 'a'), paragraph('p2', 'b')] },
              { id: 'c2', children: [paragraph('p3', 'c')] },
            ],
          },
        ],
      }),
    )
    context.editor.commands.setTextSelection(4)
    expect(context.editor.state.selection.$from.parent.attrs.id).toBe('p1')
    expectUnchanged(context.editor, () => {
      expect(press(context.editor, 'ArrowRight')).toBe(false)
    })
  })

  it('範囲を選んでいる（空でない文字の選択）ときは扱わない', () => {
    const context = mountNotation(notation('| ab | c |'))
    const bounds = cellTextBounds(context.editor.state.doc, 'c1-1')
    context.editor.commands.setTextSelection({ from: bounds?.start ?? 0, to: bounds?.end ?? 0 })
    expectUnchanged(context.editor, () => {
      expect(press(context.editor, 'ArrowRight')).toBe(false)
    })
  })

  it('最後の行で下を押すと、同じ列の下のセルの先頭へ移る（上下はマス目の列で決める）', () => {
    const context = mountNotation(notation('| a | *b |', '| c | d |'))
    setAtLineEdge(context.editor, true)
    expect(press(context.editor, 'ArrowDown')).toBe(true)
    expectCursorAt(context.editor, 'c2-2', 'start')
  })

  it('最初の行で上を押すと、同じ列の上のセルの末尾へ移る', () => {
    const context = mountNotation(notation('| ab | c |', '| *d | e |'))
    setAtLineEdge(context.editor, true)
    expect(press(context.editor, 'ArrowUp')).toBe(true)
    expectCursorAt(context.editor, 'c1-1', 'end')
  })

  it('縦に結合したセルから下を押すと、結合の下の行のセルへ移る', () => {
    const context = mountNotation(notation('| *a | b |', '| ^ | c |', '| d | e |'))
    setAtLineEdge(context.editor, true)
    expect(press(context.editor, 'ArrowDown')).toBe(true)
    expectCursorAt(context.editor, 'c3-1', 'start')
  })

  it('セルの最初・最後の行でなければ、上下の矢印を扱わない', () => {
    const context = mountNotation(notation('| a | *b |', '| c | d |'))
    setAtLineEdge(context.editor, false)
    expectUnchanged(context.editor, () => {
      expect(press(context.editor, 'ArrowDown')).toBe(false)
      expect(press(context.editor, 'ArrowUp')).toBe(false)
    })
  })

  it('セルの中の編集できないブロックを選んでいるときも、セルの端なら隣のセルへ移る', () => {
    const context = mountEditor(
      documentWithTable({
        type: 'table',
        id: 't',
        rows: [
          {
            id: 'r',
            cells: [
              { id: 'c1', children: [paragraph('p1', 'a'), { type: 'horizontalRule', id: 'hr' }] },
              { id: 'c2', children: [paragraph('p2', 'b')] },
            ],
          },
        ],
      }),
    )
    const rulePos = findCellPos(context.editor.state.doc, 'c1') + 1 + 3
    context.editor.view.dispatch(
      context.editor.state.tr.setSelection(NodeSelection.create(context.editor.state.doc, rulePos)),
    )
    expect(press(context.editor, 'ArrowRight')).toBe(true)
    expectCursorAt(context.editor, 'c2', 'start')
  })

  it('セルの範囲の選択では、右・下で終点のセルの末尾、左・上で終点のセルの先頭のカーソルになる', () => {
    for (const [key, edge] of [
      ['ArrowRight', 'end'],
      ['ArrowDown', 'end'],
      ['ArrowLeft', 'start'],
      ['ArrowUp', 'start'],
    ] as const) {
      destroyMountedEditors()
      const context = mountNotation(notation('| [@ab] | [cd] |', '| [ef] | [#gh] |'))
      expect(press(context.editor, key)).toBe(true)
      expectCursorAt(context.editor, 'c2-2', edge)
    }
  })
})

describe('矢印: 表の前・後ろへ出る', () => {
  it('最後のセルの末尾の右で、表の後ろの段落の先頭へ出る', () => {
    const context = mountEditor(documentWithBody([tableOf('| a | b |'), paragraph('p', 'xy')]))
    placeCursorAtCellEnd(context.editor, 'c1-2')
    expect(press(context.editor, 'ArrowRight')).toBe(true)
    const { selection } = context.editor.state
    expect(selection.empty).toBe(true)
    expect(selection.$from.parent.attrs.id).toBe('p')
    expect(selection.$from.parentOffset).toBe(0)
  })

  it('最後の行で下を押すと、表の後ろへ出る', () => {
    const context = mountEditor(documentWithBody([tableOf('| a | b |', '| c | d |'), paragraph('p', 'xy')]))
    placeCursorAtCellEnd(context.editor, 'c2-1')
    setAtLineEdge(context.editor, true)
    expect(press(context.editor, 'ArrowDown')).toBe(true)
    expect(context.editor.state.selection.$from.parent.attrs.id).toBe('p')
  })

  it('最初のセルの先頭の左・最初の行の上で、表の前の段落の末尾へ出る', () => {
    for (const key of ['ArrowLeft', 'ArrowUp']) {
      destroyMountedEditors()
      const context = mountEditor(documentWithBody([paragraph('p', 'xy'), tableOf('| a | b |')]))
      placeCursorAtCellStart(context.editor, key === 'ArrowLeft' ? 'c1-1' : 'c1-2')
      setAtLineEdge(context.editor, true)
      expect(press(context.editor, key)).toBe(true)
      const { selection } = context.editor.state
      expect(selection.$from.parent.attrs.id).toBe('p')
      expect(selection.$from.parentOffset).toBe(2)
    }
  })

  it('表が文書の末尾にあれば、表の後ろに空の段落を作って移る。文字を打たずに表へ戻ると消える', () => {
    const context = mountNotation(notation('| a | *b |'))
    const documentBefore = context.store.getSnapshot().document
    expect(press(context.editor, 'ArrowRight')).toBe(true)
    expect(topLevelTypes(context.editor)).toEqual(['table', 'paragraph'])
    const { selection } = context.editor.state
    expect(selection.empty).toBe(true)
    expect(selection.$from.parent.type.name).toBe('paragraph')
    expect(selection.$from.depth).toBe(1)
    expect(selection.$from.parent.content.size).toBe(0)

    // 空の段落は AST に現れず、履歴にも残らない
    context.store.flush()
    expect(context.store.getSnapshot().document).toEqual(documentBefore)
    expect(context.store.getSnapshot().canUndo).toBe(false)

    placeCursorAtCellEnd(context.editor, 'c1-2')
    expect(topLevelTypes(context.editor)).toEqual(['table'])
  })

  it('表が文書の先頭にあれば、表の前に空の段落を作って移る', () => {
    const context = mountEditor(documentWithBody([tableOf('| a | b |'), paragraph('p', 'xy')]))
    placeCursorAtCellStart(context.editor, 'c1-1')
    expect(press(context.editor, 'ArrowLeft')).toBe(true)
    expect(topLevelTypes(context.editor)).toEqual(['paragraph', 'table', 'paragraph'])
    expect(context.editor.state.selection.$from.index(0)).toBe(0)
    expect(context.editor.state.selection.$from.parent.content.size).toBe(0)
  })

  it('表が引用の末尾にあれば、引用の中の表の後ろに空の段落を作る', () => {
    const context = mountEditor(
      documentWithBody([
        { type: 'blockquote', id: 'q', children: [paragraph('p', 'x'), tableOf('| a | b |')] },
        paragraph('after', 'y'),
      ]),
    )
    placeCursorAtCellEnd(context.editor, 'c1-2')
    expect(press(context.editor, 'ArrowRight')).toBe(true)
    const { $from } = context.editor.state.selection
    expect($from.node(1).type.name).toBe('blockquote')
    expect($from.parent.type.name).toBe('paragraph')
    expect($from.parent.content.size).toBe(0)
    expect($from.index(1)).toBe(2)
  })

  it('表の後ろが編集できないブロックなら、そのブロックを選ぶ', () => {
    const context = mountEditor(documentWithBody([tableOf('| a | b |'), { type: 'horizontalRule', id: 'hr' }]))
    placeCursorAtCellEnd(context.editor, 'c1-2')
    expect(press(context.editor, 'ArrowRight')).toBe(true)
    const { selection } = context.editor.state
    expect(selection).toBeInstanceOf(NodeSelection)
    expect(selection instanceof NodeSelection ? selection.node.type.name : '').toBe('horizontalRule')
  })
})

describe('Shift+矢印・マウスのドラッグ: セルの範囲の選択', () => {
  it('セルの末尾の Shift+右で、そのセルと右のセルの範囲の選択になる', () => {
    const context = mountNotation(notation('| *a | b | c |'))
    expect(press(context.editor, 'ArrowRight', { shiftKey: true })).toBe(true)
    expect(notationOf(context)).toBe(notation('| [@a] | [#b] | c |'))
  })

  it('セルの最後の行の Shift+下で、そのセルと下のセルの範囲の選択になる', () => {
    const context = mountNotation(notation('| *a | b |', '| c | d |'))
    setAtLineEdge(context.editor, true)
    expect(press(context.editor, 'ArrowDown', { shiftKey: true })).toBe(true)
    expect(notationOf(context)).toBe(notation('| [@a] | b |', '| [#c] | d |'))
  })

  it('セルの範囲の選択の Shift+矢印は、終点を隣のセルへ動かす（起点は変えない）', () => {
    const context = mountNotation(notation('| [@a] | [#b] | c |', '| d | e | f |'))
    expect(press(context.editor, 'ArrowDown', { shiftKey: true })).toBe(true)
    expect(notationOf(context)).toBe(notation('| [@a] | [b] | c |', '| [d] | [#e] | f |'))
    expect(press(context.editor, 'ArrowLeft', { shiftKey: true })).toBe(true)
    expect(notationOf(context)).toBe(notation('| [@a] | b | c |', '| [#d] | e | f |'))
  })

  it('セルの範囲の選択の終点が表の端なら、Shift+矢印は選択を変えず、表の外へ広げない', () => {
    const context = mountNotation(notation('| [@a] | [#b] |'))
    expectUnchanged(context.editor, () => {
      expect(press(context.editor, 'ArrowRight', { shiftKey: true })).toBe(true)
      expect(press(context.editor, 'ArrowUp', { shiftKey: true })).toBe(true)
    })
  })

  it('セルの中ほどの Shift+矢印は扱わない（セルの中の文字の選択になる）', () => {
    const context = mountNotation(notation('| ab | c |'))
    context.editor.commands.setTextSelection((cellTextBounds(context.editor.state.doc, 'c1-1')?.start ?? 0) + 1)
    expectUnchanged(context.editor, () => {
      expect(press(context.editor, 'ArrowRight', { shiftKey: true })).toBe(false)
    })
  })

  it('選択の起点が表の外にあるときは、Shift+矢印でセルの範囲の選択にしない', () => {
    const context = mountEditor(documentWithBody([paragraph('p', 'xy'), tableOf('| a | b |')]))
    const end = cellTextBounds(context.editor.state.doc, 'c1-1')?.end ?? 0
    context.editor.commands.setTextSelection({ from: 1, to: end })
    expect(context.editor.state.selection.anchor).toBe(1)
    expectUnchanged(context.editor, () => {
      expect(press(context.editor, 'ArrowRight', { shiftKey: true })).toBe(false)
    })
  })

  describe('マウスのドラッグ', () => {
    /** `clientX` をセルの番号にして、`posAtCoords` がそのセルの中の位置を返すようにする */
    const mapCoordsToCells = (context: MountedTableEditor, cellIds: readonly string[]): void => {
      vi.spyOn(context.editor.view, 'posAtCoords').mockImplementation(({ left }) => {
        const cellId = cellIds[left]
        if (cellId === undefined) return null
        const bounds = cellTextBounds(context.editor.state.doc, cellId)
        return bounds === undefined ? null : { pos: bounds.start, inside: -1 }
      })
    }

    const cellElement = (context: MountedTableEditor, cellId: string): Element => {
      const dom = context.editor.view.nodeDOM(findCellPos(context.editor.state.doc, cellId))
      if (!(dom instanceof Element)) throw new Error('セルの DOM が無い')
      return dom.querySelector('p') ?? dom
    }

    const mouse = (target: Element, type: string, clientX: number, init: MouseEventInit = {}): void => {
      target.dispatchEvent(new MouseEvent(type, { bubbles: true, cancelable: true, button: 0, clientX, ...init }))
    }

    it('セルの中で押して別のセルまで動かすと、押したセルから今のセルまでの範囲の選択になる', () => {
      const context = mountNotation(notation('| a | b | c |', '| d | e | f |'))
      mapCoordsToCells(context, ['c1-1', 'c2-2'])
      mouse(cellElement(context, 'c1-1'), 'mousedown', 0)
      mouse(cellElement(context, 'c2-2'), 'mousemove', 1)
      mouse(cellElement(context, 'c2-2'), 'mouseup', 1)
      expect(notationOf(context)).toBe(notation('| [@a] | [b] | c |', '| [d] | [#e] | f |'))
    })

    it('同じセルの中だけで動かしたときは、セルの範囲の選択にしない', () => {
      const context = mountNotation(notation('| a | b |'))
      mapCoordsToCells(context, ['c1-1'])
      mouse(cellElement(context, 'c1-1'), 'mousedown', 0)
      mouse(cellElement(context, 'c1-1'), 'mousemove', 0)
      mouse(cellElement(context, 'c1-1'), 'mouseup', 0)
      expect(context.editor.state.selection).not.toBeInstanceOf(CellSelection)
    })

    it('ボタンを離した後の移動では、選択を変えない', () => {
      const context = mountNotation(notation('| a | b | c |'))
      mapCoordsToCells(context, ['c1-1', 'c1-2', 'c1-3'])
      mouse(cellElement(context, 'c1-1'), 'mousedown', 0)
      mouse(cellElement(context, 'c1-2'), 'mousemove', 1)
      mouse(cellElement(context, 'c1-2'), 'mouseup', 1)
      mouse(cellElement(context, 'c1-3'), 'mousemove', 2)
      expect(notationOf(context)).toBe(notation('| [@a] | [#b] | c |'))
    })

    it('Shift を押しながら別のセルを押すと、カーソルのあるセルからの範囲の選択になる', () => {
      const context = mountNotation(notation('| *a | b |', '| c | d |'))
      mapCoordsToCells(context, ['c2-2'])
      mouse(cellElement(context, 'c2-2'), 'mousedown', 0, { shiftKey: true })
      mouse(cellElement(context, 'c2-2'), 'mouseup', 0, { shiftKey: true })
      expect(notationOf(context)).toBe(notation('| [@a] | [b] |', '| [c] | [#d] |'))
    })

    it('Shift を押しながら押すと、セルの範囲の選択の終点を動かす', () => {
      const context = mountNotation(notation('| [@a] | [#b] | c |'))
      mapCoordsToCells(context, ['c1-3'])
      mouse(cellElement(context, 'c1-3'), 'mousedown', 0, { shiftKey: true })
      mouse(cellElement(context, 'c1-3'), 'mouseup', 0, { shiftKey: true })
      expect(notationOf(context)).toBe(notation('| [@a] | [b] | [#c] |'))
    })
  })

  it('選んだセルに印のクラスを付ける', () => {
    const context = mountNotation(notation('| [a] | [b] | c |'))
    const selected = Array.from(context.element.querySelectorAll('td.tepst-table-cell--selected'))
    expect(selected).toHaveLength(2)
    expect(selected.map((cell) => cell.textContent)).toEqual(['a', 'b'])
  })
})

describe('Backspace・Delete', () => {
  it.each(['Backspace', 'Delete'])('セルの範囲の選択の %s は、選んだセルの中身を消してセルを残す', (key) => {
    const context = mountNotation(notation('| [a] | [b] | c |', '| [d] | [e] | f |'))
    expect(press(context.editor, key)).toBe(true)
    expect(notationOf(context)).toBe(notation('| [_] | [_] | c |', '| [_] | [_] | f |'))
  })

  it('セルの中身を消した後の Undo で中身とセルの範囲の選択が戻り、Redo で消える', () => {
    const context = mountNotation(notation('| [@a] | [#b] | c |'))
    const before = notationOf(context)
    expect(press(context.editor, 'Backspace')).toBe(true)
    const after = notationOf(context)
    context.store.undo()
    expect(notationOf(context)).toBe(before)
    context.store.redo()
    expect(notationOf(context)).toBe(after)
  })

  it.each([
    ['Backspace', 'start', 'c1-2'],
    ['Mod-Backspace', 'start', 'c1-2'],
    ['Delete', 'end', 'c1-1'],
    ['Mod-Delete', 'end', 'c1-1'],
  ] as const)('%s（セルの %s）は、隣のセルと結合せず、何もしない', (key, edge, cellId) => {
    const context = mountNotation(notation('| a | b |', '| c | d |'))
    if (edge === 'start') placeCursorAtCellStart(context.editor, cellId)
    else placeCursorAtCellEnd(context.editor, cellId)
    const isMod = key.startsWith('Mod-')
    expectUnchanged(context.editor, () => {
      expect(press(context.editor, key.replace('Mod-', ''), { ctrlKey: isMod })).toBe(true)
    })
  })

  it('表の最初のセルの先頭の Backspace も、表の前の段落と結合しない', () => {
    const context = mountEditor(documentWithBody([paragraph('p', 'xy'), tableOf('| a | b |')]))
    placeCursorAtCellStart(context.editor, 'c1-1')
    expectUnchanged(context.editor, () => {
      expect(press(context.editor, 'Backspace')).toBe(true)
    })
  })

  it('セルの先頭がリストの項目なら、リストの規則（1 段上げる）を先に当てる', () => {
    const context = mountEditor(
      documentWithTable({
        type: 'table',
        id: 't',
        rows: [
          {
            id: 'r',
            cells: [
              { id: 'c1', children: [paragraph('p1', 'a')] },
              {
                id: 'c2',
                children: [{ type: 'bulletList', id: 'l', items: [{ id: 'i', children: [paragraph('p2', 'b')] }] }],
              },
            ],
          },
        ],
      }),
    )
    placeCursorAtCellStart(context.editor, 'c2')
    expect(press(context.editor, 'Backspace')).toBe(true)
    context.store.flush()
    expect(firstTable(context.store.getSnapshot().document).rows[0]?.cells[1]?.children).toEqual([paragraph('p2', 'b')])
  })

  it('セルの先頭が引用なら、引用の規則（段落を引用から出す）を先に当てる', () => {
    const context = mountEditor(
      documentWithTable({
        type: 'table',
        id: 't',
        rows: [
          {
            id: 'r',
            cells: [
              { id: 'c1', children: [paragraph('p1', 'a')] },
              { id: 'c2', children: [{ type: 'blockquote', id: 'q', children: [paragraph('p2', 'b')] }] },
            ],
          },
        ],
      }),
    )
    placeCursorAtCellStart(context.editor, 'c2')
    expect(press(context.editor, 'Backspace')).toBe(true)
    context.store.flush()
    expect(firstTable(context.store.getSnapshot().document).rows[0]?.cells[1]?.children).toEqual([paragraph('p2', 'b')])
  })

  it('セルのただ 1 つのブロックが空の見出しなら、先頭の Backspace で `id` を保ったまま段落にする', () => {
    // 空の見出しは読み込むと段落になる（正規形）ので、エディタの中で段落を見出しに替える
    const context = mountNotation(notation('| a | _ |'))
    placeCursorAtCellStart(context.editor, 'c1-2')
    const { heading } = context.editor.schema.nodes
    if (heading === undefined) throw new Error('見出しのノードが無い')
    const { $from } = context.editor.state.selection
    context.editor.view.dispatch(
      context.editor.state.tr.setBlockType($from.pos, $from.pos, heading, { id: 'h', level: 1 }),
    )
    expect(context.editor.state.selection.$from.parent.type.name).toBe('heading')
    expect(press(context.editor, 'Backspace')).toBe(true)
    const { parent } = context.editor.state.selection.$from
    expect(parent.type.name).toBe('paragraph')
    expect(parent.attrs.id).toBe('h')
    expect(currentCellId(context.editor)).toBe('c1-2')
  })

  it('表の直後の段落の先頭の Backspace は、最後のセルの末尾へカーソルを移し、表も段落も変えない', () => {
    const context = mountEditor(documentWithBody([tableOf('| a | b |', '| c | de |'), paragraph('p', 'xy')]))
    context.editor.commands.setTextSelection(context.editor.state.doc.content.size - 3)
    expect(context.editor.state.selection.$from.parent.attrs.id).toBe('p')
    const { doc } = context.editor.state
    expect(press(context.editor, 'Backspace')).toBe(true)
    expect(context.editor.state.doc.eq(doc)).toBe(true)
    expectCursorAt(context.editor, 'c2-2', 'end')
  })

  it('最後の行がセルの無い行でも、文書の順で最後のセルへ移る', () => {
    const context = mountEditor(documentWithBody([tableOf('| a | b |', '| ^ | ^ |'), paragraph('p', 'xy')]))
    context.editor.commands.setTextSelection(context.editor.state.doc.content.size - 3)
    expect(press(context.editor, 'Backspace')).toBe(true)
    expectCursorAt(context.editor, 'c1-2', 'end')
  })

  it('最後のセルの末尾が数式なら、数式の直後へ移る', () => {
    const context = mountEditor(
      documentWithBody([
        {
          type: 'table',
          id: 't',
          rows: [
            {
              id: 'r',
              cells: [
                {
                  id: 'c1',
                  children: [
                    {
                      type: 'paragraph',
                      id: 'p1',
                      children: [
                        { type: 'text', text: 'a' },
                        { type: 'math', id: 'm', syntax: 'typst', src: 'x' },
                      ],
                    },
                  ],
                },
              ],
            },
          ],
        },
        paragraph('p', 'xy'),
      ]),
    )
    context.editor.commands.setTextSelection(context.editor.state.doc.content.size - 3)
    expect(press(context.editor, 'Backspace')).toBe(true)
    expectCursorAt(context.editor, 'c1', 'end')
    expect(context.editor.state.selection.$from.nodeBefore?.type.name).toBe('math')
  })

  it('最後のセルの末尾が編集できないブロックなら、そのブロックを選ぶ', () => {
    const context = mountEditor(
      documentWithBody([
        {
          type: 'table',
          id: 't',
          rows: [
            { id: 'r', cells: [{ id: 'c1', children: [paragraph('p1', 'a'), { type: 'horizontalRule', id: 'hr' }] }] },
          ],
        },
        paragraph('p', 'xy'),
      ]),
    )
    context.editor.commands.setTextSelection(context.editor.state.doc.content.size - 3)
    expect(press(context.editor, 'Backspace')).toBe(true)
    const { selection } = context.editor.state
    expect(selection).toBeInstanceOf(NodeSelection)
    expect(selection instanceof NodeSelection ? selection.node.attrs.id : '').toBe('hr')
  })

  it('表の直後の空の段落の先頭の Backspace は、表へ移り、空の段落は消える', () => {
    const context = mountNotation(notation('| a | *b |'))
    const documentBefore = context.store.getSnapshot().document
    // 表の後ろに空の段落を作る（文書の末尾の表から、矢印で後ろへ出る）
    expect(press(context.editor, 'ArrowRight')).toBe(true)
    expect(topLevelTypes(context.editor)).toEqual(['table', 'paragraph'])
    expect(context.editor.state.selection.$from.parent.content.size).toBe(0)
    expect(press(context.editor, 'Backspace')).toBe(true)
    expectCursorAt(context.editor, 'c1-2', 'end')
    expect(topLevelTypes(context.editor)).toEqual(['table'])
    context.store.flush()
    expect(context.store.getSnapshot().document).toEqual(documentBefore)
    expect(context.store.getSnapshot().canUndo).toBe(false)
  })

  it('表の直後の引用の先頭の Backspace は、引用を変えずに表へ移る', () => {
    const context = mountEditor(
      documentWithBody([tableOf('| a | b |'), { type: 'blockquote', id: 'q', children: [paragraph('p', 'xy')] }]),
    )
    context.editor.commands.setTextSelection(context.editor.state.doc.content.size - 4)
    expect(context.editor.state.selection.$from.parent.attrs.id).toBe('p')
    const { doc } = context.editor.state
    expect(press(context.editor, 'Backspace')).toBe(true)
    expect(context.editor.state.doc.eq(doc)).toBe(true)
    expectCursorAt(context.editor, 'c1-2', 'end')
  })

  it('表の直後のリストの最初の項目の先頭では、リストの規則を先に当て、次の Backspace で表へ移る', () => {
    const context = mountEditor(
      documentWithBody([
        tableOf('| a | b |'),
        { type: 'bulletList', id: 'l', items: [{ id: 'i', children: [paragraph('p', 'xy')] }] },
      ]),
    )
    context.editor.commands.setTextSelection(context.editor.state.doc.content.size - 5)
    expect(context.editor.state.selection.$from.parent.attrs.id).toBe('p')
    expect(press(context.editor, 'Backspace')).toBe(true)
    expect(topLevelTypes(context.editor)).toEqual(['table', 'paragraph'])
    expect(press(context.editor, 'Backspace')).toBe(true)
    expectCursorAt(context.editor, 'c1-2', 'end')
    expect(topLevelTypes(context.editor)).toEqual(['table', 'paragraph'])
  })

  it('表の直前の段落の末尾の Delete は、最初のセルの先頭へカーソルを移し、表も段落も変えない', () => {
    const context = mountEditor(documentWithBody([paragraph('p', 'xy'), tableOf('| ab | c |')]))
    context.editor.commands.setTextSelection(3)
    const { doc } = context.editor.state
    expect(press(context.editor, 'Delete')).toBe(true)
    expect(context.editor.state.doc.eq(doc)).toBe(true)
    expectCursorAt(context.editor, 'c1-1', 'start')
  })

  it('最初のセルの先頭が編集できないブロックなら、Delete でそのブロックを選ぶ', () => {
    const context = mountEditor(
      documentWithBody([
        paragraph('p', 'xy'),
        {
          type: 'table',
          id: 't',
          rows: [
            { id: 'r', cells: [{ id: 'c1', children: [{ type: 'horizontalRule', id: 'hr' }, paragraph('p1', 'a')] }] },
          ],
        },
      ]),
    )
    context.editor.commands.setTextSelection(3)
    expect(press(context.editor, 'Delete')).toBe(true)
    const { selection } = context.editor.state
    expect(selection).toBeInstanceOf(NodeSelection)
    expect(selection instanceof NodeSelection ? selection.node.attrs.id : '').toBe('hr')
  })

  it('IME の打鍵（isComposing）の Backspace では、セルの範囲の選択の中身を消さない', () => {
    const context = mountNotation(notation('| [a] | [b] |'))
    press(context.editor, 'Backspace', { isComposing: true })
    context.store.flush()
    expect(firstTable(context.store.getSnapshot().document).rows[0]?.cells.map((cell) => cell.children)).toEqual([
      [paragraph('p1-1', 'a')],
      [paragraph('p1-2', 'b')],
    ])
  })
})

describe('セルの範囲の選択での入力と貼り付け', () => {
  /** 2 行 2 列の全部を、右下から左上へ選ぶ（起点が右下） */
  const mountAllSelected = (): MountedTableEditor => mountNotation(notation('| [#ab] | [cd] |', '| [ef] | [@gh] |'))

  const expectOtherCellsKept = (context: MountedTableEditor): void => {
    context.store.flush()
    const cells = firstTable(context.store.getSnapshot().document).rows.flatMap((row) => row.cells)
    expect(cells.slice(1).map((cell) => cell.children)).toEqual([
      [paragraph('p1-2', 'cd')],
      [paragraph('p2-1', 'ef')],
      [paragraph('p2-2', 'gh')],
    ])
  }

  it.each([
    ['文字のキー', 'x', {}],
    ['IME の打鍵（Process）', 'Process', {}],
    ['IME の打鍵（Unidentified。Android の Chrome）', 'Unidentified', {}],
  ] as const)('%s の keydown で、選択を左上のセルの中身の末尾のカーソルにし、キーは止めない', (_name, key, init) => {
    const context = mountAllSelected()
    expect(press(context.editor, key, init)).toBe(false)
    expectCursorAt(context.editor, 'c1-1', 'end')
    expectOtherCellsKept(context)
  })

  it.each([
    ['Ctrl+文字（ショートカット）', 'c', { ctrlKey: true }],
    ['修飾キーだけ', 'Shift', { shiftKey: true }],
  ] as const)('%s の keydown では、セルの範囲の選択を変えない', (_name, key, init) => {
    const context = mountAllSelected()
    press(context.editor, key, init)
    expect(context.editor.state.selection).toBeInstanceOf(CellSelection)
  })

  it('beforeinput の文字の入力は、左上のセルの中身の末尾に入れ、ほかのセルの中身を消さない', () => {
    const context = mountAllSelected()
    const event = new InputEvent('beforeinput', { inputType: 'insertText', data: 'x', bubbles: true, cancelable: true })
    context.editor.view.dom.dispatchEvent(event)
    expect(event.defaultPrevented).toBe(true)
    expectCursorAt(context.editor, 'c1-1', 'end')
    context.store.flush()
    expect(firstTable(context.store.getSnapshot().document).rows[0]?.cells[0]?.children).toEqual([
      paragraph('p1-1', 'abx'),
    ])
    expectOtherCellsKept(context)
  })

  it('beforeinput の IME の変換の文字（insertCompositionText）では、選択を左上のセルのカーソルにする', () => {
    const context = mountAllSelected()
    context.editor.view.dom.dispatchEvent(
      new InputEvent('beforeinput', { inputType: 'insertCompositionText', data: 'x', bubbles: true }),
    )
    expectCursorAt(context.editor, 'c1-1', 'end')
    expectOtherCellsKept(context)
  })

  it('DOM の変更から来た文字の入力（handleTextInput）も、左上のセルの末尾に入れる', () => {
    const context = mountAllSelected()
    const { view } = context.editor
    const { from, to } = view.state.selection
    expect(view.someProp('handleTextInput', (handle) => handle(view, from, to, 'x', () => view.state.tr))).toBe(true)
    context.store.flush()
    expect(firstTable(context.store.getSnapshot().document).rows[0]?.cells[0]?.children).toEqual([
      paragraph('p1-1', 'abx'),
    ])
    expectOtherCellsKept(context)
  })

  it('表でない中身の貼り付けは、左上のセルの中身の末尾に貼り、ほかのセルの中身を消さない', () => {
    const context = mountAllSelected()
    context.editor.view.pasteText('xy')
    context.store.flush()
    expect(firstTable(context.store.getSnapshot().document).rows[0]?.cells[0]?.children).toEqual([
      paragraph('p1-1', 'abxy'),
    ])
    expectOtherCellsKept(context)
    expect(currentCellId(context.editor)).toBe('c1-1')
  })

  it('左上のセルに文字を打てる位置が無ければ、セルの末尾に空の段落を作ってカーソルを置く', () => {
    const context = mountEditor(
      documentWithTable({
        type: 'table',
        id: 't',
        rows: [
          {
            id: 'r',
            cells: [
              { id: 'c1', children: [{ type: 'horizontalRule', id: 'hr' }] },
              { id: 'c2', children: [paragraph('p2', 'b')] },
            ],
          },
        ],
      }),
    )
    const { doc } = context.editor.state
    context.editor.view.dispatch(
      context.editor.state.tr.setSelection(CellSelection.create(doc, findCellPos(doc, 'c1'), findCellPos(doc, 'c2'))),
    )
    expect(press(context.editor, 'x')).toBe(false)
    const { selection } = context.editor.state
    expect(selection).toBeInstanceOf(TextSelection)
    expect(currentCellId(context.editor)).toBe('c1')
    expect(selection.$from.parent.type.name).toBe('paragraph')
    expect(selection.$from.index(selection.$from.depth - 1)).toBe(1)
  })

  it('Enter は、先に選択を左上のセルの末尾のカーソルにしてから、文書の直下と同じく段落を分ける', () => {
    const context = mountAllSelected()
    expect(press(context.editor, 'Enter')).toBe(true)
    const cellPos = findCellPos(context.editor.state.doc, 'c1-1')
    expect(context.editor.state.doc.nodeAt(cellPos)?.childCount).toBe(2)
    expect(currentCellId(context.editor)).toBe('c1-1')
    expectOtherCellsKept(context)
  })
})

describe('Enter・Shift+Enter・Mod+A はセルの中でも文書の直下と同じ', () => {
  it('Enter は、セルの中の段落を分ける（セルを分けず、表を抜けない）', () => {
    const context = mountNotation(notation('| ab | c |'))
    context.editor.commands.setTextSelection((cellTextBounds(context.editor.state.doc, 'c1-1')?.start ?? 0) + 1)
    expect(press(context.editor, 'Enter')).toBe(true)
    context.store.flush()
    const table = firstTable(context.store.getSnapshot().document)
    expect(
      table.rows[0]?.cells[0]?.children.map((block) => (isBlock(block, 'paragraph') ? block.children : [])),
    ).toEqual([[{ type: 'text', text: 'a' }], [{ type: 'text', text: 'b' }]])
    expect(table.rows[0]?.cells).toHaveLength(2)
    expect(currentCellId(context.editor)).toBe('c1-1')
  })

  it('Shift+Enter は、セルの中の段落に改行を入れる', () => {
    const context = mountNotation(notation('| ab | c |'))
    context.editor.commands.setTextSelection((cellTextBounds(context.editor.state.doc, 'c1-1')?.start ?? 0) + 1)
    expect(press(context.editor, 'Enter', { shiftKey: true })).toBe(true)
    context.store.flush()
    expect(firstTable(context.store.getSnapshot().document).rows[0]?.cells[0]?.children).toEqual([
      {
        type: 'paragraph',
        id: 'p1-1',
        children: [{ type: 'text', text: 'a' }, { type: 'hardBreak' }, { type: 'text', text: 'b' }],
      },
    ])
  })

  it('Mod+A は、セルの中でも文書全体を選ぶ', () => {
    const context = mountEditor(documentWithBody([paragraph('p', 'xy'), tableOf('| *a | b |')]))
    placeCursorAtCellEnd(context.editor, 'c1-1')
    press(context.editor, 'a', { ctrlKey: true })
    const { selection } = context.editor.state
    expect(selection).toBeInstanceOf(AllSelection)
  })
})

describe('IME の変換中と修飾キー', () => {
  it('IME の変換中（view.composing）は、矢印・Shift+矢印・Backspace・Delete・文字のキーを扱わない', () => {
    for (const [key, init] of [
      ['ArrowRight', {}],
      ['ArrowRight', { shiftKey: true }],
      ['Backspace', {}],
      ['Delete', {}],
      ['x', {}],
    ] as const) {
      destroyMountedEditors()
      const context = mountNotation(notation('| [a] | [b] |'))
      vi.spyOn(context.editor.view, 'composing', 'get').mockReturnValue(true)
      expectUnchanged(context.editor, () => {
        expect(press(context.editor, key, init)).toBe(false)
      })
    }
  })

  it('IME の打鍵（isComposing の keydown）の矢印は、セルの端でも扱わない', () => {
    const context = mountNotation(notation('| *a | b |'))
    expectUnchanged(context.editor, () => {
      expect(press(context.editor, 'ArrowRight', { isComposing: true })).toBe(false)
    })
  })

  it.each([{ ctrlKey: true }, { altKey: true }, { metaKey: true }])(
    '修飾キー付きの矢印（%o）は、セルの端でも扱わない',
    (init) => {
      const context = mountNotation(notation('| *a | b |'))
      expectUnchanged(context.editor, () => {
        expect(press(context.editor, 'ArrowRight', init)).toBe(false)
      })
    },
  )
})

describe('最後のセルの Tab で足した行の履歴（#382 からの申し送り）', () => {
  it('直前に打った文字と、Tab で足した行は、別の Undo の段になる', () => {
    const context = mountNotation(notation('| a | *b |'))
    context.editor.commands.insertContent('x')
    expect(press(context.editor, 'Tab')).toBe(true)
    context.store.flush()
    expect(firstTable(context.store.getSnapshot().document).rows).toHaveLength(2)

    context.store.undo()
    const table = firstTable(context.store.getSnapshot().document)
    expect(table.rows).toHaveLength(1)
    expect(table.rows[0]?.cells[1]?.children).toEqual([paragraph('p1-2', 'bx')])
    context.store.undo()
    expect(firstTable(context.store.getSnapshot().document).rows[0]?.cells[1]?.children).toEqual([
      paragraph('p1-2', 'b'),
    ])
  })

  it('Tab で行を足した直後に打った文字も、別の Undo の段になる', () => {
    const context = mountNotation(notation('| a | *b |'))
    expect(press(context.editor, 'Tab')).toBe(true)
    context.editor.commands.insertContent('y')
    context.store.flush()
    context.store.undo()
    const table = firstTable(context.store.getSnapshot().document)
    expect(table.rows).toHaveLength(2)
    expect(table.rows[1]?.cells[0]?.children).toEqual([])
  })

  it('最後のセルでないセルの Tab（行を足さない移動）は、打った文字を別の段にしない', () => {
    const context = mountNotation(notation('| *a | b |'))
    context.editor.commands.insertContent('x')
    expect(press(context.editor, 'Tab')).toBe(true)
    expect(context.store.getSnapshot().canUndo).toBe(false)
  })
})

describe('PR #454 のレビューの指摘', () => {
  it('セルの中でコピーした文字（表の文脈に包まれた中身）を、セルの範囲の選択に貼っても、ほかのセルの中身を消さない', () => {
    const context = mountNotation(notation('| [#ab] | [cd] |', '| [ef] | [@gh] |'))
    const { view } = context.editor
    // セルの中の文字だけをコピーすると、ProseMirror は表・行・セルの文脈ごとの中身（両端が開いた slice）を作る
    const bounds = cellTextBounds(view.state.doc, 'c2-1')
    const slice = view.state.doc.slice(bounds?.start ?? 0, bounds?.end ?? 0, true)
    expect(slice.openStart).toBeGreaterThan(2)
    const isHandled = view.someProp('handlePaste', (handle) =>
      handle(view, new Event('paste') as ClipboardEvent, slice),
    )
    expect(isHandled).toBe(true)
    context.store.flush()
    expect(firstTable(context.store.getSnapshot().document).rows[0]?.cells[0]?.children).toEqual([
      paragraph('p1-1', 'abef'),
    ])
    expect(
      firstTable(context.store.getSnapshot().document)
        .rows.flatMap((row) => row.cells)
        .slice(1)
        .map((cell) => cell.children),
    ).toEqual([[paragraph('p1-2', 'cd')], [paragraph('p2-1', 'ef')], [paragraph('p2-2', 'gh')]])
  })

  it.each([
    ['行の最後のセルの末尾の Shift+右', 'c1-2', 'end', 'ArrowRight'],
    ['行の最初のセルの先頭の Shift+左', 'c2-1', 'start', 'ArrowLeft'],
  ] as const)(
    '%s は、隣のセルが無いので選択を変えず、キーを止める（セルをまたぐ文字の選択にしない）',
    (_name, cellId, edge, key) => {
      const context = mountNotation(notation('| a | b |', '| c | d |'))
      if (edge === 'start') placeCursorAtCellStart(context.editor, cellId)
      else placeCursorAtCellEnd(context.editor, cellId)
      expectUnchanged(context.editor, () => {
        expect(press(context.editor, key, { shiftKey: true })).toBe(true)
      })
    },
  )

  it('別のセルにまたがる文字の選択（ブラウザの既定の選択など）は、両端のセルの範囲の選択にする', () => {
    const context = mountNotation(notation('| ab | c |', '| d | ef |'))
    const { doc } = context.editor.state
    const from = (cellTextBounds(doc, 'c1-1')?.start ?? 0) + 1
    const to = (cellTextBounds(doc, 'c2-2')?.start ?? 0) + 1
    context.editor.view.dispatch(context.editor.state.tr.setSelection(TextSelection.create(doc, from, to)))
    expect(notationOf(context)).toBe(notation('| [@ab] | [c] |', '| [d] | [#ef] |'))
    // 消しても、表の形と中身の無いセルは残る
    expect(press(context.editor, 'Backspace')).toBe(true)
    expect(notationOf(context)).toBe(notation('| [_] | [_] |', '| [_] | [_] |'))
  })

  it('同じセルの中の文字の選択と、表の外へ伸びる文字の選択は、そのままにする', () => {
    const context = mountEditor(documentWithBody([paragraph('p', 'xy'), tableOf('| ab | c |')]))
    const { doc } = context.editor.state
    const bounds = cellTextBounds(doc, 'c1-1')
    context.editor.view.dispatch(
      context.editor.state.tr.setSelection(TextSelection.create(doc, bounds?.start ?? 0, bounds?.end ?? 0)),
    )
    expect(context.editor.state.selection).toBeInstanceOf(TextSelection)
    context.editor.view.dispatch(context.editor.state.tr.setSelection(TextSelection.create(doc, 1, bounds?.end ?? 0)))
    expect(context.editor.state.selection).toBeInstanceOf(TextSelection)
  })

  /** AltGr（AltGraph）の状態を指定して keydown を送る */
  const pressWithAltGraph = (editor: Editor, key: string, init: KeyboardEventInit, isAltGraph: boolean): boolean => {
    const event = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...init })
    Object.defineProperty(event, 'getModifierState', {
      value: (name: string) => name === 'AltGraph' && isAltGraph,
    })
    editor.view.dom.dispatchEvent(event)
    return event.defaultPrevented
  }

  it('Ctrl+Alt のショートカット（AltGr でない）では、セルの範囲の選択を変えない', () => {
    const context = mountNotation(notation('| [a] | [b] |'))
    pressWithAltGraph(context.editor, '1', { ctrlKey: true, altKey: true }, false)
    expect(context.editor.state.selection).toBeInstanceOf(CellSelection)
  })

  it('AltGr の文字は、Ctrl+Alt で来ても文字のキーとして扱う', () => {
    const context = mountNotation(notation('| [a] | [b] |'))
    expect(pressWithAltGraph(context.editor, '@', { ctrlKey: true, altKey: true }, true)).toBe(false)
    expectCursorAt(context.editor, 'c1-1', 'end')
  })

  it.each(['ArrowUp', 'ArrowLeft'])(
    '文書の先頭の表の最初のセルで RawTypst を選んで %s を押すと、表の前に空の段落を作る',
    (key) => {
      const { editor } = mountEditor(
        documentWithTable({
          type: 'table',
          id: 't',
          rows: [{ id: 'r', cells: [{ id: 'c1', children: [{ type: 'rawTypst', id: 'raw', src: '#a' }] }] }],
        }),
      )
      const cellPos = findCellPos(editor.state.doc, 'c1')
      editor.commands.setNodeSelection(cellPos + 1)

      expect(press(editor, key)).toBe(true)
      expect(topLevelTypes(editor)).toEqual(['paragraph', 'table'])
      expect(editor.state.selection.from).toBe(1)
      expect(editor.state.doc.nodeAt(findCellPos(editor.state.doc, 'c1'))?.childCount).toBe(1)
    },
  )

  it.each(['ArrowDown', 'ArrowRight'])(
    '文書の末尾の表の最後のセルの末尾の RawTypst を選んで %s を押すと、セルの中ではなく表の後ろに空の段落を作る',
    (key) => {
      const context = mountEditor(
        documentWithTable({
          type: 'table',
          id: 't',
          rows: [
            {
              id: 'r',
              cells: [
                { id: 'c1', children: [paragraph('p1', 'a')] },
                { id: 'c2', children: [paragraph('p2', 'b'), { type: 'rawTypst', id: 'raw', src: '#a' }] },
              ],
            },
          ],
        }),
      )
      const cellPos = findCellPos(context.editor.state.doc, 'c2')
      context.editor.view.dispatch(
        context.editor.state.tr.setSelection(NodeSelection.create(context.editor.state.doc, cellPos + 1 + 3)),
      )
      expect(
        context.editor.state.selection instanceof NodeSelection && context.editor.state.selection.node.type.name,
      ).toBe('rawTypst')
      setAtLineEdge(context.editor, true)
      expect(press(context.editor, key)).toBe(true)
      expect(topLevelTypes(context.editor)).toEqual(['table', 'paragraph'])
      expect(context.editor.state.selection.$from.depth).toBe(1)
      expect(context.editor.state.doc.nodeAt(cellPos)?.childCount).toBe(2)
    },
  )
})
