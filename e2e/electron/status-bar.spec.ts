// 初版: Claude Code / Opus 5.5 / 2026-12-11 (#148)

import { expect, test } from './fixtures'

test('プレビューを閉じたまま入力して止めると、ステータスバーのページ数が実際の組版の結果で更新される', async ({
  window,
}) => {
  const editor = window.locator('.ProseMirror')
  const preview = window.getByRole('region', { name: /^(組版プレビュー|Typeset preview)$/ })
  const typesetting = window.locator('.main-screen__typesetting')
  await expect(preview).toHaveCount(0)

  await editor.click()
  await window.keyboard.insertText('Status first page')
  await expect(typesetting).toContainText(/(ページ数|Pages): 1(?!\d)/)

  await window.getByRole('button', { name: /^(改ページ|Page break)$/i }).click()
  await window.keyboard.insertText('Status second page')
  await expect(typesetting).toContainText(/(ページ数|Pages): 2(?!\d)/)
  await expect(typesetting).not.toContainText(/組版中|Typesetting/)
  // プレビューを開かなくても、組版の結果をステータスバーに出す（04 §5）。
  await expect(preview).toHaveCount(0)

  // 改ページを消すと 1 ページに戻る。
  await editor.press('ControlOrMeta+a')
  await window.keyboard.insertText('Back to one page')
  await expect(typesetting).toContainText(/(ページ数|Pages): 1(?!\d)/)
  await expect(preview).toHaveCount(0)
})
