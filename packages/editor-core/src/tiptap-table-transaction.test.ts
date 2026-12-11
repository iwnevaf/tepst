// @vitest-environment happy-dom
// 初版: Codex / GPT-6.2 Sol / 2026-11-25 (#381)

import { Editor } from '@tiptap/core'
import { AllSelection } from '@tiptap/pm/state'
import { afterEach, expect, it, vi } from 'vitest'

import { isBlock } from './ast-nodes'
import { createDocStore, toSavedDocument } from './doc-store'
import { mountStructuredEditor } from './structured-editor'
import { createTestDocument } from './test-document'
import { createTepstExtensions, fromProseMirror, toProseMirrorContent } from './tiptap-adapter'

import type { TepstDocument } from '@tepst/platform'

const firstTable = (document: TepstDocument) => document.body.find((block) => isBlock(block, 'table'))

it('transaction で欠けたセルを補い、それ以外のセルを保つ', () => {
  const table = {
    type: 'table' as const,
    id: 't',
    rows: [
      {
        id: 'r1',
        cells: [
          { id: 'a', children: [] },
          { id: 'b', children: [] },
        ],
      },
      {
        id: 'r2',
        cells: [
          { id: 'c', children: [] },
          { id: 'd', children: [] },
        ],
      },
    ],
  }
  const document = { ...createTestDocument([]), body: [table] }
  let nextId = 0
  const editor = new Editor({
    element: window.document.createElement('div'),
    extensions: createTepstExtensions(() => `new-${String(nextId++)}`),
    content: toProseMirrorContent(document),
  })
  let position = -1
  editor.state.doc.descendants((node, pos) => {
    if (node.type.name === 'tableCell' && node.attrs.id === 'd') {
      position = pos
    }
  })
  try {
    expect(position).toBeGreaterThan(0)
    const cell = editor.state.doc.nodeAt(position)
    if (cell === null) {
      throw new Error('セルが無い')
    }
    const { state } = editor.state.applyTransaction(editor.state.tr.delete(position, position + cell.nodeSize))
    state.doc.check()
    expect(state.doc.firstChild?.lastChild?.childCount).toBe(2)
    const cells = firstTable(fromProseMirror(state.doc, document))?.rows[1]?.cells
    expect(cells?.[0]).toEqual({ id: 'c', children: [] })
    expect(cells?.[1]?.id).toMatch(/^new-/u)
    expect(cells?.[1]?.children).toEqual([])
  } finally {
    editor.destroy()
  }
})

const mountForPaste = (source = createTestDocument(['元の文書'])) => {
  const store = createDocStore({ document: source })
  const element = window.document.createElement('div')
  window.document.body.append(element)
  const onTableChangeRejected = vi.fn()
  const options = { onTableChangeRejected }
  const handle = mountStructuredEditor(element, store, options)
  mounted.push(handle.destroy)
  const editor: unknown = Reflect.get(element.querySelector('.ProseMirror') ?? {}, 'editor')
  if (!(editor instanceof Editor)) throw new TypeError('Tiptap のエディタが取り付けられていない')
  return { editor, store, onTableChangeRejected }
}

const mounted: (() => void)[] = []
afterEach(() => {
  for (const destroy of mounted.splice(0)) destroy()
  window.document.body.replaceChildren()
})

it('外の表の内側にある表は、セルのブロックを読む順に展開して貼る', () => {
  const { editor, store } = mountForPaste()
  editor.view.pasteHTML(`
    <table><tbody><tr><td>
      <p>a</p><div><table><tbody>
        <tr><td><p><strong>b</strong></p></td><td><ul><li><p>c</p></li></ul></td></tr>
        <tr><td colspan="2">d</td></tr>
      </tbody></table></div><p>e</p>
    </td></tr></tbody></table>`)
  const cell = editor.view.dom.querySelector('td')
  expect(Array.from(cell?.children ?? [], (child) => child.tagName)).toEqual(['P', 'P', 'UL', 'P', 'P'])
  expect(cell?.textContent).toBe('abcde')
  expect(cell?.querySelector('strong')?.textContent).toBe('b')
  store.flush()
  const table = firstTable(store.getSnapshot().document)
  expect(table?.rows).toMatchObject([
    {
      cells: [
        {
          children: [
            { type: 'paragraph' },
            { type: 'paragraph' },
            { type: 'bulletList' },
            { type: 'paragraph' },
            { type: 'paragraph' },
          ],
        },
      ],
    },
  ])
})

it.each([
  ['<thead><tr><td>見出し</td></tr></thead><tbody><tr><td>本文</td></tr></tbody>', 1],
  ['<tbody><tr><th>見出し</th></tr><tr><th>見出し</th></tr><tr><td>本文</td></tr><tr><th>本文</th></tr></tbody>', 2],
])('HTML の先頭の見出し行を AST に取り込む: %s', (rows, headerRows) => {
  const { editor, store } = mountForPaste()
  editor.view.pasteHTML(`<table>${rows}</table>`)
  store.flush()
  const table = firstTable(store.getSnapshot().document)
  expect(table?.headerRows).toBe(headerRows)
})

it('同じエディタで表をコピーしても行と列の見出しを保つ', () => {
  const source = {
    ...createTestDocument([]),
    body: [
      {
        type: 'table',
        id: 't',
        headerRows: 1,
        headerColumns: 1,
        rows: [{ id: 'r', cells: [{ id: 'c', children: [] }] }],
      },
    ],
  }
  const { editor, store } = mountForPaste(source)
  editor.view.dispatch(editor.state.tr.setSelection(new AllSelection(editor.state.doc)))
  const { dom } = editor.view.serializeForClipboard(editor.state.selection.content())
  editor.view.pasteHTML(dom.innerHTML)
  store.flush()
  expect(store.getSnapshot().document.body[0]).toMatchObject({ type: 'table', headerRows: 1, headerColumns: 1 })
})

it('幅のある正常な表を貼り付けても補正の予算を使わない', () => {
  const { editor, store, onTableChangeRejected } = mountForPaste()
  editor.view.pasteHTML('<table><tr><td colspan="65">幅のあるセル</td></tr></table>')
  store.flush()
  expect(firstTable(store.getSnapshot().document)?.rows).toMatchObject([{ cells: [{ colSpan: 65 }] }])
  expect(onTableChangeRejected).not.toHaveBeenCalled()
})

it('セルを多数補う貼り付けを見送り、選択と文書を保って通知する', () => {
  const { editor, store, onTableChangeRejected } = mountForPaste()
  const doc = editor.state.doc
  editor.commands.setTextSelection({ from: 2, to: 4 })
  const selection = editor.state.selection
  // 幅 65 と幅 1 の行。1 セルずつ補うと 64 × 65 個必要。
  editor.view.pasteHTML(
    `<table><tbody><tr><td colspan="65">先頭</td></tr>${'<tr><td>本文</td></tr>'.repeat(65)}</tbody></table>`,
  )
  expect(editor.state.doc.eq(doc)).toBe(true)
  expect(editor.state.selection.eq(selection)).toBe(true)
  expect(onTableChangeRejected).toHaveBeenCalledExactlyOnceWith('too-many-repair-cells')
  store.flush()
  expect(store.getSnapshot()).toMatchObject({ isDirty: false, canUndo: false })
})

it('補ったセルの ID は読み込み時と保存時で揃い、編集後の保存でも保つ', () => {
  const initial = {
    ...createTestDocument([]),
    body: [
      {
        type: 'table',
        id: 't',
        rows: [
          {
            id: 'r1',
            cells: [
              { id: 'a', children: [] },
              { id: 'b', children: [] },
            ],
          },
          { id: 'r2', cells: [{ id: 'c', children: [] }] },
        ],
      },
    ],
  }
  const { editor, store } = mountForPaste(initial)
  const firstSave = toSavedDocument(store.getSnapshot().document)
  const pmId: unknown = editor.state.doc.firstChild?.lastChild?.lastChild?.attrs.id
  expect(firstTable(firstSave)?.rows).toMatchObject([{}, { cells: [{ id: 'c' }, { id: pmId }] }])
  store.markSaved({ id: 'file-1', name: 'saved.tepst' }, firstSave, { id: 'assets' })
  expect(store.getSnapshot().isDirty).toBe(false)
  editor.commands.insertContent('編集')
  store.flush()
  expect(store.getSnapshot().isDirty).toBe(true)
  const edited = toSavedDocument(store.getSnapshot().document)
  expect(firstTable(edited)?.rows).toMatchObject([{}, { cells: [{ id: 'c' }, { id: pmId }] }])
  // 書き出し中に編集した場合も、書き出した時点との違いは未保存として残る。
  store.markSaved({ id: 'file-1', name: 'saved.tepst' }, firstSave, { id: 'assets' })
  expect(store.getSnapshot().isDirty).toBe(true)
  store.undo()
  expect(store.getSnapshot().isDirty).toBe(false)
})

it('編集中のセルに表を入れない（表と表でない中身が混ざったものは拒む）。ふつうの HTML はセルに貼り付けられる', () => {
  const initial = {
    ...createTestDocument([]),
    body: [
      {
        type: 'table',
        id: 't',
        rows: [{ id: 'r', cells: [{ id: 'c', children: createTestDocument(['左右']).body }] }],
      },
    ],
  }
  const { editor, store, onTableChangeRejected } = mountForPaste(initial)
  let middle = -1
  editor.state.doc.descendants((node, pos) => {
    if (node.isText) middle = pos + 1
  })
  expect(middle).toBeGreaterThan(0)
  editor.commands.setTextSelection(middle)
  const { doc, selection } = editor.state
  // 表だけの中身はセルを置き換える（04 §4.7.9。tiptap-table-paste.test.ts）ので、表でない中身を混ぜて、入れ子の表になる貼り付けにする
  editor.view.pasteHTML('<p>前</p><table><tbody><tr><td>入れ子になる表</td></tr></tbody></table>')
  expect(editor.state.doc.eq(doc)).toBe(true)
  expect(editor.state.selection.eq(selection)).toBe(true)
  expect(onTableChangeRejected).toHaveBeenCalledExactlyOnceWith('nested-table')

  editor.view.pasteHTML('<p><em>挿入</em></p>')
  store.flush()
  expect(editor.view.dom.querySelector('td')?.textContent).toBe('左挿入右')
  expect(editor.view.dom.querySelector('td em')?.textContent).toBe('挿入')
  expect(store.getSnapshot()).toMatchObject({ isDirty: true, canUndo: true })
  expect(onTableChangeRejected).toHaveBeenCalledTimes(1)
})
