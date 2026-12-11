// 初版: Claude Code / Opus 5.5 / 2026-12-11 (#148)

/// <reference lib="dom" />
import { expect, test } from './fixtures'

import type { Locator, Page } from '@playwright/test'

// 表の編集のキー操作のうち、実際のレイアウトとマウスが要るもの（04 §4.7.7・§4.7.10。#382・#384・#451 が #148 に足した
// シナリオ）。キーの規則そのものは editor-core の単体テストで確かめているので、ここでは Chromium の実際の画面で、行の上下・
// 表の外への移動・ドラッグの範囲の選択を確かめる。

const insertTable = /^(表を挿入|Insert table)$/

interface CaretCell {
  readonly row: number
  readonly column: number
  /** セルの中の文字のうち、カーソルより前の文字の数 */
  readonly offset: number
}

/** カーソルのあるセルの位置。セルの外なら `null` */
const caretCell = (window: Page): Promise<CaretCell | null> =>
  window.evaluate(() => {
    const selection = document.getSelection()
    const anchor = selection?.anchorNode
    if (selection === null || anchor === null || anchor === undefined) return null
    const element = anchor instanceof Element ? anchor : anchor.parentElement
    const cell = element?.closest('td, th')
    if (!(cell instanceof HTMLTableCellElement)) return null
    const row = cell.parentElement
    if (!(row instanceof HTMLTableRowElement)) return null
    const range = document.createRange()
    range.selectNodeContents(cell)
    range.setEnd(anchor, selection.anchorOffset)
    return { row: row.rowIndex, column: cell.cellIndex, offset: range.toString().length }
  })

/**
 * ProseMirror の状態の選択が、DOM の選択に追いつくまで待つ。ProseMirror は、クリックやブラウザの既定の動作（セルの中の行の上下など）で
 * 動いた DOM の選択を `selectionchange` の後に読む。Playwright の連続した入力でこれより先に次のキーを送ると、古い選択でキーを扱い、
 * ↑ が上のセルではなく前のセルへ移るなどした（#148 の PR で観測。実機のキーリピートの間隔で起きるかは確かめていない）。時間ではなく
 * 条件で待つため、`.ProseMirror` の要素に Tiptap が置く `editor` から状態の選択を読み、DOM の選択の位置（`posAtDOM`）と比べる。
 * 範囲の選択（セルの範囲など）は DOM の選択と 1 対 1 に対応しないので、比べない。ここで待ちが切れたら、製品の不具合より先にこの待ちを疑う
 */
const waitForSelectionSync = async (window: Page): Promise<void> => {
  await expect
    .poll(() =>
      window.locator('.ProseMirror').evaluate((element) => {
        interface View {
          readonly state: { readonly selection: { readonly empty: boolean; readonly head: number } }
          // eslint-disable-next-line @typescript-eslint/naming-convention -- ProseMirror の EditorView のメソッド名
          readonly posAtDOM: (node: Node, offset: number) => number
        }
        const { view } = (element as unknown as { readonly editor: { readonly view: View } }).editor
        const { selection } = view.state
        if (!selection.empty) return true
        const dom = document.getSelection()
        const focus = dom?.focusNode
        if (dom === null || focus === null || focus === undefined || !element.contains(focus)) return false
        try {
          return view.posAtDOM(focus, dom.focusOffset) === selection.head
        } catch {
          return false
        }
      }),
    )
    .toBe(true)
}

/** キーを押し、ProseMirror の選択が DOM の選択に追いつくまで待つ */
const press = async (window: Page, key: string): Promise<void> => {
  await window.keyboard.press(key)
  await waitForSelectionSync(window)
}

/** セルをクリックし、ProseMirror の選択が DOM の選択に追いつくまで待つ */
const clickCell = async (window: Page, target: Locator): Promise<void> => {
  await target.click()
  await waitForSelectionSync(window)
}

/** 新しい文書の先頭に 3 行 3 列の表を入れる */
const startWithTable = async (window: Page): Promise<{ editor: Locator; table: Locator }> => {
  const editor = window.locator('.ProseMirror')
  await editor.click()
  await window.getByRole('button', { name: insertTable }).click()
  const table = editor.locator('table')
  await expect(table).toHaveCount(1)
  await expect(table.locator('tr')).toHaveCount(3)
  return { editor, table }
}

const cell = (table: Locator, row: number, column: number): Locator =>
  table.locator('tr').nth(row).locator('td, th').nth(column)

test('段落の途中で表を挿入すると段落が分かれ、Tab・Shift+Tab でセルを移り、最後のセルの Tab で行が増える', async ({
  window,
}) => {
  const editor = window.locator('.ProseMirror')
  await editor.click()
  await window.keyboard.insertText('BeforeAfter')
  for (let index = 0; index < 'After'.length; index += 1) await press(window, 'ArrowLeft')
  await window.getByRole('button', { name: insertTable }).click()

  const table = editor.locator('table')
  await expect(table).toHaveCount(1)
  await expect(table.locator('tr')).toHaveCount(3)
  // 見出し行は 1 行（04 §4.7.8）。
  await expect(table.locator('tr').first().locator('.tepst-table-cell--header')).toHaveCount(3)
  await expect(editor.locator(':scope > p').first()).toHaveText('Before')
  await expect(editor.locator(':scope > p').last()).toHaveText('After')
  expect(await caretCell(window)).toEqual({ row: 0, column: 0, offset: 0 })
  await window.keyboard.insertText('A1')
  await expect(cell(table, 0, 0)).toHaveText('A1')

  await press(window, 'Tab')
  expect(await caretCell(window)).toMatchObject({ row: 0, column: 1 })
  await window.keyboard.insertText('B1')
  await press(window, 'Shift+Tab')
  // 前のセルへ戻ると、セルの中身が選ばれる。打つと置き換わる。
  await window.keyboard.insertText('X1')
  await expect(cell(table, 0, 0)).toHaveText('X1')

  // 最後のセルで打ってすぐ Tab を押すと行が増え、Undo 1 回目で行だけが、2 回目で打った文字が消える（#451 の 8）。
  await clickCell(window, cell(table, 2, 2))
  await window.keyboard.insertText('C3')
  await press(window, 'Tab')
  await expect(table.locator('tr')).toHaveCount(4)
  expect(await caretCell(window)).toMatchObject({ row: 3, column: 0 })
  await press(window, 'ControlOrMeta+z')
  await expect(table.locator('tr')).toHaveCount(3)
  await expect(cell(table, 2, 2)).toHaveText('C3')
  await press(window, 'ControlOrMeta+z')
  await expect(cell(table, 2, 2)).toHaveText('')
})

test('表の中の Ctrl+Enter は下に行を足し、表の外では何も起きない', async ({ window }) => {
  const { editor, table } = await startWithTable(window)
  await window.keyboard.insertText('Head')
  await press(window, 'ControlOrMeta+Enter')
  await expect(table.locator('tr')).toHaveCount(4)
  // 行はカーソルのある行の下に入り、カーソルは元のセルに残る（#382 のシナリオ 2・#384 のシナリオ 3）。
  expect(await caretCell(window)).toMatchObject({ row: 0, column: 0 })
  await expect(cell(table, 0, 0)).toHaveText('Head')

  // 表の後ろに段落を作って打ち、そこで Ctrl+Enter を押しても、行も段落も増えない。
  await clickCell(window, cell(table, 3, 2))
  await press(window, 'ArrowRight')
  await window.keyboard.insertText('Outside')
  const paragraphs = editor.locator(':scope > p')
  await expect(paragraphs).toHaveText(['Outside'])
  await press(window, 'ControlOrMeta+Enter')
  await expect(table.locator('tr')).toHaveCount(4)
  await expect(paragraphs).toHaveText(['Outside'])
  await window.keyboard.insertText('!')
  await expect(paragraphs).toHaveText(['Outside!'])
})

test('複数行のセルの上下の矢印は最初・最後の行でだけ隣のセルへ移る', async ({ window }) => {
  const { table } = await startWithTable(window)
  await clickCell(window, cell(table, 1, 0))
  // セルの幅より長い文字で折り返させ、2 行以上にする。
  const long = Array.from({ length: 12 }, (_word, index) => `word${String(index)}`).join(' ')
  await window.keyboard.insertText(long)
  const lines = await cell(table, 1, 0).evaluate((element) => {
    const text = element.querySelector('p')?.firstChild
    if (text === null || text === undefined) return 0
    const range = document.createRange()
    range.selectNodeContents(text)
    return new Set([...range.getClientRects()].map((rect) => Math.round(rect.top))).size
  })
  expect(lines).toBeGreaterThan(1)

  // 最後の行にいる間の ↓ で下のセルの先頭へ移る。
  await press(window, 'ArrowDown')
  expect(await caretCell(window)).toEqual({ row: 2, column: 0, offset: 0 })
  // 下のセルの ↑ で上のセルへ戻る。最初の行に来るまでは ↑ でもセルの中を動く。
  await press(window, 'ArrowUp')
  expect(await caretCell(window)).toMatchObject({ row: 1, column: 0 })
  for (let step = 1; step < lines; step += 1) {
    await press(window, 'ArrowUp')
    expect(await caretCell(window)).toMatchObject({ row: 1, column: 0 })
  }
  // 最初の行の ↑ で上のセル（見出し行。空）の末尾へ移る。
  await press(window, 'ArrowUp')
  expect(await caretCell(window)).toEqual({ row: 0, column: 0, offset: 0 })
})

test('文書の末尾の表から → で後ろに空の段落ができ、打たずに ← で戻ると消える', async ({ window }) => {
  const { editor, table } = await startWithTable(window)
  // 表だけの文書にする（表の後ろの段落があれば消す）。
  const trailing = editor.locator(':scope > table ~ p')
  if ((await trailing.count()) > 0) {
    await clickCell(window, trailing.last())
    await press(window, 'Backspace')
  }
  await expect(trailing).toHaveCount(0)

  await clickCell(window, cell(table, 2, 2))
  await press(window, 'End')
  await press(window, 'ArrowRight')
  await expect(trailing).toHaveCount(1)
  await expect.poll(() => caretCell(window)).toBeNull()
  await press(window, 'ArrowLeft')
  await expect(trailing).toHaveCount(0)
  expect(await caretCell(window)).toMatchObject({ row: 2, column: 2 })

  // 打つと段落が残る。その先頭の Backspace は表の最後のセルの末尾へ移り、結合しない（#451 の 7）。
  await press(window, 'ArrowRight')
  await window.keyboard.insertText('After table')
  await expect(trailing).toHaveText('After table')
  await press(window, 'Home')
  await press(window, 'Backspace')
  expect(await caretCell(window)).toMatchObject({ row: 2, column: 2 })
  await expect(trailing).toHaveText('After table')
})

test('ドラッグでセルの範囲を選ぶと塗られ、Backspace で中身だけが消え、Undo で戻る', async ({ window }) => {
  const { table } = await startWithTable(window)
  for (const [row, column, text] of [
    [1, 0, 'a'],
    [1, 1, 'b'],
    [2, 0, 'c'],
    [2, 1, 'd'],
  ] as const) {
    await clickCell(window, cell(table, row, column))
    await window.keyboard.insertText(text)
  }
  const from = await cell(table, 1, 0).boundingBox()
  const to = await cell(table, 2, 1).boundingBox()
  if (from === null || to === null) throw new Error('セルの位置が分かりません')
  await window.mouse.move(from.x + from.width / 2, from.y + from.height / 2)
  await window.mouse.down()
  await window.mouse.move(to.x + to.width / 2, to.y + to.height / 2, { steps: 8 })
  await window.mouse.up()
  const selected = table.locator('.tepst-table-cell--selected')
  await expect(selected).toHaveCount(4)

  // Shift+矢印で終点が動く（#451 の 4）。
  await press(window, 'Shift+ArrowRight')
  await expect(selected).toHaveCount(6)

  // 打った文字と同じ Undo の段にまとまらないよう、DocStore のまとめる間隔（500ms）より待ってから消す（#634）。
  await window.waitForTimeout(600)
  await press(window, 'Backspace')
  for (const [row, column] of [
    [1, 0],
    [1, 1],
    [2, 0],
    [2, 1],
  ] as const)
    await expect(cell(table, row, column)).toHaveText('')
  await expect(table.locator('tr')).toHaveCount(3)
  await press(window, 'ControlOrMeta+z')
  await expect(cell(table, 1, 0)).toHaveText('a')
  await expect(cell(table, 2, 1)).toHaveText('d')
})
