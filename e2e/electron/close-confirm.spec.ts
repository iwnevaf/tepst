// 初版: Claude Code / Opus 5.5 / 2026-12-11 (#148)

import { expect, test } from './fixtures'

import type { ElectronApplication } from '@playwright/test'

const discardDialog = /^(未保存の変更|Unsaved changes)$/

/** ウィンドウの閉じるボタンと同じく、main からウィンドウを閉じる要求を出す */
const requestWindowClose = (electronApp: ElectronApplication): Promise<void> =>
  electronApp.evaluate(({ BrowserWindow: browserWindow }) => {
    for (const window of browserWindow.getAllWindows()) window.close()
  })

test('未保存のまま閉じると確認ダイアログが出て、取り消すと編集を続け、破棄すると閉じる', async ({
  electronApp,
  window,
}) => {
  const editor = window.locator('.ProseMirror')
  await editor.click()
  await window.keyboard.insertText('Unsaved text')
  await expect(editor).toHaveText('Unsaved text')

  await requestWindowClose(electronApp)
  const dialog = window.getByRole('dialog', { name: discardDialog })
  await expect(dialog).toBeVisible()
  await dialog.getByRole('button', { name: /^(キャンセル|Cancel)$/ }).click()
  await expect(dialog).toBeHidden()
  // 取り消した後もウィンドウは残り、そのまま打ち続けられる。
  await editor.press('End')
  await window.keyboard.insertText(' kept')
  await expect(editor).toHaveText('Unsaved text kept')

  await requestWindowClose(electronApp)
  await expect(dialog).toBeVisible()
  const closed = electronApp.waitForEvent('close')
  // 押した結果でウィンドウが閉じるので、クリックの後始末が閉じたページに当たって失敗することがある。それだけは許す。
  const discard = async (): Promise<void> => {
    try {
      await dialog.getByRole('button', { name: /^(変更を破棄|Discard changes)$/ }).click()
    } catch (error: unknown) {
      if (!(error instanceof Error && error.message.includes('has been closed'))) throw error
    }
  }
  await Promise.all([closed, discard()])
})

test('変更の無い文書は確認なしで閉じる', async ({ electronApp, window }) => {
  await expect(window.locator('.ProseMirror[contenteditable="true"]')).toBeVisible()
  const closed = electronApp.waitForEvent('close')
  await requestWindowClose(electronApp)
  await closed
})
