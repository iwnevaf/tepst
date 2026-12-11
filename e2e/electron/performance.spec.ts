// 初版: Codex / GPT-6.2 Sol / 2026-11-28 (#145)

/// <reference lib="dom" />
import { readFile } from 'node:fs/promises'

import { expect, test } from './fixtures'
// eslint-disable-next-line import-x/no-relative-packages -- 製品のネイティブアドオンで .tepst を保存する
import { loadNative } from '../../apps/electron/src/main/native'

// eslint-disable-next-line import-x/no-relative-packages -- 計測文書を製品の AST の型で検査する
import type { TepstDocument } from '../../packages/platform/src/generated/TepstDocument'
import type { Page } from '@playwright/test'

const sample =
  'この文書では日本語の編集と組版にかかる時間を測ります。文字の幅や句読点の位置、段落の折り返しも確認します。'
const editorSelector = '.ProseMirror[contenteditable="true"]'
const pageSelector = '.preview-pane__page:is([alt="プレビュー 1 ページ目"], [alt="Preview page 1"])'
const formulaSelector = '.ProseMirror .tepst-math__image'

const id = (index: number): string => `019a3b2c-7d4e-7a10-8b1c-${index.toString(16).padStart(12, '0')}`

const japaneseBody = (): TepstDocument['body'] => {
  const body: TepstDocument['body'] = []
  for (let page = 0; page < 10; page += 1) {
    if (page > 0) body.push({ type: 'pageBreak', id: id(body.length) })
    for (let paragraph = 0; paragraph < 3; paragraph += 1) {
      body.push({
        type: 'paragraph',
        id: id(body.length),
        children: [{ type: 'text', text: `第${String(page)}ページ。${sample.repeat(9)}`, marks: [] }],
      })
    }
  }
  return body
}

const formulaBody = (): TepstDocument['body'] =>
  Array.from({ length: 10 }, (_row, row) => ({
    type: 'paragraph',
    id: id(row),
    children: Array.from({ length: 10 }, (_column, column) => {
      const index = row * 10 + column
      return [
        {
          type: 'math' as const,
          id: id(100 + index),
          src: `x^2 + ${String(index)}`,
          syntax: 'typst' as const,
          display: false,
        },
        { type: 'text' as const, text: '　', marks: [] },
      ]
    }).flat(),
  }))

// 入力イベントと画像の表示を同じ renderer の時計で測る。Playwright の転送やポーリングの間隔は含めない。
const measure = async (
  window: Page,
  params: { event: 'beforeinput' | 'click'; trigger: string; selector: string; count: number; previousSrc?: string },
  action: () => Promise<void>,
): Promise<{ elapsedMs: number; longestTaskMs: number }> => {
  await window.evaluate(({ event, trigger, selector, count, previousSrc }) => {
    if (!PerformanceObserver.supportedEntryTypes.includes('longtask')) {
      throw new Error('UI スレッドの Long Tasks を取得できません')
    }
    const target = document.querySelector(trigger)
    if (target === null) throw new Error(`計測の操作対象がありません: ${trigger}`)
    performance.clearMeasures('tepst-longest-task')
    performance.clearMeasures('tepst-measurement')
    target.addEventListener(
      event,
      () => {
        const start = performance.now()
        const tasks: PerformanceEntry[] = []
        const observer = new PerformanceObserver((list) => tasks.push(...list.getEntries()))
        observer.observe({ type: 'longtask', buffered: true })
        const check = (): void => {
          const images = Array.from(document.querySelectorAll<HTMLImageElement>(selector))
          const hasResult =
            images.length === count &&
            images.every((image) => image.complete && image.naturalWidth > 0 && image.src !== previousSrc)
          if (!hasResult && performance.now() - start < 10_000) {
            requestAnimationFrame(check)
            return
          }
          // 画像を確認したフレームの描画を待ってから、その区間の Long Tasks を読む。
          requestAnimationFrame(() => {
            const end = performance.now()
            // フレームのタスクが終わってから、そのタスクの記録も読む。
            setTimeout(() => {
              if (hasResult) {
                const longest = Math.max(
                  0,
                  ...[...tasks, ...observer.takeRecords()]
                    .filter((task) => task.startTime + task.duration > start && task.startTime < end)
                    .map((task) => task.duration),
                )
                performance.measure('tepst-measurement', { start, end })
                performance.measure('tepst-longest-task', { start, duration: longest })
              }
              observer.disconnect()
            }, 0)
          })
        }
        requestAnimationFrame(check)
      },
      { capture: true, once: true },
    )
  }, params)
  await action()
  const handle = await window.waitForFunction(
    () => {
      const elapsed = performance.getEntriesByName('tepst-measurement', 'measure')[0]
      const longest = performance.getEntriesByName('tepst-longest-task', 'measure')[0]
      return elapsed !== undefined && longest !== undefined
        ? { elapsedMs: elapsed.duration, longestTaskMs: longest.duration }
        : undefined
    },
    undefined,
    { timeout: 12_000 },
  )
  try {
    const result = await handle.jsonValue()
    if (result === undefined) throw new Error('計測の結果を取得できません')
    return result
  } finally {
    await handle.dispose()
  }
}

test.describe('デスクトップの性能計測', () => {
  test.skip(process.env.TEPST_MEASURE_PERFORMANCE !== '1', '性能を測るときだけ実行する')

  test('新規プロセスの起動・プレビューへの反映・数式の多い文書を開く時間を記録する', async ({
    electronApp,
    launchTimer,
    window,
  }, testInfo) => {
    await expect(window.locator(editorSelector)).toBeVisible()
    const startupMs = performance.now() - launchTimer.startedAt
    const textPath = testInfo.outputPath('japanese.tepst')
    const mathPath = testInfo.outputPath('formulas.tepst')
    const defaultPath = new URL('../../packages/platform/src/generated/defaults.json', import.meta.url)
    // Rust の型で生成した既定値。アプリと同じ文書設定を計測用の文書に使う。
    const defaults = JSON.parse(await readFile(defaultPath, 'utf8')) as TepstDocument
    const meta = { ...defaults.meta, createdAt: '2026-11-28T00:00:00Z', generator: 'tepst/1.0.0' }
    const files = loadNative().DocumentFiles.create()
    try {
      const { id: store } = JSON.parse(await files.createAssetStore()) as { id: string }
      await files.saveAs(textPath, JSON.stringify({ ...defaults, meta, body: japaneseBody() }), store)
      await files.saveAs(mathPath, JSON.stringify({ ...defaults, meta, body: formulaBody() }), store)
    } finally {
      files.removeWorkDirs()
    }
    const openSelector = 'button:is([aria-label="開く"], [aria-label="Open"])'
    const open = window.locator(openSelector)
    await electronApp.evaluate(({ dialog }, filepath) => {
      dialog.showOpenDialog = () => Promise.resolve({ canceled: false, filePaths: [filepath] })
    }, textPath)
    await open.click()
    const editor = window.locator(editorSelector)
    await expect(editor).toContainText('第0ページ。')
    await window.getByRole('button', { name: /^(プレビューを切り替え|Toggle preview)$/ }).click()
    await expect(
      window.getByRole('region', { name: /^(組版プレビュー|Typeset preview)$/ }).getByText('1 / 10'),
    ).toBeVisible()
    const firstPage = window.locator(pageSelector)
    await expect(firstPage).toHaveJSProperty('complete', true)
    await expect(firstPage).not.toHaveJSProperty('naturalWidth', 0)
    const preview = []
    for (const character of ['各', '初', '全', '新', '第']) {
      await editor.press('ControlOrMeta+Home')
      await editor.press('Shift+ArrowRight')
      const previousSrc = await firstPage.getAttribute('src')
      if (previousSrc === null) throw new Error('最初のページの SVG がありません')
      preview.push(
        await measure(
          window,
          { event: 'beforeinput', trigger: editorSelector, selector: pageSelector, count: 1, previousSrc },
          () => window.keyboard.insertText(character),
        ),
      )
      await expect(editor.locator('p').first()).toContainText(`${character}0ページ。`)
    }
    await window.getByRole('button', { name: /^(プレビューを切り替え|Toggle preview)$/ }).click()
    await electronApp.evaluate(({ dialog }, filepath) => {
      dialog.showOpenDialog = () => Promise.resolve({ canceled: false, filePaths: [filepath] })
    }, mathPath)
    const mathOpen = await measure(
      window,
      { event: 'click', trigger: openSelector, selector: formulaSelector, count: 100 },
      () => open.click(),
    )
    const results = JSON.stringify({ startupMs, preview, mathOpen }, null, 2)
    await testInfo.attach('performance.json', { body: results, contentType: 'application/json' })
    console.info(results)
  })
})
