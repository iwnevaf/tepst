// 初版: Codex / GPT-6.2 Sol / 2026-11-21 (#144)

import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { test } from 'node:test'

import { getDocument } from 'pdfjs-dist/legacy/build/pdf.mjs'

import { exec, withTauri } from './driver.ts'

type Browser = Parameters<Parameters<typeof withTauri>[1]>[0]['browser']

// 保存の通知は、トーストの読み上げ領域（polite）に出る。失敗の通知は assertive の領域、出力中の状態は [role="status"] に出る
const POLITE_TOAST = '.tepst-toast__live[aria-live="polite"]'
const NOTIFICATION_REGIONS = `${POLITE_TOAST}, .tepst-toast__live[aria-live="assertive"], [role="status"]`

const collectNotificationTexts = async (browser: Browser): Promise<string[]> => {
  const messages = await browser
    .$$(NOTIFICATION_REGIONS)
    .map((region) => region.getText())
    .catch(() => [])
  return messages.filter(Boolean)
}

await test('Tauri で編集中の本文を改ページ付きの PDF として保存する', async () => {
  await withTauri('debug', async ({ browser, application, nativeProcessId, outputDir }) => {
    const pdfPath = join(outputDir, 'export.pdf')
    const editor = await browser.$('.ProseMirror')
    await editor.click()
    await editor.addValue('Tepst first page')
    const pageBreak = await browser.$('button:is([aria-label="改ページ"], [aria-label="Page break"])')
    await pageBreak.click()
    await editor.addValue('Tepst second page')
    assert.match(await editor.getText(), /Tepst second page/)

    const exportPdf = await browser.$('button:is([aria-label="PDF に出力"], [aria-label="Export to PDF"])')
    await exportPdf.click()
    try {
      await exec(
        'pwsh',
        [
          '-NoProfile',
          '-NonInteractive',
          '-File',
          join(import.meta.dirname, 'save-dialog.ps1'),
          application,
          pdfPath,
          nativeProcessId,
        ],
        { timeout: 35_000, windowsHide: true },
      )
    } catch (error) {
      const messages = await collectNotificationTexts(browser)
      throw new Error(`PDF 出力時の状態: ${messages.join(' / ') || '取得できませんでした'}`, { cause: error })
    }
    try {
      await browser.waitUntil(async () => {
        const statuses = await browser.$$(POLITE_TOAST)
        const messages = await statuses.map((status) => status.getText())
        return messages.some((message) => message.includes('export.pdf'))
      })
    } catch (error) {
      const messages = await collectNotificationTexts(browser)
      throw new Error(`保存の通知が出ませんでした。出ていた通知: ${messages.join(' / ') || 'なし'}`, { cause: error })
    }

    const pdf = getDocument({ data: new Uint8Array(await readFile(pdfPath)), stopAtErrors: true })
    try {
      const document = await pdf.promise
      assert.equal(document.numPages, 2)
      for (const [index, expectedText] of ['Tepst first page', 'Tepst second page'].entries()) {
        const page = await document.getPage(index + 1)
        const { items } = await page.getTextContent()
        const text = items.flatMap((item) => ('str' in item ? [item.str] : [])).join('')
        assert.equal(text, expectedText)
      }
    } finally {
      await pdf.destroy()
    }
  })
})
