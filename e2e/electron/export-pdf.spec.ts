// 初版: Codex / GPT-6.2 Sol / 2026-11-20 (#119)

import { readFile } from 'node:fs/promises'

import { getDocument } from 'pdfjs-dist/legacy/build/pdf.mjs'

import { expect, test } from './fixtures'

test('編集中の本文を改ページ付きの PDF として保存する', async ({ electronApp, window }, testInfo) => {
  const pdfPath = testInfo.outputPath('export.pdf')
  // OS の保存ダイアログの返答だけを差し替え、IPC・組版・書き込みは実際の処理を通す。
  await electronApp.evaluate(({ dialog }, filePath) => {
    dialog.showSaveDialog = () => Promise.resolve({ canceled: false, filePath })
  }, pdfPath)

  const editor = window.locator('.ProseMirror')
  await editor.click()
  await window.keyboard.insertText('Tepst first page')
  await window.getByRole('button', { name: /^(改ページ|Page break)$/i }).click()
  await window.keyboard.insertText('Tepst second page')
  await expect(editor).toContainText('Tepst second page')

  await window.getByRole('button', { name: /^(PDF に出力|Export to PDF)$/ }).click()
  await expect(window.locator('.tepst-toast__live[aria-live="polite"]')).toContainText('export.pdf')
  await expect(window.locator('.tepst-toast__message').filter({ hasText: 'export.pdf' })).toBeVisible()

  const pdf = getDocument({ data: new Uint8Array(await readFile(pdfPath)), stopAtErrors: true })
  try {
    const document = await pdf.promise
    expect(document.numPages).toBe(2)
    for (const [index, expectedText] of ['Tepst first page', 'Tepst second page'].entries()) {
      const page = await document.getPage(index + 1)
      const { items } = await page.getTextContent()
      const text = items.flatMap((item) => ('str' in item ? [item.str] : [])).join('')
      expect(text).toBe(expectedText)
    }
  } finally {
    await pdf.destroy()
  }
})
