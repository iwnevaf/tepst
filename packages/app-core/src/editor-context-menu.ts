// 初版: Codex / 不明 / 2026-11-27 (#305)

import { ACTION_IDS } from './action'

import type { ActionArgs, ActionId } from './action'
import type { EditorContext } from '@tepst/editor-core'

type ContextActionId = { [K in ActionId]: [] extends ActionArgs<K> ? K : never }[ActionId]

export interface EditorContextMenu {
  readonly point: EditorContext['point']
  readonly groups: readonly (readonly ContextActionId[])[]
}

// 04 §4.7.8 の ID。正式な Action が登録されるとメニューに現れる。
const tableActions = [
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
] as const
const insertTableActions = ['insert.table'] as const

const registered = <Id extends string>(candidates: readonly Id[]): Extract<ContextActionId, Id>[] =>
  candidates.flatMap((candidate) => {
    const id = ACTION_IDS.find((id): id is Extract<ContextActionId, Id> => id === candidate)
    return id === undefined ? [] : [id]
  })

const registeredTableActions = registered(tableActions)
const registeredInsertTableActions = registered(insertTableActions)

export const buildEditorContextMenu = (
  context: EditorContext,
  canUnsetLink: boolean,
  canRun: (id: ContextActionId) => boolean,
): EditorContextMenu => {
  const groups: ContextActionId[][] = []

  if (context.isMathSelected) groups.push(['math.openEditor', 'edit.toggleMathDisplay'])
  if (context.isRawTypstSelected) groups.push(['rawTypst.openEditor'])
  if (context.isFigureSelected) groups.push(['figure.openEditor', 'figure.addCaption'])
  if (context.isInTable) groups.push(registeredTableActions)
  if (context.hasTextSelection) {
    groups.push([
      'edit.toggleBold',
      'edit.toggleItalic',
      'edit.toggleUnderline',
      'edit.toggleStrike',
      'edit.toggleCode',
    ])
  }
  const linkActions: ContextActionId[] = []
  if (context.hasTextSelection) linkActions.push('edit.openLinkDialog')
  if (canUnsetLink) linkActions.push('edit.unsetLink')
  groups.push(linkActions, registeredInsertTableActions.filter(canRun), ['edit.undo', 'edit.redo'])

  return { point: context.point, groups: groups.filter((group) => group.length > 0) }
}
