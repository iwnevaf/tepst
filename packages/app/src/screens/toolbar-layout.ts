// 初版: Codex / GPT-6.2 Sol / 2026-11-20 (#298)

import type { ActionArgs, ActionId } from '@tepst/app-core'
import type { TepstButtonIcon } from '@tepst/ui'

/** ボタンから引数なしで実行できる Action（`insert.table` のように引数を省略できるものを含む） */
type ButtonActionId = { [K in ActionId]: [] extends ActionArgs<K> ? K : never }[ActionId]

export interface ToolbarAction {
  readonly id: ButtonActionId
  readonly icon: TepstButtonIcon
}

interface ToolbarGroup {
  readonly labelKey: string
  readonly actions: readonly ToolbarAction[]
}

/** 左から表示する操作。最近使ったファイルは「開く」の次のメニューボタンで扱う（04 §5.1）。 */
export const TOOLBAR_GROUPS: readonly ToolbarGroup[] = [
  {
    labelKey: 'toolbar.group.file',
    actions: [
      { id: 'file.new', icon: 'newFile' },
      { id: 'file.open', icon: 'openFile' },
      { id: 'file.save', icon: 'save' },
      { id: 'file.saveAs', icon: 'saveAs' },
      { id: 'file.exportPdf', icon: 'exportPdf' },
    ],
  },
  {
    labelKey: 'toolbar.group.history',
    actions: [
      { id: 'edit.undo', icon: 'undo' },
      { id: 'edit.redo', icon: 'redo' },
    ],
  },
  {
    labelKey: 'toolbar.group.text',
    actions: [
      { id: 'edit.toggleBold', icon: 'bold' },
      { id: 'edit.toggleItalic', icon: 'italic' },
      { id: 'edit.toggleUnderline', icon: 'underline' },
      { id: 'edit.toggleStrike', icon: 'strike' },
      { id: 'edit.toggleCode', icon: 'code' },
    ],
  },
  {
    labelKey: 'toolbar.group.paragraph',
    actions: [
      { id: 'edit.setParagraph', icon: 'paragraph' },
      { id: 'edit.toggleTitle', icon: 'title' },
      { id: 'edit.toggleHeading1', icon: 'heading1' },
      { id: 'edit.toggleHeading2', icon: 'heading2' },
      { id: 'edit.toggleHeading3', icon: 'heading3' },
      { id: 'edit.toggleCodeBlock', icon: 'codeBlock' },
    ],
  },
  {
    labelKey: 'toolbar.group.list',
    actions: [
      { id: 'edit.toggleBulletList', icon: 'bulletList' },
      { id: 'edit.toggleOrderedList', icon: 'orderedList' },
    ],
  },
  {
    labelKey: 'toolbar.group.align',
    actions: [
      { id: 'edit.alignLeft', icon: 'alignLeft' },
      { id: 'edit.alignCenter', icon: 'alignCenter' },
      { id: 'edit.alignRight', icon: 'alignRight' },
      { id: 'edit.alignJustify', icon: 'alignJustify' },
    ],
  },
  {
    labelKey: 'toolbar.group.insert',
    actions: [
      { id: 'edit.openLinkDialog', icon: 'link' },
      { id: 'insert.table', icon: 'table' },
      { id: 'insert.image', icon: 'image' },
      { id: 'edit.insertPageBreak', icon: 'pageBreak' },
    ],
  },
  {
    labelKey: 'toolbar.group.typesetting',
    actions: [
      { id: 'insert.inlineMath', icon: 'inlineMath' },
      { id: 'insert.displayMath', icon: 'displayMath' },
      { id: 'insert.rawTypst', icon: 'rawTypst' },
    ],
  },
  {
    labelKey: 'toolbar.group.actions',
    actions: [
      { id: 'view.togglePreview', icon: 'preview' },
      { id: 'view.toggleEditingMarks', icon: 'editingMarks' },
      { id: 'view.openCommandPalette', icon: 'palette' },
      { id: 'view.openSettings', icon: 'appSettings' },
    ],
  },
]
