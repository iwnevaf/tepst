// @vitest-environment happy-dom
// 初版: Claude Code / Opus 5.5 / 2026-12-02 (#522)
//
// macOS・iOS で Tiptap の既定の Keymap が足す削除のキーの別名（Ctrl-h・Alt-Backspace・Ctrl-d・Ctrl-Alt-Backspace・Alt-Delete・Alt-d）でも、
// 表・コードブロック・リストの境界の規則（04 §4.2・§4.7.7）が当たることと、PC（Windows・Linux）のキーの動作が変わらないことを確かめる。
//
// - OS は、Tiptap・ProseMirror と同じく `navigator.platform` で決まる。キーマップは取り付けるときに OS を見るので、取り付ける前に差し替える。
// - 別名の処理は、Backspace・Delete と同じ関数を割り当てているだけなので、規則ごとに代表の場面を 1 つずつ確かめる。
// - セルの範囲の選択の削除（#525）も、別名で Backspace・Delete と同じになることを確かめる。

import { NodeSelection, TextSelection } from '@tiptap/pm/state'
import { afterEach, describe, expect, it, vi } from 'vitest'

import {
  cellTextBounds,
  currentCellId,
  destroyMountedEditors,
  documentWithBody,
  mountEditor,
  mountNotation,
  notation,
  notationOf,
  placeCursorAtCellEnd,
  placeCursorAtCellStart,
} from './test-table-editor'
import { readTableNotation } from './test-table-notation'

import type { MountedTableEditor, Table } from './test-table-editor'
import type { BlockNode, ListItem } from '@tepst/platform'
import type { Editor } from '@tiptap/core'

afterEach(() => {
  vi.restoreAllMocks()
  destroyMountedEditors()
})

/** キーを押す。既定の動作を止めたか（ProseMirror のキーマップがキーを扱ったか）を返す */
const press = (editor: Editor, init: KeyboardEventInit): boolean => {
  const event = new KeyboardEvent('keydown', { bubbles: true, cancelable: true, ...init })
  editor.view.dom.dispatchEvent(event)
  return event.defaultPrevented
}

const usePlatform = (platform: string): void => {
  vi.spyOn(navigator, 'platform', 'get').mockReturnValue(platform)
}

/** macOS の Backspace の別名（`@tiptap/core` の Keymap の `macKeymap`） */
const MAC_BACKSPACE_ALIASES: readonly (readonly [string, KeyboardEventInit])[] = [
  ['Ctrl-h', { key: 'h', ctrlKey: true }],
  ['Alt-Backspace', { key: 'Backspace', altKey: true }],
]

/** macOS の Delete の別名（`@tiptap/core` の Keymap の `macKeymap`） */
const MAC_DELETE_ALIASES: readonly (readonly [string, KeyboardEventInit])[] = [
  ['Ctrl-d', { key: 'd', ctrlKey: true }],
  ['Ctrl-Alt-Backspace', { key: 'Backspace', ctrlKey: true, altKey: true }],
  ['Alt-Delete', { key: 'Delete', altKey: true }],
  // 実機の Option+D の `key` は配列による文字（US・JIS 配列で `∂`）で、ProseMirror は `keyCode` からの名前（`Alt-d`）に当てる
  // eslint-disable-next-line @typescript-eslint/no-deprecated -- ProseMirror が keyCode で見るので、実際のキーと同じく付ける
  ['Alt-d', { key: '∂', keyCode: 68, altKey: true }],
]

/** Option+D（実機の形）。macOS の既定では文字の入力（`∂`）で、削除ではない */
// eslint-disable-next-line @typescript-eslint/no-deprecated -- ProseMirror が keyCode で見るので、実際のキーと同じく付ける
const OPTION_D: KeyboardEventInit = { key: '∂', keyCode: 68, altKey: true }

/** セルの末尾で止める Delete の別名。Option+D は文字の入力なので止めない（PR #526 のレビュー） */
const MAC_DELETE_ALIASES_STOPPED_AT_CELL_END = MAC_DELETE_ALIASES.filter(([name]) => name !== 'Alt-d')

const paragraph = (id: string, text: string): BlockNode => ({
  type: 'paragraph',
  id,
  children: text === '' ? [] : [{ type: 'text', text }],
})

const boldParagraph = (id: string, text: string): BlockNode => ({
  type: 'paragraph',
  id,
  children: [{ type: 'text', text, marks: ['bold'] }],
})

const codeBlock = (id: string, src: string): BlockNode => ({ type: 'codeBlock', id, src })

const item = (id: string, ...children: BlockNode[]): ListItem => ({ id, children })

const bulletList = (id: string, ...items: ListItem[]): BlockNode => ({ type: 'bulletList', id, items })

const tableOf = (...lines: string[]): Table => readTableNotation(lines.join('\n')).table

const mount = (body: BlockNode[]): MountedTableEditor => mountEditor(documentWithBody(body))

const bodyOf = ({ store }: MountedTableEditor): BlockNode[] => {
  store.flush()
  return store.getSnapshot().document.body
}

/** `id` の文字ブロックの先頭（`start`）・末尾（`end`）にカーソルを置く */
const placeCursorInBlock = (editor: Editor, id: string, edge: 'start' | 'end'): void => {
  let position: number | undefined
  editor.state.doc.descendants((node, pos) => {
    if (position !== undefined) return false
    if (node.isTextblock && node.attrs.id === id) {
      position = edge === 'start' ? pos + 1 : pos + 1 + node.content.size
      return false
    }
    return true
  })
  if (position === undefined) throw new Error(`文字ブロック ${id} が無い`)
  editor.view.dispatch(editor.state.tr.setSelection(TextSelection.create(editor.state.doc, position)))
}

/** カーソルが、セルの中の文字を打てる最初（`start`）・最後（`end`）の位置にあるか */
const expectCursorAt = (editor: Editor, cellId: string, edge: 'start' | 'end'): void => {
  const { selection } = editor.state
  const bounds = cellTextBounds(editor.state.doc, cellId)
  expect(selection.empty).toBe(true)
  expect(currentCellId(editor)).toBe(cellId)
  expect(selection.from).toBe(edge === 'start' ? bounds?.start : bounds?.end)
}

/** 表の直後・直前の段落と、表のセルの境界の場面 */
const tableAfter = (): BlockNode[] => [tableOf('| a | b |', '| c | de |'), paragraph('p', 'xy')]
const tableBefore = (): BlockNode[] => [paragraph('p', 'xy'), tableOf('| ab | c |')]
const singleRowTable = (): BlockNode[] => [tableOf('| a | b |')]

/** 前の項目の末尾が段落でない項目（先頭の Backspace は、結合せず 1 段上げる。04 §4.2） */
const listWithNestedPrevious = (): BlockNode[] => [
  bulletList(
    'l-1',
    item('i-1', paragraph('p-1', 'a'), bulletList('l-2', item('i-2', paragraph('p-2', 'b')))),
    item('i-3', paragraph('p-3', 'c')),
  ),
]

describe('macOS の Backspace の別名（#522）', () => {
  it.each(MAC_BACKSPACE_ALIASES)(
    '%s: 表の直後の段落の先頭では、表の最後のセルの末尾へ移り、表も段落も変えない',
    (_name, init) => {
      usePlatform('MacIntel')
      const context = mount(tableAfter())
      placeCursorInBlock(context.editor, 'p', 'start')
      const { doc } = context.editor.state
      expect(press(context.editor, init)).toBe(true)
      expect(context.editor.state.doc.eq(doc)).toBe(true)
      expectCursorAt(context.editor, 'c2-2', 'end')
    },
  )

  it.each(MAC_BACKSPACE_ALIASES)('%s: セルの先頭では、隣のセルと結合せずにキーを止める', (_name, init) => {
    usePlatform('MacIntel')
    const context = mount(singleRowTable())
    placeCursorAtCellStart(context.editor, 'c1-2')
    const { doc, selection } = context.editor.state
    expect(press(context.editor, init)).toBe(true)
    expect(context.editor.state.doc.eq(doc)).toBe(true)
    expect(context.editor.state.selection.eq(selection)).toBe(true)
  })

  it.each(MAC_BACKSPACE_ALIASES)(
    '%s: コードブロックに入れられない中身の段落は、コードブロックに結合しない',
    (_name, init) => {
      usePlatform('MacIntel')
      const body = [codeBlock('c-1', 'a'), boldParagraph('p-1', 'b')]
      const context = mount(body)
      placeCursorInBlock(context.editor, 'p-1', 'start')
      expect(press(context.editor, init)).toBe(true)
      expect(bodyOf(context)).toEqual(body)
    },
  )

  it.each(MAC_BACKSPACE_ALIASES)('%s: 前の項目の末尾が段落でない項目の先頭では、結合せず 1 段上げる', (_name, init) => {
    usePlatform('MacIntel')
    const context = mount(listWithNestedPrevious())
    placeCursorInBlock(context.editor, 'p-3', 'start')
    expect(press(context.editor, init)).toBe(true)
    expect(bodyOf(context)).toEqual([
      bulletList('l-1', item('i-1', paragraph('p-1', 'a'), bulletList('l-2', item('i-2', paragraph('p-2', 'b'))))),
      paragraph('p-3', 'c'),
    ])
  })

  it.each(['iPad', 'iPhone', 'iPhone Simulator'])('%s（iOS）でも別名で規則が当たる', (platform) => {
    usePlatform(platform)
    const context = mount(tableAfter())
    placeCursorInBlock(context.editor, 'p', 'start')
    expect(press(context.editor, { key: 'h', ctrlKey: true })).toBe(true)
    expectCursorAt(context.editor, 'c2-2', 'end')
  })
})

describe('macOS の Delete の別名（#522）', () => {
  it.each(MAC_DELETE_ALIASES)(
    '%s: 表の直前の段落の末尾では、最初のセルの先頭へ移り、表も段落も変えない',
    (_name, init) => {
      usePlatform('MacIntel')
      const context = mount(tableBefore())
      placeCursorInBlock(context.editor, 'p', 'end')
      const { doc } = context.editor.state
      expect(press(context.editor, init)).toBe(true)
      expect(context.editor.state.doc.eq(doc)).toBe(true)
      expectCursorAt(context.editor, 'c1-1', 'start')
    },
  )

  it.each(MAC_DELETE_ALIASES_STOPPED_AT_CELL_END)(
    '%s: セルの末尾では、隣のセルと結合せずにキーを止める',
    (_name, init) => {
      usePlatform('MacIntel')
      const context = mount(singleRowTable())
      placeCursorAtCellEnd(context.editor, 'c1-1')
      const { doc, selection } = context.editor.state
      expect(press(context.editor, init)).toBe(true)
      expect(context.editor.state.doc.eq(doc)).toBe(true)
      expect(context.editor.state.selection.eq(selection)).toBe(true)
    },
  )

  it.each(MAC_DELETE_ALIASES)('%s: コードブロックの末尾では、入れられない中身の段落を結合しない', (_name, init) => {
    usePlatform('MacIntel')
    const body = [codeBlock('c-1', 'a'), boldParagraph('p-1', 'b')]
    const context = mount(body)
    placeCursorInBlock(context.editor, 'c-1', 'end')
    expect(press(context.editor, init)).toBe(true)
    expect(bodyOf(context)).toEqual(body)
  })
})

describe.each([
  ['macOS', 'MacIntel'],
  ['Windows', 'Win32'],
  ['Linux', 'Linux x86_64'],
])('Option+D（Alt+D）の文字の入力を止めない（%s。PR #526 のレビュー）', (_name, platform) => {
  it('セルの末尾では止めない（ブラウザの既定の文字の入力に任せる）', () => {
    usePlatform(platform)
    const context = mount(singleRowTable())
    placeCursorAtCellEnd(context.editor, 'c1-1')
    const { doc, selection } = context.editor.state
    expect(press(context.editor, OPTION_D)).toBe(false)
    expect(context.editor.state.doc.eq(doc)).toBe(true)
    expect(context.editor.state.selection.eq(selection)).toBe(true)
  })

  it('文字の途中と、表の外の段落の末尾では止めない', () => {
    usePlatform(platform)
    const context = mount([paragraph('p-1', 'xy'), paragraph('p-2', 'z')])
    for (const place of [
      () => {
        context.editor.commands.setTextSelection(2)
      },
      () => {
        placeCursorInBlock(context.editor, 'p-2', 'end')
      },
    ]) {
      place()
      const { doc } = context.editor.state
      expect(press(context.editor, OPTION_D)).toBe(false)
      expect(context.editor.state.doc.eq(doc)).toBe(true)
    }
  })
})

describe.each([
  ['Windows', 'Win32'],
  ['Linux', 'Linux x86_64'],
])('PC（%s）のキーの動作は変わらない（#522）', (_name, platform) => {
  it('Backspace・Mod+Backspace・Shift+Backspace は、表の直後の段落の先頭で表の最後のセルの末尾へ移る', () => {
    usePlatform(platform)
    for (const init of [
      { key: 'Backspace' },
      { key: 'Backspace', ctrlKey: true },
      { key: 'Backspace', shiftKey: true },
    ]) {
      const context = mount(tableAfter())
      placeCursorInBlock(context.editor, 'p', 'start')
      expect(press(context.editor, init), JSON.stringify(init)).toBe(true)
      expectCursorAt(context.editor, 'c2-2', 'end')
    }
  })

  it('Delete・Mod+Delete は、表の直前の段落の末尾で最初のセルの先頭へ移る', () => {
    usePlatform(platform)
    for (const init of [{ key: 'Delete' }, { key: 'Delete', ctrlKey: true }]) {
      const context = mount(tableBefore())
      placeCursorInBlock(context.editor, 'p', 'end')
      expect(press(context.editor, init), JSON.stringify(init)).toBe(true)
      expectCursorAt(context.editor, 'c1-1', 'start')
    }
  })

  it('Backspace は、前の項目の末尾が段落でない項目の先頭で、結合せず 1 段上げる', () => {
    usePlatform(platform)
    const context = mount(listWithNestedPrevious())
    placeCursorInBlock(context.editor, 'p-3', 'start')
    expect(press(context.editor, { key: 'Backspace' })).toBe(true)
    expect(bodyOf(context).at(-1)).toEqual(paragraph('p-3', 'c'))
  })

  it.each(MAC_BACKSPACE_ALIASES)(
    'macOS の別名 %s は、表の直後の段落の先頭でも扱わない（ブラウザの既定に任せる）',
    (_name, init) => {
      usePlatform(platform)
      const context = mount(tableAfter())
      placeCursorInBlock(context.editor, 'p', 'start')
      const { doc, selection } = context.editor.state
      expect(press(context.editor, init)).toBe(false)
      expect(context.editor.state.doc.eq(doc)).toBe(true)
      expect(context.editor.state.selection.eq(selection)).toBe(true)
    },
  )

  it.each(MAC_DELETE_ALIASES)(
    'macOS の別名 %s は、表の直前の段落の末尾でも扱わない（ブラウザの既定に任せる）',
    (_name, init) => {
      usePlatform(platform)
      const context = mount(tableBefore())
      placeCursorInBlock(context.editor, 'p', 'end')
      const { doc, selection } = context.editor.state
      expect(press(context.editor, init)).toBe(false)
      expect(context.editor.state.doc.eq(doc)).toBe(true)
      expect(context.editor.state.selection.eq(selection)).toBe(true)
    },
  )
})

describe('図を選んでいるときの macOS の別名（#529 とのマージ）', () => {
  const figure = (id: string): BlockNode => ({ type: 'figure', id, asset: 'assets/a.png', caption: [] })

  /** 図を本文の直下と、表のセルのただ 1 つのブロックに置いた文書 */
  const scenes: readonly (readonly [string, () => BlockNode[]])[] = [
    ['本文の直下', () => [paragraph('p-1', 'a'), figure('f-1'), paragraph('p-2', 'b')]],
    [
      '表のセルの中',
      () => [
        {
          type: 'table',
          id: 't',
          rows: [
            {
              id: 'r',
              cells: [
                { id: 'c1', children: [paragraph('p-1', 'a')] },
                { id: 'c2', children: [figure('f-1')] },
              ],
            },
          ],
        },
      ],
    ],
  ]

  /** 最初の図を選んでキーを押し、キーを扱ったかと、押した後の本文を返す */
  const pressOnSelectedFigure = (body: BlockNode[], init: KeyboardEventInit): [boolean, BlockNode[]] => {
    const context = mount(body)
    let position: number | undefined
    context.editor.state.doc.descendants((node, pos) => {
      if (node.type.name === 'figure') position ??= pos
      return position === undefined
    })
    if (position === undefined) throw new Error('図が無い')
    context.editor.view.dispatch(
      context.editor.state.tr.setSelection(NodeSelection.create(context.editor.state.doc, position)),
    )
    return [press(context.editor, init), bodyOf(context)]
  }

  it.each(scenes)('%s: 別名は、Backspace・Delete と同じ結果になる', (_name, body) => {
    usePlatform('MacIntel')
    const pairs: readonly (readonly [KeyboardEventInit, readonly (readonly [string, KeyboardEventInit])[]])[] = [
      [{ key: 'Backspace' }, MAC_BACKSPACE_ALIASES],
      [{ key: 'Delete' }, MAC_DELETE_ALIASES_STOPPED_AT_CELL_END],
    ]
    for (const [base, aliases] of pairs) {
      const expected = pressOnSelectedFigure(body(), base)
      // Backspace・Delete は選んだ図を消す
      expect(JSON.stringify(expected[1])).not.toContain('"figure"')
      for (const [name, init] of aliases) {
        expect(pressOnSelectedFigure(body(), init), name).toEqual(expected)
      }
    }
  })
})

describe('セルの範囲の選択の削除（04 §4.7.7。#525）', () => {
  /**
   * キーを押す。happy-dom の `getModifierState('AltGraph')` は `altKey` を返すが、実機の Option・Alt は AltGr として報告されないことが
   * 多いので、それに合わせる（AltGr として報告されても別名で消すことは、`isAltGraph` で確かめる）
   */
  const pressKey = (editor: Editor, init: KeyboardEventInit, isAltGraph = false): boolean => {
    const event = new KeyboardEvent('keydown', { bubbles: true, cancelable: true, ...init })
    Object.defineProperty(event, 'getModifierState', {
      value: (name: string) => name === 'AltGraph' && isAltGraph,
    })
    editor.view.dom.dispatchEvent(event)
    return event.defaultPrevented
  }

  /** 2 行 3 列の表の、左の 2 列を選んだもの */
  const selectedTable = (): string => notation('| [a] | [b] | c |', '| [d] | [e] | f |')
  /** 選んだセルの中身を消した後（セルの範囲の選択は残る） */
  const clearedTable = (): string => notation('| [_] | [_] | c |', '| [_] | [_] | f |')

  it.each([...MAC_BACKSPACE_ALIASES, ...MAC_DELETE_ALIASES])(
    'macOS の %s は、選んだセルの中身を空の段落 1 つにし、セルの範囲の選択を残す',
    (_name, init) => {
      usePlatform('MacIntel')
      const context = mountNotation(selectedTable())
      expect(pressKey(context.editor, init)).toBe(true)
      expect(notationOf(context)).toBe(clearedTable())
    },
  )

  it.each([{ key: 'Backspace' }, { key: 'Delete' }, { key: 'Backspace', metaKey: true }])(
    'macOS の %o も、従来どおり選んだセルの中身を消す',
    (init) => {
      usePlatform('MacIntel')
      const context = mountNotation(selectedTable())
      expect(pressKey(context.editor, init)).toBe(true)
      expect(notationOf(context)).toBe(clearedTable())
    },
  )

  it('Option+D が AltGr として報告されても、選んだセルの中身を消す（文字のキーとして扱わない）', () => {
    usePlatform('MacIntel')
    const context = mountNotation(selectedTable())
    expect(pressKey(context.editor, OPTION_D, true)).toBe(true)
    expect(notationOf(context)).toBe(clearedTable())
  })

  it('IME の打鍵（isComposing）の別名では、選んだセルの中身を消さない', () => {
    usePlatform('MacIntel')
    const context = mountNotation(selectedTable())
    const { doc } = context.editor.state
    pressKey(context.editor, { key: 'h', ctrlKey: true, isComposing: true })
    expect(context.editor.state.doc.eq(doc)).toBe(true)
  })

  it.each(['iPad', 'iPhone', 'iPhone Simulator'])('%s（iOS）でも、別名で選んだセルの中身を消す', (platform) => {
    usePlatform(platform)
    const context = mountNotation(selectedTable())
    expect(pressKey(context.editor, { key: 'd', ctrlKey: true })).toBe(true)
    expect(notationOf(context)).toBe(clearedTable())
  })

  describe.each([
    ['Windows', 'Win32'],
    ['Linux', 'Linux x86_64'],
  ])('PC（%s）のキーの動作は変わらない', (_name, platform) => {
    it.each([{ key: 'Backspace' }, { key: 'Delete' }, { key: 'Backspace', ctrlKey: true }])(
      '%o は、選んだセルの中身を消す',
      (init) => {
        usePlatform(platform)
        const context = mountNotation(selectedTable())
        expect(pressKey(context.editor, init)).toBe(true)
        expect(notationOf(context)).toBe(clearedTable())
      },
    )

    it.each([...MAC_BACKSPACE_ALIASES, ...MAC_DELETE_ALIASES])(
      'macOS の別名 %s では、選んだセルの中身を消さない',
      (_name, init) => {
        usePlatform(platform)
        const context = mountNotation(selectedTable())
        const { doc } = context.editor.state
        pressKey(context.editor, init)
        expect(context.editor.state.doc.eq(doc)).toBe(true)
        expect(notationOf(context)).toBe(selectedTable())
      },
    )
  })
})
