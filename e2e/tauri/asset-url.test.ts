// 初版: Claude Code / Opus 5.5 / 2026-12-02 (#490)
// Tauri 版の画面で、置き場の画像を Blob URL にして img に出す。CSP（img-src の blob:）と、生のバイト列の応答を通す。
// 図の NodeView（#491）を待たずに、画面から command を直接呼ぶ。
// TEPST_TAURI_PROFILE=release でリリースビルドを使う。TEPST_MEASURE_PERFORMANCE=1 のときだけ、大きな画像の読み出しを測る。

/// <reference lib="dom" />
import assert from 'node:assert/strict'
import { test } from 'node:test'

import { withTauri } from './driver.ts'

const profile = process.env.TEPST_TAURI_PROFILE === 'release' ? 'release' : 'debug'
const shouldMeasure = process.env.TEPST_MEASURE_PERFORMANCE === '1'

const SVG = [
  '<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" width="4" height="5"',
  ' onload="window.tepstSvgOnload = true">',
  '<script>window.tepstSvgScript = true</script>',
  '<style>@import url("http://127.0.0.1:9/style.css");</style>',
  '<image href="http://127.0.0.1:9/image.png" width="4" height="5"/>',
  '<image xlink:href="file:///C:/Windows/win.ini" width="4" height="5"/>',
  '<rect width="4" height="5" fill="#0c0"/>',
  '</svg>',
].join('')

interface Shown {
  readonly type: string
  readonly width: number
  readonly height: number
}

interface Checked {
  readonly origin: string
  readonly png: Shown
  readonly svg: Shown
  readonly svgRan: { readonly onload: boolean; readonly script: boolean }
  readonly externalRequests: readonly string[]
}

interface Timing {
  readonly medianMs: number
  readonly minMs: number
  readonly maxMs: number
}

interface Measured {
  readonly photoBytes: { readonly min: number; readonly max: number }
  readonly onePhoto: Timing
  readonly tenPhotos: Timing
  readonly limit: Timing
}

/** 画面に入れる関数。Tauri の invoke と、読み出しの応答（末尾の 1 バイトが形式）の読み方 */
const helpers = (): void => {
  type Invoke = (command: string, args?: unknown, options?: { headers: Record<string, string> }) => Promise<unknown>
  // Tauri が画面に入れる内部の API（@tauri-apps/api の invoke も、これを呼ぶ）
  const internals = Reflect.get(window, '__TAURI_INTERNALS__') as { invoke: Invoke }
  const types = ['image/png', 'image/jpeg', 'image/gif', 'image/webp', 'image/svg+xml']
  const asset = {
    create: async (): Promise<string> => ((await internals.invoke('platform_create_asset_store')) as { id: string }).id,
    importImage: async (store: string, data: Uint8Array): Promise<string> =>
      (
        (await internals.invoke('platform_import_image', data, {
          headers: { 'Tepst-Asset-Store': encodeURIComponent(store) },
        })) as { id: string }
      ).id,
    url: async (store: string, id: string): Promise<{ url: string; type: string }> => {
      const response = (await internals.invoke('platform_read_asset', { storeId: store, id })) as ArrayBuffer
      const end = response.byteLength - 1
      const type = types[new Uint8Array(response, end, 1)[0] ?? types.length] ?? ''
      return { url: URL.createObjectURL(new Blob([new Uint8Array(response, 0, end)], { type })), type }
    },
  }
  ;(window as unknown as { tepstAsset: typeof asset }).tepstAsset = asset
}

interface MeasureApi {
  addPhoto(seed: number): Promise<number>
  addLarge(): Promise<void>
  measure(kind: 'one' | 'ten' | 'limit'): Promise<number>
}

/** 画面に入れる計測の関数。画像は Electron の計測（e2e/electron/asset-url.spec.ts）と同じものを作る */
const measureHelpers = (): void => {
  interface Asset {
    create(): Promise<string>
    importImage(store: string, data: Uint8Array): Promise<string>
    url(store: string, id: string): Promise<{ url: string; type: string }>
  }
  const asset = (window as unknown as { tepstAsset: Asset }).tepstAsset
  const photos: string[] = []
  let photoStore: string | undefined
  let large: { store: string; id: string } | undefined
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
  const api: MeasureApi = {
    addPhoto: async (seed) => {
      photoStore ??= await asset.create()
      const data = await photo(seed)
      photos.push(await asset.importImage(photoStore, data))
      return data.byteLength
    },
    addLarge: async () => {
      const store = await asset.create()
      const data = new Uint8Array(64 * 1024 * 1024 - 1024)
      data.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
      for (let offset = 8; offset < data.length; offset += 65536) {
        crypto.getRandomValues(data.subarray(offset, Math.min(offset + 65536, data.length)))
      }
      large = { store, id: await asset.importImage(store, data) }
    },
    // 読み出しを始めてから、全部の URL ができるまで
    measure: async (kind) => {
      const photoTargets = photos.slice(0, kind === 'one' ? 1 : 10).map((id) => ({ store: photoStore ?? '', id }))
      const largeTargets = large === undefined ? [] : [large]
      const targets = kind === 'limit' ? largeTargets : photoTargets
      const started = performance.now()
      const urls = await Promise.all(targets.map(async ({ store, id }) => (await asset.url(store, id)).url))
      const elapsed = performance.now() - started
      for (const url of urls) URL.revokeObjectURL(url)
      return elapsed
    },
  }
  ;(window as unknown as { tepstMeasure: MeasureApi }).tepstMeasure = api
}

await test(`Tauri 版（${profile}）で、置き場の画像を Blob URL にして img に出す`, async () => {
  await withTauri(profile, async ({ browser }) => {
    // リリースビルドでは、エディタが出ていても WebDriver の表示の判定が通らないことがあったので、要素の有無を画面の中で見る
    await browser.waitUntil(() => browser.execute(() => document.querySelector('.ProseMirror') !== null), {
      timeout: 30_000,
    })
    await browser.execute(helpers)

    const checked: Checked = await browser.execute(async (svgText: string) => {
      interface Asset {
        create(): Promise<string>
        importImage(store: string, data: Uint8Array): Promise<string>
        url(store: string, id: string): Promise<{ url: string; type: string }>
      }
      const asset = (window as unknown as { tepstAsset: Asset }).tepstAsset
      const show = async (bytes: Uint8Array) => {
        const store = await asset.create()
        const { url, type } = await asset.url(store, await asset.importImage(store, bytes))
        try {
          const img = document.createElement('img')
          img.src = url
          document.body.append(img)
          await img.decode()
          const shown = { type, width: img.naturalWidth, height: img.naturalHeight }
          img.remove()
          return shown
        } finally {
          URL.revokeObjectURL(url)
        }
      }
      const canvas = new OffscreenCanvas(3, 2)
      const context = canvas.getContext('2d')
      if (context === null) throw new Error('canvas を使えません')
      context.fillStyle = '#c00'
      context.fillRect(0, 0, 3, 2)
      const png = await show(new Uint8Array(await (await canvas.convertToBlob({ type: 'image/png' })).arrayBuffer()))
      const svg = await show(new TextEncoder().encode(svgText))
      const flags = window as unknown as { tepstSvgOnload?: boolean; tepstSvgScript?: boolean }
      return {
        origin: location.origin,
        png,
        svg,
        svgRan: { onload: flags.tepstSvgOnload ?? false, script: flags.tepstSvgScript ?? false },
        externalRequests: performance
          .getEntriesByType('resource')
          .map((entry) => entry.name)
          .filter((name) => name.includes('127.0.0.1:9') || name.startsWith('file:')),
      }
    }, SVG)

    console.info(JSON.stringify(checked))
    // 製品の画面は開発サーバーではなく、アプリに同梱したもの（Windows は http://tauri.localhost）
    assert.doesNotMatch(checked.origin, /localhost:\d+/u)
    assert.deepEqual(checked.png, { type: 'image/png', width: 3, height: 2 })
    assert.deepEqual(checked.svg, { type: 'image/svg+xml', width: 4, height: 5 })
    assert.deepEqual(checked.svgRan, { onload: false, script: false })
    assert.deepEqual(checked.externalRequests, [])

    if (!shouldMeasure) return
    await browser.setTimeout({ script: 600_000 })
    await browser.execute(measureHelpers)
    // WebDriver の 1 回の呼び出しの時間に上限があるので、取り込みと計測を 1 つずつ呼ぶ。渡す関数は画面の中で動くので、
    // Node 側の関数は呼べない（計測の API は `measureHelpers` が window に入れる）
    const prepareStarted = performance.now()
    const sizes: number[] = []
    for (let seed = 0; seed < 10; seed += 1) {
      sizes.push(
        await browser.execute(
          (index: number) => (window as unknown as { tepstMeasure: MeasureApi }).tepstMeasure.addPhoto(index),
          seed,
        ),
      )
    }
    await browser.execute(() => (window as unknown as { tepstMeasure: MeasureApi }).tepstMeasure.addLarge())
    console.info(`計測の画像の準備: ${String(Math.round(performance.now() - prepareStarted))}ms`)
    const repeat = async (kind: 'one' | 'ten' | 'limit'): Promise<Timing> => {
      const times: number[] = []
      for (let index = 0; index < 6; index += 1) {
        const elapsed = await browser.execute(
          (target: typeof kind) => (window as unknown as { tepstMeasure: MeasureApi }).tepstMeasure.measure(target),
          kind,
        )
        // 初回は捨てる（OS のファイルキャッシュと JIT）
        if (index > 0) times.push(elapsed)
      }
      const sorted = [...times].sort((a, b) => a - b)
      return { medianMs: sorted[Math.floor(sorted.length / 2)] ?? 0, minMs: sorted[0] ?? 0, maxMs: sorted.at(-1) ?? 0 }
    }
    const measured: Measured = {
      photoBytes: { min: Math.min(...sizes), max: Math.max(...sizes) },
      onePhoto: await repeat('one'),
      tenPhotos: await repeat('ten'),
      limit: await repeat('limit'),
    }
    console.info(JSON.stringify(measured, null, 2))
  })
})
