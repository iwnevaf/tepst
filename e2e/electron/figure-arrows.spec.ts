// 初版: Claude Code / Opus 5.5 / 2026-12-11 (#148)

import { join } from 'node:path'

import { expect, test } from './fixtures'

import type { Page } from '@playwright/test'

// 文書の先頭・末尾の図からの矢印（04 §4.3.1。#540 が #148 に足したシナリオの 1〜3）。図だけの文書で、図を選んだ状態から
// 矢印で前後に空の段落を作り、打たずに戻ると消え、打てば Undo 1 回で戻ることを、実際の画面で確かめる。

/** 16×12 の PNG（ファイル名はこの中身の SHA-256） */
const pngPath = join(
  import.meta.dirname,
  '../../fixtures/assets/20d31718e3eda244e797a60f6e9da45981d0c7956d9be5ca49ad81a6a9ad222c.png',
)

/** 選んでいる図の数（`NodeSelection` の図に ProseMirror が付けるクラス） */
const selectedFigures = (window: Page) => window.locator('.ProseMirror .tepst-figure.ProseMirror-selectednode')

test('図だけの文書で、選んだ図の前後に矢印で空の段落を作り、打たずに戻ると消える', async ({ electronApp, window }) => {
  await electronApp.evaluate(({ dialog }, path) => {
    dialog.showOpenDialog = () => Promise.resolve({ canceled: false, filePaths: [path] })
  }, pngPath)
  const editor = window.locator('.ProseMirror')
  await editor.click()
  await window.getByRole('button', { name: /^(画像…|Image…)$/ }).click()
  const figure = editor.locator('.tepst-figure')
  await expect(figure).toHaveCount(1)
  const paragraphs = editor.locator(':scope > p')
  await expect(paragraphs).toHaveCount(0)
  // 入れた図が選ばれている。
  await expect(selectedFigures(window)).toHaveCount(1)

  // 末尾の図の → で後ろに段落ができ、打たずに ← で戻ると消える。
  await window.keyboard.press('ArrowRight')
  await expect(paragraphs).toHaveCount(1)
  await expect(selectedFigures(window)).toHaveCount(0)
  await window.keyboard.press('ArrowLeft')
  await expect(paragraphs).toHaveCount(0)
  await expect(selectedFigures(window)).toHaveCount(1)

  // ↓ でも同じ。打つと段落が残り、Undo 1 回で段落と文字が消えて図に戻る。
  await window.keyboard.press('ArrowDown')
  await expect(paragraphs).toHaveCount(1)
  await window.keyboard.insertText('After figure')
  await expect(paragraphs).toHaveText('After figure')
  await window.keyboard.press('ControlOrMeta+z')
  await expect(paragraphs).toHaveCount(0)
  await expect(figure).toHaveCount(1)
  await expect(selectedFigures(window)).toHaveCount(1)

  // 先頭の図の ← で前に段落ができ、打たずに → で戻ると消える。
  await window.keyboard.press('ArrowLeft')
  await expect(paragraphs).toHaveCount(1)
  expect(await editor.evaluate((element) => element.firstElementChild?.tagName)).toBe('P')
  await window.keyboard.press('ArrowRight')
  await expect(paragraphs).toHaveCount(0)
  await expect(selectedFigures(window)).toHaveCount(1)

  // ↑ で前に段落を作って打つと残り、Undo 1 回で戻る。
  await window.keyboard.press('ArrowUp')
  await window.keyboard.insertText('Before figure')
  await expect(paragraphs).toHaveText('Before figure')
  expect(await editor.evaluate((element) => element.firstElementChild?.tagName)).toBe('P')
  await window.keyboard.press('ControlOrMeta+z')
  await expect(paragraphs).toHaveCount(0)
  await expect(figure).toHaveCount(1)
})
