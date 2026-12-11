// 初版: Claude Code / Opus 5.5 / 2026-11-29 (#300)

/// <reference lib="dom" />
import { readFile } from 'node:fs/promises'

import { expect, test } from './fixtures'
// eslint-disable-next-line import-x/no-relative-packages -- 製品のネイティブアドオンで .tepst を保存する
import { loadNative } from '../../apps/electron/src/main/native'

// eslint-disable-next-line import-x/no-relative-packages -- 計測文書を製品の AST の型で検査する
import type { TepstDocument } from '../../packages/platform/src/generated/TepstDocument'
import type { Page } from '@playwright/test'

const id = (index: number): string => `019a3b2c-7d4e-7a10-8b1c-${index.toString(16).padStart(12, '0')}`

const fractions = (count: number): string =>
  Array.from({ length: count }, (_term, term) => `frac(x^${String(term)}, sqrt(${String(term)} + y))`).join(' + ')

// 末尾に数字を足しても、途中の式がどれも組版できるものだけを使う。
const formulas = [
  { name: '短い式', src: 'x^2 + 1' },
  { name: '複数行', src: 'a &= b + c \\ &= d + e \\ &= f + 1' },
  {
    name: '行列',
    src: `mat(${Array.from({ length: 6 }, (_row, row) => `${String(row)}, 1, 2, 3, 4`).join('; ')}) + 1`,
  },
  { name: '長い式', src: `${fractions(60)} + 1` },
  { name: 'とても長い式', src: `${fractions(1000)} + 1` },
] as const

const body: TepstDocument['body'] = formulas.map(({ src }, index) => ({
  type: 'paragraph',
  id: id(index),
  children: [{ type: 'math', id: id(100 + index), src, syntax: 'typst', display: true }],
}))

interface Latency {
  /** 最後の入力から、最後に画像が替わったフレームまで */
  readonly elapsedMs: number
  /** 画像が替わった回数 */
  readonly changes: number
  readonly inputs: number
}

/** 数式の入力欄に数字を `count` 回打ち、プレビューの画像が替わるまでを測る */
const typeDigits = async (window: Page, count: number, delay: number): Promise<Latency> => {
  await window.evaluate(() => {
    const area = document.querySelector('.math-editing-panel textarea')
    if (area === null) throw new Error('数式の入力欄がありません')
    const imageSelector = '.math-editing-panel img'
    let last = document.querySelector<HTMLImageElement>(imageSelector)?.src
    let inputAt = 0
    let shownAt = 0
    let changes = 0
    let inputs = 0
    const controller = new AbortController()
    area.addEventListener(
      'beforeinput',
      () => {
        inputAt = performance.now()
        inputs += 1
      },
      { capture: true, signal: controller.signal },
    )
    const check = (): void => {
      const image = document.querySelector<HTMLImageElement>(imageSelector)
      if (image !== null && image.complete && image.naturalWidth > 0 && image.src !== last) {
        last = image.src
        shownAt = performance.now()
        changes += 1
      }
      if (!controller.signal.aborted) requestAnimationFrame(check)
    }
    requestAnimationFrame(check)
    Object.assign(globalThis, {
      finishMathLatency: () => {
        controller.abort()
        return { elapsedMs: shownAt - inputAt, changes, inputs }
      },
    })
  })
  for (let index = 0; index < count; index += 1) {
    await window.keyboard.type(String((index + 2) % 10))
    if (index + 1 < count) await window.waitForTimeout(delay)
  }
  // 最後の入力の結果が出てから、それより後に替わらないことも確かめられる長さを待つ。
  await window.waitForTimeout(1500)
  return window.evaluate(() =>
    (globalThis as unknown as { readonly finishMathLatency: () => Latency }).finishMathLatency(),
  )
}

/** 組版の要求を 1 つずつ送り、結果が返るまで（IPC の往復と組版）を測る */
const measureRoundTrip = (window: Page, src: string): Promise<number[]> =>
  window.evaluate(async (source) => {
    const { engine } = (
      globalThis as unknown as {
        readonly tepstElectron: {
          readonly engine: {
            readonly openMathRenderer: () => Promise<number>
            readonly renderMath: (rendererId: number, request: string) => Promise<{ readonly type: string }>
            readonly closeMathRenderer: (rendererId: number) => Promise<void>
          }
        }
      }
    ).tepstElectron
    const renderer = await engine.openMathRenderer()
    const style = { font: [], size: '10.5pt', lang: 'ja', leading: '1.0em' }
    const times: number[] = []
    for (let index = 0; index < 21; index += 1) {
      const start = performance.now()
      const request = { src: `${source}${String(index + 1000)}`, syntax: 'typst', mode: 'display', style }
      const result = await engine.renderMath(renderer, JSON.stringify(request))
      if (result.type !== 'rendered') throw new Error('計測の式を組版できません')
      // 初回はフォントの読み込みを含むので除く。
      if (index > 0) times.push(performance.now() - start)
    }
    await engine.closeMathRenderer(renderer)
    return times
  }, src)

const summarize = (values: readonly number[]) => {
  const sorted = [...values].sort((left, right) => left - right)
  return { median: sorted[Math.floor(sorted.length / 2)], min: sorted[0], max: sorted.at(-1) }
}

test.describe('数式の編集の性能計測', () => {
  test.skip(process.env.TEPST_MEASURE_PERFORMANCE !== '1', '性能を測るときだけ実行する')

  test('キー入力から数式のプレビューまでの時間を記録する', async ({ electronApp, window }, testInfo) => {
    test.setTimeout(300_000)
    await expect(window.locator('.ProseMirror[contenteditable="true"]')).toBeVisible()
    const filepath = testInfo.outputPath('formulas.tepst')
    const defaultPath = new URL('../../packages/platform/src/generated/defaults.json', import.meta.url)
    const defaults = JSON.parse(await readFile(defaultPath, 'utf8')) as TepstDocument
    const meta = { ...defaults.meta, createdAt: '2026-11-29T00:00:00Z', generator: 'tepst/1.0.0' }
    const files = loadNative().DocumentFiles.create()
    try {
      const { id: store } = JSON.parse(await files.createAssetStore()) as { id: string }
      await files.saveAs(filepath, JSON.stringify({ ...defaults, meta, body }), store)
    } finally {
      files.removeWorkDirs()
    }
    await electronApp.evaluate(({ dialog }, path) => {
      dialog.showOpenDialog = () => Promise.resolve({ canceled: false, filePaths: [path] })
    }, filepath)
    await window.locator('button:is([aria-label="開く"], [aria-label="Open"])').click()
    await expect(window.locator('.ProseMirror .tepst-math')).toHaveCount(formulas.length)

    const results = []
    for (const [index, { name, src }] of formulas.entries()) {
      const roundTrip = await measureRoundTrip(window, src)
      await window.locator('.ProseMirror .tepst-math').nth(index).click()
      await expect(window.locator('.math-editing-panel textarea')).toBeFocused()
      await expect(window.locator('.math-editing-panel img')).toBeVisible()
      await window.keyboard.press('ControlOrMeta+End')
      const single: number[] = []
      for (let sample = 0; sample < 10; sample += 1) {
        const measured = await typeDigits(window, 1, 0)
        expect(measured).toMatchObject({ inputs: 1, changes: 1 })
        single.push(measured.elapsedMs)
      }
      // 30ms おきの 20 打鍵。最後の入力の結果が出るまでの時間と、途中で画像が替わった回数を見る。
      const burst = await typeDigits(window, 20, 30)
      expect(burst.inputs).toBe(20)
      expect(burst.elapsedMs).toBeGreaterThan(0)
      results.push({ name, length: src.length, roundTrip: summarize(roundTrip), single: summarize(single), burst })
      await window.keyboard.press('Escape')
      await expect(window.locator('.math-editing-panel')).toHaveCount(0)
    }
    const json = JSON.stringify(results, null, 2)
    await testInfo.attach('math-latency.json', { body: json, contentType: 'application/json' })
    console.info(json)
  })
})
