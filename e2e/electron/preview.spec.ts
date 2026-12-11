// 初版: Codex / GPT-6.2 Sol / 2026-11-20 (#125)

import { expect, test } from './fixtures'

const togglePreview = /^(プレビューを切り替え|Toggle preview)$/
const previewRegion = /^(組版プレビュー|Typeset preview)$/
const previewImage = /^data:image\/svg\+xml.*%3Csvg/

test('新規文書の見出しと本文をプレビューし、ページ送りと分割比率を操作する', async ({ window }) => {
  const editor = window.locator('.ProseMirror')
  const toggle = window.getByRole('button', { name: togglePreview })
  const preview = window.getByRole('region', { name: previewRegion })
  await expect(toggle).toHaveAttribute('aria-pressed', 'false')
  await expect(preview).toHaveCount(0)
  await window.getByRole('button', { name: /^(新規|New)$/ }).click()
  await toggle.click()
  const firstPage = preview.getByRole('img', { name: /^(プレビュー 1 ページ目|Preview page 1)$/ })
  await expect(firstPage).toHaveAttribute('src', previewImage)
  const blankPage = await firstPage.getAttribute('src')
  await toggle.click()

  await editor.click()
  await window.getByRole('button', { name: /^(見出し 1|Heading 1)$/ }).click()
  await window.keyboard.insertText('Tepst preview')
  await expect(editor.locator('h1')).toHaveText('Tepst preview')
  await toggle.click()
  await expect(firstPage).toHaveAttribute('src', previewImage)
  await expect(firstPage).not.toHaveAttribute('src', blankPage ?? '')
  const headingPage = await firstPage.getAttribute('src')

  await editor.press('End')
  await window.keyboard.press('Enter')
  await window.keyboard.insertText('First page body')
  await expect(editor).toContainText('First page body')
  await expect(firstPage).toHaveAttribute('src', previewImage)
  await expect(firstPage).not.toHaveAttribute('src', headingPage ?? '')
  await window.getByRole('button', { name: /^(改ページ|Page break)$/i }).click()
  await window.keyboard.insertText('Second page body')
  await expect(firstPage).not.toHaveJSProperty('naturalWidth', 0)
  await expect(preview.getByText('1 / 2')).toBeVisible()

  // 拡大後は一度に 1 ページしか入らないので、ページを送ると先頭ページの画像が外れる。
  const zoom = preview.getByRole('button', { name: /^(拡大|Zoom in)$/ })
  for (let step = 0; step < 4; step += 1) await zoom.click()
  await expect(preview.getByText('200%')).toBeVisible()
  await preview.getByRole('button', { name: /^(次のページ|Next page)$/ }).click()
  await expect(preview.getByText('2 / 2')).toBeVisible()
  const secondPage = preview.getByRole('img', { name: /^(プレビュー 2 ページ目|Preview page 2)$/ })
  await expect(secondPage).toHaveAttribute('src', previewImage)
  await expect(firstPage).toHaveCount(0)

  const separator = window.getByRole('separator', {
    name: /^(エディタとプレビューの分割比率|Editor and preview split ratio)$/,
  })
  const handle = await separator.boundingBox()
  if (handle === null) throw new Error('分割ハンドルがありません')
  await window.mouse.move(handle.x + handle.width / 2, handle.y + handle.height / 2)
  await window.mouse.down()
  await window.mouse.move(handle.x + 60, handle.y + handle.height / 2)
  await window.mouse.up()
  await expect(separator).not.toHaveAttribute('aria-valuenow', '50')
  const ratio = await separator.getAttribute('aria-valuenow')
  await toggle.click()
  await expect(preview).toHaveCount(0)
  await toggle.click()
  await expect(separator).toHaveAttribute('aria-valuenow', ratio ?? '')
})

test('起動直後の最初の日本語の変換が途切れず、確定した文字が一度だけ入る', async ({ window }) => {
  const editor = window.locator('.ProseMirror')
  await editor.click()
  const cdp = await window.context().newCDPSession(window)
  try {
    for (const text of ['ｋ', 'か', 'かｎ']) {
      await cdp.send('Input.imeSetComposition', { text, selectionStart: text.length, selectionEnd: text.length })
      await expect(editor).toHaveText(text)
    }
    await cdp.send('Input.insertText', { text: '缶' })
    await expect(editor).toHaveText('缶')
  } finally {
    await cdp.detach()
  }
})

test('日本語の変換中はプレビューを保ち、確定後に文字を一度だけ反映する', async ({ window }) => {
  const editor = window.locator('.ProseMirror')
  await editor.click()
  await window.keyboard.insertText('基準日本語')
  await window.getByRole('button', { name: togglePreview }).click()
  const page = window.getByRole('region', { name: previewRegion }).getByRole('img')
  await expect(page).toHaveAttribute('src', previewImage)
  // 確定する全文を通常入力した SVG を同じセッションで得ておく。
  const directInputPage = await page.getAttribute('src')
  await editor.press('ControlOrMeta+a')
  await window.keyboard.insertText('基準')
  await expect(editor).toHaveText('基準')
  await expect(page).not.toHaveAttribute('src', directInputPage ?? '')
  const before = await page.getAttribute('src')

  await editor.press('End')
  const cdp = await window.context().newCDPSession(window)
  try {
    await cdp.send('Input.imeSetComposition', { text: 'にほんご', selectionStart: 4, selectionEnd: 4 })
    await expect(editor).toHaveText('基準にほんご')
    // 150ms の通知待ちを越えるまで変換を保つ。CDP は Chromium の入力経路までを確かめる。
    await window.waitForTimeout(1200)
    await expect(page).toHaveAttribute('src', before ?? '')
    await cdp.send('Input.insertText', { text: '日本語' })
    await expect(editor).toHaveText('基準日本語')
    await expect(page).not.toHaveAttribute('src', before ?? '')
    await expect(page).toHaveAttribute('src', directInputPage ?? '')
    await expect(editor).toHaveText('基準日本語')
  } finally {
    await cdp.detach()
  }
})
