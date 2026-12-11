// 初版: Claude Code / Opus 5.5 / 2026-12-08 (#556)
// 同じ名前で PDF に出力する Action（F-25）と、同じ名前の PDF が別の文書のものだったときの確認を確かめる。
// @vitest-environment happy-dom
import { DEFAULT_APP_SETTINGS } from '@tepst/platform'
import { describe, expect, it, vi } from 'vitest'

import { createAppApi } from './app-api'
import { menuActionIds } from './menu'
import { SAMPLE_DOCUMENT } from './test-document'

import type { EngineApi, EngineSession, FileHandle, OpenedFile, PlatformApi } from '@tepst/platform'

const PDF_BYTES = new Uint8Array([0x25, 0x50, 0x44, 0x46])
const HANDLE: FileHandle = { id: 'opaque', name: 'sample.tepst' }
const RENAMED: FileHandle = { id: 'renamed', name: 'renamed.tepst' }
const DOC_ID = '0123456789abcdef0123456789abcdef'
const OPENED: OpenedFile = {
  document: { ...SAMPLE_DOCUMENT, meta: { ...SAMPLE_DOCUMENT.meta, docId: DOC_ID } },
  handle: HANDLE,
  assets: { id: 'assets' },
  signs: { hasBom: false, unmarkedIds: 0, invalidIds: 0, duplicateIds: 0, canonical: 'matched', detected: false },
}
const PDF_FILTERS = [{ name: 'PDF', extensions: ['pdf'] }]

interface FixtureOptions {
  readonly kind?: PlatformApi['kind']
  readonly exportPdf?: EngineSession['exportPdf']
  /** 開く文書。省略すると永続 ID のある `OPENED` */
  readonly opened?: OpenedFile
}

const createFixture = ({ kind = 'electron', exportPdf: exportPdfImpl, opened = OPENED }: FixtureOptions = {}) => {
  const exportPdf = vi.fn<EngineSession['exportPdf']>(exportPdfImpl ?? (() => Promise.resolve(PDF_BYTES)))
  const session: EngineSession = {
    check: (_doc, { generation }) =>
      Promise.resolve({ generation, diagnostics: [], elapsedMs: 1, pageCount: 1, usedAssets: [] }),
    preview: vi.fn(),
    exportPdf,
    close: () => Promise.resolve(),
  }
  const engine: EngineApi = {
    open: vi.fn<EngineApi['open']>().mockResolvedValue(session),
    openDocument: vi.fn(),
    writeDocument: vi.fn(),
    openMathRenderer: vi.fn(),
    engineVersion: vi.fn(),
    checkMath: vi.fn(),
  }
  const saveSameNamePdf = vi
    .fn<PlatformApi['saveSameNamePdf']>()
    .mockResolvedValue({ status: 'written', name: 'sample.pdf' })
  const saveBinary = vi
    .fn<PlatformApi['saveBinary']>()
    .mockImplementation((_data, name) => Promise.resolve({ id: `path/${name}`, name }))
  const isDesktop = kind !== 'web'
  const platform: PlatformApi = {
    kind,
    capabilities: {
      documentFiles: isDesktop,
      images: isDesktop,
      overwriteSave: isDesktop,
      sameNamePdf: isDesktop,
      systemFonts: false,
      git: false,
      plugins: false,
    },
    openDocument: vi.fn<PlatformApi['openDocument']>().mockResolvedValue(opened),
    saveDocument: vi.fn<PlatformApi['saveDocument']>().mockResolvedValue(RENAMED),
    createAssetStore: vi.fn().mockResolvedValue({ id: 'new-assets' }),
    pickImage: vi.fn(),
    importImage: vi.fn(),
    readAsset: vi.fn(),
    listAssets: vi.fn(),
    setAssetsExcluded: vi.fn(),
    saveSameNamePdf,
    saveBinary,
    recentFiles: vi.fn<PlatformApi['recentFiles']>().mockResolvedValue([]),
    openRecentFile: vi.fn(),
    getSettings: vi.fn<PlatformApi['getSettings']>().mockResolvedValue({
      ...DEFAULT_APP_SETTINGS,
      locale: 'ja',
    }),
    setSettings: vi.fn<PlatformApi['setSettings']>().mockResolvedValue(),
    setWindowTitle: vi.fn<PlatformApi['setWindowTitle']>().mockResolvedValue(),
    requestClose: vi.fn<PlatformApi['requestClose']>().mockResolvedValue(),
    onBeforeClose: vi.fn<PlatformApi['onBeforeClose']>().mockReturnValue(() => {}),
  }
  const app = createAppApi(platform, engine)
  return { app, exportPdf, saveSameNamePdf, saveBinary }
}

/** 文書を開き、同じ名前の PDF を書けるようにする */
const openSample = async (app: ReturnType<typeof createFixture>['app']): Promise<void> => {
  await vi.waitFor(() => {
    expect(app.state.getSnapshot().isSettingsReady).toBe(true)
  })
  await app.run('file.open')
  expect(app.state.getSnapshot().document.fileName).toBe('sample.tepst')
}

/** エンジンの PDF の出力を、`resolve` を呼ぶまで待たせる */
const deferPdf = () => {
  let resolvePdf: ((data: Uint8Array<ArrayBuffer>) => void) | undefined
  const exportPdf: EngineSession['exportPdf'] = () =>
    new Promise((resolve) => {
      resolvePdf = resolve
    })
  return {
    exportPdf,
    isWaiting: () => resolvePdf !== undefined,
    resolve: () => {
      resolvePdf?.(new Uint8Array(PDF_BYTES))
    },
  }
}

describe('Action file.exportSameNamePdf（#556）', () => {
  it('Web では実行できず、ショートカットも割り当てない（Phase 1。capabilities.sameNamePdf）', async () => {
    const { app, saveSameNamePdf, saveBinary } = createFixture({ kind: 'web' })
    expect(app.describe('file.exportSameNamePdf')).toMatchObject({ canRun: false, shortcut: undefined })
    await app.run('file.exportSameNamePdf')
    expect(saveSameNamePdf).not.toHaveBeenCalled()
    expect(saveBinary).not.toHaveBeenCalled()
    await app.dispose()
  })

  it('デスクトップではメニューの「PDF に出力」の前に置き、Mod-Alt-Shift-e を割り当てる', async () => {
    const { app } = createFixture()
    expect(app.describe('file.exportSameNamePdf')).toMatchObject({
      labelKey: 'menu.file.exportSameNamePdf',
      canRun: true,
      shortcut: 'Mod-Alt-Shift-e',
    })
    const ids = app.menu.flatMap(({ items }) => menuActionIds(items))
    expect(ids.indexOf('file.exportSameNamePdf')).toBe(ids.indexOf('file.exportPdf') - 1)
    await app.dispose()
  })

  it('まだ保存していない文書は、名前を付けて出力するダイアログに回す', async () => {
    const { app, saveSameNamePdf, saveBinary } = createFixture()
    await app.run('file.exportSameNamePdf')
    expect(saveSameNamePdf).not.toHaveBeenCalled()
    expect(saveBinary).toHaveBeenCalledWith(PDF_BYTES, 'document.pdf', PDF_FILTERS)
    expect(app.state.getSnapshot().pdfExport).toEqual({ status: 'succeeded', fileName: 'document.pdf' })
    await app.dispose()
  })

  it('開いている文書は、ダイアログを出さずに同じ名前で書き、書いたことを通知する', async () => {
    const { app, exportPdf, saveSameNamePdf, saveBinary } = createFixture()
    await openSample(app)

    await app.run('file.exportSameNamePdf')

    expect(exportPdf).toHaveBeenCalledOnce()
    expect(saveSameNamePdf).toHaveBeenCalledWith(HANDLE, PDF_BYTES, false)
    expect(saveBinary).not.toHaveBeenCalled()
    const snapshot = app.state.getSnapshot()
    expect(snapshot.pdfExport).toEqual({ status: 'succeeded', fileName: 'sample.pdf' })
    expect(snapshot.dialog).toBeNull()
    expect(snapshot.notifications).toMatchObject([{ kind: 'pdfSaved', fileName: 'sample.pdf' }])
    expect(app.describe('file.exportSameNamePdf').canRun).toBe(true)
    await app.dispose()
  })

  it('衝突したら確認を出し、上書きを選ぶと組版し直さずに強制で書く', async () => {
    const { app, exportPdf, saveSameNamePdf } = createFixture()
    await openSample(app)
    saveSameNamePdf.mockResolvedValueOnce({ status: 'conflict', name: 'sample.pdf' })

    await app.run('file.exportSameNamePdf')

    let snapshot = app.state.getSnapshot()
    expect(snapshot.dialog).toBe('sameNamePdfConflict')
    expect(snapshot.sameNamePdfConflict).toEqual({ fileName: 'sample.pdf' })
    expect(snapshot.pdfExport).toEqual({ status: 'idle' })
    expect(snapshot.notifications).toEqual([])
    expect(app.describe('file.overwriteSameNamePdf').canRun).toBe(true)
    expect(app.describe('file.exportConflictingPdfAs').canRun).toBe(true)
    // 確認の間は、同じ名前での出力をもう一度始めない
    expect(app.describe('file.exportSameNamePdf').canRun).toBe(false)

    await app.run('file.overwriteSameNamePdf')

    expect(exportPdf).toHaveBeenCalledOnce()
    expect(saveSameNamePdf).toHaveBeenLastCalledWith(HANDLE, PDF_BYTES, true)
    snapshot = app.state.getSnapshot()
    expect(snapshot.dialog).toBeNull()
    expect(snapshot.sameNamePdfConflict).toBeNull()
    expect(snapshot.pdfExport).toEqual({ status: 'succeeded', fileName: 'sample.pdf' })
    expect(snapshot.notifications).toMatchObject([{ kind: 'pdfSaved', fileName: 'sample.pdf' }])
    expect(app.describe('file.overwriteSameNamePdf').canRun).toBe(false)
    await app.dispose()
  })

  it('別名で出力を選ぶと、同じ名前を候補にしたダイアログで書く。ダイアログのキャンセルでは何も書かない', async () => {
    const { app, saveSameNamePdf, saveBinary } = createFixture()
    await openSample(app)
    saveSameNamePdf.mockResolvedValue({ status: 'conflict', name: 'sample.pdf' })

    await app.run('file.exportSameNamePdf')
    await app.run('file.exportConflictingPdfAs')
    expect(saveBinary).toHaveBeenLastCalledWith(PDF_BYTES, 'sample.pdf', PDF_FILTERS)
    expect(app.state.getSnapshot()).toMatchObject({
      dialog: null,
      pdfExport: { status: 'succeeded', fileName: 'sample.pdf' },
    })

    saveBinary.mockResolvedValueOnce(null)
    await app.run('file.exportSameNamePdf')
    await app.run('file.exportConflictingPdfAs')
    expect(saveBinary).toHaveBeenCalledTimes(2)
    expect(saveSameNamePdf).toHaveBeenCalledTimes(2)
    expect(saveSameNamePdf.mock.calls.every(([, , shouldOverwrite]) => !shouldOverwrite)).toBe(true)
    expect(app.state.getSnapshot()).toMatchObject({ dialog: null, pdfExport: { status: 'idle' }, notifications: [] })
    await app.dispose()
  })

  it('確認をキャンセルすると、何も書かない', async () => {
    const { app, saveSameNamePdf, saveBinary } = createFixture()
    await openSample(app)
    saveSameNamePdf.mockResolvedValueOnce({ status: 'conflict', name: 'sample.pdf' })

    await app.run('file.exportSameNamePdf')
    await app.run('view.closeDialog')

    expect(saveSameNamePdf).toHaveBeenCalledOnce()
    expect(saveBinary).not.toHaveBeenCalled()
    expect(app.state.getSnapshot()).toMatchObject({
      dialog: null,
      sameNamePdfConflict: null,
      pdfExport: { status: 'idle' },
      notifications: [],
    })
    expect(app.describe('file.overwriteSameNamePdf').canRun).toBe(false)
    // キャンセルした後の操作は何もしない
    await app.run('file.overwriteSameNamePdf')
    expect(saveSameNamePdf).toHaveBeenCalledOnce()
    await app.dispose()
  })

  it('ほかのアプリが PDF を開いていて書けなければ、FILE_IN_USE の失敗として通知する', async () => {
    const { app, saveSameNamePdf } = createFixture()
    await openSample(app)
    saveSameNamePdf.mockRejectedValueOnce({ code: 'FILE_IN_USE', message: '使用中' })

    await app.run('file.exportSameNamePdf')

    expect(app.state.getSnapshot()).toMatchObject({
      dialog: null,
      pdfExport: { status: 'failed', errorCode: 'FILE_IN_USE' },
      notifications: [{ kind: 'operationFailed', operation: 'exportPdf', errorCode: 'FILE_IN_USE' }],
    })
    await app.dispose()
  })

  it('上書きでも衝突が返ったら Platform の誤り（INTERNAL）として通知する', async () => {
    const { app, saveSameNamePdf } = createFixture()
    await openSample(app)
    saveSameNamePdf.mockResolvedValue({ status: 'conflict', name: 'sample.pdf' })

    await app.run('file.exportSameNamePdf')
    await app.run('file.overwriteSameNamePdf')

    expect(app.state.getSnapshot()).toMatchObject({
      dialog: null,
      pdfExport: { status: 'failed', errorCode: 'INTERNAL' },
      notifications: [{ kind: 'operationFailed', operation: 'exportPdf', errorCode: 'INTERNAL' }],
    })
    await app.dispose()
  })

  it('出力を待つ間にほかのダイアログが開いたら、確認で奪わずに、書かなかったことを通知する', async () => {
    const pdf = deferPdf()
    const { app, saveSameNamePdf } = createFixture({ exportPdf: pdf.exportPdf })
    await openSample(app)
    saveSameNamePdf.mockResolvedValueOnce({ status: 'conflict', name: 'sample.pdf' })

    const exporting = app.run('file.exportSameNamePdf')
    await vi.waitFor(() => {
      expect(pdf.isWaiting()).toBe(true)
    })
    await app.run('help.about')
    pdf.resolve()
    await exporting

    expect(app.state.getSnapshot()).toMatchObject({
      dialog: 'about',
      sameNamePdfConflict: null,
      pdfExport: { status: 'idle' },
      notifications: [{ kind: 'sameNamePdfNotWritten', fileName: 'sample.pdf' }],
    })
    expect(app.describe('file.overwriteSameNamePdf').canRun).toBe(false)
    await app.dispose()
  })

  it('出力を待つ間にコマンドパレットが開いたら、閉じずに、書かなかったことを通知する', async () => {
    const pdf = deferPdf()
    const { app, saveSameNamePdf } = createFixture({ exportPdf: pdf.exportPdf })
    await openSample(app)
    saveSameNamePdf.mockResolvedValueOnce({ status: 'conflict', name: 'sample.pdf' })

    const exporting = app.run('file.exportSameNamePdf')
    await vi.waitFor(() => {
      expect(pdf.isWaiting()).toBe(true)
    })
    await app.run('view.openCommandPalette')
    pdf.resolve()
    await exporting

    expect(app.state.getSnapshot()).toMatchObject({
      dialog: null,
      commandPaletteOpen: true,
      sameNamePdfConflict: null,
      notifications: [{ kind: 'sameNamePdfNotWritten', fileName: 'sample.pdf' }],
    })
    expect(app.describe('file.overwriteSameNamePdf').canRun).toBe(false)
    await app.dispose()
  })

  it('出力を待つ間に名前を付けて保存しても、出力を始めたときのファイルの隣に書く', async () => {
    const pdf = deferPdf()
    const { app, saveSameNamePdf } = createFixture({ exportPdf: pdf.exportPdf })
    await openSample(app)

    const exporting = app.run('file.exportSameNamePdf')
    await vi.waitFor(() => {
      expect(pdf.isWaiting()).toBe(true)
    })
    await app.run('file.saveAs')
    expect(app.state.getSnapshot().document.fileName).toBe('renamed.tepst')
    pdf.resolve()
    await exporting

    expect(saveSameNamePdf).toHaveBeenCalledExactlyOnceWith(HANDLE, PDF_BYTES, false)
    await app.dispose()
  })

  it('永続 ID（docId）の無い文書は、同じ名前では書かずに、名前を付けて出力するダイアログに回す', async () => {
    const { app, saveSameNamePdf, saveBinary } = createFixture({ opened: { ...OPENED, document: SAMPLE_DOCUMENT } })
    expect(SAMPLE_DOCUMENT.meta.docId).toBeUndefined()
    await openSample(app)

    await app.run('file.exportSameNamePdf')

    expect(saveSameNamePdf).not.toHaveBeenCalled()
    expect(saveBinary).toHaveBeenCalledWith(PDF_BYTES, 'document.pdf', PDF_FILTERS)
    await app.dispose()
  })
})
