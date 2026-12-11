// 初版: Codex / 不明 / 2026-11-27 (#305)

import { describe, expect, it } from 'vitest'

import { buildEditorContextMenu } from './editor-context-menu'

const context = {
  point: { left: 20, top: 40 },
  hasTextSelection: false,
  isMathSelected: false,
  isRawTypstSelected: false,
  isFigureSelected: false,
  isInTable: false,
}

describe('buildEditorContextMenu', () => {
  it('表の中では表の編集の項目を設計順で出し、表の外では挿入を出す', () => {
    const table = buildEditorContextMenu({ ...context, isInTable: true }, false, () => false)
    const body = buildEditorContextMenu(context, false, () => true)
    expect(table.groups).toEqual([
      [
        'table.addRowBefore',
        'table.addRowAfter',
        'table.deleteRow',
        'table.addColumnBefore',
        'table.addColumnAfter',
        'table.deleteColumn',
        'table.toggleHeaderRow',
        'table.toggleHeaderColumn',
        'table.mergeCells',
        'table.splitCell',
        'table.delete',
      ],
      ['edit.undo', 'edit.redo'],
    ])
    expect(body.groups).toEqual([['insert.table'], ['edit.undo', 'edit.redo']])
  })

  it('RawTypst ブロックを選んでいるときは rawTypst.openEditor を出す', () => {
    const menu = buildEditorContextMenu({ ...context, isRawTypstSelected: true }, false, () => false)
    expect(menu.groups).toEqual([['rawTypst.openEditor'], ['edit.undo', 'edit.redo']])
  })

  it('図を選んでいるときは figure.openEditor と figure.addCaption を出す（#494）', () => {
    const menu = buildEditorContextMenu({ ...context, isFigureSelected: true }, false, () => false)
    expect(menu.groups).toEqual([
      ['figure.openEditor', 'figure.addCaption'],
      ['edit.undo', 'edit.redo'],
    ])
  })
})
