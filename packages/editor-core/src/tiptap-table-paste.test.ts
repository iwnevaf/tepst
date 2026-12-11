// @vitest-environment happy-dom
// 初版: Claude Code / Opus 5.5 / 2026-11-28 (#453)
//
// 表のコピーと、表の中への表の貼り付け（04 §4.7.9）。表でない中身をセルの範囲の選択に貼る規則は tiptap-table-editing.test.ts にある。
//
// - コピーと貼り付けは、ProseMirror の実際の `copy` イベント（`DataTransfer` に書いた HTML）と `pasteHTML` を通す。
//   クリップボードの HTML を読み直すので、`transformPasted`（数式の記録。§4.6）も通る。
// - 貼る表は、別のエディタの表のセルの範囲の選択からコピーする。記法の補助は、どちらの表にも同じ `id`（`c1-1` など）を振るので、
//   貼ったセルの中の段落の `id` は、貼る先の段落の `id` と重なることがある（ブロックの id のプラグインが、後ろの側を振り直す）。

import { TextSelection } from '@tiptap/pm/state'
import { CellSelection } from '@tiptap/pm/tables'
import { afterEach, describe, expect, it } from 'vitest'

import { isBlock, isInline } from './ast-nodes'
import {
  cellsById,
  destroyMountedEditors,
  documentWithBody,
  findCellPos,
  firstTable,
  mountEditor,
  mountNotation,
  notation,
  notationOf,
  placeCursorAtCellEnd,
  tableGrid,
} from './test-table-editor'
import { readTableNotation } from './test-table-notation'

import type { MountedTableEditor, Table } from './test-table-editor'
import type { BlockNode } from '@tepst/platform'
import type { Editor } from '@tiptap/core'

afterEach(() => {
  destroyMountedEditors()
})

/** いまの選択で、ProseMirror の実際のコピーのイベントを通し、クリップボードに書いた HTML を返す */
const copySelection = (editor: Editor): string => {
  const clipboardData = new DataTransfer()
  const event = new Event('copy', { bubbles: true, cancelable: true })
  Object.defineProperty(event, 'clipboardData', { value: clipboardData })
  editor.view.dom.dispatchEvent(event)
  expect(event.defaultPrevented).toBe(true)
  return clipboardData.getData('text/html')
}

/** 記法の表を別のエディタに開き、その選択（セルの範囲の選択）をコピーした HTML */
const copyFromNotation = (...lines: string[]): string => copySelection(mountNotation(notation(...lines)).editor)

/** 選択の位置に HTML を貼り、通知待ちの変更を流す */
const paste = (context: MountedTableEditor, html: string): void => {
  context.editor.view.pasteHTML(html)
  context.store.flush()
}

const tableOf = (...lines: string[]): Table => readTableNotation(lines.join('\n')).table

const paragraph = (id: string, text: string): BlockNode => ({
  type: 'paragraph',
  id,
  children: text === '' ? [] : [{ type: 'text', text }],
})

/** 表の `id` をマス目で読む（`tableGrid`）。`new-` で始まる新しい `id` は `new` と書く */
const gridOf = (context: MountedTableEditor): string[][] =>
  tableGrid(firstTable(context.store.getSnapshot().document)).map((row) =>
    row.map((id) => (id.startsWith('new-') ? 'new' : id)),
  )

const selectCells = (editor: Editor, anchorId: string, headId: string): void => {
  const { doc } = editor.state
  editor.view.dispatch(
    editor.state.tr.setSelection(CellSelection.create(doc, findCellPos(doc, anchorId), findCellPos(doc, headId))),
  )
}

describe('コピー: セルの範囲の選択を、選んだセルの矩形の表として書き出す', () => {
  /** クリップボードの HTML の表を、行ごとのセルの文字（結合は `colspan`・`rowspan` を添える）で読む */
  const readHtmlTable = (html: string): string[][] => {
    const template = window.document.createElement('template')
    template.innerHTML = html
    const tables = template.content.querySelectorAll('table')
    expect(tables).toHaveLength(1)
    return Array.from(tables[0]?.querySelectorAll('tr') ?? [], (row) =>
      Array.from(row.querySelectorAll('td, th'), (cell) => {
        const spans = [
          cell.getAttribute('colspan') !== null && cell.getAttribute('colspan') !== '1'
            ? `colspan=${cell.getAttribute('colspan') ?? ''}`
            : '',
          cell.getAttribute('rowspan') !== null && cell.getAttribute('rowspan') !== '1'
            ? `rowspan=${cell.getAttribute('rowspan') ?? ''}`
            : '',
        ]
        return [cell.textContent.trim(), ...spans].filter((part) => part !== '').join(' ')
      }),
    )
  }

  it('選んだ矩形のセルだけを、表として書き出す', () => {
    const html = copyFromNotation('| a | b | c |', '| d | [e] | [f] |', '| g | [h] | [i] |')
    expect(readHtmlTable(html)).toEqual([
      ['e', 'f'],
      ['h', 'i'],
    ])
  })

  it('矩形の外へ伸びる結合したセルは、矩形の中に縮める（左上が矩形の外なら、中身を書き出さない）', () => {
    const { editor } = mountNotation(notation('| a | b | < |', '| c | ^ | ^ |', '| d | e | f |'))
    selectCells(editor, 'c2-1', 'c3-3')
    const html = copySelection(editor)
    // b は 2 行目と 3 行目の外の 1 行目から伸びるので、矩形の中の 1 行ぶんの、中身の無いセルになる
    expect(readHtmlTable(html)).toEqual([
      ['c', 'colspan=2'],
      ['d', 'e', 'f'],
    ])
  })

  it('表の全部のセルを選んでも、表 1 つとして書き出す', () => {
    const html = copyFromNotation('| [a] | [b] |', '| [c] | [d] |')
    expect(readHtmlTable(html)).toEqual([
      ['a', 'b'],
      ['c', 'd'],
    ])
  })
})

describe('貼り付け: 表を表の中に貼ると、左上から、貼る表の大きさの範囲のセルの中身を置き換える', () => {
  it('カーソルのあるセルを左上にして、貼る表の大きさのセルを置き換え、貼った範囲をセルの範囲の選択にする', () => {
    const html = copyFromNotation('| [x] | [y] |')
    const context = mountNotation(notation('| a | b | c |', '| d | *e | f |'))
    paste(context, html)
    expect(notationOf(context)).toBe(notation('| a | b | c |', '| d | [x] | [y] |'))
  })

  it('置き換えたセルは `id` を保ち、ほかのセルと行も `id` を保つ', () => {
    const html = copyFromNotation('| [x] | [y] |')
    const context = mountNotation(notation('| a | b | c |', '| d | *e | f |'))
    paste(context, html)
    expect(gridOf(context)).toEqual([
      ['c1-1', 'c1-2', 'c1-3'],
      ['c2-1', 'c2-2', 'c2-3'],
    ])
    expect(firstTable(context.store.getSnapshot().document).rows.map((row) => row.id)).toEqual(['r1', 'r2'])
  })

  it('セルの範囲の選択に貼るときは、範囲の左上から貼る表の大きさだけを置き換える（範囲に合わせて繰り返さない）', () => {
    const html = copyFromNotation('| [x] |')
    const context = mountNotation(notation('| [@a] | [b] | c |', '| [d] | [#e] | f |'))
    paste(context, html)
    expect(notationOf(context)).toBe(notation('| [x] | b | c |', '| d | e | f |'))
  })

  it('起点が右下のセルの範囲の選択でも、範囲の左上から貼る', () => {
    const html = copyFromNotation('| [x] |')
    const context = mountNotation(notation('| [#a] | [b] | c |', '| [d] | [@e] | f |'))
    paste(context, html)
    expect(notationOf(context)).toBe(notation('| [x] | b | c |', '| d | e | f |'))
  })

  it('表の右と下が足りなければ、行と列を足す（足したセルは中身が無い）', () => {
    const html = copyFromNotation('| [x] | [y] |', '| [z] | [w] |')
    const context = mountNotation(notation('| a | b |', '| c | *d |'))
    paste(context, html)
    expect(notationOf(context)).toBe(notation('| a | b | _ |', '| c | [x] | [y] |', '| _ | [z] | [w] |'))
    expect(gridOf(context)).toEqual([
      ['c1-1', 'c1-2', 'new'],
      ['c2-1', 'c2-2', 'new'],
      ['new', 'new', 'new'],
    ])
  })

  it('右だけが足りなければ、列だけを足す（縦に結合したセルのある行にも足す）', () => {
    const html = copyFromNotation('| [x] | [y] |')
    const context = mountNotation(notation('| a | *b |', '| ^ | c |'))
    paste(context, html)
    expect(notationOf(context)).toBe(notation('| a | [x] | [y] |', '| ^ | c | _ |'))
  })

  it('貼る表の結合は、そのまま貼る', () => {
    const html = copyFromNotation('| [x] | < |', '| [y] | [z] |')
    const context = mountNotation(notation('| *a | b | c |', '| d | e | f |', '| g | h | i |'))
    paste(context, html)
    expect(notationOf(context)).toBe(notation('| [x] | < | c |', '| [y] | [z] | f |', '| g | h | i |'))
    // 貼ったセルの左上のマスにあったセルが `id` を保ち、結合で覆われたセル（b）は無くなる
    expect(gridOf(context)).toEqual([
      ['c1-1', 'c1-1', 'c1-3'],
      ['c2-1', 'c2-2', 'c2-3'],
      ['c3-1', 'c3-2', 'c3-3'],
    ])
  })

  it('貼る先の範囲の中に収まる結合したセルは、貼る表の形で置き換える', () => {
    const html = copyFromNotation('| [x] | [y] |', '| [z] | [w] |')
    const context = mountNotation(notation('| *a | < | c |', '| ^ | ^ | f |'))
    paste(context, html)
    expect(notationOf(context)).toBe(notation('| [x] | [y] | c |', '| [z] | [w] | f |'))
    expect(gridOf(context)).toEqual([
      ['c1-1', 'new', 'c1-3'],
      ['new', 'new', 'c2-3'],
    ])
  })

  it('範囲が結合したセルの一部にかかるなら、先にそのセルを分割する（左上が範囲の外なら、そのセルは中身を保つ）', () => {
    const html = copyFromNotation('| [x] | [y] |')
    const context = mountNotation(notation('| a | b |', '| *c | ^ |'))
    paste(context, html)
    expect(notationOf(context)).toBe(notation('| a | b |', '| [x] | [y] |'))
    expect(gridOf(context)).toEqual([
      ['c1-1', 'c1-2'],
      ['c2-1', 'new'],
    ])
  })

  it('範囲が結合したセルの一部にかかり、その左上が範囲の中なら、分割したほかの位置は中身の無いセルになる', () => {
    const html = copyFromNotation('| [x] |', '| [y] |')
    const context = mountNotation(notation('| a | *b | c |', '| d | e | < |'))
    paste(context, html)
    expect(notationOf(context)).toBe(notation('| a | [x] | c |', '| d | [y] | _ |'))
    expect(gridOf(context)).toEqual([
      ['c1-1', 'c1-2', 'c1-3'],
      ['c2-1', 'c2-2', 'new'],
    ])
  })

  it('範囲の外へ横に伸びる結合したセルも、先に分割する', () => {
    const html = copyFromNotation('| [x] |')
    const context = mountNotation(notation('| *a | < | b |'))
    paste(context, html)
    expect(notationOf(context)).toBe(notation('| [x] | _ | b |'))
  })

  it('表の見出し行・見出し列の数は変えず、貼る表の見出しは読まない', () => {
    const html = copyFromNotation('headerRows=1', 'headerColumns=1', '| [x] | [y] |', '| [z] | [w] |')
    const context = mountNotation(notation('| a | b |', '| c | *d |'))
    paste(context, html)
    const table = firstTable(context.store.getSnapshot().document)
    expect(table.headerRows ?? 0).toBe(0)
    expect(table.headerColumns ?? 0).toBe(0)
  })

  it('見出し行のある表では、見出し行の数を保ったまま、行を足す', () => {
    const html = copyFromNotation('| [x] |', '| [y] |', '| [z] |')
    const context = mountNotation(notation('headerRows=1', '| *a | b |', '| c | d |'))
    paste(context, html)
    expect(notationOf(context)).toBe(notation('headerRows=1', '| [x] | b |', '| [y] | d |', '| [z] | _ |'))
  })

  it('見出し行の外へはみ出す縦の結合は、見出し行の最後の行までに縮め、空いたマスを中身の無いセルにする（ほかのセルは動かさない）', () => {
    const html = copyFromNotation('| [x] | [y] |', '| ^ | [z] |')
    const context = mountNotation(notation('headerRows=1', '| *a | b |', '| c | d |'))
    paste(context, html)
    expect(notationOf(context)).toBe(notation('headerRows=1', '| [x] | [y] |', '| [_] | [z] |'))
    // 空いたマスに置いたセルも、そのマスにあったセルの `id` を保つ（中身を置き換えたセルと同じ扱い。PR #458 のレビュー）
    expect(gridOf(context)).toEqual([
      ['c1-1', 'c1-2'],
      ['c2-1', 'c2-2'],
    ])
  })

  it('見出し列のある表に、行・列を足して貼っても、見出し列の数を保つ', () => {
    const html = copyFromNotation('| [x] | [y] |', '| [z] | [w] |')
    const context = mountNotation(notation('headerColumns=1', '| a | b |', '| c | *d |'))
    paste(context, html)
    expect(notationOf(context)).toBe(
      notation('headerColumns=1', '| a | b | _ |', '| c | [x] | [y] |', '| _ | [z] | [w] |'),
    )
  })

  it.each([
    [
      '表の下へはみ出す縦の結合は、最後の行までに縮める',
      '<table><tr><td rowspan="3">x</td><td>y</td></tr><tr><td>z</td></tr></table>',
      ['| [x] | [y] | c |', '| ^ | [z] | f |', '| g | h | i |'],
    ],
    [
      '幅の足りない行には、中身の無いセルを足す',
      '<table><tr><td>x</td><td>y</td></tr><tr><td>z</td></tr></table>',
      ['| [x] | [y] | c |', '| [z] | [_] | f |', '| g | h | i |'],
    ],
    [
      '上から縦に結合したセルと重なる横の結合は、重ならない幅まで縮める',
      '<table><tr><td>p</td><td rowspan="2">q</td></tr><tr><td colspan="2">z</td></tr></table>',
      ['| [p] | [#q] | c |', '| [z] | ^ | f |', '| g | h | i |'],
    ],
  ])('貼る表の形は §4.7.4 の正規化と同じ置き方で読む: %s', (_name, html, expected) => {
    const context = mountNotation(notation('| *a | b | c |', '| d | e | f |', '| g | h | i |'))
    paste(context, html)
    expect(notationOf(context)).toBe(notation(...expected))
  })

  it('外のアプリの HTML の表も、同じく置き換える', () => {
    const context = mountNotation(notation('| *a | b |', '| c | d |'))
    paste(context, '<table><tbody><tr><td>x</td><td>y</td></tr></tbody></table>')
    expect(notationOf(context)).toBe(notation('| [x] | [y] |', '| c | d |'))
  })

  it('外のアプリの、見出しのセル（th）のある HTML の表も、見出しを読まずに置き換える', () => {
    const context = mountNotation(notation('| a | b |', '| *c | d |'))
    paste(context, '<table><thead><tr><th>x</th><th>y</th></tr></thead></table>')
    expect(notationOf(context)).toBe(notation('| a | b |', '| [x] | [y] |'))
    expect(firstTable(context.store.getSnapshot().document).headerRows ?? 0).toBe(0)
  })

  it('セルの中の段落の中ほどにカーソルがあっても、そのセルから貼る', () => {
    const html = copyFromNotation('| [x] |')
    const context = mountNotation(notation('| abc | d |'))
    const { doc } = context.editor.state
    context.editor.view.dispatch(context.editor.state.tr.setSelection(TextSelection.create(doc, 5)))
    paste(context, html)
    expect(notationOf(context)).toBe(notation('| [x] | d |'))
  })

  it('表が文書の先頭でなく、リストの項目の中にあっても、同じく置き換える', () => {
    const html = copyFromNotation('| [x] | [y] |')
    const list: BlockNode = {
      type: 'bulletList',
      id: 'l',
      items: [{ id: 'i', children: [paragraph('pi', 'item'), tableOf('| a | b |', '| c | d |')] }],
    }
    const context = mountEditor(documentWithBody([paragraph('p', 'before'), list]))
    placeCursorAtCellEnd(context.editor, 'c2-1')
    paste(context, html)
    const [, block] = context.store.getSnapshot().document.body
    if (block === undefined || !isBlock(block, 'bulletList')) throw new Error('リストが無い')
    const table = block.items[0]?.children[1]
    if (table === undefined || !isBlock(table, 'table')) throw new Error('表が無い')
    expect(tableGrid(table)).toEqual([
      ['c1-1', 'c1-2'],
      ['c2-1', 'c2-2'],
    ])
    expect(cellsById(table).get('c2-2')?.children[0]).toMatchObject({ children: [{ type: 'text', text: 'y' }] })
  })

  it('同じ表の中でコピーして貼ると、元のセルと段落は `id` を保ち、貼った段落に新しい `id` を振る', () => {
    const context = mountNotation(notation('| [a] | [b] |', '| c | d |'))
    const html = copySelection(context.editor)
    placeCursorAtCellEnd(context.editor, 'c2-1')
    paste(context, html)
    expect(notationOf(context)).toBe(notation('| a | b |', '| [a] | [b] |'))
    const table = firstTable(context.store.getSnapshot().document)
    const cells = cellsById(table)
    expect(cells.get('c1-1')?.children).toEqual([paragraph('p1-1', 'a')])
    expect(cells.get('c1-2')?.children).toEqual([paragraph('p1-2', 'b')])
    const pastedIds = ['c2-1', 'c2-2'].map((id): unknown => cells.get(id)?.children[0]?.id)
    expect(pastedIds.every((id) => typeof id === 'string' && id.startsWith('new-'))).toBe(true)
  })

  it('貼った後の Undo で、貼る前の文書と選択に戻り、Redo で貼った後に戻る（1 つの段）', () => {
    const html = copyFromNotation('| [x] | [y] |', '| [z] | [w] |')
    const context = mountNotation(notation('| a | b |', '| c | *d |'))
    const before = notationOf(context)
    paste(context, html)
    const after = notationOf(context)
    context.store.undo()
    expect(notationOf(context)).toBe(before)
    context.store.redo()
    expect(notationOf(context)).toBe(after)
  })

  it('貼る直前に打った文字とは、別の Undo の段になる（表の command と同じ）', () => {
    const html = copyFromNotation('| [x] |')
    const context = mountNotation(notation('| a | *b |'))
    context.editor.commands.insertContent('q')
    paste(context, html)
    context.store.undo()
    expect(notationOf(context)).toBe(notation('| a | *bq |'))
    context.store.undo()
    expect(notationOf(context)).toBe(notation('| a | *b |'))
  })
})

describe('貼り付け: 表の外と、数式の記録', () => {
  it('表を表の外に貼ると、新しい表になる', () => {
    const html = copyFromNotation('| [x] | [y] |')
    const context = mountEditor(documentWithBody([paragraph('p', 'ab')]))
    context.editor.view.dispatch(
      context.editor.state.tr.setSelection(TextSelection.create(context.editor.state.doc, 3)),
    )
    paste(context, html)
    const tables = context.store.getSnapshot().document.body.filter((block) => isBlock(block, 'table'))
    expect(tables).toHaveLength(1)
  })

  it('セルの中の数式は、表を貼っても、コピーしたときの属性を戻し、元の数式は `id` を保つ（§4.6）', () => {
    const math = { type: 'math', id: 'm', src: ' x ^ 2 ', syntax: 'latex-gui' } as const
    const source = tableOf('| a | b |')
    const [row] = source.rows
    const [cell] = row?.cells ?? []
    if (row === undefined || cell === undefined) throw new Error('表が無い')
    const table: Table = {
      ...source,
      rows: [
        {
          ...row,
          cells: [{ ...cell, children: [{ type: 'paragraph', id: 'pm', children: [math] }] }, ...row.cells.slice(1)],
        },
      ],
    }
    const context = mountEditor(documentWithBody([table]))
    selectCells(context.editor, 'c1-1', 'c1-1')
    const html = copySelection(context.editor)
    placeCursorAtCellEnd(context.editor, 'c1-2')
    paste(context, html)
    const cells = cellsById(firstTable(context.store.getSnapshot().document))
    const mathIn = (id: string) => {
      const [block] = cells.get(id)?.children ?? []
      if (block === undefined || !isBlock(block, 'paragraph')) return undefined
      return block.children.find((inline) => isInline(inline, 'math'))
    }
    expect(mathIn('c1-1')).toEqual(math)
    const pasted = mathIn('c1-2')
    expect(pasted).toMatchObject({ type: 'math', src: math.src, syntax: math.syntax })
    expect(pasted?.type === 'math' ? pasted.id : undefined).not.toBe('m')
  })
})
