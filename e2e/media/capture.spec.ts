// 初版: Claude Code / Sonnet 5.5 / 2026-12-11 (#567)
//
// 公開する README に載せる見本の文書・画面の画像・デモを、製品の画面から撮り直す（docs/07_build_and_release.md §4.8）。
// `pnpm capture:media` で `publish/media/` を上書きする。E2E の検査ではないので、`pnpm test:e2e:electron` では実行しない。
// サンドボックスを有効にして起動する（無効だと画面に警告が出る）。
// デモの日本語の入力は IME を模したもの（CDP の `Input.imeSetComposition`）で、実際の IME は動かさない。

/// <reference lib="dom" />
import { mkdir, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { join } from 'node:path'

import { _electron, expect, test } from '@playwright/test'
import { Resvg } from '@resvg/resvg-js'
import gifenc from 'gifenc'

import { sampleDocument, trajectorySvg } from './sample-document'
// eslint-disable-next-line import-x/no-relative-packages -- 製品のネイティブアドオンで .tepst を保存する
import { loadNative } from '../../apps/electron/src/main/native'

// eslint-disable-next-line import-x/no-relative-packages -- 文書を製品の AST の型で検査する
import type { TepstDocument } from '../../packages/platform/src/generated/TepstDocument'
import type { ElectronApplication, Page, TestInfo } from '@playwright/test'

const ROOT = join(import.meta.dirname, '../..')
const APP_DIR = join(ROOT, 'apps/electron')
const OUT_DIR = join(ROOT, 'publish/media')
const SAMPLE = join(OUT_DIR, 'sample.tepst')
const requireElectron = createRequire(join(APP_DIR, 'package.json'))

/** README に載せる GIF の大きさの上限 */
const GIF_LIMIT_BYTES = 4 * 1024 * 1024
/** デモの長さの上限 */
const DEMO_LIMIT_MS = 30_000

interface Launched {
  readonly app: ElectronApplication
  readonly page: Page
}

interface LaunchOptions {
  readonly width: number
  readonly height: number
  /** 画面の 1 px を画像の何 px にするか */
  readonly scale: number
  readonly file?: string
}

const launch = async (testInfo: TestInfo, { width, height, scale, file }: LaunchOptions): Promise<Launched> => {
  const profile = testInfo.outputPath('profile')
  await mkdir(profile, { recursive: true })
  const env = { ...process.env }
  delete env.ELECTRON_RENDERER_URL
  delete env.TEPST_DEVTOOLS
  delete env.ELECTRON_RUN_AS_NODE
  const app = await _electron.launch({
    cwd: APP_DIR,
    executablePath: requireElectron('electron') as string,
    args: [
      '.',
      `--user-data-dir=${profile}`,
      // 画面に窓を出さずに撮る
      '--ozone-platform=headless',
      '--ozone-override-screen-size=2400,2400',
      `--force-device-scale-factor=${String(scale)}`,
      ...(file === undefined ? [] : [file]),
    ],
    chromiumSandbox: true,
    env: Object.fromEntries(Object.entries(env).flatMap(([key, value]) => (value === undefined ? [] : [[key, value]]))),
  })
  const page = await app.firstWindow()
  await expect(page.locator('.ProseMirror[contenteditable="true"]')).toBeVisible()
  // OS のメニューバーは画像に入らないが、内容の高さを取る。出ないようにしてから大きさを決める
  await app.evaluate(
    ({ BrowserWindow: browserWindow }, size) => {
      const window = browserWindow.getAllWindows()[0]
      window?.setMenuBarVisibility(false)
      window?.setPosition(0, 0)
      window?.setContentSize(size.width, size.height)
    },
    { width, height },
  )
  await page.waitForFunction((size) => window.innerWidth === size.width && window.innerHeight === size.height, {
    width,
    height,
  })
  expect(await app.evaluate(({ app: electron }) => electron.commandLine.hasSwitch('no-sandbox'))).toBe(false)
  return { app, page }
}

const close = async ({ app }: Launched): Promise<void> => {
  // 未保存の確認で閉じる操作が止まらないようにする
  await app.evaluate(({ BrowserWindow: browserWindow }) => {
    for (const window of browserWindow.getAllWindows()) window.removeAllListeners('close')
  })
  await app.close()
}

/** 本文の数式と画像が表示されるのを待つ */
const waitForImages = async (page: Page): Promise<void> => {
  await page.waitForFunction(() =>
    [...document.querySelectorAll<HTMLImageElement>('.ProseMirror img[src]')].every(
      (image) => image.complete && image.naturalWidth > 0,
    ),
  )
  // 数式の組版は非同期なので、画像が増えなくなるまで少し待つ
  await page.waitForTimeout(1500)
}

const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true })

test.beforeAll(async () => {
  // 開発版のビルド（未実装の項目を含む）を撮らない
  const assets = join(APP_DIR, 'out/renderer/assets')
  for (const name of await readdir(assets)) {
    if (!name.endsWith('.js')) continue
    expect(await readFile(join(assets, name), 'utf8'), `${name} が開発版のビルドです`).not.toContain('dev.placeholder.')
  }
  await mkdir(OUT_DIR, { recursive: true })
})

test('見本の文書を作る', async () => {
  const image = new Resvg(trajectorySvg(), {
    fitTo: { mode: 'zoom', value: 2 },
    font: {
      loadSystemFonts: false,
      fontFiles: ['XITS-Regular.otf', 'XITS-Italic.otf'].map((name) => join(ROOT, 'resources/fonts', name)),
      defaultFontFamily: 'XITS',
    },
  })
    .render()
    .asPng()
  const defaults = JSON.parse(
    await readFile(join(ROOT, 'packages/platform/src/generated/defaults.json'), 'utf8'),
  ) as TepstDocument
  await rm(SAMPLE, { force: true })
  const files = loadNative().DocumentFiles.create()
  try {
    const { id: store } = JSON.parse(await files.createAssetStore()) as { id: string }
    const { id: figure } = JSON.parse(await files.importImageBytes(store, image)) as { id: string }
    await files.saveAs(SAMPLE, JSON.stringify(sampleDocument(defaults, figure)), store)
  } finally {
    files.removeWorkDirs()
  }
})

// eslint-disable-next-line no-empty-pattern -- Playwright は最初の引数に分割代入を求める
test('エディタだけの画面を撮る', async ({}, testInfo) => {
  const launched = await launch(testInfo, { width: 1100, height: 1300, scale: 1.5, file: SAMPLE })
  try {
    const { page } = launched
    await expect(page.locator('.ProseMirror table')).toBeVisible()
    await waitForImages(page)
    await expect(page.getByRole('alert')).toHaveCount(0)
    await page.screenshot({ path: join(OUT_DIR, 'editor.png') })
  } finally {
    await close(launched)
  }
})

// eslint-disable-next-line no-empty-pattern -- Playwright は最初の引数に分割代入を求める
test('プレビューを開いた画面を撮る', async ({}, testInfo) => {
  const launched = await launch(testInfo, { width: 1280, height: 860, scale: 1.5, file: SAMPLE })
  try {
    const { page } = launched
    await expect(page.locator('.ProseMirror table')).toBeVisible()
    await button(page, 'プレビューを切り替え').click()
    const preview = page.getByRole('region', { name: '組版プレビュー' })
    await expect(preview.getByRole('img', { name: 'プレビュー 1 ページ目' })).toHaveAttribute(
      'src',
      /^data:image\/svg\+xml/,
    )
    await page.mouse.move(600, 500)
    await waitForImages(page)
    await expect(page.getByRole('alert')).toHaveCount(0)
    await page.screenshot({ path: join(OUT_DIR, 'preview.png') })
  } finally {
    await close(launched)
  }
})

interface Frame {
  readonly png: Buffer
  delay: number
}

/** PNG の列を GIF にする。前のコマと同じ画素は透過にして、前の画素を残す */
const encodeGif = async (app: ElectronApplication, frames: readonly Frame[]): Promise<Uint8Array> => {
  const decoded: { rgba: Uint8Array; width: number; height: number; delay: number }[] = []
  for (const { png, delay } of frames) {
    const { width, height, bitmap } = await app.evaluate(({ nativeImage }, data) => {
      const image = nativeImage.createFromBuffer(Buffer.from(data, 'base64'))
      return { ...image.getSize(), bitmap: image.toBitmap().toString('base64') }
    }, png.toString('base64'))
    const rgba = new Uint8Array(Buffer.from(bitmap, 'base64'))
    // toBitmap は BGRA の順で返す
    for (let offset = 0; offset < rgba.length; offset += 4) {
      const blue = rgba[offset] ?? 0
      rgba[offset] = rgba[offset + 2] ?? 0
      rgba[offset + 2] = blue
    }
    decoded.push({ rgba, width, height, delay })
  }

  // 全体で 1 つのパレットを作る。255 番は透過に使う
  const sampled = decoded.filter((_frame, index) => index % 8 === 0 || index === decoded.length - 1)
  const sample = new Uint8Array(sampled.reduce((total, { rgba }) => total + rgba.length, 0))
  let position = 0
  for (const { rgba } of sampled) {
    sample.set(rgba, position)
    position += rgba.length
  }
  const colors = gifenc.quantize(sample, 255)
  const transparentIndex = 255
  const palette = [...colors, ...Array.from({ length: 256 - colors.length }, () => [0, 0, 0])]

  const merged: { index: Uint8Array; width: number; height: number; delay: number }[] = []
  let previous: Uint8Array | undefined
  for (const { rgba, width, height, delay } of decoded) {
    const index = gifenc.applyPalette(rgba, colors)
    const full = index.slice()
    let isChanged = previous === undefined
    if (previous !== undefined) {
      for (let pixel = 0; pixel < index.length; pixel += 1) {
        if (index[pixel] === previous[pixel]) index[pixel] = transparentIndex
        else isChanged = true
      }
    }
    previous = full
    const last = merged.at(-1)
    if (!isChanged && last !== undefined) last.delay += delay
    else merged.push({ index, width, height, delay })
  }

  const encoder = gifenc.GIFEncoder()
  for (const [number, { index, width, height, delay }] of merged.entries()) {
    encoder.writeFrame(index, width, height, {
      ...(number === 0 ? { palette } : {}),
      delay,
      transparent: number > 0,
      transparentIndex,
      dispose: 1,
    })
  }
  encoder.finish()
  return encoder.bytes()
}

/**
 * IME で 1 回に変換する文節。`reading` は「かな:打つローマ字」を空白で区切った読み、`converted` は変換の結果
 */
interface Phrase {
  readonly reading: string
  readonly converted: string
}

const HEADING: Phrase = { reading: 'と:to う:u た:ta つ:tsu きょ:kyo り:ri', converted: '到達距離' }
const SPEED_LABEL: Phrase = { reading: 'しょ:sho そ:so く:ku', converted: '初速' }
const COMMA: Phrase = { reading: '，:,', converted: '，' }
const ANGLE_LABEL: Phrase = { reading: 'ぎょ:gyo う:u か:ka く:ku', converted: '仰角' }
const THROW_CLAUSE: Phrase = { reading: 'で:de な:na げ:ge る:ru と:to', converted: 'で投げると' }
const RANGE_CLAUSE: Phrase = { reading: 'と:to う:u た:ta つ:tsu きょ:kyo り:ri は:ha', converted: '到達距離は' }

/** 打ちかけのローマ字は、IME と同じように全角の英字で見せる */
const toFullWidth = (letters: string): string =>
  Array.from(letters, (letter) => String.fromCodePoint((letter.codePointAt(0) ?? 0) + 0xfee0)).join('')

/** 打鍵ごとの、変換中の文字列の並び（変換する前まで） */
const compositionSteps = (reading: string): string[] => {
  const steps: string[] = []
  let typed = ''
  for (const mora of reading.split(' ')) {
    const [kana = '', romaji = ''] = mora.split(':')
    for (let length = 1; length < romaji.length; length += 1) steps.push(typed + toFullWidth(romaji.slice(0, length)))
    typed += kana
    steps.push(typed)
  }
  return steps
}

// eslint-disable-next-line no-empty-pattern -- Playwright は最初の引数に分割代入を求める
test('数式を打つと本文の中に組版されるデモを撮る', async ({}, testInfo) => {
  const launched = await launch(testInfo, { width: 960, height: 720, scale: 1 })
  try {
    const { app, page } = launched
    const frames: Frame[] = []
    const shoot = async (delay: number, settle = 120): Promise<void> => {
      await page.waitForTimeout(settle)
      // 既定ではキャレットが写らない。確定の後に式の後ろへ移る様子を見せる
      frames.push({ png: await page.screenshot({ caret: 'initial' }), delay })
    }
    /** 本文のキャレットは点滅するので、見えている瞬間を撮る。確定の直後のコマに使う */
    const shootCaret = async (delay: number, settle: number): Promise<void> => {
      await page.waitForTimeout(settle)
      const hidden = await page.screenshot()
      let png = hidden
      await expect
        .poll(
          async () => {
            png = await page.screenshot({ caret: 'initial' })
            return png.equals(hidden)
          },
          { intervals: [150] },
        )
        .toBe(false)
      frames.push({ png, delay })
    }
    const cdp = await page.context().newCDPSession(page)
    const compose = async (text: string, delay: number): Promise<void> => {
      await cdp.send('Input.imeSetComposition', { text, selectionStart: text.length, selectionEnd: text.length })
      await shoot(delay, 60)
    }
    /** 読みを打ち、変換して、確定する */
    const typeJapanese = async ({ reading, converted }: Phrase): Promise<void> => {
      const steps = compositionSteps(reading)
      for (const step of steps) await compose(step, 70)
      if (steps.at(-1) !== converted) await compose(converted, 400)
      await cdp.send('Input.insertText', { text: converted })
      await shoot(150, 60)
    }
    /** 変換を通さずに打つ文字（半角の空白と句読点） */
    const typeDirectly = async (text: string): Promise<void> => {
      await page.keyboard.insertText(text)
      await shoot(100, 60)
    }
    const typeMath = async (name: 'インライン数式' | 'ディスプレイ数式', source: string): Promise<void> => {
      await button(page, name).click()
      await page.mouse.move(700, 420)
      const area = page.locator('.math-editing-panel textarea')
      await expect(area).toBeFocused()
      await shoot(400, 400)
      for (const character of source) {
        await page.keyboard.type(character)
        // 打った文字までの式の組版が出るのを待つ
        await shoot(110, 250)
      }
      await shoot(900, 500)
      await page.keyboard.press('ControlOrMeta+Enter')
      await expect(page.locator('.math-editing-panel')).toHaveCount(0)
      await waitForImages(page)
      await shootCaret(700, 100)
    }

    // 画面を大きく見せる
    for (let step = 0; step < 3; step += 1) await page.keyboard.press('ControlOrMeta+=')
    await page.locator('.ProseMirror').click()
    await button(page, '見出し 1').click()
    await page.mouse.move(700, 420)
    await shoot(800, 600)
    await typeJapanese(HEADING)
    await page.keyboard.press('Enter')
    await typeJapanese(SPEED_LABEL)
    await typeDirectly(' ')
    await typeMath('インライン数式', 'v_0')
    await typeJapanese(COMMA)
    await typeJapanese(ANGLE_LABEL)
    await typeDirectly(' ')
    await typeMath('インライン数式', 'theta')
    await typeDirectly(' ')
    await typeJapanese(THROW_CLAUSE)
    await typeJapanese(COMMA)
    await typeJapanese(RANGE_CLAUSE)
    await typeMath('ディスプレイ数式', 'R = (v_0^2 sin 2 theta) / g')
    await typeDirectly('.')
    // 裏の組版が終わり、ステータスバーが落ち着くのを待つ
    await shoot(3500, 2500)
    await expect(page.locator('.ProseMirror .tepst-math')).toHaveCount(3)
    await expect(page.locator('.ProseMirror h1')).toHaveText(HEADING.converted)
    const body = page.locator('.ProseMirror p').first()
    for (const { converted } of [SPEED_LABEL, ANGLE_LABEL, THROW_CLAUSE, RANGE_CLAUSE])
      await expect(body).toContainText(converted)

    const total = frames.reduce((sum, { delay }) => sum + delay, 0)
    console.info(`デモの長さ: ${(total / 1000).toFixed(1)} 秒`)
    expect(total).toBeLessThanOrEqual(DEMO_LIMIT_MS)
    // 最後のコマは目で確かめられるように、静止画でも残す
    await writeFile(testInfo.outputPath('last-frame.png'), frames.at(-1)?.png ?? Buffer.alloc(0))
    await writeFile(join(OUT_DIR, 'demo.gif'), await encodeGif(app, frames))
    const { size } = await stat(join(OUT_DIR, 'demo.gif'))
    console.info(`demo.gif: ${(size / 1024).toFixed(0)} KiB`)
    expect(size).toBeLessThanOrEqual(GIF_LIMIT_BYTES)
  } finally {
    await close(launched)
  }
})
