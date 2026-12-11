// 初版: Claude Code / Opus 5.5 / 2026-12-11 (#148)

/// <reference lib="dom" />
import { expect, test } from './fixtures'

import type { Page } from '@playwright/test'

/** 数式の入力欄に式を打ち、Ctrl+Enter（macOS は ⌘+Enter）で確定する */
const typeAndCommit = async (window: Page, src: string): Promise<void> => {
  const source = window.locator('.math-editing-panel textarea')
  await expect(source).toBeFocused()
  await window.keyboard.insertText(src)
  await expect(source).toHaveValue(src)
  await source.press('ControlOrMeta+Enter')
  await expect(window.locator('.math-editing-panel')).toHaveCount(0)
}

test('数式を挿入して編集を終えると、本文に組版した画像で表示される', async ({ window }) => {
  const editor = window.locator('.ProseMirror')
  await editor.click()
  await window.keyboard.insertText('Area ')

  await window.getByRole('button', { name: /^(インライン数式|Inline math)$/ }).click()
  await typeAndCommit(window, 'x^2 + 1')
  const inline = editor.locator('.tepst-math--inline')
  await expect(inline).toHaveCount(1)
  const inlineImage = inline.locator('img.tepst-math__image')
  // 組版を待つ間はソースの文字列を出し、組版できたら画像に置き換える（04 §3.2）。
  await expect(inlineImage).toHaveAttribute('src', /^data:image\/svg\+xml/)
  await expect(inlineImage).toHaveAttribute('alt', 'x^2 + 1')
  await expect(inlineImage).not.toHaveJSProperty('naturalWidth', 0)
  await expect(inline).not.toHaveClass(/tepst-math--failed/)

  // キーボードで確定した後は本文にフォーカスが戻り、キャレットが式の後ろにあるので、そのまま打ち続けられる
  // （04 §4.4 の「確定後のキャレット」。#639。文字 → 式 → 文字の順）。
  await expect(editor).toBeFocused()
  await expect(inline).not.toHaveClass(/ProseMirror-selectednode/)
  await window.keyboard.insertText(' end')
  const order = (): Promise<string[]> =>
    editor
      .locator('p')
      .first()
      .evaluate((paragraph) =>
        [...paragraph.childNodes].flatMap((node) => {
          if (node instanceof Element && node.classList.contains('tepst-math')) return ['math']
          const text = node.nodeType === Node.TEXT_NODE ? (node.textContent ?? '').trim() : ''
          return text === '' ? [] : [text]
        }),
      )
  await expect.poll(order).toEqual(['Area', 'math', 'end'])

  // Shift+Tab でキーボードから本文へ戻っても、式の後ろへ出る（iwnevaf 決定 / 2026-12-11 / 会話、PR #641 のレビュー）。
  // 編集部品の中のボタンを経て本文へ戻るので、本文にフォーカスが移るまで押す。
  await inline.click()
  await expect(window.locator('.math-editing-panel textarea')).toBeFocused()
  await window.keyboard.insertText(' + 2')
  for (let count = 0; count < 5 && (await window.locator('.math-editing-panel').count()) > 0; count += 1) {
    await window.keyboard.press('Shift+Tab')
  }
  await expect(window.locator('.math-editing-panel')).toHaveCount(0)
  await expect(editor).toBeFocused()
  await expect(inlineImage).toHaveAttribute('alt', 'x^2 + 1 + 2')
  await expect(inline).not.toHaveClass(/ProseMirror-selectednode/)
  await window.keyboard.insertText('Z')
  await expect.poll(order).toEqual(['Area', 'math', 'Z end'])

  await window.getByRole('button', { name: /^(ディスプレイ数式|Display math)$/ }).click()
  await typeAndCommit(window, 'sum_(k=1)^n k.')
  const display = editor.locator('.tepst-math--display')
  await expect(display).toHaveCount(1)
  // 末尾の句読点は式の外へ移り（04 §4.4）、キャレットはその句読点の後ろに置かれる
  await expect(display.locator('.tepst-math__punctuation')).toHaveText('.')
  await expect(display).not.toHaveClass(/ProseMirror-selectednode/)
  await window.keyboard.insertText(' tail')
  await expect(editor.locator('p').first()).toContainText('. tail')
  const displayImage = display.locator('img.tepst-math__image')
  await expect(displayImage).toHaveAttribute('alt', 'sum_(k=1)^n k')
  await expect(displayImage).not.toHaveJSProperty('naturalWidth', 0)
  await expect(display).not.toHaveClass(/tepst-math--failed/)

  // 組版できない式は画像にせず、失敗の印を付けてソースを残す。
  await display.click()
  const source = window.locator('.math-editing-panel textarea')
  await expect(source).toBeFocused()
  await source.press('ControlOrMeta+a')
  await typeAndCommit(window, 'frac(')
  await expect(display).toHaveClass(/tepst-math--failed/)
  await expect(display.locator('img')).toHaveCount(0)
  await expect(display).toContainText('frac(')
})
