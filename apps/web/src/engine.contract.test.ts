// 初版: Antigravity / Claude Opus 5.5 (Medium) / 2026-10-31 (#29)
// 3 ランタイムでの一致（08 §2.3）: WASM で作った PDF と check の結果と数式の描画の結果が、Rust の直接呼び出し
// （crates/tepst-render/tests/contract.rs）と同じ期待値（fixtures/expected/）になること。
// Web 版と同じ build:wasm の生成物を Node で読み込む。生成物が要るので、pnpm test ではなく
// pnpm test:contract で実行する

import { createHash } from 'node:crypto'
import { readdir, readFile } from 'node:fs/promises'

import init, { Engine, Fonts, MathRenderer, engineVersion, openDocument, writeDocument } from 'tepst-wasm'
import { beforeAll, describe, expect, it } from 'vitest'

import type { DocumentFormat } from '@tepst/platform'

const fixture = (path: string): URL => new URL(`../../../fixtures/${path}`, import.meta.url)
const sha256 = (data: Uint8Array): string => createHash('sha256').update(data).digest('hex')
const CASES = (await readdir(fixture('documents/')))
  .filter((name) => name.endsWith('.json'))
  .map((name) => name.slice(0, -'.json'.length))
/** fixtures/assets/ の画像。Rust の契約テストと同じく、どの文書のセッションにも assets/<ファイル名> で置く */
const ASSETS = await Promise.all(
  (await readdir(fixture('assets/'))).map(
    async (name) => [`assets/${name}`, new Uint8Array(await readFile(fixture(`assets/${name}`)))] as const,
  ),
)
/** 画像のある文書 */
const FIGURE_CASE = 'figure-en'

let fonts: Fonts

/** fixtures/assets/ の画像をメモリに置いたセッションを開く */
const openEngine = (): Engine => {
  const engine = Engine.open(fonts)
  for (const [path, data] of ASSETS) {
    engine.putAsset(path, data)
  }
  return engine
}

/** check に渡す世代番号。crates/tepst-render/tests/contract.rs の CHECK_GENERATION と同じ */
const CHECK_GENERATION = 1
/** preview を確かめる文書 */
const PREVIEW_DOCUMENT = await readFile(fixture('documents/paragraph-en.json'), 'utf8')

/**
 * 未知のノードに数の並びを置いた文書（#156）。`JSON.stringify` を通すと表記が消えるので、文字列のまま差し込む。
 * 数の表記の対応は crates/tepst-model/src/canonical.rs のテストと 05 §4.2 を参照する
 */
const documentWithNumbers = (literals: readonly string[]): string =>
  PREVIEW_DOCUMENT.replace(
    /"body": \[/u,
    `"body": [{ "type": "ext.sample.numbers", "id": "n", "v": [${literals.join(', ')}] },`,
  )
/** 書き出した文書の `v` の数を、表記のまま取り出す */
const numbersIn = (text: string): string[] =>
  (/"v": \[([^\]]*)\]/u.exec(text)?.[1] ?? '').split(',').map((literal) => literal.trim())
/** 開いて保存する数。2^53 を超える整数・`-0`・`1e-400` は値も変わる（05 §4.2） */
const NUMBER_INPUTS = [
  '1',
  '1.0',
  '1e2',
  '-0',
  '0.000001',
  '1e16',
  '1.4000000000000001',
  '9007199254740991',
  '9007199254740993',
  '18446744073709551617',
  '1e-400',
]
/** NUMBER_INPUTS を開いて保存した表記 */
const NUMBER_SAVED = [
  '1',
  '1',
  '100',
  '0',
  '1e-6',
  '10000000000000000',
  '1.4000000000000001',
  '9007199254740991',
  '9007199254740992',
  '1.8446744073709552e+19',
  '0',
]
/** 数式の描画の要求。crates/tepst-render/tests/contract.rs と同じファイル */
const MATH_CASES = (
  JSON.parse(await readFile(fixture('math/render-requests.json'), 'utf8')) as { name: string; request: unknown }[]
).map(({ name, request }) => [name, JSON.stringify(request)] as const)

describe('WASM の契約テスト', () => {
  beforeAll(async () => {
    // Node では fetch で .wasm を読めないので、バイト列を渡して初期化する
    // eslint-disable-next-line @typescript-eslint/naming-convention -- wasm-bindgen の生成物の引数名
    await init({ module_or_path: await readFile(new URL('wasm/tepst_wasm_bg.wasm', import.meta.url)) })
    const dir = new URL('../../../resources/fonts/', import.meta.url)
    const names = (await readdir(dir)).filter((name) => /\.(otf|ttf|otc|ttc)$/iu.test(name)).sort()
    fonts = Fonts.load(await Promise.all(names.map((name) => readFile(new URL(name, dir)))))
    return () => {
      fonts.free()
    }
  })

  it('組版に要る同梱フォントが欠けていれば INTERNAL になる', () => {
    expect(() => Fonts.load([new Uint8Array([0])])).toThrow(
      expect.objectContaining({
        code: 'INTERNAL',
        message: expect.stringContaining('XITS Math') as unknown,
      }) as unknown,
    )
  })

  it('エンジンの版とビルド識別子を返す（#392・#397）', async () => {
    const { version } = JSON.parse(await readFile(new URL('../../../package.json', import.meta.url), 'utf8')) as {
      version: string
    }
    // eslint-disable-next-line import-x/no-relative-packages -- scripts/ はパッケージではなく、公開名で import できない
    const { resolveBuildId } = await import('../../../scripts/dev-build')
    const expectedBuildId = resolveBuildId()
    expect(engineVersion()).toEqual({
      version,
      ...(expectedBuildId === null ? {} : { buildId: expectedBuildId }),
    })
  })

  it('Rust と同じ正規形を書き出す', async () => {
    const input = await readFile(
      new URL('../../../crates/tepst-model/tests/fixtures/v1/paragraph.json', import.meta.url),
      'utf8',
    )
    const expected = await readFile(
      new URL('../../../crates/tepst-model/tests/fixtures/canonical/paragraph.json', import.meta.url),
      'utf8',
    )
    expect(writeDocument(input, 'package')).toBe(expected)
  })

  it('文書を修復し、正規形を書いて再び開ける', () => {
    const opened = openDocument(PREVIEW_DOCUMENT, 'package')
    expect(opened.signs).toEqual({
      hasBom: false,
      unmarkedIds: 1,
      invalidIds: 0,
      duplicateIds: 0,
      canonical: 'mismatched',
      detected: true,
    })
    const canonical = writeDocument(JSON.stringify(opened.document), 'package')
    const reopened = openDocument(canonical, 'package')
    expect(reopened.document).toEqual(opened.document)
    expect(reopened.signs.detected).toBe(false)
  })

  it('アプリと同じ経路（openDocument → JSON.stringify → writeDocument）で、数は double の値を保ち、1 回の保存で表記が定まる（#156）', () => {
    const save = (text: string): string =>
      writeDocument(JSON.stringify(openDocument(text, 'package').document), 'package')
    const saved = save(documentWithNumbers(NUMBER_INPUTS))
    expect(numbersIn(saved)).toEqual(NUMBER_SAVED)
    expect(save(saved)).toBe(saved)
  })

  it('double の範囲を超える数がある文書は INVALID_DOCUMENT で開かない（#156）', () => {
    let caught: unknown = null
    try {
      openDocument(documentWithNumbers(['1e400']), 'package')
    } catch (error: unknown) {
      caught = error
    }
    const { code, message } = caught as { code?: unknown; message?: unknown }
    expect(code).toBe('INVALID_DOCUMENT')
    expect(message).toMatch(/数値が大きすぎて/u)
  })

  it('フォルダ形式では meta.updatedAt を書かない', async () => {
    const input = await readFile(
      new URL('../../../crates/tepst-model/tests/fixtures/v1/paragraph.json', import.meta.url),
      'utf8',
    )
    expect(writeDocument(input, 'folder')).not.toContain('updatedAt')
  })

  it('文書の読み書きの失敗は Rust・Tauri と同じコードになり、失敗の後も使える', () => {
    const codeOf = (run: () => unknown): unknown => {
      try {
        run()
        return 'resolved'
      } catch (error: unknown) {
        return (error as { code?: unknown }).code
      }
    }
    // 不正な形式は、文書も不正でも先に INTERNAL になる（型の外の値は JS から来うる）
    const invalid = 'invalid' as unknown as DocumentFormat
    expect(codeOf(() => openDocument('{', invalid))).toBe('INTERNAL')
    expect(codeOf(() => writeDocument('{', invalid))).toBe('INTERNAL')
    expect(codeOf(() => openDocument('{', 'package'))).toBe('INVALID_DOCUMENT')
    const tooNew = PREVIEW_DOCUMENT.replace('"schemaVersion": 1', '"schemaVersion": 999')
    expect(codeOf(() => openDocument(tooNew, 'package'))).toBe('UNSUPPORTED_SCHEMA')
    expect(codeOf(() => openDocument(PREVIEW_DOCUMENT, 'package'))).toBe('resolved')
  })

  it('fixtures に文書がある', () => {
    expect(CASES).not.toEqual([])
  })

  it.each(CASES)('%s: 期待する PDF と同じバイト列を返す', async (name) => {
    const docJson = await readFile(fixture(`documents/${name}.json`), 'utf8')
    const expected = await readFile(fixture(`expected/${name}.pdf`))

    const engine = openEngine()
    try {
      const pdf = engine.exportPdf(docJson, '{}')
      // バイト列そのものを比べると差分が読めないので、ハッシュと長さで比べる
      expect({ sha256: sha256(pdf), length: pdf.length }).toEqual({
        sha256: sha256(expected),
        length: expected.length,
      })
    } finally {
      engine.close()
    }
  })

  it.each(CASES)('%s: 期待する check の結果（ページ数と診断）を返す', async (name) => {
    const docJson = await readFile(fixture(`documents/${name}.json`), 'utf8')
    const expected: unknown = JSON.parse(await readFile(fixture(`expected/${name}.check.json`), 'utf8'))

    const engine = openEngine()
    try {
      const result = engine.check(docJson, JSON.stringify({ generation: CHECK_GENERATION }))
      // 経過時間はランタイムで変わるので、期待値（Rust で時計を渡さずに作る）と同じ 0 にして比べる
      expect({ ...result, elapsedMs: 0 }).toEqual(expected)
    } finally {
      engine.close()
    }
  })

  it('画像が無いと ASSET_NOT_FOUND になり、画像の置き場の ID と不正なパスは INTERNAL になる', async () => {
    const codeOf = (run: () => unknown): unknown => {
      try {
        run()
        return 'resolved'
      } catch (error: unknown) {
        return error
      }
    }
    const docJson = await readFile(fixture(`documents/${FIGURE_CASE}.json`), 'utf8')
    const base = JSON.parse(PREVIEW_DOCUMENT) as { body: unknown[] }
    const docWithMissingPkg = JSON.stringify({
      ...base,
      body: [
        {
          type: 'rawTypst',
          id: '019a3b2c-7d4e-7a10-8b1c-2d3e4f5a6b9a',
          src: '#import "@local/missing:0.1.0": *',
        },
      ],
    })
    const engine = Engine.open(fonts)
    try {
      expect(codeOf(() => engine.exportPdf(docJson, '{}'))).toMatchObject({
        code: 'ASSET_NOT_FOUND',
        detail: { path: expect.stringMatching(/^assets\/[0-9a-f]{64}\.png$/u) as unknown },
      })
      // 組版に失敗した check には、読んだ画像の一覧が無い。次の成功した check は、失敗した要求の記録を引き継がない（03 §3。#502）
      const failed = engine.check(docJson, JSON.stringify({ generation: 1 }))
      expect(failed.pageCount).toBeUndefined()
      expect('usedAssets' in failed).toBe(false)
      expect(engine.check(PREVIEW_DOCUMENT, JSON.stringify({ generation: 2 })).usedAssets).toEqual([])
      expect(codeOf(() => engine.exportPdf(docWithMissingPkg, '{}'))).toMatchObject({
        code: 'PACKAGE',
        detail: { spec: '@local/missing:0.1.0' },
      })
      expect(
        codeOf(() => {
          engine.putAsset('../a.png', new Uint8Array([1]))
        }),
      ).toMatchObject({ code: 'INTERNAL' })
    } finally {
      engine.close()
    }
    // Web は Phase 2 まで画像の置き場を持たない。
    expect(codeOf(() => Engine.open(fonts, 'token'))).toMatchObject({ code: 'INTERNAL' })
  })

  it('数式の描画の要求がある', () => {
    expect(MATH_CASES).not.toEqual([])
  })

  it('数式の描画は期待する結果（成功は result、失敗は error）を返す', async () => {
    // Rust と同じく、1 つの描画で順に描く
    const renderer = MathRenderer.open(fonts)
    try {
      for (const [name, requestJson] of MATH_CASES) {
        const expected: unknown = JSON.parse(await readFile(fixture(`expected/math/${name}.json`), 'utf8'))
        let outcome: unknown
        try {
          outcome = { result: renderer.render(requestJson) }
        } catch (error: unknown) {
          outcome = { error }
        }
        expect(outcome, name).toEqual(expected)
      }
    } finally {
      renderer.close()
    }
  })

  it('preview は全ページの SVG を返し、同じ文書の 2 回目は SVG を返さない', () => {
    const engine = Engine.open(fonts)
    try {
      const options = JSON.stringify({ generation: 1, isFullRefresh: false })
      const first = engine.preview(PREVIEW_DOCUMENT, options)
      const second = engine.preview(PREVIEW_DOCUMENT, options)
      expect(first.pages.length).toBeGreaterThan(0)
      expect(first.pages.every((page) => page.svg?.startsWith('<svg') === true)).toBe(true)
      expect(second.pages.map((page) => page.svg)).toEqual(first.pages.map(() => undefined))
      expect(second.pages.map((page) => page.hash)).toEqual(first.pages.map((page) => page.hash))
    } finally {
      engine.close()
    }
  })
})
