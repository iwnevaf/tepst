// 初版: Claude Code / Opus 5.5 / 2026-11-24 (#319)

/**
 * メニューの構成（04 §5.6）。OS のメニューバー（#138）と画面内のメニューが共有する。
 * 内容は #319 の iwnevaf 決定（2026-11-21 / 会話）に従う。項目はコマンドパレット・ツールバーと同じ Action を指す。
 *
 * 未実装の項目（開発版だけ。04 §5.5）は、ここには書かず、差し込み口（`slot`）の名前だけを置く。
 * 項目そのものは `dev-placeholders.ts` が差し込み口を指定して持ち、`buildMenu` がここへ入れる。
 * 本番版は未実装の項目を渡さないので、差し込み口は消え、項目の ID も表示名も本番ビルドに入らない。
 */

import type { ActionArgs, ActionId } from './action'
import type { MenuSlotId, PlaceholderAction, PlaceholderActionId } from './placeholder-action'

/** メニューから実行できる Action（引数を取らないか、引数を省略できるもの。`insert.table` は大きさを省略して実行する） */
export type MenuActionId = { [K in ActionId]: [] extends ActionArgs<K> ? K : never }[ActionId]

/** メニューの名前。翻訳するもの（`labelKey`）と、開発版だけの翻訳しないもの（`text`）がある */
export type MenuLabel = { readonly labelKey: string } | { readonly text: string }

/** メニューの項目 */
export type MenuItem =
  | { readonly type: 'action'; readonly id: MenuActionId }
  /** 最近使ったファイルのサブメニュー。中身は `AppState.recentFiles` で、選ぶと `file.openRecent` を実行する */
  | { readonly type: 'recentFiles' }
  /** 未実装の項目（開発版だけ）。選ぶと `AppApi.runPlaceholder` で「未実装」の通知を出す */
  | { readonly type: 'placeholder'; readonly id: PlaceholderActionId; readonly label: string }
  | { readonly type: 'separator' }
  | { readonly type: 'submenu'; readonly label: MenuLabel; readonly items: readonly MenuItem[] }

/** トップレベルのメニュー */
export interface Menu {
  readonly label: MenuLabel
  readonly items: readonly MenuItem[]
}

type TemplateItem =
  | { readonly type: 'action'; readonly id: MenuActionId }
  | { readonly type: 'recentFiles' }
  | { readonly type: 'separator' }
  | { readonly type: 'slot'; readonly id: MenuSlotId }
  | { readonly type: 'submenu'; readonly labelKey: string; readonly items: readonly TemplateItem[] }

const action = (id: MenuActionId): TemplateItem => ({ type: 'action', id })
const slot = (id: MenuSlotId): TemplateItem => ({ type: 'slot', id })
const separator: TemplateItem = { type: 'separator' }
const submenu = (labelKey: string, items: readonly TemplateItem[]): TemplateItem => ({
  type: 'submenu',
  labelKey,
  items,
})

/** メニューバーの並び。トップレベルの項目はサブメニューか、トップレベルのメニューを入れる差し込み口だけにする */
const MENU_TEMPLATE: readonly TemplateItem[] = [
  submenu('menu.bar.file', [
    action('file.new'),
    action('file.open'),
    { type: 'recentFiles' },
    separator,
    action('file.save'),
    action('file.saveAs'),
    action('file.removeUnusedImages'),
    separator,
    action('file.exportSameNamePdf'),
    action('file.exportPdf'),
    separator,
    action('file.close'),
    separator,
    action('view.openSettings'),
    separator,
    slot('file.app'),
  ]),
  submenu('menu.bar.edit', [
    action('edit.undo'),
    action('edit.redo'),
    separator,
    slot('edit.clipboard'),
    separator,
    slot('edit.find'),
    separator,
    action('math.openEditor'),
    action('edit.toggleMathDisplay'),
    action('rawTypst.openEditor'),
    action('figure.openEditor'),
    action('figure.addCaption'),
    separator,
    action('view.openCommandPalette'),
  ]),
  submenu('menu.bar.insert', [
    action('insert.inlineMath'),
    action('insert.displayMath'),
    separator,
    action('edit.openLinkDialog'),
    action('edit.unsetLink'),
    separator,
    action('edit.insertHorizontalRule'),
    action('edit.insertPageBreak'),
    action('edit.setHardBreak'),
    action('insert.rawTypst'),
    separator,
    // 表の Action（04 §4.7.8）。並びは本文のコンテキストメニュー（editor-context-menu.ts）と同じで、先頭に挿入を置く
    submenu('menu.bar.table', [
      action('insert.table'),
      separator,
      action('table.addRowBefore'),
      action('table.addRowAfter'),
      action('table.addColumnBefore'),
      action('table.addColumnAfter'),
      separator,
      action('table.deleteRow'),
      action('table.deleteColumn'),
      separator,
      action('table.toggleHeaderRow'),
      action('table.toggleHeaderColumn'),
      separator,
      action('table.mergeCells'),
      action('table.splitCell'),
      separator,
      action('table.delete'),
    ]),
    action('insert.image'),
    slot('insert.objects'),
  ]),
  submenu('menu.bar.format', [
    submenu('menu.bar.formatText', [
      action('edit.toggleBold'),
      action('edit.toggleItalic'),
      action('edit.toggleUnderline'),
      action('edit.toggleStrike'),
      action('edit.toggleCode'),
    ]),
    submenu('menu.bar.formatParagraph', [
      action('edit.setParagraph'),
      action('edit.toggleTitle'),
      action('edit.toggleHeading1'),
      action('edit.toggleHeading2'),
      action('edit.toggleHeading3'),
      action('edit.toggleCodeBlock'),
      action('edit.toggleBlockquote'),
    ]),
    submenu('menu.bar.formatList', [action('edit.toggleBulletList'), action('edit.toggleOrderedList')]),
    submenu('menu.bar.formatAlign', [
      action('edit.alignLeft'),
      action('edit.alignCenter'),
      action('edit.alignRight'),
      action('edit.alignJustify'),
      action('edit.alignDefault'),
    ]),
    separator,
    action('format.openDocumentSettings'),
  ]),
  submenu('menu.bar.view', [
    action('view.togglePreview'),
    action('view.toggleEditingMarks'),
    separator,
    action('view.zoomIn'),
    action('view.zoomOut'),
    action('view.zoomReset'),
    separator,
    slot('view.window'),
  ]),
  submenu('menu.bar.help', [action('help.about'), slot('help.info'), separator, slot('help.links')]),
  slot('debug'),
]

/** 差し込み口に入れる項目。同じ名前のサブメニューの項目は、最初の項目の位置に 1 つにまとめる */
const placeholderItems = (placeholders: readonly PlaceholderAction[], id: MenuSlotId): MenuItem[] => {
  const items: MenuItem[] = []
  const submenus = new Map<string, MenuItem[]>()
  for (const placeholder of placeholders) {
    if (placeholder.menu.slot !== id) continue
    const item: MenuItem = { type: 'placeholder', id: placeholder.id, label: placeholder.label }
    const name = placeholder.menu.submenu
    if (name === undefined) {
      items.push(item)
      continue
    }
    const children = submenus.get(name)
    if (children === undefined) {
      const created = [item]
      submenus.set(name, created)
      items.push({ type: 'submenu', label: { text: name }, items: created })
    } else {
      children.push(item)
    }
  }
  return items
}

/** 先頭・末尾の区切りと、続いた区切りを除き、空のサブメニューを除く */
const tidy = (items: readonly MenuItem[]): MenuItem[] => {
  const result: MenuItem[] = []
  for (const item of items) {
    if (item.type === 'submenu' && item.items.length === 0) continue
    if (item.type === 'separator' && (result.length === 0 || result.at(-1)?.type === 'separator')) continue
    result.push(item)
  }
  if (result.at(-1)?.type === 'separator') result.pop()
  return result
}

const build = (template: readonly TemplateItem[], placeholders: readonly PlaceholderAction[]): MenuItem[] =>
  tidy(
    template.flatMap((item): MenuItem[] => {
      switch (item.type) {
        case 'slot':
          return placeholderItems(placeholders, item.id)
        case 'submenu':
          return [{ type: 'submenu', label: { labelKey: item.labelKey }, items: build(item.items, placeholders) }]
        default:
          return [item]
      }
    }),
  )

/**
 * メニューの構成を作る。開発版は入口が渡した未実装の項目を差し込み口に入れ、本番版（空）は差し込み口を消す。
 * 中身が無くなったメニュー（本番版のデバッグ）は出さない。
 */
export const buildMenu = (placeholders: readonly PlaceholderAction[]): readonly Menu[] =>
  build(MENU_TEMPLATE, placeholders).flatMap((item) =>
    item.type === 'submenu' ? [{ label: item.label, items: item.items }] : [],
  )

/** 構成に含まれる Action の ID を、出てくる順に集める（テストと画面の確認用） */
export const menuActionIds = (items: readonly MenuItem[]): MenuActionId[] =>
  menuCommandItems(items).flatMap((item) => (item.type === 'action' ? [item.id] : []))

type MenuCommandItem = Extract<MenuItem, { type: 'action' | 'placeholder' }>

/** 構成に配置された Action と開発用項目を集める */
export const menuCommandItems = (items: readonly MenuItem[]): MenuCommandItem[] =>
  items.flatMap((item) => {
    if (item.type === 'action' || item.type === 'placeholder') return [item]
    if (item.type === 'submenu') return menuCommandItems(item.items)
    return []
  })
