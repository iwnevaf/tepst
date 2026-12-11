// 初版: Claude Code / Opus 5.5 / 2026-11-16 (#116)

import { readFile } from 'node:fs/promises'

import { describe, expect, it, vi } from 'vitest'

import { createDocumentFileHandlers, IMAGE_FILTERS, type DocumentDialogs } from './document-files'

import type { NativeDocumentFiles, NativeRecentFilesStore } from './native'

const HANDLE = { id: 'token', name: 'a.tepst' }
const ASSETS = { id: 'assets' }
const ASSET = { id: 'assets/a.png' }
const DOCUMENT = { schemaVersion: 1, body: [] }
const RECENT = [{ id: 'recent-1', name: 'a.tepst', openedAt: '2026-11-19T00:00:00Z' }]

const createFixture = (paths: { open?: string | null; save?: string | null; image?: string | null } = {}) => {
  const files = {
    open: vi
      .fn<NativeDocumentFiles['open']>()
      .mockResolvedValue(
        JSON.stringify({ handle: HANDLE, assets: ASSETS, document: DOCUMENT, signs: { detected: false } }),
      ),
    save: vi.fn<NativeDocumentFiles['save']>().mockResolvedValue(JSON.stringify(HANDLE)),
    saveAs: vi.fn<NativeDocumentFiles['saveAs']>().mockResolvedValue(JSON.stringify(HANDLE)),
    checkAssetStore: vi.fn<NativeDocumentFiles['checkAssetStore']>((store) => {
      if (store !== 'assets') {
        // eslint-disable-next-line @typescript-eslint/only-throw-error -- napi の例外を main で { code, message } にした形を模す
        throw { code: 'INTERNAL', message: '覚えのない画像の置き場です' }
      }
    }),
    createAssetStore: vi.fn<NativeDocumentFiles['createAssetStore']>().mockResolvedValue(JSON.stringify(ASSETS)),
    importImageFile: vi.fn<NativeDocumentFiles['importImageFile']>().mockResolvedValue(JSON.stringify(ASSET)),
    importImageBytes: vi.fn<NativeDocumentFiles['importImageBytes']>().mockResolvedValue(JSON.stringify(ASSET)),
    readAsset: vi
      .fn<NativeDocumentFiles['readAsset']>()
      .mockResolvedValue({ data: new Uint8Array([1, 2]), mediaType: 'image/png' }),
    listAssets: vi
      .fn<NativeDocumentFiles['listAssets']>()
      .mockResolvedValue(JSON.stringify([{ id: 'assets/a.png', size: 2, excluded: false }])),
    setAssetsExcluded: vi.fn<NativeDocumentFiles['setAssetsExcluded']>().mockResolvedValue('null'),
    saveSameNamePdf: vi
      .fn<NativeDocumentFiles['saveSameNamePdf']>()
      .mockResolvedValue(JSON.stringify({ status: 'conflict', name: 'a.pdf' })),
    removeWorkDirs: vi.fn<NativeDocumentFiles['removeWorkDirs']>(),
    pathForToken: vi.fn<NativeDocumentFiles['pathForToken']>().mockReturnValue('/home/a.tepst'),
  }
  const recent = {
    list: vi.fn<NativeRecentFilesStore['list']>().mockReturnValue(JSON.stringify(RECENT)),
    record: vi.fn<NativeRecentFilesStore['record']>().mockReturnValue(JSON.stringify(RECENT)),
    resolvePath: vi.fn<NativeRecentFilesStore['resolvePath']>().mockReturnValue('/home/a.tepst'),
  }
  const suggestedFileName = vi.fn<(docJson: string) => string>().mockReturnValue('document.tepst')
  const dialogs = {
    pickOpenPath: vi.fn<DocumentDialogs['pickOpenPath']>().mockResolvedValue(paths.open ?? null),
    pickSavePath: vi.fn<DocumentDialogs['pickSavePath']>().mockResolvedValue(paths.save ?? null),
    pickImagePath: vi.fn<DocumentDialogs['pickImagePath']>().mockResolvedValue(paths.image ?? null),
  }
  const handlers = createDocumentFileHandlers({ suggestedFileName }, files, recent)
  return { handlers, files, recent, dialogs, suggestedFileName }
}

describe('IMAGE_FILTERS', () => {
  it('Rust の IMAGE_EXTENSIONS と同じ拡張子を出す（出しておいて断らない・取り込めるものを隠さない）', async () => {
    const source = await readFile(
      new URL('../../../../crates/tepst-native/src/asset_import.rs', import.meta.url),
      'utf8',
    )
    const list = /pub const IMAGE_EXTENSIONS: &\[&str\] =\s*&\[([^\]]*)\]/u.exec(source)?.[1]
    const extensions = [...(list ?? '').matchAll(/"([^"]+)"/gu)].map(([, extension]) => extension)
    expect(extensions).not.toEqual([])
    expect(IMAGE_FILTERS.flatMap((filter) => filter.extensions)).toEqual(extensions)
  })
})

describe('createDocumentFileHandlers', () => {
  it('開くはダイアログで選んだパスを napi に渡し、OpenedFile を返す', async () => {
    const { handlers, files, dialogs } = createFixture({ open: '/home/a.tepst' })

    await expect(handlers.openDocument(dialogs)).resolves.toEqual({
      handle: HANDLE,
      assets: ASSETS,
      document: DOCUMENT,
      signs: { detected: false },
    })
    expect(files.open).toHaveBeenCalledWith('/home/a.tepst')
  })

  it('開くダイアログをキャンセルしたら null を返す', async () => {
    const { handlers, files, dialogs } = createFixture()

    await expect(handlers.openDocument(dialogs)).resolves.toBeNull()
    expect(files.open).not.toHaveBeenCalled()
  })

  it('target があればダイアログを出さず、トークンだけを napi に渡して上書きする', async () => {
    const { handlers, files, dialogs } = createFixture()

    await expect(handlers.saveDocument(dialogs, { document: DOCUMENT, assets: ASSETS }, HANDLE)).resolves.toEqual(
      HANDLE,
    )
    expect(files.save).toHaveBeenCalledWith('token', JSON.stringify(DOCUMENT), 'assets')
    expect(dialogs.pickSavePath).not.toHaveBeenCalled()
    expect(files.saveAs).not.toHaveBeenCalled()
  })

  it('target が無ければ、文書から作った名前でダイアログを出して保存する', async () => {
    const { handlers, files, dialogs, suggestedFileName } = createFixture({ save: '/home/b.tepst' })

    await expect(handlers.saveDocument(dialogs, { document: DOCUMENT, assets: ASSETS }, undefined)).resolves.toEqual(
      HANDLE,
    )
    expect(suggestedFileName).toHaveBeenCalledWith(JSON.stringify(DOCUMENT))
    expect(dialogs.pickSavePath).toHaveBeenCalledWith('document.tepst')
    expect(files.saveAs).toHaveBeenCalledWith('/home/b.tepst', JSON.stringify(DOCUMENT), 'assets')
  })

  it('保存ダイアログをキャンセルしたら null を返す', async () => {
    const { handlers, files, dialogs } = createFixture()

    await expect(handlers.saveDocument(dialogs, { document: DOCUMENT, assets: ASSETS }, null)).resolves.toBeNull()
    expect(files.saveAs).not.toHaveBeenCalled()
  })

  it('renderer から渡された形の誤りは INTERNAL にする', async () => {
    const { handlers, files, dialogs } = createFixture()

    await expect(handlers.saveDocument(dialogs, null, undefined)).rejects.toMatchObject({ code: 'INTERNAL' })
    await expect(handlers.saveDocument(dialogs, { document: undefined }, undefined)).rejects.toMatchObject({
      code: 'INTERNAL',
      message: '保存する文書がありません',
    })
    await expect(
      handlers.saveDocument(dialogs, { document: DOCUMENT, assets: ASSETS }, '/etc/passwd'),
    ).rejects.toMatchObject({
      code: 'INTERNAL',
    })
    await expect(
      handlers.saveDocument(dialogs, { document: DOCUMENT, assets: ASSETS }, { id: 1 }),
    ).rejects.toMatchObject({
      code: 'INTERNAL',
    })
    expect(files.save).not.toHaveBeenCalled()
    expect(files.saveAs).not.toHaveBeenCalled()
  })

  it('画像はダイアログで選んだパスだけを napi に渡し、キャンセルしたら null を返す', async () => {
    const { handlers, files, dialogs } = createFixture({ image: '/home/a.png' })

    await expect(handlers.createAssetStore()).resolves.toEqual(ASSETS)
    await expect(handlers.pickImage(dialogs, ASSETS)).resolves.toEqual(ASSET)
    expect(files.importImageFile).toHaveBeenCalledExactlyOnceWith('assets', '/home/a.png')

    dialogs.pickImagePath.mockResolvedValueOnce(null)
    await expect(handlers.pickImage(dialogs, ASSETS)).resolves.toBeNull()
    expect(files.importImageFile).toHaveBeenCalledOnce()

    const data = new Uint8Array([1])
    await expect(handlers.importImage(ASSETS, data)).resolves.toEqual(ASSET)
    expect(files.importImageBytes).toHaveBeenCalledExactlyOnceWith('assets', data)

    const failure = new Error('{"code":"INVALID_DOCUMENT","message":"対応していない画像です"}')
    files.importImageBytes.mockRejectedValueOnce(failure)
    await expect(handlers.importImage(ASSETS, data)).rejects.toBe(failure)
  })

  it('覚えのない置き場では、画像と保存先のダイアログを出さずに INTERNAL にする', async () => {
    const { handlers, files, dialogs } = createFixture({ image: '/home/a.png', save: '/home/b.tepst' })
    const unknown = { id: 'unknown' }

    await expect(handlers.pickImage(dialogs, unknown)).rejects.toMatchObject({ code: 'INTERNAL' })
    await expect(
      handlers.saveDocument(dialogs, { document: DOCUMENT, assets: unknown }, undefined),
    ).rejects.toMatchObject({ code: 'INTERNAL' })
    expect(dialogs.pickImagePath).not.toHaveBeenCalled()
    expect(dialogs.pickSavePath).not.toHaveBeenCalled()
    expect(files.importImageFile).not.toHaveBeenCalled()
    expect(files.saveAs).not.toHaveBeenCalled()
  })

  it('置き場と画像の形の誤りは、ダイアログを出さず napi も呼ばずに INTERNAL にする', async () => {
    const { handlers, files, dialogs } = createFixture({ image: '/home/a.png', save: '/home/b.tepst' })
    const internal = { code: 'INTERNAL' }

    for (const store of [undefined, null, 'assets', {}, { id: 1 }]) {
      await expect(handlers.pickImage(dialogs, store)).rejects.toMatchObject(internal)
      await expect(handlers.importImage(store, new Uint8Array([1]))).rejects.toMatchObject(internal)
      await expect(
        handlers.saveDocument(dialogs, { document: DOCUMENT, assets: store }, undefined),
      ).rejects.toMatchObject(internal)
    }
    for (const data of [undefined, null, 'data', [1], '/etc/passwd']) {
      await expect(handlers.importImage(ASSETS, data)).rejects.toMatchObject(internal)
    }
    expect(dialogs.pickImagePath).not.toHaveBeenCalled()
    expect(dialogs.pickSavePath).not.toHaveBeenCalled()
    expect(files.importImageFile).not.toHaveBeenCalled()
    expect(files.importImageBytes).not.toHaveBeenCalled()
    expect(files.saveAs).not.toHaveBeenCalled()
  })

  it('置き場の画像を読み、形式を確かめて返す（#490）', async () => {
    const { handlers, files } = createFixture({})

    await expect(handlers.readAsset(ASSETS, 'assets/a.png')).resolves.toEqual({
      data: new Uint8Array([1, 2]),
      type: 'image/png',
    })
    expect(files.readAsset).toHaveBeenCalledExactlyOnceWith('assets', 'assets/a.png')
    await handlers.readAsset(ASSETS, 'assets/a.png', 1024)
    expect(files.readAsset).toHaveBeenLastCalledWith('assets', 'assets/a.png', 1024)

    // ほかのデータと ArrayBuffer を共有する view（Node.js の Buffer を含む）は、IPC で全体を送らないように、
    // 画像の範囲だけを新しい ArrayBuffer に写す
    const pool = new ArrayBuffer(16)
    for (const shared of [new Uint8Array([9, 1, 2, 9]).subarray(1, 3), Buffer.from(pool, 4, 2).fill(7)]) {
      files.readAsset.mockResolvedValueOnce({ data: shared, mediaType: 'image/svg+xml' })
      const read = await handlers.readAsset(ASSETS, 'assets/a.svg')
      expect(read.type).toBe('image/svg+xml')
      expect([...read.data]).toEqual([...shared])
      expect(read.data.byteOffset).toBe(0)
      expect(read.data.buffer.byteLength).toBe(2)
      expect(read.data.buffer).not.toBe(shared.buffer)
    }

    // napi が知らない形式を返したら INTERNAL（Blob の type に、許した形式以外を使わない）
    files.readAsset.mockResolvedValueOnce({ data: new Uint8Array([1]), mediaType: 'text/html' })
    await expect(handlers.readAsset(ASSETS, 'assets/a.png')).rejects.toMatchObject({ code: 'INTERNAL' })

    const failure = new Error('{"code":"ASSET_NOT_FOUND","message":"見つかりません"}')
    files.readAsset.mockRejectedValueOnce(failure)
    await expect(handlers.readAsset(ASSETS, 'assets/../a.png')).rejects.toBe(failure)

    // 形の誤りは napi を呼ばずに INTERNAL
    files.readAsset.mockClear()
    for (const [store, id] of [
      [undefined, 'assets/a.png'],
      ['assets', 'assets/a.png'],
      [{ id: 1 }, 'assets/a.png'],
      [ASSETS, undefined],
      [ASSETS, 1],
      [ASSETS, { id: 'assets/a.png' }],
    ] as const) {
      await expect(handlers.readAsset(store, id)).rejects.toMatchObject({ code: 'INTERNAL' })
    }
    for (const edge of [0, 2049, 1.5, '1024', null]) {
      await expect(handlers.readAsset(ASSETS, 'assets/a.png', edge)).rejects.toMatchObject({ code: 'INTERNAL' })
    }
    expect(files.readAsset).not.toHaveBeenCalled()
  })

  it('置き場のアセットの一覧と、保存で書かない印を napi に渡す（#503）', async () => {
    const { handlers, files } = createFixture({})

    await expect(handlers.listAssets(ASSETS)).resolves.toEqual([{ id: 'assets/a.png', size: 2, excluded: false }])
    expect(files.listAssets).toHaveBeenCalledExactlyOnceWith('assets')
    await expect(handlers.setAssetsExcluded(ASSETS, ['assets/a.png'], true)).resolves.toBeUndefined()
    expect(files.setAssetsExcluded).toHaveBeenCalledExactlyOnceWith('assets', ['assets/a.png'], true)

    // 形の誤りは napi を呼ばずに INTERNAL
    files.listAssets.mockClear()
    files.setAssetsExcluded.mockClear()
    for (const store of [undefined, 'assets', { id: 1 }]) {
      await expect(handlers.listAssets(store)).rejects.toMatchObject({ code: 'INTERNAL' })
    }
    for (const [store, ids, excluded] of [
      ['assets', ['assets/a.png'], true],
      [ASSETS, 'assets/a.png', true],
      [ASSETS, [1], true],
      [ASSETS, ['assets/a.png'], 'true'],
      [ASSETS, ['assets/a.png'], undefined],
    ] as const) {
      await expect(handlers.setAssetsExcluded(store, ids, excluded)).rejects.toMatchObject({ code: 'INTERNAL' })
    }
    expect(files.listAssets).not.toHaveBeenCalled()
    expect(files.setAssetsExcluded).not.toHaveBeenCalled()
  })

  it('同じ名前の PDF は、トークンとバイト列と上書きの指定だけを napi に渡す（#555）', async () => {
    const { handlers, files } = createFixture({})
    const data = new Uint8Array([1])

    await expect(handlers.saveSameNamePdf(HANDLE, data, false)).resolves.toEqual({ status: 'conflict', name: 'a.pdf' })
    expect(files.saveSameNamePdf).toHaveBeenCalledExactlyOnceWith('token', data, false)

    // 形の誤りは napi を呼ばずに INTERNAL。パスの文字列も受け取らない
    files.saveSameNamePdf.mockClear()
    for (const [file, bytes, overwrite] of [
      [undefined, data, false],
      ['/home/a.tepst', data, false],
      [{ id: 1 }, data, false],
      [HANDLE, [1], false],
      [HANDLE, data, 'true'],
    ] as const) {
      await expect(handlers.saveSameNamePdf(file, bytes, overwrite)).rejects.toMatchObject({ code: 'INTERNAL' })
    }
    expect(files.saveSameNamePdf).not.toHaveBeenCalled()
  })

  it('開く・保存で最近使ったファイルを記録し、不透明な id で開き直せる', async () => {
    const { handlers, files, recent, dialogs } = createFixture({ open: '/home/a.tepst', save: '/home/b.tepst' })

    await handlers.openDocument(dialogs)
    expect(recent.record).toHaveBeenCalledWith('/home/a.tepst')

    await handlers.saveDocument(dialogs, { document: DOCUMENT, assets: ASSETS }, HANDLE)
    expect(files.pathForToken).toHaveBeenCalledWith('token')
    expect(recent.record).toHaveBeenCalledWith('/home/a.tepst')

    await handlers.saveDocument(dialogs, { document: DOCUMENT, assets: ASSETS }, undefined)
    expect(recent.record).toHaveBeenCalledWith('/home/b.tepst')

    expect(handlers.recentFiles()).toEqual(RECENT)

    await expect(handlers.openRecentFile('recent-1')).resolves.toEqual({
      handle: HANDLE,
      assets: ASSETS,
      document: DOCUMENT,
      signs: { detected: false },
    })
    expect(recent.resolvePath).toHaveBeenCalledWith('recent-1')
    await expect(handlers.openRecentFile('')).rejects.toMatchObject({ code: 'INTERNAL' })
  })
})
