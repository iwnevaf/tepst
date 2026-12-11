// 初版: Claude Code / Opus 5.5 / 2026-12-02 (#490)

/// <reference lib="dom" />
import { expect, test } from './fixtures'

import type { Page } from '@playwright/test'

// 製品の画面（file: から読む）で、置き場の画像を Blob URL にして img に出す。preload の API を直接使い、
// 図の NodeView（#491）を待たずに、IPC・napi・Blob URL・CSP の経路を確かめる。

/** 画面に読み込ませる関数の型。preload が公開する API のうち、ここで使うものだけ */
interface AssetPlatform {
  createAssetStore(): Promise<{ id: string }>
  importImage(store: { id: string }, data: Uint8Array): Promise<{ id: string }>
  readAsset(store: { id: string }, id: string): Promise<{ data: Uint8Array; type: string }>
}

/** img に出したときの結果 */
interface Shown {
  readonly type: string
  readonly width: number
  readonly height: number
}

/** 画像を取り込み、読み出して img に出す */
const show = (window: Page, svgOrNull: string | null): Promise<Shown> =>
  window.evaluate(async (svg) => {
    const platform = (window as unknown as { tepstElectron: { platform: AssetPlatform } }).tepstElectron.platform
    let bytes: Uint8Array
    if (svg === null) {
      const canvas = new OffscreenCanvas(3, 2)
      const context = canvas.getContext('2d')
      if (context === null) throw new Error('canvas を使えません')
      context.fillStyle = '#c00'
      context.fillRect(0, 0, 3, 2)
      bytes = new Uint8Array(await (await canvas.convertToBlob({ type: 'image/png' })).arrayBuffer())
    } else {
      bytes = new TextEncoder().encode(svg)
    }
    const store = await platform.createAssetStore()
    const picked = await platform.importImage(store, bytes)
    const image = await platform.readAsset(store, picked.id)
    const url = URL.createObjectURL(new Blob([image.data as Uint8Array<ArrayBuffer>], { type: image.type }))
    try {
      const img = document.createElement('img')
      img.src = url
      document.body.append(img)
      await img.decode()
      const shown = { type: image.type, width: img.naturalWidth, height: img.naturalHeight }
      img.remove()
      return shown
    } finally {
      URL.revokeObjectURL(url)
    }
  }, svgOrNull)

test('置き場の画像を Blob URL にして、製品の画面の img に出す', async ({ window }) => {
  await expect(window.locator('.ProseMirror')).toBeVisible()
  expect(new URL(window.url()).protocol).toBe('file:')

  await expect(show(window, null)).resolves.toEqual({ type: 'image/png', width: 3, height: 2 })
})

test('SVG の script・イベント属性・外部リソースは動かない', async ({ window }) => {
  await expect(window.locator('.ProseMirror')).toBeVisible()
  const requests: string[] = []
  window.on('request', (request) => {
    // 画面は file: から読むので、file: は SVG が指すファイルだけを数える
    const url = request.url()
    if (!url.startsWith('blob:') && (!url.startsWith('file:') || url.toLowerCase().includes('win.ini'))) {
      requests.push(url)
    }
  })
  const svg = [
    '<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" width="4" height="5"',
    ' onload="window.tepstSvgOnload = true">',
    '<script>window.tepstSvgScript = true</script>',
    '<style>@import url("http://127.0.0.1:9/style.css");</style>',
    '<image href="http://127.0.0.1:9/image.png" width="4" height="5"/>',
    '<image xlink:href="file:///C:/Windows/win.ini" width="4" height="5"/>',
    '<rect width="4" height="5" fill="#0c0"/>',
    '</svg>',
  ].join('')

  await expect(show(window, svg)).resolves.toEqual({ type: 'image/svg+xml', width: 4, height: 5 })
  const ran = await window.evaluate(() => {
    const flags = window as unknown as { tepstSvgOnload?: boolean; tepstSvgScript?: boolean }
    return { onload: flags.tepstSvgOnload ?? false, script: flags.tepstSvgScript ?? false }
  })
  expect(ran).toEqual({ onload: false, script: false })
  expect(requests).toEqual([])
})

test.describe('大きな画像の読み出し', () => {
  test.skip(process.env.TEPST_MEASURE_PERFORMANCE !== '1', '性能を測るときだけ実行する')

  test('読み出しから URL ができるまでの時間を記録する', async ({ window }, testInfo) => {
    test.setTimeout(600_000)
    await expect(window.locator('.ProseMirror')).toBeVisible()
    const results = await window.evaluate(async () => {
      const platform = (window as unknown as { tepstElectron: { platform: AssetPlatform } }).tepstElectron.platform
      const median = (values: readonly number[]): number => {
        const sorted = [...values].sort((a, b) => a - b)
        return sorted[Math.floor(sorted.length / 2)] ?? 0
      }
      /** 圧縮の効きにくい（乱数を混ぜた）約 2,000 万画素の JPEG。`seed` ごとに中身を変える */
      const photo = async (seed: number): Promise<Uint8Array> => {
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
        const blob = await canvas.convertToBlob({ type: 'image/jpeg', quality: 0.9 })
        return new Uint8Array(await blob.arrayBuffer())
      }
      /** 読み出しを始めてから、全部の URL ができるまで */
      const measure = async (store: { id: string }, ids: readonly string[]): Promise<number> => {
        const started = performance.now()
        const urls = await Promise.all(
          ids.map(async (id) => {
            const image = await platform.readAsset(store, id)
            return URL.createObjectURL(new Blob([image.data as Uint8Array<ArrayBuffer>], { type: image.type }))
          }),
        )
        const elapsed = performance.now() - started
        for (const url of urls) URL.revokeObjectURL(url)
        return elapsed
      }
      const repeat = async (
        run: () => Promise<number>,
      ): Promise<{ medianMs: number; minMs: number; maxMs: number }> => {
        const times: number[] = []
        // 初回は捨てる（OS のファイルキャッシュと JIT）
        await run()
        for (let index = 0; index < 5; index += 1) times.push(await run())
        return { medianMs: median(times), minMs: Math.min(...times), maxMs: Math.max(...times) }
      }

      const store = await platform.createAssetStore()
      const photos: string[] = []
      const sizes: number[] = []
      for (let seed = 0; seed < 10; seed += 1) {
        const data = await photo(seed)
        sizes.push(data.byteLength)
        photos.push((await platform.importImage(store, data)).id)
      }
      // 上限（64 MiB）の付近: 先頭だけが PNG の 64 MiB - 1 KiB のバイト列（読み出しは中身を復号しない）
      const largeStore = await platform.createAssetStore()
      const large = new Uint8Array(64 * 1024 * 1024 - 1024)
      large.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
      for (let offset = 8; offset < large.length; offset += 65536) {
        crypto.getRandomValues(large.subarray(offset, Math.min(offset + 65536, large.length)))
      }
      const largeId = (await platform.importImage(largeStore, large)).id

      return {
        photoBytes: { min: Math.min(...sizes), max: Math.max(...sizes) },
        onePhoto: await repeat(() => measure(store, photos.slice(0, 1))),
        tenPhotos: await repeat(() => measure(store, photos)),
        limit: await repeat(() => measure(largeStore, [largeId])),
      }
    })
    const body = JSON.stringify(results, null, 2)
    await testInfo.attach('asset-url.json', { body, contentType: 'application/json' })
    console.info(body)
  })
})
