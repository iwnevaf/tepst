// 初版: Claude Code / Opus 5.5 / 2026-11-24 (#319)
import { describe, expect, it } from 'vitest'

import { ACTION_IDS, PALETTE_ACTION_IDS } from './action'
import { DEV_PLACEHOLDER_ACTIONS, DEV_PLACEHOLDER_PREFIX } from './dev-placeholders'
import { buildMenu, menuActionIds } from './menu'

import type { Menu, MenuItem, MenuLabel } from './menu'
import type { PlaceholderAction } from './placeholder-action'

const PRODUCTION = buildMenu([])
const DEVELOPMENT = buildMenu(DEV_PLACEHOLDER_ACTIONS)

const labelOf = (label: MenuLabel): string => ('labelKey' in label ? label.labelKey : label.text)

/** 入れ子の項目をすべて平らにする */
const flatten = (items: readonly MenuItem[]): MenuItem[] =>
  items.flatMap((item) => (item.type === 'submenu' ? [item, ...flatten(item.items)] : [item]))

const allItems = (menus: readonly Menu[]): MenuItem[] => menus.flatMap((menu) => flatten(menu.items))

/** 各階層の項目の並びを、区切りとサブメニューの中身ごと調べる */
const eachLevel = (items: readonly MenuItem[], visit: (items: readonly MenuItem[]) => void): void => {
  visit(items)
  for (const item of items) if (item.type === 'submenu') eachLevel(item.items, visit)
}

describe('メニューの構成（04 §5.6）', () => {
  it('トップレベルは ファイル / 編集 / 挿入 / 書式 / 表示 / ヘルプ で、開発版だけデバッグがある', () => {
    expect(DEVELOPMENT.map((menu) => labelOf(menu.label))).toEqual([
      'menu.bar.file',
      'menu.bar.edit',
      'menu.bar.insert',
      'menu.bar.format',
      'menu.bar.view',
      'menu.bar.help',
      'デバッグ',
    ])
  })

  it('本番版は未実装の項目を含まず、中身が未実装だけのメニュー（デバッグ）も出さない', () => {
    expect(PRODUCTION.map((menu) => labelOf(menu.label))).toEqual([
      'menu.bar.file',
      'menu.bar.edit',
      'menu.bar.insert',
      'menu.bar.format',
      'menu.bar.view',
      'menu.bar.help',
    ])
    const help = PRODUCTION.find((menu) => labelOf(menu.label) === 'menu.bar.help')
    expect(help?.items).toEqual([{ type: 'action', id: 'help.about' }])
    expect(allItems(PRODUCTION).filter((item) => item.type === 'placeholder')).toEqual([])
    expect(JSON.stringify(PRODUCTION)).not.toContain(DEV_PLACEHOLDER_PREFIX)
  })

  it('開発版は、未実装の項目をすべて 1 回ずつ、一覧の順に含む', () => {
    const ids = allItems(DEVELOPMENT).flatMap((item) => (item.type === 'placeholder' ? [item.id] : []))
    expect([...ids].sort()).toEqual(DEV_PLACEHOLDER_ACTIONS.map(({ id }) => id).sort())
    // 項目は表示名をそのまま持つ（翻訳しない）
    for (const item of allItems(DEVELOPMENT)) {
      if (item.type !== 'placeholder') continue
      expect(item.label).toBe(DEV_PLACEHOLDER_ACTIONS.find(({ id }) => id === item.id)?.label)
    }
  })

  it('本物の Action の並びは開発版と本番版で同じで、どの Action も 1 回だけ出る', () => {
    const ids = PRODUCTION.flatMap((menu) => menuActionIds(menu.items))
    expect(DEVELOPMENT.flatMap((menu) => menuActionIds(menu.items))).toEqual(ids)
    expect(new Set(ids).size).toBe(ids.length)
    for (const id of ids) expect(ACTION_IDS).toContain(id)
  })

  it('コマンドパレットに出る Action は、すべてメニューにもある', () => {
    const ids = PRODUCTION.flatMap((menu) => menuActionIds(menu.items))
    for (const id of PALETTE_ACTION_IDS) expect(ids).toContain(id)
    expect(ids).toContain('view.openCommandPalette')
    expect(allItems(PRODUCTION).filter((item) => item.type === 'recentFiles')).toHaveLength(1)
  })

  it.each([
    ['本番版', PRODUCTION],
    ['開発版', DEVELOPMENT],
  ] as const)('%s: 区切りは先頭・末尾・連続に置かず、空のサブメニューを置かない', (_name, menus) => {
    for (const menu of menus) {
      expect(menu.items.length).toBeGreaterThan(0)
      eachLevel(menu.items, (items) => {
        expect(items[0]?.type).not.toBe('separator')
        expect(items.at(-1)?.type).not.toBe('separator')
        for (const [index, item] of items.entries()) {
          if (item.type === 'separator') expect(items[index + 1]?.type).not.toBe('separator')
          if (item.type === 'submenu') expect(item.items.length).toBeGreaterThan(0)
        }
      })
    }
  })

  it('書式はサブメニュー（文字・段落・リスト・揃え）にまとめる', () => {
    const format = PRODUCTION.find((menu) => labelOf(menu.label) === 'menu.bar.format')
    const submenus = (format?.items ?? []).flatMap((item) => (item.type === 'submenu' ? [labelOf(item.label)] : []))
    expect(submenus).toEqual([
      'menu.bar.formatText',
      'menu.bar.formatParagraph',
      'menu.bar.formatList',
      'menu.bar.formatAlign',
    ])
  })

  it('挿入のメニューは、表のサブメニュー（#382）の後ろに画像（#492）を置き、開発版だけ未実装の脚注を並べる', () => {
    const insert = DEVELOPMENT.find((menu) => labelOf(menu.label) === 'menu.bar.insert')
    const order = (insert?.items ?? []).flatMap((item) => {
      if (item.type === 'placeholder' || item.type === 'action') return [item.id]
      return item.type === 'submenu' ? [labelOf(item.label)] : []
    })
    expect(order.slice(order.indexOf('menu.bar.table'))).toEqual([
      'menu.bar.table',
      'insert.image',
      'dev.placeholder.insert.footnote',
    ])
    const production = PRODUCTION.find((menu) => labelOf(menu.label) === 'menu.bar.insert')
    expect(production?.items.at(-1)).toEqual({ type: 'action', id: 'insert.image' })
    const insertActionIds = (insert?.items ?? []).flatMap((item) => (item.type === 'action' ? [item.id] : []))
    expect(insertActionIds).toContain('insert.rawTypst')
  })

  it('同じ差し込み口・同じサブメニューの名前の未実装の項目は 1 つにまとめ、最初の項目の位置に置く', () => {
    const placeholders: PlaceholderAction[] = [
      { id: 'dev.placeholder.sample.first', label: '1 つ目', menu: { slot: 'insert.objects', submenu: '見本' } },
      { id: 'dev.placeholder.sample.alone', label: '単独', menu: { slot: 'insert.objects' } },
      { id: 'dev.placeholder.sample.second', label: '2 つ目', menu: { slot: 'insert.objects', submenu: '見本' } },
    ]
    const insert = buildMenu(placeholders).find((menu) => labelOf(menu.label) === 'menu.bar.insert')
    const items = (insert?.items ?? []).filter(
      (item) => item.type === 'placeholder' || (item.type === 'submenu' && 'text' in item.label),
    )
    expect(
      items.map((item) => (item.type === 'submenu' ? labelOf(item.label) : item.type === 'placeholder' && item.id)),
    ).toEqual(['見本', 'dev.placeholder.sample.alone'])
    const [sample] = items
    expect(
      sample?.type === 'submenu' ? sample.items.map((item) => item.type === 'placeholder' && item.id) : [],
    ).toEqual(['dev.placeholder.sample.first', 'dev.placeholder.sample.second'])
  })

  it('デバッグのメニューに、トーストの見本・疎通の確認・意図的なエラーを入れる（処理は #322）', () => {
    const debug = DEVELOPMENT.find((menu) => labelOf(menu.label) === 'デバッグ')
    expect(debug?.items.map((item) => item.type === 'placeholder' && item.id)).toEqual([
      'dev.placeholder.debug.toastInfo',
      'dev.placeholder.debug.toastWarning',
      'dev.placeholder.debug.toastError',
      'dev.placeholder.debug.ping',
      'dev.placeholder.debug.throwError',
    ])
  })
})
