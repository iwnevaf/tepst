// 初版: Claude Code / Opus 5.5 / 2026-12-05 (#495)

/// <reference lib="dom" />
import { writeFile } from 'node:fs/promises'

import { expect, test } from './fixtures'

import type { ElectronApplication, Page } from '@playwright/test'

// 大きな画像での軽快さ（#495 の手順 7。iwnevaf 決定 / 2026-12-01 / 会話、#486 の 3）。結果は 03 §6.7 に書く。
// 画像は #490 の計測（asset-url.spec.ts）と同じ作り方の、約 2,000 万画素の JPEG を実行時に作る。

const editorSelector = '.ProseMirror[contenteditable="true"]'
const imageButton = 'button:is([aria-label="画像…"], [aria-label="Image…"])'
const openButton = 'button:is([aria-label="開く"], [aria-label="Open"])'
const pageSelector = '.preview-pane__page:is([alt="プレビュー 1 ページ目"], [alt="Preview page 1"])'

/** 測り終える条件 */
type Until =
  | { readonly kind: 'figures'; readonly count: number }
  | { readonly kind: 'page'; readonly previousSrc: string }
  | { readonly kind: 'wait'; readonly ms: number }

interface Measured {
  readonly elapsedMs: number
  readonly longestTaskMs: number
  readonly longTaskCount: number
  /** 図の要素（画像の読み込み前）が本文に現れるまで。`figures` のときだけ */
  readonly figureElementMs?: number
  /** 対象の図の要素が現れてから、画像を描画したフレームまで */
  readonly figureImageMs?: number
}

interface PhotoWindow {
  tepstPhotos?: Blob[]
  tepstMeasure?: Promise<Measured | null>
}

/**
 * `event` を受けてから `until` を満たして描画したフレームまでの時間と、その区間の最長の Long Task を、renderer の時計で測る。
 * 測り始めを登録してから `action` を実行する
 */
const measure = async (
  window: Page,
  event: 'click' | 'beforeinput' | 'paste',
  until: Until,
  action: () => Promise<void>,
): Promise<Measured> => {
  await window.evaluate(
    ({ event, until }) => {
      if (!PerformanceObserver.supportedEntryTypes.includes('longtask')) {
        throw new Error('UI スレッドの Long Tasks を取得できません')
      }
      const target = window as unknown as PhotoWindow
      target.tepstMeasure = new Promise((resolve) => {
        document.addEventListener(
          event,
          () => {
            const start = performance.now()
            let figureElementMs: number | undefined
            const tasks: PerformanceEntry[] = []
            const observer = new PerformanceObserver((list) => tasks.push(...list.getEntries()))
            observer.observe({ type: 'longtask', buffered: true })
            const isDone = (): boolean => {
              if (until.kind === 'wait') return performance.now() - start >= until.ms
              if (until.kind === 'page') {
                const page = document.querySelector<HTMLImageElement>(
                  '.preview-pane__page:is([alt="プレビュー 1 ページ目"], [alt="Preview page 1"])',
                )
                return page !== null && page.src !== until.previousSrc && page.complete && page.naturalWidth > 0
              }
              const loaded = Array.from(
                document.querySelectorAll<HTMLImageElement>('.tepst-figure[data-state="loaded"] .tepst-figure__image'),
              ).filter((image) => image.complete && image.naturalWidth > 0)
              return loaded.length >= until.count
            }
            const check = (): void => {
              if (
                until.kind === 'figures' &&
                figureElementMs === undefined &&
                document.querySelectorAll('.tepst-figure').length >= until.count
              ) {
                figureElementMs = performance.now() - start
              }
              const isFinished = isDone()
              if (!isFinished && performance.now() - start < 60_000) {
                requestAnimationFrame(check)
                return
              }
              requestAnimationFrame(() => {
                const end = performance.now()
                setTimeout(() => {
                  const inRange = [...tasks, ...observer.takeRecords()].filter(
                    (task) => task.startTime + task.duration > start && task.startTime < end,
                  )
                  observer.disconnect()
                  resolve(
                    isFinished
                      ? {
                          elapsedMs: end - start,
                          longestTaskMs: Math.max(0, ...inRange.map((task) => task.duration)),
                          longTaskCount: inRange.length,
                          ...(figureElementMs === undefined
                            ? {}
                            : { figureElementMs, figureImageMs: end - start - figureElementMs }),
                        }
                      : null,
                  )
                }, 0)
              })
            }
            requestAnimationFrame(check)
          },
          { capture: true, once: true },
        )
      })
    },
    { event, until },
  )
  await action()
  const result = await window.evaluate(() => (window as unknown as PhotoWindow).tepstMeasure ?? null)
  if (result === null) throw new Error('計測が時間内に終わりませんでした')
  return result
}

/** 窓のプロセス（renderer）と全体の、作業セットの大きさ（MB） */
const memory = (electronApp: ElectronApplication): Promise<{ rendererMb: number; totalMb: number }> =>
  electronApp.evaluate(({ app }) => {
    const metrics = app.getAppMetrics()
    const sum = (list: typeof metrics): number =>
      list.reduce((total, metric) => total + metric.memory.workingSetSize, 0) / 1024
    return { rendererMb: sum(metrics.filter((metric) => metric.type === 'Tab')), totalMb: sum(metrics) }
  })

/** 中央値と最小・最大 */
const summarize = (values: readonly number[]): { medianMs: number; minMs: number; maxMs: number } => {
  const sorted = [...values].sort((a, b) => a - b)
  return {
    medianMs: sorted[Math.floor(sorted.length / 2)] ?? 0,
    minMs: sorted[0] ?? 0,
    maxMs: sorted.at(-1) ?? 0,
  }
}

const summarizeRuns = (runs: readonly Measured[]) => ({
  elapsed: summarize(runs.map((run) => run.elapsedMs)),
  longestTaskMs: Math.max(...runs.map((run) => run.longestTaskMs)),
})

const summarizeFigureImages = (runs: readonly Measured[]) =>
  summarize(
    runs.map((run) => {
      if (run.figureImageMs === undefined) throw new Error('図が現れてからの時間がありません')
      return run.figureImageMs
    }),
  )

/**
 * 原因を分けるための計測。`run` の間（と、その後の 2 フレーム）の最長の Long Task と時間を測る。
 * - `ipc`: 置き場から `count` 枚を同時に読み出す（IPC・napi・renderer での受け取り。画像は作らない）
 * - `decode`: 手元の Blob から `count` 枚の `img` を同時に出す（IPC を通らない。デコードと描画だけ）
 * - `decodeAsync`: `decode` と同じだが、`decoding="async"` にし、隠したまま `img.decode()` を待ってから出す（#548 で試した、エディタの図での出し方。採らなかった）
 */
const breakdown = (window: Page, kind: 'ipc' | 'decode' | 'decodeAsync', count: number): Promise<Measured> =>
  window.evaluate(
    async ({ kind, count }) => {
      const photos = (window as unknown as PhotoWindow).tepstPhotos ?? []
      const platform = (
        window as unknown as {
          tepstElectron: {
            platform: {
              createAssetStore(): Promise<{ id: string }>
              importImage(store: { id: string }, data: Uint8Array): Promise<{ id: string }>
              readAsset(store: { id: string }, id: string): Promise<{ data: Uint8Array; type: string }>
            }
          }
        }
      ).tepstElectron.platform
      // 準備（計測の外）
      let run: () => Promise<void>
      // 後の計測（メモリの増加など）の基準を汚さないよう、作った Blob URL は最後に解放する。置き場は解放の API が無いので、
      // アプリの終了で消える
      const urls: string[] = []
      const container = document.createElement('div')
      container.style.cssText = 'position:fixed;inset:0;z-index:9999;display:flex;flex-wrap:wrap;background:#fff'
      if (kind === 'ipc') {
        const store = await platform.createAssetStore()
        const ids: string[] = []
        for (const photo of photos.slice(0, count)) {
          ids.push((await platform.importImage(store, new Uint8Array(await photo.arrayBuffer()))).id)
        }
        run = async () => {
          await Promise.all(ids.map((id) => platform.readAsset(store, id)))
        }
      } else {
        const sources = photos.slice(0, count).map((photo) => URL.createObjectURL(photo))
        urls.push(...sources)
        document.body.append(container)
        run = async () => {
          await Promise.all(
            sources.map(async (source) => {
              const image = document.createElement('img')
              image.style.width = '30vw'
              if (kind === 'decodeAsync') {
                image.decoding = 'async'
                image.hidden = true
                image.src = source
                container.append(image)
                await image.decode()
                image.hidden = false
                return
              }
              image.src = source
              container.append(image)
              await new Promise((resolve, reject) => {
                image.addEventListener('load', resolve, { once: true })
                image.addEventListener('error', reject, { once: true })
              })
            }),
          )
        }
      }
      const tasks: PerformanceEntry[] = []
      const observer = new PerformanceObserver((list) => tasks.push(...list.getEntries()))
      observer.observe({ type: 'longtask', buffered: true })
      const start = performance.now()
      await run()
      // 描画まで待つ
      await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)))
      const end = performance.now()
      await new Promise((resolve) => setTimeout(resolve, 0))
      const inRange = [...tasks, ...observer.takeRecords()].filter(
        (task) => task.startTime + task.duration > start && task.startTime < end,
      )
      observer.disconnect()
      container.remove()
      for (const url of urls) URL.revokeObjectURL(url)
      return {
        elapsedMs: end - start,
        longestTaskMs: Math.max(0, ...inRange.map((task) => task.duration)),
        longTaskCount: inRange.length,
      }
    },
    { kind, count },
  )

test.describe('大きな画像での軽快さ', () => {
  test.skip(process.env.TEPST_MEASURE_PERFORMANCE !== '1', '性能を測るときだけ実行する')

  test('写真相当の画像の挿入・表示・入力・スクロール・メモリ・プレビューを記録する', async ({
    electronApp,
    window,
  }, testInfo) => {
    test.setTimeout(900_000)
    const editor = window.locator(editorSelector)
    await expect(editor).toBeVisible()
    const photoCount = 10
    const pickCount = 5

    // 圧縮の効きにくい約 2,000 万画素の JPEG（約 12.5 MB）を作り、画面に持たせる（asset-url.spec.ts と同じ作り方）
    const photoBytes = await window.evaluate(async (count) => {
      const photos: Blob[] = []
      for (let seed = 0; seed < count; seed += 1) {
        const width = 5472
        const height = 3648
        const canvas = new OffscreenCanvas(width, height)
        const context = canvas.getContext('2d')
        if (context === null) throw new Error('canvas を使えません')
        const pixels = context.createImageData(width, height)
        let state = seed * 2654435761 + 1
        for (let index = 0; index < pixels.data.length; index += 4) {
          state = (state * 1103515245 + 12345) >>> 0
          const noise = state >>> 26
          const base = ((index >> 2) % width) >> 4
          pixels.data[index] = (base + noise) & 255
          pixels.data[index + 1] = (base * 3 + noise) & 255
          pixels.data[index + 2] = (base * 7 + (noise << 1)) & 255
          pixels.data[index + 3] = 255
        }
        context.putImageData(pixels, 0, 0)
        photos.push(await canvas.convertToBlob({ type: 'image/jpeg', quality: 0.9 }))
      }
      ;(window as unknown as PhotoWindow).tepstPhotos = photos
      return photos.map((photo) => photo.size)
    }, photoCount)

    // 原因を分ける: IPC での読み出しだけ・デコードと描画だけ（1 枚と、スクロールで同時に出る数に近い 4 枚）
    const causes = {
      ipcOne: await breakdown(window, 'ipc', 1),
      ipcFour: await breakdown(window, 'ipc', 4),
      decodeOne: await breakdown(window, 'decode', 1),
      decodeFour: await breakdown(window, 'decode', 4),
      decodeAsyncOne: await breakdown(window, 'decodeAsync', 1),
      decodeAsyncFour: await breakdown(window, 'decodeAsync', 4),
    }

    // ファイル選択で入れる分は、ファイルに書く
    const photoPaths: string[] = []
    for (let index = 0; index < pickCount; index += 1) {
      const base64 = await window.evaluate(async (at) => {
        const photo = (window as unknown as PhotoWindow).tepstPhotos?.[at]
        if (photo === undefined) throw new Error('写真がありません')
        const bytes = new Uint8Array(await photo.arrayBuffer())
        let binary = ''
        for (let offset = 0; offset < bytes.length; offset += 0x8000) {
          binary += String.fromCharCode(...bytes.subarray(offset, offset + 0x8000))
        }
        return btoa(binary)
      }, index)
      const path = testInfo.outputPath(`photo-${String(index)}.jpg`)
      await writeFile(path, Buffer.from(base64, 'base64'))
      photoPaths.push(path)
    }
    const tepstPath = testInfo.outputPath('photos.tepst')
    await electronApp.evaluate(
      ({ dialog }, answer) => {
        const target = globalThis as unknown as { tepstNextImage?: string }
        dialog.showOpenDialog = (...args: unknown[]) => {
          const isImage = JSON.stringify(args).includes('"png"')
          const path = isImage ? target.tepstNextImage : answer.tepstPath
          return Promise.resolve(
            path === undefined ? { canceled: true, filePaths: [] } : { canceled: false, filePaths: [path] },
          )
        }
        dialog.showSaveDialog = () => Promise.resolve({ canceled: false, filePath: answer.tepstPath })
      },
      { tepstPath },
    )

    // 1. 挿入してから画像が出るまで。図ごとに段落を挟む（図の後ろで ↓ を押すと段落ができる。#540）
    await editor.click()
    await window.keyboard.insertText('Tepst 0')
    const pick: Measured[] = []
    for (const [index, path] of photoPaths.entries()) {
      await electronApp.evaluate((_electron, next) => {
        ;(globalThis as unknown as { tepstNextImage?: string }).tepstNextImage = next
      }, path)
      pick.push(
        await measure(window, 'click', { kind: 'figures', count: index + 1 }, () =>
          window.locator(imageButton).click(),
        ),
      )
      await window.keyboard.press('ArrowDown')
      await window.keyboard.insertText(`Tepst ${String(index + 1)}`)
    }
    const paste: Measured[] = []
    for (let index = pickCount; index < photoCount; index += 1) {
      paste.push(
        await measure(window, 'paste', { kind: 'figures', count: index + 1 }, () =>
          window.evaluate((at) => {
            const photo = (window as unknown as PhotoWindow).tepstPhotos?.[at]
            if (photo === undefined) throw new Error('写真がありません')
            const data = new DataTransfer()
            data.items.add(new File([photo], `photo-${String(at)}.jpg`, { type: 'image/jpeg' }))
            const target = document.querySelector('.ProseMirror')
            target?.dispatchEvent(new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }))
          }, index),
        ),
      )
      await window.keyboard.press('ArrowDown')
      await window.keyboard.insertText(`Tepst ${String(index + 1)}`)
    }
    await expect(editor.locator('.tepst-figure')).toHaveCount(photoCount)
    await window.getByRole('button', { name: /^(保存|Save)$/ }).click()
    await expect(window.locator('.main-screen__status-bar')).toContainText('photos.tepst', { timeout: 120_000 })

    // 2. 文書を開いてから、見えている画像が出るまで（新規の後に開き直す）
    const open: Measured[] = []
    const memoryRuns: {
      before: { rendererMb: number; totalMb: number }
      after: { rendererMb: number; totalMb: number }
    }[] = []
    const scroll: Measured[] = []
    const scrollAgain: Measured[] = []
    for (let run = 0; run < 3; run += 1) {
      await window.getByRole('button', { name: /^(新規|New)$/ }).click()
      await expect(editor.locator('.tepst-figure')).toHaveCount(0)
      const before = await memory(electronApp)
      open.push(await measure(window, 'click', { kind: 'figures', count: 1 }, () => window.locator(openButton).click()))
      // 3. 図をすべて通り過ぎるまでスクロールし、その間の最長のタスクと、全部の画像が出るまでを測る
      const scrolled = await measure(window, 'click', { kind: 'figures', count: photoCount }, async () => {
        await editor.locator('p').first().click()
        await window.mouse.wheel(0, 0)
        for (let step = 0; step < 60; step += 1) {
          await window.mouse.wheel(0, 400)
          await window.waitForTimeout(16)
        }
      })
      scroll.push(scrolled)
      // 全部の画像を読んだ後に、もう一度上下にスクロールする（読み込み・デコードの済んだ画像だけの区間）
      scrollAgain.push(
        await measure(window, 'click', { kind: 'wait', ms: 3000 }, async () => {
          await editor.locator('p').last().click()
          for (const delta of [-400, 400]) {
            for (let step = 0; step < 60; step += 1) {
              await window.mouse.wheel(0, delta)
              await window.waitForTimeout(16)
            }
          }
        }),
      )
      memoryRuns.push({ before, after: await memory(electronApp) })
    }

    // 4. 図のすぐ後ろの段落での 1 文字の入力（通知待ちの 150ms と組版の確認を含む 1 秒の間の最長のタスク）
    const lastParagraph = editor.locator('p').last()
    await lastParagraph.click()
    await window.keyboard.press('End')
    const typing: Measured[] = []
    for (const character of 'abcde') {
      typing.push(
        await measure(window, 'beforeinput', { kind: 'wait', ms: 1000 }, () => window.keyboard.insertText(character)),
      )
    }

    // 5. プレビューを開いたまま、1 ページ目（図がある）の 1 文字の変更が反映されるまで
    const previewOpen = await measure(window, 'click', { kind: 'page', previousSrc: '' }, () =>
      window.getByRole('button', { name: /^(プレビューを切り替え|Toggle preview)$/ }).click(),
    )
    const firstPage = window.locator(pageSelector)
    await expect(firstPage).not.toHaveJSProperty('naturalWidth', 0)
    const pageCount = await window
      .getByRole('region', { name: /^(組版プレビュー|Typeset preview)$/ })
      .evaluate((region) => /\/\s*(\d+)/u.exec(region.textContent)?.[1] ?? '')
    const preview: Measured[] = []
    const pageSizes: number[] = []
    const compileTimes: string[] = []
    for (const character of ['A', 'B', 'C', 'D', 'E']) {
      await editor.press('ControlOrMeta+Home')
      await editor.press('Shift+ArrowRight')
      const previousSrc = await firstPage.getAttribute('src')
      if (previousSrc === null) throw new Error('最初のページの SVG がありません')
      preview.push(
        await measure(window, 'beforeinput', { kind: 'page', previousSrc }, () =>
          window.keyboard.insertText(character),
        ),
      )
      pageSizes.push((await firstPage.getAttribute('src'))?.length ?? 0)
      // ステータスバーのコンパイル時間（組版。SVG の生成と IPC・画面の読み込みを含まない）
      compileTimes.push(
        await window
          .locator('.main-screen__status-bar')
          .evaluate((bar) => /(?:コンパイル時間|Compile time):\s*(\d+)/u.exec(bar.textContent)?.[1] ?? ''),
      )
    }

    await editor.press('ControlOrMeta+Home')
    await editor.press('End')
    const previewTyping = await measure(window, 'beforeinput', { kind: 'wait', ms: 4000 }, async () => {
      for (const character of 'abcdefghijklmnopqrstuvwxyz1234') {
        await window.keyboard.insertText(character)
        await window.waitForTimeout(75)
      }
    })

    // 計測の外で、すべての図について SVG に入った JPEG の長辺を確かめる。
    // SVG の自然寸法は元の画像と同じなので、img.naturalWidth では縮小の有無は分からない。
    const editorImageEdges = await editor.locator('.tepst-figure__image').evaluateAll(async (images) => {
      const edges: number[] = []
      for (const [index, image] of images.entries()) {
        if (!(image instanceof HTMLImageElement)) throw new Error('画像の要素がありません')
        const response = await fetch(image.src)
        if (response.headers.get('content-type') !== 'image/svg+xml') {
          throw new Error(`図 ${String(index + 1)} にエディタの縮小画像がありません`)
        }
        const svg = new DOMParser().parseFromString(await response.text(), 'image/svg+xml')
        const source = svg.querySelector('image')?.getAttributeNS('http://www.w3.org/1999/xlink', 'href')
        if (source === null || source === undefined) throw new Error(`図 ${String(index + 1)} に JPEG がありません`)
        const jpeg = await fetch(source)
        const pixels = await createImageBitmap(await jpeg.blob())
        edges.push(Math.max(pixels.width, pixels.height))
        pixels.close()
      }
      return edges
    })
    const expectedEdge = Number(process.env.TEPST_EDITOR_IMAGE_MAX_EDGE ?? '1024')
    expect(editorImageEdges).toEqual(Array.from({ length: photoCount }, () => expectedEdge))

    const results = {
      editorImageEdges,
      causes,
      photoBytes: { min: Math.min(...photoBytes), max: Math.max(...photoBytes) },
      insertByPicking: summarizeRuns(pick),
      insertByPasting: summarizeRuns(paste),
      insertByPickingImageMs: summarizeFigureImages(pick),
      insertByPastingImageMs: summarizeFigureImages(paste),
      openFirstImage: summarizeRuns(open),
      openFigureElementMs: summarize(open.map((run) => run.figureElementMs ?? Number.NaN)),
      openFirstImageMs: summarizeFigureImages(open),
      scrollAllImages: summarizeRuns(scroll),
      scrollLoadedImages: summarizeRuns(scrollAgain),
      memoryMb: memoryRuns.map(({ before, after }) => ({
        renderer: Math.round(after.rendererMb - before.rendererMb),
        total: Math.round(after.totalMb - before.totalMb),
      })),
      typingNearFigure: summarizeRuns(typing),
      previewOpen,
      preview: { pageCount, ...summarizeRuns(preview), firstPageSrcLength: Math.max(...pageSizes), compileTimes },
      previewTyping: {
        ...previewTyping,
        longTasksPerSecond: (previewTyping.longTaskCount * 1000) / previewTyping.elapsedMs,
      },
    }
    const body = JSON.stringify(results, null, 2)
    await testInfo.attach('image-performance.json', { body, contentType: 'application/json' })
    console.info(body)
  })
})
