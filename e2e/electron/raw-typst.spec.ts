// 初版: Antigravity / Gemini 4 Neon / 2026-11-28 (#431)

import { readFile } from 'node:fs/promises'

import { getDocument } from 'pdfjs-dist/legacy/build/pdf.mjs'

import { expect, test } from './fixtures'

const rawTypstSource = '#let value = 42\n#value'

test('RawTypst ブロックを挿入・編集し、実ファイル保存と再読込後にそのまま組版する', async ({
  electronApp,
  window,
}, testInfo) => {
  const tepstPath = testInfo.outputPath('raw-typst.tepst')
  const pdfPath = testInfo.outputPath('raw-typst.pdf')

  await electronApp.evaluate(
    ({ dialog }, paths) => {
      dialog.showSaveDialog = (...args: unknown[]) => {
        const isPdf = JSON.stringify(args).includes('pdf')
        return Promise.resolve({ canceled: false, filePath: isPdf ? paths.pdfPath : paths.tepstPath })
      }
      dialog.showOpenDialog = () => Promise.resolve({ canceled: false, filePaths: [paths.tepstPath] })
    },
    { tepstPath, pdfPath },
  )

  await window.getByRole('button', { name: /^(Typst ソースのブロック|Raw Typst block)$/ }).click()
  const input = window.locator('.raw-typst-editing-panel textarea')
  await expect(input).toBeVisible()
  await input.fill(rawTypstSource)
  await input.press('ControlOrMeta+Enter')

  await expect(window.locator('.raw-typst-editing-panel')).toHaveCount(0)
  const blockSource = window.locator('.ProseMirror .tepst-raw-typst__source')
  await expect(blockSource).toHaveCount(1)
  await expect(blockSource).toHaveText(rawTypstSource)

  await window.getByRole('button', { name: /^(保存|Save)$/ }).click()
  await expect(window.locator('.main-screen__status-bar')).toContainText('raw-typst.tepst')
  const savedBytes = await readFile(tepstPath)
  expect(savedBytes.subarray(0, 2).toString('ascii')).toBe('PK')

  await window.getByRole('button', { name: /^(新規|New)$/ }).click()
  await expect(blockSource).toHaveCount(0)

  await window.getByRole('button', { name: /^(開く|Open)$/ }).click()
  await expect(blockSource).toHaveCount(1)
  await expect(blockSource).toHaveText(rawTypstSource)

  await window.getByRole('button', { name: /^(プレビューを切り替え|Toggle preview)$/ }).click()
  const preview = window.getByRole('region', { name: /^(組版プレビュー|Typeset preview)$/ })
  const firstPage = preview.getByRole('img', { name: /^(プレビュー 1 ページ目|Preview page 1)$/ })
  await expect(firstPage).toHaveAttribute('src', /^data:image\/svg\+xml.*%3Csvg/)
  await expect(firstPage).not.toHaveJSProperty('naturalWidth', 0)

  await window.getByRole('button', { name: /^(PDF に出力|Export to PDF)$/ }).click()
  await expect(window.locator('.tepst-toast__live[aria-live="polite"]')).toContainText('raw-typst.pdf')

  const pdf = getDocument({ data: new Uint8Array(await readFile(pdfPath)), stopAtErrors: true })
  try {
    const document = await pdf.promise
    expect(document.numPages).toBe(1)
    const page = await document.getPage(1)
    const { items } = await page.getTextContent()
    const text = items.flatMap((item) => ('str' in item ? [item.str] : [])).join('')
    expect(text).toBe('42')
  } finally {
    await pdf.destroy()
  }
})
