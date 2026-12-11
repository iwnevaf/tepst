// 初版: Antigravity / Claude Opus 5.5 (Medium) / 2026-10-31 (#29)
// 3 ランタイムでの一致（08 §2.3）: napi の .node で作った PDF と check の結果と数式の描画の結果が、Rust の直接呼び出し
// （crates/tepst-render/tests/contract.rs）と同じ期待値（fixtures/expected/）になること。
// build:napi の生成物が要るので、pnpm test ではなく pnpm test:contract で実行する

import { createHash } from 'node:crypto'
import { access, mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { crc32, inflateRawSync } from 'node:zlib'

import { afterAll, describe, expect, it } from 'vitest'

import { createDocumentFileHandlers } from './document-files'
import { toElectronError } from './ipc-result'
import { loadNative } from './native'

import type { NativeEngine, NativeFonts } from './native'
import type {
  AssetStoreHandle,
  CheckResult,
  FileHandle,
  OpenedDocument,
  OpenedFile,
  PickedAsset,
  PreviewResult,
  StoredAsset,
} from '@tepst/platform'

const fixture = (path: string): URL => new URL(`../../../../fixtures/${path}`, import.meta.url)
const sha256 = (data: Uint8Array): string => createHash('sha256').update(data).digest('hex')
const CASES = (await readdir(fixture('documents/')))
  .filter((name) => name.endsWith('.json'))
  .map((name) => name.slice(0, -'.json'.length))
/** 画像のある文書。同じ文書と画像を入れた fixtures/packages/<名前>.tepst を開いて、作業ディレクトリから画像を読む */
const FIGURE_CASE = 'figure-en'

const exists = async (url: URL): Promise<boolean> => {
  try {
    await access(url)
    return true
  } catch {
    return false
  }
}

/**
 * 文書のセッションを開いて `run` を実行する。fixtures/packages/<名前>.tepst があれば `DocumentFiles` で開き、
 * その置き場のセッション（`EngineInit.assets`）にする。Rust の契約テストはメモリの画像で、同じ期待値を作る
 */
const withEngine = async <T>(name: string, run: (engine: NativeEngine) => Promise<T>): Promise<T> => {
  const native = loadNative()
  const files = native.DocumentFiles.create()
  const packages = native.Packages.open(await emptyPackagesDir())
  try {
    const packageUrl = fixture(`packages/${name}.tepst`)
    let engine: NativeEngine
    if (await exists(packageUrl)) {
      const opened = JSON.parse(await files.open(fileURLToPath(packageUrl))) as OpenedFile
      engine = native.Engine.openWithAssets(bundledFonts(), packages, files, opened.assets.id)
    } else {
      engine = native.Engine.open(bundledFonts(), packages)
    }
    try {
      return await run(engine)
    } finally {
      await engine.close()
    }
  } finally {
    files.removeWorkDirs()
  }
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
/**
 * `document.json` を、そのままのバイト列で入れた `.tepst`（無圧縮の ZIP。先頭は `mimetype`。05 §4.1）を作る（#544）。
 * 数の表記を保ったまま開かせるため、製品の保存を通さずに作る
 */
const storedTepst = (documentJson: string): Buffer => {
  const entries = [
    { name: 'mimetype', data: Buffer.from('application/vnd.tepst+zip') },
    { name: 'document.json', data: Buffer.from(documentJson) },
  ]
  const locals: Buffer[] = []
  const centrals: Buffer[] = []
  let offset = 0
  for (const { name, data } of entries) {
    const nameBytes = Buffer.from(name)
    const crc = crc32(data)
    const local = Buffer.alloc(30)
    local.writeUInt32LE(0x04034b50, 0)
    local.writeUInt16LE(20, 4)
    local.writeUInt32LE(crc, 14)
    local.writeUInt32LE(data.length, 18)
    local.writeUInt32LE(data.length, 22)
    local.writeUInt16LE(nameBytes.length, 26)
    const central = Buffer.alloc(46)
    central.writeUInt32LE(0x02014b50, 0)
    central.writeUInt16LE(20, 4)
    central.writeUInt16LE(20, 6)
    central.writeUInt32LE(crc, 16)
    central.writeUInt32LE(data.length, 20)
    central.writeUInt32LE(data.length, 24)
    central.writeUInt16LE(nameBytes.length, 28)
    central.writeUInt32LE(offset, 42)
    locals.push(local, nameBytes, data)
    centrals.push(central, nameBytes)
    offset += local.length + nameBytes.length + data.length
  }
  const centralSize = centrals.reduce((size, part) => size + part.length, 0)
  const end = Buffer.alloc(22)
  end.writeUInt32LE(0x06054b50, 0)
  end.writeUInt16LE(entries.length, 8)
  end.writeUInt16LE(entries.length, 10)
  end.writeUInt32LE(centralSize, 12)
  end.writeUInt32LE(offset, 16)
  return Buffer.concat([...locals, ...centrals, end])
}
/**
 * 保存した `.tepst` の `document.json` を、製品の読み込みを通さずに文字列で読む。中央ディレクトリをたどり、
 * 無圧縮と Deflate だけを扱う（Tepst の保存は ZIP64・暗号化を使わない）
 */
const documentJsonOf = (zip: Buffer): string => {
  const end = zip.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]))
  let offset = zip.readUInt32LE(end + 16)
  for (let index = 0; index < zip.readUInt16LE(end + 10); index += 1) {
    const nameLength = zip.readUInt16LE(offset + 28)
    const name = zip.toString('utf8', offset + 46, offset + 46 + nameLength)
    if (name === 'document.json') {
      const local = zip.readUInt32LE(offset + 42)
      const start = local + 30 + zip.readUInt16LE(local + 26) + zip.readUInt16LE(local + 28)
      const raw = zip.subarray(start, start + zip.readUInt32LE(offset + 20))
      return (zip.readUInt16LE(offset + 10) === 0 ? raw : inflateRawSync(raw)).toString('utf8')
    }
    offset += 46 + nameLength + zip.readUInt16LE(offset + 30) + zip.readUInt16LE(offset + 32)
  }
  throw new Error('document.json がありません')
}
/** 数式の描画の要求。crates/tepst-render/tests/contract.rs と同じファイル */
const MATH_CASES = (
  JSON.parse(await readFile(fixture('math/render-requests.json'), 'utf8')) as { name: string; request: unknown }[]
).map(({ name, request }) => [name, JSON.stringify(request)] as const)

/** 同梱フォント（resources/fonts/。配布物と同じもの）。Rust の契約テストと同じフォントで組む */
let fonts: NativeFonts | undefined
const bundledFonts = (): NativeFonts =>
  (fonts ??= loadNative().Fonts.load(fileURLToPath(new URL('../../../../resources/fonts/', import.meta.url))))

/** 空のパッケージキャッシュ用の一時ディレクトリ（契約テストの終了時に削除する） */
let sharedPackagesDir: string | undefined
const emptyPackagesDir = async (): Promise<string> =>
  (sharedPackagesDir ??= await mkdtemp(join(tmpdir(), 'tepst-pkg-')))

afterAll(async () => {
  if (sharedPackagesDir !== undefined) {
    await rm(sharedPackagesDir, { recursive: true, force: true })
  }
})

/** アプリの版（ルートの package.json。workspace の Cargo.toml の版と同じ値） */
const APP_VERSION = (
  JSON.parse(await readFile(new URL('../../../../package.json', import.meta.url), 'utf8')) as { version: string }
).version

describe('napi の契約テスト', () => {
  it('エンジンの版とビルド識別子を返す（#392・#397）', async () => {
    // eslint-disable-next-line import-x/no-relative-packages -- scripts/ はパッケージではなく、公開名で import できない
    const { resolveBuildId } = await import('../../../../scripts/dev-build')
    const expectedBuildId = resolveBuildId()
    expect(JSON.parse(loadNative().engineVersion())).toEqual({
      version: APP_VERSION,
      ...(expectedBuildId === null ? {} : { buildId: expectedBuildId }),
    })
  })

  it('Rust と同じ正規形を書き出す', async () => {
    const input = await readFile(
      new URL('../../../../crates/tepst-model/tests/fixtures/v1/paragraph.json', import.meta.url),
      'utf8',
    )
    const expected = await readFile(
      new URL('../../../../crates/tepst-model/tests/fixtures/canonical/paragraph.json', import.meta.url),
      'utf8',
    )
    expect(await loadNative().writeDocument(input, '"package"')).toBe(expected)
  })

  it('文書を修復し、正規形を書いて再び開ける', async () => {
    const native = loadNative()
    const opened = JSON.parse(await native.openDocument(PREVIEW_DOCUMENT, '"package"')) as OpenedDocument
    expect(opened.signs).toEqual({
      hasBom: false,
      unmarkedIds: 1,
      invalidIds: 0,
      duplicateIds: 0,
      canonical: 'mismatched',
      detected: true,
    })
    const canonical = await native.writeDocument(JSON.stringify(opened.document), '"package"')
    const reopened = JSON.parse(await native.openDocument(canonical, '"package"')) as OpenedDocument
    expect(reopened.document).toEqual(opened.document)
    expect(reopened.signs.detected).toBe(false)
  })

  it('アプリと同じ経路（openDocument → JSON.stringify → writeDocument）で、数は double の値を保ち、1 回の保存で表記が定まる（#156）', async () => {
    const native = loadNative()
    const save = async (text: string): Promise<string> => {
      const opened = JSON.parse(await native.openDocument(text, '"package"')) as OpenedDocument
      return native.writeDocument(JSON.stringify(opened.document), '"package"')
    }
    const saved = await save(documentWithNumbers(NUMBER_INPUTS))
    expect(numbersIn(saved)).toEqual(NUMBER_SAVED)
    expect(await save(saved)).toBe(saved)
  })

  it('double の範囲を超える数がある文書は INVALID_DOCUMENT で開かない（#156）', async () => {
    const error = await loadNative()
      .openDocument(documentWithNumbers(['1e400']), '"package"')
      .then(
        () => null,
        (cause: unknown) => toElectronError(cause),
      )
    expect(error?.code).toBe('INVALID_DOCUMENT')
    expect(error?.message).toMatch(/数値が大きすぎて/u)
  })

  it('DocumentFiles で .tepst を開いて保存しても、同じ表記になり、開き直して保存しても変わらない（#544）', async () => {
    const native = loadNative()
    const files = native.DocumentFiles.create()
    // main の IPC の処理（document-files.ts）を通す。napi の結果を JSON.parse し、保存では文書を JSON.stringify する
    const handlers = createDocumentFileHandlers(native, files)
    const dialogs = {
      pickOpenPath: () => Promise.reject(new Error('ダイアログを出した')),
      pickSavePath: () => Promise.reject(new Error('ダイアログを出した')),
      pickImagePath: () => Promise.reject(new Error('ダイアログを出した')),
    }
    const dir = await mkdtemp(join(tmpdir(), 'tepst-contract-'))
    try {
      const path = join(dir, 'numbers.tepst')
      await writeFile(path, storedTepst(documentWithNumbers(NUMBER_INPUTS)))
      const openAndSave = async (): Promise<string> => {
        const opened = await handlers.openPath(path)
        expect(
          await handlers.saveDocument(dialogs, { document: opened.document, assets: opened.assets }, opened.handle),
        ).toEqual(opened.handle)
        return documentJsonOf(await readFile(path))
      }
      const saved = await openAndSave()
      expect(numbersIn(saved)).toEqual(NUMBER_SAVED)
      // 保存のたびに変わる meta.updatedAt のほかは、同じ document.json になる
      const withoutUpdatedAt = (text: string): string => text.replace(/"updatedAt": "[^"]*"/u, '')
      expect(withoutUpdatedAt(await openAndSave())).toBe(withoutUpdatedAt(saved))

      const tooLarge = join(dir, 'too-large.tepst')
      await writeFile(tooLarge, storedTepst(documentWithNumbers(['1e400'])))
      const error = await handlers.openPath(tooLarge).then(
        () => null,
        (cause: unknown) => toElectronError(cause),
      )
      expect(error?.code).toBe('INVALID_DOCUMENT')
      expect(error?.message).toMatch(/数値が大きすぎて/u)
    } finally {
      files.removeWorkDirs()
      await rm(dir, { recursive: true, force: true })
    }
  })

  it('フォルダ形式では meta.updatedAt を書かない', async () => {
    const input = await readFile(
      new URL('../../../../crates/tepst-model/tests/fixtures/v1/paragraph.json', import.meta.url),
      'utf8',
    )
    expect(await loadNative().writeDocument(input, '"folder"')).not.toContain('updatedAt')
  })

  it('文書の読み書きの失敗は Rust・Tauri と同じコードになり、失敗の後も使える', async () => {
    const native = loadNative()
    const codeOf = async (run: Promise<string>): Promise<string> => {
      try {
        await run
        return 'resolved'
      } catch (error: unknown) {
        return toElectronError(error).code
      }
    }
    // 不正な形式は、文書も不正でも先に INTERNAL になる
    expect(await codeOf(native.openDocument('{', '"invalid"'))).toBe('INTERNAL')
    expect(await codeOf(native.writeDocument('{', '"invalid"'))).toBe('INTERNAL')
    expect(await codeOf(native.openDocument('{', '"package"'))).toBe('INVALID_DOCUMENT')
    const tooNew = PREVIEW_DOCUMENT.replace('"schemaVersion": 1', '"schemaVersion": 999')
    expect(await codeOf(native.openDocument(tooNew, '"package"'))).toBe('UNSUPPORTED_SCHEMA')
    expect(await codeOf(native.openDocument(PREVIEW_DOCUMENT, '"package"'))).toBe('resolved')
  })

  it('DocumentFiles は .tepst を保存して開き、トークンで上書きし、覚えのないトークンを拒否する', async () => {
    const native = loadNative()
    const files = native.DocumentFiles.create()
    const dir = await mkdtemp(join(tmpdir(), 'tepst-contract-'))
    try {
      const path = join(dir, 'a.tepst')
      const opened = JSON.parse(await native.openDocument(PREVIEW_DOCUMENT, '"package"')) as OpenedDocument
      const docJson = JSON.stringify(opened.document)
      expect(native.suggestedFileName(docJson)).toMatch(/\.tepst$/u)

      const { id: store } = JSON.parse(await files.createAssetStore()) as AssetStoreHandle
      const saved = JSON.parse(await files.saveAs(path, docJson, store)) as FileHandle
      expect(saved.name).toBe('a.tepst')
      expect(saved.id).not.toContain(dir)
      const reopened = JSON.parse(await files.open(path)) as OpenedFile
      expect(reopened.signs.detected).toBe(false)
      expect(reopened.document.meta.updatedAt).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/u)
      expect(reopened.document.body).toEqual(opened.document.body)
      expect(JSON.parse(await files.save(reopened.handle.id, docJson, reopened.assets.id))).toEqual(reopened.handle)

      let code = 'resolved'
      try {
        await files.save(path, docJson, store)
      } catch (error: unknown) {
        code = toElectronError(error).code
      }
      expect(code).toBe('INTERNAL')
    } finally {
      files.removeWorkDirs()
      await rm(dir, { recursive: true, force: true })
    }
  })

  it('fixtures に文書がある', () => {
    expect(CASES).not.toEqual([])
  })

  it.each(CASES)('%s: 期待する PDF と同じバイト列を返す', async (name) => {
    const docJson = await readFile(fixture(`documents/${name}.json`), 'utf8')
    const expected = await readFile(fixture(`expected/${name}.pdf`))

    const pdf = await withEngine(name, (engine) => engine.exportPdf(docJson, '{}'))
    // バイト列そのものを比べると差分が読めないので、ハッシュと長さで比べる
    expect({ sha256: sha256(pdf), length: pdf.length }).toEqual({
      sha256: sha256(expected),
      length: expected.length,
    })
  })

  it.each(CASES)('%s: 期待する check の結果（ページ数と診断）を返す', async (name) => {
    const docJson = await readFile(fixture(`documents/${name}.json`), 'utf8')
    const expected: unknown = JSON.parse(await readFile(fixture(`expected/${name}.check.json`), 'utf8'))

    const result = await withEngine(
      name,
      async (engine) =>
        JSON.parse(await engine.check(docJson, JSON.stringify({ generation: CHECK_GENERATION }))) as CheckResult,
    )
    // 経過時間はランタイムで変わるので、期待値（Rust で時計を渡さずに作る）と同じ 0 にして比べる
    expect({ ...result, elapsedMs: 0 }).toEqual(expected)
  })

  it('画像のある文書は、置き場の無いセッションでは ASSET_NOT_FOUND になり、覚えのないトークンは INTERNAL', async () => {
    const native = loadNative()
    const docJson = await readFile(fixture(`documents/${FIGURE_CASE}.json`), 'utf8')
    const packages = native.Packages.open(await emptyPackagesDir())
    const engine = native.Engine.open(bundledFonts(), packages)
    try {
      let error: unknown
      try {
        await engine.exportPdf(docJson, '{}')
      } catch (caught: unknown) {
        error = toElectronError(caught)
      }
      expect(error).toMatchObject({
        code: 'ASSET_NOT_FOUND',
        detail: { path: expect.stringMatching(/^assets\/[0-9a-f]{64}\.png$/u) as unknown },
      })
      // 組版に失敗した check には、読んだ画像の一覧が無い。次の成功した check は、失敗した要求の記録を引き継がない（03 §3。#502）
      const failed = JSON.parse(await engine.check(docJson, JSON.stringify({ generation: 1 }))) as CheckResult
      expect(failed.pageCount).toBeUndefined()
      expect('usedAssets' in failed).toBe(false)
      const ok = JSON.parse(await engine.check(PREVIEW_DOCUMENT, JSON.stringify({ generation: 2 }))) as CheckResult
      expect(ok.usedAssets).toEqual([])
    } finally {
      await engine.close()
    }
    const files = native.DocumentFiles.create()
    try {
      let code = 'opened'
      try {
        await native.Engine.openWithAssets(bundledFonts(), packages, files, '0'.repeat(32)).close()
      } catch (caught: unknown) {
        code = toElectronError(caught).code
      }
      expect(code).toBe('INTERNAL')
    } finally {
      files.removeWorkDirs()
    }
  })

  it('新規の置き場に取り込んだ画像を組版し、保存して開き直しても組版できる', async () => {
    const native = loadNative()
    const dir = await mkdtemp(join(tmpdir(), 'tepst-contract-images-'))
    const files = native.DocumentFiles.create()
    const packages = native.Packages.open(await emptyPackagesDir())
    const codeOf = async (run: () => Promise<unknown>): Promise<string> => {
      try {
        await run()
        return 'ok'
      } catch (caught: unknown) {
        return toElectronError(caught).code
      }
    }
    const exportPdf = async (store: string, docJson: string): Promise<Uint8Array> => {
      const engine = native.Engine.openWithAssets(bundledFonts(), packages, files, store)
      try {
        return await engine.exportPdf(docJson, '{}')
      } finally {
        await engine.close()
      }
    }
    try {
      const { id: store } = JSON.parse(await files.createAssetStore()) as AssetStoreHandle
      const [imageName] = (await readdir(fixture('assets/'))).filter((name) => name.endsWith('.png'))
      const image = await readFile(fixture(`assets/${imageName ?? ''}`))
      const source = join(dir, '写真.PNG')
      await writeFile(source, image)
      const picked = JSON.parse(await files.importImageFile(store, source)) as PickedAsset
      expect(picked.id).toMatch(/^assets\/[0-9a-f]{64}\.png$/u)
      expect(JSON.parse(await files.importImageBytes(store, image))).toEqual(picked)

      const base = JSON.parse(PREVIEW_DOCUMENT) as { body: unknown[] }
      const docJson = JSON.stringify({
        ...base,
        body: [{ type: 'figure', id: '019a3b2c-7d4e-7a10-8b1c-2d3e4f5a6b98', asset: picked.id, caption: [] }],
      })
      const before = sha256(await exportPdf(store, docJson))

      const path = join(dir, 'a.tepst')
      const saved = JSON.parse(await files.saveAs(path, docJson, store)) as FileHandle
      const opened = JSON.parse(await files.open(path)) as OpenedFile
      expect(opened.assets.id).not.toBe(store)
      expect(sha256(await exportPdf(opened.assets.id, JSON.stringify(opened.document)))).toBe(before)
      // 保存の後も、同じ置き場で上書きできる。別の文書の置き場では上書きしない
      expect(await codeOf(() => files.save(saved.id, docJson, opened.assets.id))).toBe('INTERNAL')
      expect(await codeOf(() => files.save(saved.id, docJson, store))).toBe('ok')

      // #490: エディタの表示のために読む。別の文書の置き場・置き場の外・終了の後は読まない
      const read = await files.readAsset(store, picked.id)
      expect(Buffer.from(read.data).equals(image)).toBe(true)
      expect(read.mediaType).toBe('image/png')
      expect(await codeOf(() => files.readAsset(opened.assets.id, picked.id))).toBe('ok')
      const other = (JSON.parse(await files.createAssetStore()) as AssetStoreHandle).id
      expect(await codeOf(() => files.readAsset(other, picked.id))).toBe('ASSET_NOT_FOUND')
      expect(await codeOf(() => files.readAsset(saved.id, picked.id))).toBe('INTERNAL')
      expect(await codeOf(() => files.readAsset(store, `assets/../${picked.id}`))).toBe('ASSET_NOT_FOUND')
      expect(await codeOf(() => files.readAsset(store, 'assets/sub/a.png'))).toBe('ASSET_NOT_FOUND')

      expect(await codeOf(() => files.importImageBytes('unknown', image))).toBe('INTERNAL')
      expect(
        await codeOf(() => {
          files.checkAssetStore('unknown')
          return Promise.resolve()
        }),
      ).toBe('INTERNAL')
      expect(
        await codeOf(() => {
          files.checkAssetStore(store)
          return Promise.resolve()
        }),
      ).toBe('ok')
      expect(await codeOf(() => files.importImageBytes(store, Buffer.from('text')))).toBe('INVALID_DOCUMENT')
      expect(await codeOf(() => files.importImageFile(store, join(dir, 'missing.png')))).toBe('IO')
      expect(await codeOf(() => files.saveAs(join(dir, 'b.tepst'), docJson, 'unknown'))).toBe('INTERNAL')

      // #503: 開いたときからのアセットに印を付けると、図が参照しない間は保存で書かない
      const listed = JSON.parse(await files.listAssets(opened.assets.id)) as StoredAsset[]
      expect(listed).toEqual([{ id: picked.id, size: image.length, excluded: false }])
      expect(JSON.parse(await files.listAssets(store))).toEqual([])
      await files.setAssetsExcluded(opened.assets.id, [picked.id], true)
      expect(await codeOf(() => files.setAssetsExcluded(store, [picked.id], true))).toBe('INTERNAL')
      expect(await codeOf(() => files.setAssetsExcluded(opened.assets.id, ['a.png'], false))).toBe('INTERNAL')
      expect(await codeOf(() => files.listAssets(saved.id))).toBe('INTERNAL')
      const unused = join(dir, 'unused.tepst')
      await files.saveAs(unused, JSON.stringify({ ...base, body: [] }), opened.assets.id)
      expect(
        JSON.parse(await files.listAssets((JSON.parse(await files.open(unused)) as OpenedFile).assets.id)),
      ).toEqual([])
      const used = join(dir, 'used.tepst')
      await files.saveAs(used, docJson, opened.assets.id)
      expect(JSON.parse(await files.listAssets((JSON.parse(await files.open(used)) as OpenedFile).assets.id))).toEqual(
        listed,
      )
      files.removeWorkDirs()
      expect(await codeOf(() => files.readAsset(store, picked.id))).toBe('INTERNAL')
    } finally {
      files.removeWorkDirs()
      await rm(dir, { recursive: true, force: true })
    }
  })

  it('#555: 同じ名前の PDF は、同じ文書の永続 ID のものだけを黙って上書きする', async () => {
    const native = loadNative()
    const dir = await mkdtemp(join(tmpdir(), 'tepst-contract-same-name-pdf-'))
    const files = native.DocumentFiles.create()
    const engine = native.Engine.open(bundledFonts(), native.Packages.open(await emptyPackagesDir()))
    const codeOf = async (run: () => Promise<unknown>): Promise<string> => {
      try {
        await run()
        return 'ok'
      } catch (caught: unknown) {
        return toElectronError(caught).code
      }
    }
    const statusOf = async (token: string, data: Uint8Array, shouldOverwrite: boolean): Promise<unknown> =>
      JSON.parse(await files.saveSameNamePdf(token, data, shouldOverwrite))
    try {
      const base = JSON.parse(PREVIEW_DOCUMENT) as { body: unknown[] }
      const { id: store } = JSON.parse(await files.createAssetStore()) as AssetStoreHandle
      const saved = JSON.parse(await files.saveAs(join(dir, '文書.tepst'), PREVIEW_DOCUMENT, store)) as FileHandle
      const target = join(dir, '文書.pdf')

      const first = await engine.exportPdf(PREVIEW_DOCUMENT, '{}')
      expect(await statusOf(saved.id, first, false)).toEqual({ status: 'written', name: '文書.pdf' })
      // 本文を編集しても、永続 ID は変わらないので、確かめずに上書きする
      const edited = await engine.exportPdf(JSON.stringify({ ...base, body: [] }), '{}')
      expect(sha256(edited)).not.toBe(sha256(first))
      expect(await statusOf(saved.id, edited, false)).toEqual({ status: 'written', name: '文書.pdf' })
      expect(sha256(await readFile(target))).toBe(sha256(edited))
      // 別の文書（永続 ID が違う）の PDF は、確かめるまで変えない
      const other = await engine.exportPdf(await readFile(fixture('documents/japanese-ja.json'), 'utf8'), '{}')
      expect(await statusOf(saved.id, other, false)).toEqual({ status: 'conflict', name: '文書.pdf' })
      expect(sha256(await readFile(target))).toBe(sha256(edited))
      expect(await statusOf(saved.id, other, true)).toEqual({ status: 'written', name: '文書.pdf' })
      expect(sha256(await readFile(target))).toBe(sha256(other))

      // 覚えのないトークン（置き場のトークンを含む）と、PDF でないものは書かない
      expect(await codeOf(() => files.saveSameNamePdf('unknown', first, true))).toBe('INTERNAL')
      expect(await codeOf(() => files.saveSameNamePdf(store, first, true))).toBe('INTERNAL')
      expect(await codeOf(() => files.saveSameNamePdf(saved.id, Buffer.from('text'), true))).toBe('INTERNAL')
      expect((await readdir(dir)).sort()).toEqual(['文書.pdf', '文書.tepst'])
    } finally {
      await engine.close()
      files.removeWorkDirs()
      await rm(dir, { recursive: true, force: true })
    }
  })

  it('キャッシュ済みの @preview パッケージを RawTypst の #import で組版できる', async () => {
    const native = loadNative()
    const cacheDir = await mkdtemp(join(tmpdir(), 'tepst-contract-pkg-'))
    try {
      const pkgDir = join(cacheDir, 'preview', 'demo', '0.1.0')
      await mkdir(pkgDir, { recursive: true })
      await writeFile(
        join(pkgDir, 'typst.toml'),
        '[package]\nname = "demo"\nversion = "0.1.0"\nentrypoint = "lib.typ"\n',
      )
      await writeFile(join(pkgDir, 'lib.typ'), '#let greeting = "Hello from package"\n')

      const base = JSON.parse(PREVIEW_DOCUMENT) as { body: unknown[] }
      const docWithPkg = JSON.stringify({
        ...base,
        body: [
          {
            type: 'rawTypst',
            id: '019a3b2c-7d4e-7a10-8b1c-2d3e4f5a6b99',
            src: '#import "@preview/demo:0.1.0": greeting\n#greeting',
          },
        ],
      })
      const engine = native.Engine.open(bundledFonts(), native.Packages.open(cacheDir))
      try {
        const check = JSON.parse(await engine.check(docWithPkg, JSON.stringify({ generation: 1 }))) as CheckResult
        expect(check.diagnostics).toEqual([])
        expect(check.pageCount).toBe(1)
        const pdf = await engine.exportPdf(docWithPkg, '{}')
        expect(Buffer.from(pdf.slice(0, 5)).toString()).toBe('%PDF-')

        // パッケージ解決に失敗した場合、exportPdf は PACKAGE（detail.spec 付き）で拒否する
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
        let packageError: unknown
        try {
          await engine.exportPdf(docWithMissingPkg, '{}')
        } catch (caught: unknown) {
          packageError = toElectronError(caught)
        }
        expect(packageError).toMatchObject({
          code: 'PACKAGE',
          detail: { spec: '@local/missing:0.1.0' },
        })
      } finally {
        await engine.close()
      }
    } finally {
      await rm(cacheDir, { recursive: true, force: true })
    }
  })

  it('数式の描画の要求がある', () => {
    expect(MATH_CASES).not.toEqual([])
  })

  it('数式の描画は期待する結果（成功は result、失敗は error）を返す', async () => {
    // Rust と同じく、1 つの描画で順に描く
    const renderer = loadNative().MathRenderer.open(bundledFonts())
    try {
      for (const [name, requestJson] of MATH_CASES) {
        const expected: unknown = JSON.parse(await readFile(fixture(`expected/math/${name}.json`), 'utf8'))
        let outcome: unknown
        try {
          outcome = { result: JSON.parse(await renderer.render(requestJson)) as unknown }
        } catch (error: unknown) {
          outcome = { error: toElectronError(error) }
        }
        expect(outcome, name).toEqual(expected)
      }
    } finally {
      renderer.close()
    }
  })

  it('preview は全ページの SVG を返し、同じ文書の 2 回目は SVG を返さない', async () => {
    const native = loadNative()
    const engine = native.Engine.open(bundledFonts(), native.Packages.open(await emptyPackagesDir()))
    try {
      const options = JSON.stringify({ generation: 1, isFullRefresh: false })
      const first = JSON.parse(await engine.preview(PREVIEW_DOCUMENT, options)) as PreviewResult
      const second = JSON.parse(await engine.preview(PREVIEW_DOCUMENT, options)) as PreviewResult
      expect(first.pages.length).toBeGreaterThan(0)
      expect(first.pages.every((page) => page.svg?.startsWith('<svg') === true)).toBe(true)
      expect(second.pages.map((page) => page.svg)).toEqual(first.pages.map(() => undefined))
      expect(second.pages.map((page) => page.hash)).toEqual(first.pages.map((page) => page.hash))
    } finally {
      await engine.close()
    }
  })
})
