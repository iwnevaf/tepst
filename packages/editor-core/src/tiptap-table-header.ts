// 初版: Claude Code / Opus 5.5 / 2026-12-01 (#499)

// 見出しのセルの印（04 §4.7.2）。見出しは表の属性（headerRows・headerColumns）だけで持つので、セルの HTML には出さず、
// 表示だけの Decoration で示す（保存・コピーに入らない）。

import { Extension } from '@tiptap/core'
import { Plugin, PluginKey } from '@tiptap/pm/state'
import { Decoration, DecorationSet } from '@tiptap/pm/view'

import { tableHeaderCells } from './table-shape'
import { TABLE, readTableNumber, tableShapeOf } from './tiptap-table'

import type { AnyExtension } from '@tiptap/core'
import type { Node as ProseMirrorNode } from '@tiptap/pm/model'

/** 見出しのセルに付けるクラス（見た目は packages/app の本文の CSS） */
const HEADER_CELL_CLASS = 'tepst-table-cell--header'

const addHeaderCells = (decorations: Decoration[], table: ProseMirrorNode, pos: number): void => {
  if (readTableNumber(table, 'headerRows', 0) <= 0 && readTableNumber(table, 'headerColumns', 0) <= 0) return
  const headers = tableHeaderCells(tableShapeOf(table))
  table.forEach((row, rowOffset, rowIndex) => {
    row.forEach((cell, cellOffset, cellIndex) => {
      if (headers[rowIndex]?.[cellIndex] !== true) return
      const from = pos + 1 + rowOffset + 1 + cellOffset
      decorations.push(Decoration.node(from, from + cell.nodeSize, { class: HEADER_CELL_CLASS }))
    })
  })
}

const buildDecorations = (doc: ProseMirrorNode): DecorationSet => {
  const decorations: Decoration[] = []
  doc.descendants((node, pos) => {
    if (node.type.name === TABLE) {
      addHeaderCells(decorations, node, pos)
      // 入れ子の表は編集できない atom で、表のノードにならない（04 §4.7.2）
      return false
    }
    return !node.isAtom && !node.isTextblock
  })
  return DecorationSet.create(doc, decorations)
}

export const createTableHeaderExtension = (): AnyExtension =>
  Extension.create({
    name: 'tepstTableHeader',
    addProseMirrorPlugins: () => {
      const key = new PluginKey<DecorationSet>('tepstTableHeader')
      return [
        new Plugin<DecorationSet>({
          key,
          state: {
            init: (_config, { doc }) => buildDecorations(doc),
            apply: (transaction, previous) => (transaction.docChanged ? buildDecorations(transaction.doc) : previous),
          },
          props: { decorations: (state) => key.getState(state) },
        }),
      ]
    },
  })
