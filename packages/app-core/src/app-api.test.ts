// 初版: Claude Code / claude-opus-5-5 / 2026-10-31 (#25)
// @vitest-environment happy-dom
import { toSavedDocument } from '@tepst/editor-core'
import { DEFAULT_APP_SETTINGS } from '@tepst/platform'
import { describe, expect, expectTypeOf, it, vi } from 'vitest'

import { version } from '../package.json'
import { ACTION_IDS } from './action'
import { createAppApi } from './app-api'
import { DEV_PLACEHOLDER_ACTIONS, DEV_PLACEHOLDER_PREFIX } from './dev-placeholders'
import { SAMPLE_DOCUMENT } from './test-document'

import type { ActionId } from './action'
import type { AppApiOptions } from './app-api'
import type {
  AppSettings,
  CheckResult,
  EngineApi,
  EngineSession,
  FileHandle,
  OpenedFile,
  PlatformApi,
  TepstDocument,
} from '@tepst/platform'
import type { Mock } from 'vitest'

const PDF_BYTES = new Uint8Array([0x25, 0x50, 0x44, 0x46])

const SAVED_FILE: FileHandle = { id: 'file-1', name: 'saved.pdf' }

const SAMPLE_TEXT = 'こんにちは、Tepst。'

const OPENED_FILE: OpenedFile = {
  document: SAMPLE_DOCUMENT,
  handle: { id: 'opaque', name: 'sample.tepst' },
  assets: { id: 'assets' },
  signs: { hasBom: false, unmarkedIds: 0, invalidIds: 0, duplicateIds: 0, canonical: 'matched', detected: false },
}

interface TestEditor {
  readonly commands: {
    readonly selectAll: () => boolean
    readonly insertContent: (value: string) => boolean
  }
}

const isTestEditor = (value: unknown): value is TestEditor =>
  typeof value === 'object' &&
  value !== null &&
  'commands' in value &&
  typeof value.commands === 'object' &&
  value.commands !== null &&
  'selectAll' in value.commands &&
  typeof value.commands.selectAll === 'function' &&
  'insertContent' in value.commands &&
  typeof value.commands.insertContent === 'function'

interface FixtureOverrides {
  readonly open?: Mock<EngineApi['open']>
  readonly exportPdf?: Mock<EngineSession['exportPdf']>
  readonly saveBinary?: Mock<PlatformApi['saveBinary']>
  readonly associatedFiles?: PlatformApi['associatedFiles']
  readonly nativeMenu?: PlatformApi['nativeMenu']
  readonly checkForAppUpdate?: PlatformApi['checkForAppUpdate']
  readonly isSandboxDisabled?: PlatformApi['isSandboxDisabled']
  readonly getSettings?: Mock<PlatformApi['getSettings']>
  /** 渡すと文書を開けるようにする（`capabilities.documentFiles` を `true` にする） */
  readonly openDocument?: Mock<PlatformApi['openDocument']>
  /** 渡すと、エンジンのセッションを開くのをこの Promise が解決するまで待たせる */
  readonly engineReady?: Promise<void>
  /** `createAppApi` の追加の設定（開発版だけの未実装の項目など） */
  readonly appOptions?: AppApiOptions
  /** シェルの種類。省略すると Web */
  readonly kind?: PlatformApi['kind']
}

const createFixture = (overrides: FixtureOverrides = {}) => {
  const exportPdf = overrides.exportPdf ?? vi.fn<EngineSession['exportPdf']>().mockResolvedValue(PDF_BYTES)
  const close = vi.fn<EngineSession['close']>().mockResolvedValue()
  const saveBinary = overrides.saveBinary ?? vi.fn<PlatformApi['saveBinary']>().mockResolvedValue(SAVED_FILE)
  const setSettings = vi.fn<PlatformApi['setSettings']>().mockResolvedValue()
  // PDF の出力前にも独立した check を呼ぶ
  const preview = vi.fn<EngineSession['preview']>((_doc, { generation }) =>
    Promise.resolve({ generation, pages: [{ index: 0, hash: '0', svg: '<svg/>' }], diagnostics: [], elapsedMs: 1 }),
  )
  const check = vi
    .fn<EngineSession['check']>()
    .mockImplementation((_doc, opts) =>
      Promise.resolve({ generation: opts.generation, pageCount: 1, diagnostics: [], elapsedMs: 1, usedAssets: [] }),
    )
  const open =
    overrides.open ??
    vi.fn<EngineApi['open']>(async () => {
      await overrides.engineReady
      return { preview, check, exportPdf, close }
    })
  const engineVersion = vi.fn<EngineApi['engineVersion']>().mockResolvedValue({ version })
  const engine: EngineApi = {
    openDocument: vi.fn(),
    writeDocument: vi.fn(),
    open,
    // 数式の描画はまだ AppApi から使わない（#128）
    openMathRenderer: vi.fn<EngineApi['openMathRenderer']>(),
    checkMath: vi.fn(),
    engineVersion,
  }
  // 文書のファイルの Action は file-actions.test.ts で確かめる。ここでは PDF に出力する文書を替えるためだけに開く
  const platform: PlatformApi = {
    kind: overrides.kind ?? 'web',
    capabilities: {
      documentFiles: overrides.openDocument !== undefined,
      images: overrides.openDocument !== undefined,
      overwriteSave: false,
      sameNamePdf: false,
      systemFonts: false,
      git: false,
      plugins: false,
    },
    openDocument: overrides.openDocument ?? vi.fn<PlatformApi['openDocument']>(),
    ...(overrides.associatedFiles === undefined ? {} : { associatedFiles: overrides.associatedFiles }),
    ...(overrides.nativeMenu === undefined ? {} : { nativeMenu: overrides.nativeMenu }),
    ...(overrides.checkForAppUpdate === undefined ? {} : { checkForAppUpdate: overrides.checkForAppUpdate }),
    ...(overrides.isSandboxDisabled === undefined ? {} : { isSandboxDisabled: overrides.isSandboxDisabled }),
    saveDocument: vi.fn<PlatformApi['saveDocument']>(),
    createAssetStore: vi.fn().mockResolvedValue({ id: 'assets' }),
    pickImage: vi.fn(),
    importImage: vi.fn(),
    readAsset: vi.fn(),
    listAssets: vi.fn(),
    setAssetsExcluded: vi.fn(),
    saveSameNamePdf: vi.fn(),
    saveBinary,
    recentFiles: vi.fn<PlatformApi['recentFiles']>().mockResolvedValue([]),
    openRecentFile: vi.fn<PlatformApi['openRecentFile']>(),
    getSettings:
      overrides.getSettings ??
      vi.fn<PlatformApi['getSettings']>().mockResolvedValue({
        locale: 'ja',
        theme: 'light',
        defaultMathSyntax: 'typst',
        viewMode: 'editor',
        splitRatio: 0.5,
        editorZoom: 100,
        defaultDocumentSettings: DEFAULT_APP_SETTINGS.defaultDocumentSettings,
        documentSettingsDialogItems: DEFAULT_APP_SETTINGS.documentSettingsDialogItems,
      }),
    setSettings,
    setWindowTitle: vi.fn<PlatformApi['setWindowTitle']>().mockResolvedValue(),
    requestClose: vi.fn<PlatformApi['requestClose']>().mockResolvedValue(),
    onBeforeClose: vi.fn<PlatformApi['onBeforeClose']>().mockReturnValue(() => {}),
  }
  return {
    app: createAppApi(platform, engine, overrides.appOptions),
    engineVersion,
    check,
    exportPdf,
    close,
    saveBinary,
    open,
    preview,
    setSettings,
  }
}

describe('createAppApi', () => {
  it('OS メニューの購読解除が失敗してもエディタとエンジンを破棄する', async () => {
    const unsubscribe = vi.fn(() => {
      throw new Error('メニュー購読の解除に失敗')
    })
    const { app, close } = createFixture({
      kind: 'electron',
      nativeMenu: { setMenus: vi.fn(), subscribe: () => unsubscribe },
    })
    const editor = document.createElement('div')
    app.mountEditor(editor)
    expect(editor.querySelector('.tiptap')).not.toBeNull()
    await vi.waitFor(() => {
      expect(app.state.getSnapshot().typesetting.pageCount).toBe(1)
    })

    await app.dispose()

    expect(unsubscribe).toHaveBeenCalledOnce()
    expect(editor.querySelector('.tiptap')).toBeNull()
    expect(close).toHaveBeenCalledOnce()
  })

  it.each([
    { next: { locale: 'en' }, expected: { locale: 'en', theme: 'dark' } },
    { next: { theme: 'light' }, expected: { theme: 'light' } },
  ] as const)('失敗した設定を次の書き込みで再送する ($next)', async ({ next, expected }) => {
    const { app, setSettings } = createFixture()
    setSettings.mockRejectedValueOnce({ code: 'IO', message: '設定を書き込めません' })

    await app.run('view.openSettings')
    await app.run('view.updatePreferences', { theme: 'dark' })
    expect(app.state.getSnapshot().settings.theme).toBe('dark')
    expect(app.state.getSnapshot().notifications).toMatchObject([{ operation: 'saveSettings', errorCode: 'IO' }])

    await app.run('view.updatePreferences', next)
    expect(setSettings).toHaveBeenNthCalledWith(1, { theme: 'dark' })
    expect(setSettings).toHaveBeenNthCalledWith(2, expected)
    await app.dispose()
  })

  it('保存された分割設定を起動時に復元し、プレビューを取得する', async () => {
    const getSettings = vi.fn<PlatformApi['getSettings']>().mockResolvedValue({
      locale: 'ja',
      theme: 'light',
      defaultMathSyntax: 'typst',
      viewMode: 'split',
      splitRatio: 0.65,
      editorZoom: 100,
      defaultDocumentSettings: DEFAULT_APP_SETTINGS.defaultDocumentSettings,
      documentSettingsDialogItems: DEFAULT_APP_SETTINGS.documentSettingsDialogItems,
    })
    const { app, setSettings } = createFixture({ getSettings })
    await expect.poll(() => app.state.getSnapshot().previewPages.length).toBe(1)
    expect(app.state.getSnapshot().settings).toMatchObject({ viewMode: 'split', splitRatio: 0.65 })
    expect(app.describe('view.togglePreview').pressed).toBe(true)
    expect(setSettings).not.toHaveBeenCalled()
    await app.dispose()
  })

  it('既定では検査だけを行い、プレビューを開くと表示モードと分割比率を保存する', async () => {
    const { app, check, preview, setSettings } = createFixture()

    expect(app.describe('view.togglePreview').pressed).toBe(false)
    await expect.poll(() => check.mock.calls.length).toBe(1)
    expect(preview).not.toHaveBeenCalled()
    await app.run('view.setSplitRatio', 0.6)
    expect(setSettings).not.toHaveBeenCalled()

    await app.run('view.togglePreview')
    await expect.poll(() => app.state.getSnapshot().previewPages.length).toBe(1)
    expect(app.describe('view.togglePreview').pressed).toBe(true)
    await app.run('view.setSplitRatio', 0.95)
    await app.run('view.setSplitRatio', Number.NaN)
    await app.run('view.togglePreview')

    expect(app.state.getSnapshot().settings).toMatchObject({ viewMode: 'editor', splitRatio: 0.8 })
    expect(setSettings).toHaveBeenCalledTimes(3)
    expect(setSettings).toHaveBeenNthCalledWith(1, { viewMode: 'split' })
    expect(setSettings).toHaveBeenNthCalledWith(2, { splitRatio: 0.8 })
    expect(setSettings).toHaveBeenNthCalledWith(3, { viewMode: 'editor' })
    await app.dispose()
  })

  it('最初の状態では PDF 出力は待機中で、実行できる', () => {
    const { app } = createFixture()

    expect(app.state.getSnapshot().pdfExport).toEqual({ status: 'idle' })
    expect(app.describe('file.exportPdf')).toEqual({
      labelKey: 'menu.file.exportPdf',
      shortcut: 'Mod-Alt-e',
      canRun: true,
    })
  })

  it('編集 Action はエディタが未マウントなら実行できない', () => {
    const { app } = createFixture()

    expect(app.describe('edit.toggleBold')).toEqual({
      labelKey: 'menu.edit.toggleBold',
      shortcut: 'Mod-b',
      canRun: false,
    })
  })
})

describe('編集 Action', () => {
  it('一覧の Action をエディタに接続し、Tiptap command を実行する', async () => {
    const { app } = createFixture()
    const element = window.document.createElement('div')
    window.document.body.append(element)
    const detach = app.mountEditor(element)
    const editor = element.querySelector<HTMLElement & { readonly editor?: unknown }>('.ProseMirror')?.editor

    if (!isTestEditor(editor)) {
      throw new TypeError('Tiptap のエディタが取り付けられていない')
    }

    // 最初の文書は空の段落 1 つなので、書式を付ける文字を打っておく
    editor.commands.insertContent(SAMPLE_TEXT)
    editor.commands.selectAll()
    expect(app.describe('edit.toggleBold')).toMatchObject({ canRun: true, pressed: false })
    await app.run('edit.toggleBold')

    expect(element.querySelector('strong')?.textContent).toBe(SAMPLE_TEXT)
    expect(app.describe('edit.toggleBold').pressed).toBe(true)

    detach()
    element.remove()
  })

  it('編集 Action の表示情報に既存のショートカットを返す', () => {
    const { app } = createFixture()

    expect(app.describe('edit.undo').shortcut).toBe('Mod-z')
    expect(app.describe('edit.redo').shortcut).toBe('Mod-Shift-z')
    expect(app.describe('edit.toggleUnderline').shortcut).toBe('Mod-u')
  })

  it('ショートカットは 04 §1.1 の書式（修飾キーは Mod・Alt・Shift の順、文字は小文字）で書く', () => {
    const { app } = createFixture()
    const format = /^(?:Mod-)?(?:Alt-)?(?:Shift-)?(?:[\da-z,+\-=]|Enter|F(?:[1-9]|1[0-2]))$/u

    for (const id of ACTION_IDS) {
      const { shortcut } = app.describe(id)
      if (shortcut !== undefined) {
        expect(shortcut, id).toMatch(format)
      }
    }
  })

  it('リンクの Action は範囲を選んでいるときだけ実行でき、許さない URL では何もしない', async () => {
    const { app } = createFixture()
    expect(app.describe('edit.setLink').canRun).toBe(false)

    const element = window.document.createElement('div')
    window.document.body.append(element)
    const detach = app.mountEditor(element)
    const editor = element.querySelector<HTMLElement & { readonly editor?: unknown }>('.ProseMirror')?.editor
    if (!isTestEditor(editor)) {
      throw new TypeError('Tiptap のエディタが取り付けられていない')
    }
    expect(app.describe('edit.setLink').canRun).toBe(false)

    // 最初の文書は空の段落 1 つなので、リンクを付ける文字を打っておく
    editor.commands.insertContent(SAMPLE_TEXT)
    editor.commands.selectAll()
    expect(app.describe('edit.setLink').canRun).toBe(true)
    await app.run('edit.setLink', 'javascript:alert(1)')
    expect(element.querySelector('a')).toBeNull()
    expect(app.state.getSnapshot().pdfExport).toEqual({ status: 'idle' })

    await app.run('edit.setLink', 'https://example.com')
    expect(element.querySelector('a')?.getAttribute('data-tepst-url')).toBe('https://example.com')

    detach()
    element.remove()
  })
})

/** エディタを取り付け、テストから Tiptap を操作できるようにする */
const mountTestEditor = (app: ReturnType<typeof createFixture>['app']) => {
  const element = window.document.createElement('div')
  window.document.body.append(element)
  const detach = app.mountEditor(element)
  const view = element.querySelector<HTMLElement & { readonly editor?: unknown }>('.ProseMirror')
  const editor = view?.editor
  if (view === null || !isTestEditor(editor)) {
    throw new TypeError('Tiptap のエディタが取り付けられていない')
  }
  // 最初の文書は空の段落 1 つなので、範囲を選べるよう文字を打っておく
  editor.commands.insertContent(SAMPLE_TEXT)
  return {
    element,
    view,
    editor,
    cleanup: () => {
      detach()
      element.remove()
    },
  }
}

describe('画面の Action', () => {
  it('最初の状態ではダイアログは開いていない', () => {
    const { app } = createFixture()

    expect(app.state.getSnapshot()).toMatchObject({ dialog: null })
    expect(app.describe('view.closeDialog').canRun).toBe(false)
  })

  it('リンクのダイアログは範囲を選んでいるときだけ開け、閉じるとエディタにフォーカスを戻す', async () => {
    const { app } = createFixture()
    expect(app.describe('edit.openLinkDialog').canRun).toBe(false)
    const { view, editor, cleanup } = mountTestEditor(app)
    expect(app.describe('edit.openLinkDialog').canRun).toBe(false)

    editor.commands.selectAll()
    expect(app.describe('edit.openLinkDialog').canRun).toBe(true)
    await app.run('edit.openLinkDialog')
    expect(app.state.getSnapshot().dialog).toBe('link')
    // 開いている間は重ねて開けない
    expect(app.describe('edit.openLinkDialog').canRun).toBe(false)

    view.blur()
    await app.run('view.closeDialog')
    expect(app.state.getSnapshot().dialog).toBeNull()
    expect(window.document.activeElement).toBe(view)

    cleanup()
  })

  it('ダイアログで確定したリンクは、開く前の選択範囲に付く', async () => {
    const { app } = createFixture()
    const { element, editor, cleanup } = mountTestEditor(app)
    editor.commands.selectAll()

    await app.run('edit.openLinkDialog')
    await app.run('edit.setLink', 'https://example.com')
    await app.run('view.closeDialog')

    expect(element.querySelector('a')?.textContent).toBe(SAMPLE_TEXT)
    cleanup()
  })

  it('編集 Action を実行するとエディタにフォーカスを戻す', async () => {
    const { app } = createFixture()
    const { view, editor, cleanup } = mountTestEditor(app)
    editor.commands.selectAll()
    view.blur()

    await app.run('edit.toggleItalic')

    expect(window.document.activeElement).toBe(view)
    cleanup()
  })

  it('エディタの選択範囲が変わると状態が替わり、画面が canRun を取り直せる', () => {
    const { app } = createFixture()
    const { editor, cleanup } = mountTestEditor(app)
    const listener = vi.fn()
    app.state.subscribe(listener)
    expect(app.describe('edit.setLink').canRun).toBe(false)

    editor.commands.selectAll()

    expect(listener).toHaveBeenCalled()
    expect(app.describe('edit.setLink').canRun).toBe(true)
    cleanup()
  })
})

describe('Action file.exportPdf', () => {
  it('裏の組版が実行中でも、PDF は別セッションの検査と警告を必ず受け取り、そのセッションだけを閉じる', async () => {
    let finishBackground!: (result: CheckResult) => void
    const backgroundCheck = vi.fn<EngineSession['check']>().mockReturnValue(
      new Promise((resolve) => {
        finishBackground = resolve
      }),
    )
    const backgroundClose = vi.fn<EngineSession['close']>().mockResolvedValue()
    const diagnostics = [{ severity: 'warning' as const, message: 'warning for PDF', hints: [] }]
    const pdfCheck = vi
      .fn<EngineSession['check']>()
      .mockResolvedValue({ generation: 0, pageCount: 1, diagnostics, elapsedMs: 9 })
    const pdfExport = vi.fn<EngineSession['exportPdf']>().mockResolvedValue(PDF_BYTES)
    const pdfClose = vi.fn<EngineSession['close']>().mockResolvedValue()
    const open = vi
      .fn<EngineApi['open']>()
      .mockResolvedValueOnce({ check: backgroundCheck, close: backgroundClose, preview: vi.fn(), exportPdf: vi.fn() })
      .mockResolvedValueOnce({ check: pdfCheck, close: pdfClose, preview: vi.fn(), exportPdf: pdfExport })
    const { app } = createFixture({ open })
    await vi.waitFor(() => {
      expect(backgroundCheck).toHaveBeenCalledOnce()
    })
    const background = app.state.getSnapshot().typesetting
    await app.run('file.exportPdf')
    expect(open).toHaveBeenCalledTimes(2)
    expect(pdfCheck.mock.lastCall?.[1]).toEqual({ generation: 0 })
    expect(app.state.getSnapshot().pdfDiagnostics).toEqual(diagnostics)
    expect(app.state.getSnapshot().typesetting).toBe(background)
    expect(backgroundCheck).toHaveBeenCalledOnce()
    expect(pdfExport).toHaveBeenCalledOnce()
    expect(pdfClose).toHaveBeenCalledOnce()
    expect(backgroundClose).not.toHaveBeenCalled()
    const disposed = app.dispose()
    expect(backgroundClose).not.toHaveBeenCalled()
    finishBackground({
      generation: backgroundCheck.mock.calls[0]?.[1].generation ?? 0,
      pageCount: 2,
      diagnostics: [],
      elapsedMs: 1,
    })
    await disposed
    expect(backgroundClose).toHaveBeenCalledOnce()
    expect(pdfClose).toHaveBeenCalledOnce()
  })

  it('出力前の検査でコンパイルに失敗したら診断を残し、PDF の生成と保存を呼ばない', async () => {
    const { app, check, exportPdf, saveBinary } = createFixture()
    await vi.waitFor(() => {
      expect(app.state.getSnapshot().typesetting.isStale).toBe(false)
    })
    const diagnostics = [{ severity: 'error' as const, message: 'failed', hints: [] }]
    check.mockImplementationOnce((_doc, opts) =>
      Promise.resolve({ generation: opts.generation, diagnostics, elapsedMs: 9 }),
    )
    await app.run('file.exportPdf')
    expect(app.state.getSnapshot().pdfExport).toEqual({ status: 'failed', errorCode: 'COMPILE' })
    expect(app.state.getSnapshot().pdfDiagnostics).toEqual(diagnostics)
    expect(exportPdf).not.toHaveBeenCalled()
    expect(saveBinary).not.toHaveBeenCalled()
    await app.dispose()
  })

  it('まだ打っていない新しい文書を PDF にして保存し、保存したファイルの名前を状態に入れる', async () => {
    const { app, exportPdf, close, saveBinary } = createFixture()

    await app.run('file.exportPdf')

    // 起動したときの文書は「新規」と同じ新しい文書で、空の段落は保存と同じく落とす（05 §4.2）
    const exported = exportPdf.mock.calls[0]?.[0]
    expect(exported?.body).toEqual([])
    expect(exported?.meta.generator).toBe(`tepst/${version}`)
    expect(exported?.settings.page.paper).toBe('a4')
    expect(saveBinary).toHaveBeenCalledWith(PDF_BYTES, 'document.pdf', [{ name: 'PDF', extensions: ['pdf'] }])
    expect(close).toHaveBeenCalledOnce()
    expect(app.state.getSnapshot().pdfExport).toEqual({ status: 'succeeded', fileName: 'saved.pdf' })
  })

  it('打った直後（通知の debounce の前）の編集も PDF に入れ、未保存の印は替えない', async () => {
    const { app, exportPdf } = createFixture()
    const { cleanup } = mountTestEditor(app)

    // mountTestEditor が打った文字は、まだ DocStore に届いていない
    expect(app.state.getSnapshot().document.isDirty).toBe(false)
    await app.run('file.exportPdf')

    expect(exportPdf.mock.calls[0]?.[0].body).toMatchObject([
      { type: 'paragraph', children: [{ type: 'text', text: SAMPLE_TEXT }] },
    ])
    // PDF の出力は文書の保存ではない
    expect(app.state.getSnapshot().document.isDirty).toBe(true)
    cleanup()
  })

  it('開いた文書を、保存と同じ正規形で PDF にする', async () => {
    const { app, exportPdf } = createFixture({
      openDocument: vi.fn<PlatformApi['openDocument']>().mockResolvedValue(OPENED_FILE),
    })

    await app.run('file.open')
    await app.run('file.exportPdf')

    expect(exportPdf).toHaveBeenCalledWith(toSavedDocument(SAMPLE_DOCUMENT))
  })

  it('開いた文書の PDF は、その置き場の画像を読むセッションで作る。置き場の無い文書は assets を渡さない', async () => {
    const { app, open } = createFixture({
      openDocument: vi.fn<PlatformApi['openDocument']>().mockResolvedValue(OPENED_FILE),
    })

    // 裏の組版のセッション（引数なし）とは別に、PDF のセッションを開く
    await app.run('file.exportPdf')
    expect(open.mock.calls).toContainEqual([{}])
    expect(open.mock.calls).not.toContainEqual([{ assets: OPENED_FILE.assets }])

    await app.run('file.open')
    await vi.waitFor(() => {
      expect(app.state.getSnapshot().typesetting.isStale).toBe(false)
    })
    expect(open).toHaveBeenCalledTimes(3)

    await app.run('file.exportPdf')
    expect(open).toHaveBeenCalledTimes(4)
    expect(open).toHaveBeenLastCalledWith({ assets: OPENED_FILE.assets })
    await app.dispose()
  })

  it('出力を待つ間に開いても、出力を始めたときの文書を出力し、開いた文書はそのまま残る', async () => {
    let ready: () => void = () => undefined
    const engineReady = new Promise<void>((resolve) => {
      ready = resolve
    })
    const { app, exportPdf } = createFixture({
      openDocument: vi.fn<PlatformApi['openDocument']>().mockResolvedValue(OPENED_FILE),
      engineReady,
    })

    const exporting = app.run('file.exportPdf')
    await app.run('file.open')
    ready()
    await exporting

    const exported: TepstDocument | undefined = exportPdf.mock.calls[0]?.[0]
    expect(exported?.body).toEqual([])
    expect(app.state.getSnapshot()).toMatchObject({
      document: { fileName: 'sample.tepst', isDirty: false },
      pdfExport: { status: 'idle' },
      pdfDiagnostics: null,
      fileOperation: { status: 'idle' },
    })
  })

  it.each(['file.new', 'file.open'] as const)('%s で前の出力状態と診断を消す', async (action) => {
    const { app, check } = createFixture({
      openDocument: vi.fn<PlatformApi['openDocument']>().mockResolvedValue(OPENED_FILE),
    })
    await vi.waitFor(() => {
      expect(app.state.getSnapshot().typesetting.isStale).toBe(false)
    })
    check.mockResolvedValueOnce({
      generation: 0,
      diagnostics: [{ severity: 'error', message: 'failed', hints: [] }],
      elapsedMs: 1,
    })
    await app.run('file.exportPdf')
    expect(app.state.getSnapshot().pdfExport.status).toBe('failed')
    await app.run(action)
    expect(app.state.getSnapshot().pdfExport).toEqual({ status: 'idle' })
    expect(app.state.getSnapshot().pdfDiagnostics).toBeNull()
    await app.dispose()
  })

  it.each(['cancel', 'failure'] as const)('開くの %s では出力状態を残す', async (result) => {
    const openDocument = vi.fn<PlatformApi['openDocument']>()
    if (result === 'cancel') openDocument.mockResolvedValue(null)
    else openDocument.mockRejectedValue({ code: 'IO', message: 'failed' })
    const { app, check } = createFixture({ openDocument })
    await vi.waitFor(() => {
      expect(app.state.getSnapshot().typesetting.isStale).toBe(false)
    })
    check.mockResolvedValueOnce({
      generation: 0,
      pageCount: 1,
      diagnostics: [{ severity: 'warning', message: 'kept', hints: [] }],
      elapsedMs: 1,
    })
    await app.run('file.exportPdf')
    const before = app.state.getSnapshot()
    expect(before.pdfDiagnostics).toHaveLength(1)
    await app.run('file.open')
    expect(app.state.getSnapshot().pdfExport).toEqual(before.pdfExport)
    expect(app.state.getSnapshot().pdfDiagnostics).toEqual(before.pdfDiagnostics)
    await app.dispose()
  })

  it('切替後に旧出力の検査が終わっても診断や保存を出さず、処理が終わるまで次の出力を止める', async () => {
    const { app, check, saveBinary } = createFixture()
    await vi.waitFor(() => {
      expect(app.state.getSnapshot().typesetting.isStale).toBe(false)
    })
    let finishCheck!: (result: CheckResult) => void
    check.mockReturnValueOnce(
      new Promise((resolve) => {
        finishCheck = resolve
      }),
    )
    const oldExport = app.run('file.exportPdf')
    await vi.waitFor(() => {
      expect(finishCheck).toBeDefined()
    })
    await app.run('file.new')
    expect(app.state.getSnapshot().pdfExport).toEqual({ status: 'idle' })
    expect(app.describe('file.exportPdf').canRun).toBe(false)
    await app.run('file.exportPdf')
    finishCheck({
      generation: 0,
      pageCount: 1,
      diagnostics: [{ severity: 'warning', message: 'old', hints: [] }],
      elapsedMs: 1,
    })
    await oldExport
    expect(app.state.getSnapshot().pdfDiagnostics).toBeNull()
    expect(saveBinary).not.toHaveBeenCalled()
    expect(app.describe('file.exportPdf').canRun).toBe(true)
    await app.run('file.exportPdf')
    expect(saveBinary).toHaveBeenCalledOnce()
    expect(saveBinary.mock.calls[0]?.[0]).toEqual(PDF_BYTES)
    await app.dispose()
  })

  it('旧 PDF の生成中に切り替えたら旧バイトを保存せず、新文書の出力だけを保存する', async () => {
    let finishOld!: (data: Uint8Array<ArrayBuffer>) => void
    const exportPdf = vi
      .fn<EngineSession['exportPdf']>()
      .mockReturnValueOnce(
        new Promise((resolve) => {
          finishOld = resolve
        }),
      )
      .mockResolvedValueOnce(PDF_BYTES)
    const { app, saveBinary } = createFixture({ exportPdf })
    const oldExport = app.run('file.exportPdf')
    await vi.waitFor(() => {
      expect(exportPdf).toHaveBeenCalledOnce()
    })
    await app.run('file.new')
    expect(app.describe('file.exportPdf').canRun).toBe(false)
    await app.run('file.exportPdf')
    finishOld(new Uint8Array([1]))
    await oldExport
    expect(saveBinary).not.toHaveBeenCalled()
    await app.run('file.exportPdf')
    expect(saveBinary).toHaveBeenCalledOnce()
    expect(saveBinary.mock.calls[0]?.[0]).toEqual(PDF_BYTES)
    await app.dispose()
  })

  it('保存ダイアログを開いた後の切替では、保存完了まで次の出力を止める', async () => {
    let finishSave!: (file: FileHandle | null) => void
    const saveBinary = vi.fn<PlatformApi['saveBinary']>(
      () =>
        new Promise((resolve) => {
          finishSave = resolve
        }),
    )
    const { app } = createFixture({ saveBinary })
    const oldExport = app.run('file.exportPdf')
    await vi.waitFor(() => {
      expect(finishSave).toBeDefined()
    })
    await app.run('file.new')
    expect(app.describe('file.exportPdf').canRun).toBe(false)
    await app.run('file.exportPdf')
    expect(saveBinary).toHaveBeenCalledOnce()
    finishSave(SAVED_FILE)
    await oldExport
    expect(app.state.getSnapshot().pdfExport).toEqual({ status: 'idle' })
    expect(app.describe('file.exportPdf').canRun).toBe(true)
    await app.dispose()
  })

  it('PDF の保存ダイアログを閉じてから、待っている関連付けの文書を開く', async () => {
    let finishSave!: (file: FileHandle | null) => void
    const saveBinary = vi.fn<PlatformApi['saveBinary']>(
      () =>
        new Promise((resolve) => {
          finishSave = resolve
        }),
    )
    const openNext = vi.fn<NonNullable<PlatformApi['associatedFiles']>['openNext']>().mockResolvedValue(OPENED_FILE)
    let notifyPending = (): void => undefined
    const { app } = createFixture({
      kind: 'electron',
      saveBinary,
      associatedFiles: {
        openNext,
        subscribe: (listener) => {
          notifyPending = listener
          return vi.fn()
        },
      },
    })
    const exporting = app.run('file.exportPdf')
    await vi.waitFor(() => {
      expect(saveBinary).toHaveBeenCalledOnce()
    })
    notifyPending()
    await Promise.resolve()
    expect(openNext).not.toHaveBeenCalled()
    finishSave(SAVED_FILE)
    await exporting
    await vi.waitFor(() => {
      expect(app.state.getSnapshot().document.fileName).toBe(OPENED_FILE.handle.name)
    })
    expect(openNext).toHaveBeenCalledOnce()
    await app.dispose()
  })

  it('切替後に旧出力が失敗しても、新しい文書に失敗を表示しない', async () => {
    let failExport!: (error: unknown) => void
    const exportPdf = vi.fn<EngineSession['exportPdf']>(
      () =>
        new Promise((_resolve, reject) => {
          failExport = reject
        }),
    )
    const { app, saveBinary } = createFixture({ exportPdf })
    const oldExport = app.run('file.exportPdf')
    await vi.waitFor(() => {
      expect(failExport).toBeDefined()
    })
    await app.run('file.new')
    failExport({ code: 'IO', message: 'old' })
    await oldExport
    expect(app.state.getSnapshot().pdfExport).toEqual({ status: 'idle' })
    expect(app.state.getSnapshot().notifications).toEqual([])
    expect(app.state.getSnapshot().pdfDiagnostics).toBeNull()
    expect(saveBinary).not.toHaveBeenCalled()
    expect(app.describe('file.exportPdf').canRun).toBe(true)
    await app.dispose()
  })

  it('実行中は実行できない状態になり、重ねて実行しても 1 回しか出力しない', async () => {
    let finishExport: (data: Uint8Array<ArrayBuffer>) => void = () => undefined
    const exportPdf = vi.fn<EngineSession['exportPdf']>(
      () =>
        new Promise((resolve) => {
          finishExport = resolve
        }),
    )
    const { app } = createFixture({ exportPdf })
    const statuses: string[] = []
    app.state.subscribe(() => {
      const status = app.state.getSnapshot().pdfExport.status
      if (status !== 'idle' && statuses.at(-1) !== status) statuses.push(status)
    })

    const running = app.run('file.exportPdf')
    expect(app.describe('file.exportPdf').canRun).toBe(false)
    await app.run('file.exportPdf')
    await vi.waitFor(() => {
      expect(exportPdf).toHaveBeenCalled()
    })
    finishExport(PDF_BYTES)
    await running

    expect(exportPdf).toHaveBeenCalledOnce()
    expect(statuses).toEqual(['running', 'succeeded'])
    expect(app.describe('file.exportPdf').canRun).toBe(true)
  })

  it('保存をキャンセルしたら失敗にせず待機中に戻す', async () => {
    const { app } = createFixture({ saveBinary: vi.fn<PlatformApi['saveBinary']>().mockResolvedValue(null) })

    await app.run('file.exportPdf')

    expect(app.state.getSnapshot().pdfExport).toEqual({ status: 'idle' })
    expect(app.state.getSnapshot().notifications).toEqual([])
  })

  it('エンジンの TepstError のコードを状態に入れ、セッションを閉じる', async () => {
    const exportPdf = vi
      .fn<EngineSession['exportPdf']>()
      .mockRejectedValue({ code: 'COMPILE', message: 'コンパイルに失敗した' })
    const { app, close, saveBinary } = createFixture({ exportPdf })

    await expect(app.run('file.exportPdf')).resolves.toBeUndefined()

    expect(app.state.getSnapshot().pdfExport).toEqual({ status: 'failed', errorCode: 'COMPILE' })
    expect(app.state.getSnapshot().notifications).toEqual([])
    expect(close).toHaveBeenCalledOnce()
    expect(saveBinary).not.toHaveBeenCalled()
  })

  it.each([
    { name: '未知のエラーコード', rejected: { code: 'FUTURE_CODE', message: '取得できない' } },
    { name: 'TepstError ではない値', rejected: new Error('想定外') },
  ])('$name は INTERNAL にする', async ({ rejected }) => {
    const { app } = createFixture({ exportPdf: vi.fn<EngineSession['exportPdf']>().mockRejectedValue(rejected) })

    await app.run('file.exportPdf')

    expect(app.state.getSnapshot().pdfExport).toEqual({ status: 'failed', errorCode: 'INTERNAL' })
    expect(app.state.getSnapshot().notifications).toMatchObject([
      {
        severity: 'error',
        kind: 'operationFailed',
        operation: 'exportPdf',
        errorCode: 'INTERNAL',
      },
    ])
  })

  it('保存に失敗したら IO のエラーを状態に入れ、もう一度実行できる', async () => {
    const saveBinary = vi
      .fn<PlatformApi['saveBinary']>()
      .mockRejectedValueOnce({ code: 'IO', message: '書き込めない' })
      .mockResolvedValueOnce(SAVED_FILE)
    const { app } = createFixture({ saveBinary })

    await app.run('file.exportPdf')
    expect(app.state.getSnapshot().pdfExport).toEqual({ status: 'failed', errorCode: 'IO' })
    expect(app.describe('file.exportPdf').canRun).toBe(true)

    await app.run('file.exportPdf')
    expect(app.state.getSnapshot().pdfExport).toEqual({ status: 'succeeded', fileName: 'saved.pdf' })
    expect(app.state.getSnapshot().notifications).toMatchObject([
      { severity: 'info', kind: 'pdfSaved', fileName: 'saved.pdf' },
    ])
  })
})

describe('コマンドパレットの状態', () => {
  it('Action で開閉し、既に開いているときは再度開かない', async () => {
    const { app } = createFixture()
    expect(app.describe('view.openCommandPalette')).toMatchObject({ canRun: true, shortcut: 'Mod-Shift-p' })
    await app.run('view.openCommandPalette')
    expect(app.state.getSnapshot().commandPaletteOpen).toBe(true)
    expect(app.describe('view.openCommandPalette').canRun).toBe(false)
    // パレットの表示だけでファイルの Action を無効にしない。
    expect(app.describe('file.new').canRun).toBe(true)
    await app.run('view.closeCommandPalette')
    expect(app.state.getSnapshot().commandPaletteOpen).toBe(false)
    expect(app.describe('view.closeCommandPalette').canRun).toBe(false)
    await app.dispose()
  })
  it('別のダイアログを開くとパレットも閉じる', async () => {
    const { app } = createFixture()
    const element = document.createElement('div')
    document.body.append(element)
    const unmount = app.mountEditor(element)
    const editor: unknown = Reflect.get(element.querySelector('.ProseMirror') ?? {}, 'editor')
    if (!isTestEditor(editor)) throw new TypeError('エディタがない')
    editor.commands.insertContent('リンク')
    editor.commands.selectAll()
    await app.run('view.openCommandPalette')
    await app.run('edit.openLinkDialog')
    expect(app.state.getSnapshot()).toMatchObject({ commandPaletteOpen: false, dialog: 'link' })
    expect(app.describe('view.openCommandPalette').canRun).toBe(false)
    unmount()
    element.remove()
    await app.dispose()
  })
})

describe('開発版だけの未実装の項目（04 §5.5）', () => {
  it('入口が渡さなければ（本番版）、未実装の項目は無い', async () => {
    const { app } = createFixture()

    expect(app.placeholderActions).toEqual([])
    await app.dispose()
  })

  it('入口が渡した未実装の項目（開発版）を、そのまま持つ', async () => {
    const { app } = createFixture({ appOptions: { placeholderActions: DEV_PLACEHOLDER_ACTIONS } })

    expect(app.placeholderActions).toBe(DEV_PLACEHOLDER_ACTIONS)
    expect(app.placeholderActions.length).toBeGreaterThan(0)
    await app.dispose()
  })

  it('開発版で未実装の項目を実行すると、表示名を付けた「未実装」の警告を通知する', async () => {
    const { app } = createFixture({ appOptions: { placeholderActions: DEV_PLACEHOLDER_ACTIONS } })

    await app.runPlaceholder('dev.placeholder.edit.cut')
    expect(app.state.getSnapshot().notifications).toEqual([
      { id: expect.any(Number) as number, severity: 'warning', kind: 'notImplemented', label: '切り取り' },
    ])
    // 続けて別の項目を実行すると、前の通知を置き換える（同じ種類は最新の 1 件。04 §5.4）
    await app.runPlaceholder('dev.placeholder.help.checkUpdate')
    expect(app.state.getSnapshot().notifications.map((item) => item.kind === 'notImplemented' && item.label)).toEqual([
      '更新を確認',
    ])
    expect(app.menu.some((menu) => 'text' in menu.label && menu.label.text === 'デバッグ')).toBe(true)
    await app.dispose()
  })

  it('デバッグ: トーストの見本は重大度ごとに 1 件ずつ、開発者向けの文言で通知する（#322）', async () => {
    const { app } = createFixture({ appOptions: { placeholderActions: DEV_PLACEHOLDER_ACTIONS } })

    for (const name of ['toastInfo', 'toastWarning', 'toastError', 'toastInfo'] as const) {
      await app.runPlaceholder(`dev.placeholder.debug.${name}`)
    }
    const notifications = app.state.getSnapshot().notifications
    expect(notifications.map((item) => [item.kind, item.severity])).toEqual([
      ['devMessage', 'warning'],
      ['devMessage', 'error'],
      ['devMessage', 'info'],
    ])
    expect(notifications.every((item) => item.kind === 'devMessage' && item.text !== '')).toBe(true)
    await app.dispose()
  })

  it.each([
    {
      label: '版とビルド識別子が一致',
      appBuildId: 'a1b2c3d4',
      engineResult: { version, buildId: 'a1b2c3d4' },
      expectedText: `ping: シェル web / アプリ ${version} (a1b2c3d4) / エンジン ${version} (a1b2c3d4) / 応答 `,
    },
    {
      label: '版は一致するがビルド識別子が不一致',
      appBuildId: 'a1b2c3d4',
      engineResult: { version, buildId: 'deadbeef-dirty' },
      expectedText: `ping: シェル web / アプリ ${version} (a1b2c3d4) / エンジン ${version} (deadbeef-dirty)（ビルドが不一致） / 応答 `,
    },
    {
      label: '版が不一致（ビルド識別子も別）',
      appBuildId: 'a1b2c3d4',
      engineResult: { version: '0.0.0', buildId: 'deadbeef' },
      expectedText: `ping: シェル web / アプリ ${version} (a1b2c3d4) / エンジン 0.0.0 (deadbeef)（アプリの版と不一致） / 応答 `,
    },
    {
      label: 'ビルド識別子が片方でも欠けるとビルド未比較',
      appBuildId: undefined,
      engineResult: { version, buildId: 'a1b2c3d4' },
      expectedText: `ping: シェル web / アプリ ${version} (不明) / エンジン ${version} (a1b2c3d4)（ビルド未比較） / 応答 `,
    },
  ])(
    'デバッグ: 疎通の確認は版・ビルド識別子・応答の時間を通知する（$label、#392・#397）',
    async ({ appBuildId, engineResult, expectedText }) => {
      const { app, engineVersion } = createFixture({
        appOptions: { placeholderActions: DEV_PLACEHOLDER_ACTIONS, appBuildId },
      })

      engineVersion.mockResolvedValue(engineResult)

      await app.runPlaceholder('dev.placeholder.debug.ping')
      expect(engineVersion).toHaveBeenCalledExactlyOnceWith()
      const [notification] = app.state.getSnapshot().notifications
      expect(notification).toMatchObject({ severity: 'info', kind: 'devMessage' })
      const text = notification?.kind === 'devMessage' ? notification.text : ''
      expect(text).toContain(expectedText)
      expect(text).toMatch(/応答 \d+ ms$/u)
      await app.dispose()
    },
  )

  it('デバッグ: エンジンが応答しなければ、疎通の確認の失敗をエラーコードとともに通知する（#322）', async () => {
    const { app, engineVersion } = createFixture({ appOptions: { placeholderActions: DEV_PLACEHOLDER_ACTIONS } })
    engineVersion.mockRejectedValue({ code: 'INTERNAL', message: 'エンジンが応答しない' })

    await app.runPlaceholder('dev.placeholder.debug.ping')
    expect(app.state.getSnapshot().notifications).toEqual([
      expect.objectContaining({
        severity: 'error',
        kind: 'operationFailed',
        operation: 'devAction',
        errorCode: 'INTERNAL',
      }),
    ])
    await app.dispose()
  })

  it('デバッグ: 疎通の確認の途中で dispose されたら、後からエンジンが失敗しても通知しない（#322）', async () => {
    const { app, engineVersion } = createFixture({ appOptions: { placeholderActions: DEV_PLACEHOLDER_ACTIONS } })
    let reject: (reason: unknown) => void = () => {}
    engineVersion.mockReturnValue(
      new Promise((_resolve, rejectVersion) => {
        reject = rejectVersion
      }),
    )

    const running = app.runPlaceholder('dev.placeholder.debug.ping')
    await app.dispose()
    reject({ code: 'INTERNAL', message: '閉じた後の失敗' })
    await running
    expect(app.state.getSnapshot().notifications).toEqual([])
  })

  it('デバッグ: 意図的なエラーは TepstError を投げ、そのコードで操作の失敗を通知する（#322）', async () => {
    const { app } = createFixture({ appOptions: { placeholderActions: DEV_PLACEHOLDER_ACTIONS } })

    await app.runPlaceholder('dev.placeholder.debug.throwError')
    // 既定の INTERNAL に落ちず、投げたコード（IO）が届く
    expect(app.state.getSnapshot().notifications).toEqual([
      expect.objectContaining({ severity: 'error', kind: 'operationFailed', operation: 'devAction', errorCode: 'IO' }),
    ])
    await app.dispose()
  })

  it('本番版は、未実装の項目（デバッグを含む）を実行しても何もせず、メニューにも出さない', async () => {
    const { app } = createFixture()

    await app.runPlaceholder('dev.placeholder.debug.ping')
    expect(app.state.getSnapshot().notifications).toEqual([])
    expect(JSON.stringify(app.menu)).not.toContain(DEV_PLACEHOLDER_PREFIX)
    // run・describe は本物の Action の ID だけを受け取る（未実装の項目は型の上でも入らない）
    expectTypeOf(app.describe).parameter(0).toEqualTypeOf<ActionId>()
    expectTypeOf<Parameters<typeof app.run>[0]>().toEqualTypeOf<ActionId>()
    await app.dispose()
  })

  it.each([
    ['web', [], true],
    ['electron', [], false],
    ['tauri', [], false],
    ['electron', DEV_PLACEHOLDER_ACTIONS, true],
  ] as const)(
    '画面内のメニューは Web 版と開発版（未実装の項目を渡された）だけに出す（%s・未実装の項目 %#。04 §5.6）',
    async (kind, placeholderActions, shouldShow) => {
      const { app } = createFixture({ kind, appOptions: { placeholderActions } })
      expect(app.showsInScreenMenu).toBe(shouldShow)
      await app.dispose()
    },
  )

  it('未実装の項目の ID はすべて接頭辞を持ち、本物の Action の ID と重ならず、表示名を持つ', () => {
    for (const placeholder of DEV_PLACEHOLDER_ACTIONS) {
      expect(placeholder.id.startsWith(DEV_PLACEHOLDER_PREFIX)).toBe(true)
      expect(ACTION_IDS).not.toContain(placeholder.id)
      expect(placeholder.label).not.toBe('')
    }
  })
})

describe('既定の文書の設定とダイアログ（ADR-0011・F-19）', () => {
  // アプリの既定は句読点を「。」にする。開く文書（SAMPLE_DOCUMENT）は既定値のままなので違う
  const appDefault = {
    ...DEFAULT_APP_SETTINGS.defaultDocumentSettings,
    math: { trailingPunctuation: ['。'] },
  }
  const settingsWith = (overrides: Partial<typeof DEFAULT_APP_SETTINGS>) => ({
    ...DEFAULT_APP_SETTINGS,
    defaultDocumentSettings: appDefault,
    ...overrides,
  })

  it('設定画面で保存した既定値と確認対象を、次に文書を開くときに使う', async () => {
    let resolveSettings: (settings: AppSettings) => void = () => undefined
    const initialSettings = new Promise<AppSettings>((resolve) => {
      resolveSettings = resolve
    })
    const { app, setSettings } = createFixture({
      openDocument: vi.fn<PlatformApi['openDocument']>().mockResolvedValue(OPENED_FILE),
      getSettings: vi.fn<PlatformApi['getSettings']>().mockReturnValue(initialSettings),
    })
    await app.run('view.openSettings')
    await app.run('view.updatePreferences', { defaultDocumentSettings: appDefault, documentSettingsDialogItems: [] })
    expect(setSettings).not.toHaveBeenCalled()
    resolveSettings(DEFAULT_APP_SETTINGS)
    await vi.waitFor(() => {
      expect(app.state.getSnapshot().isSettingsReady).toBe(true)
    })
    await app.run('view.updatePreferences', { defaultDocumentSettings: appDefault, documentSettingsDialogItems: [] })
    expect(setSettings).toHaveBeenLastCalledWith({
      defaultDocumentSettings: appDefault,
      documentSettingsDialogItems: [],
    })
    await app.run('view.closeDialog')
    await app.run('file.open')
    expect(app.state.getSnapshot().dialog).toBeNull()

    await app.run('view.openSettings')
    await app.run('view.updatePreferences', { documentSettingsDialogItems: ['math.trailingPunctuation'] })
    await app.run('view.closeDialog')
    await app.run('file.open')
    expect(app.state.getSnapshot().dialog).toBe('documentSettingsMismatch')
    expect(app.state.getSnapshot().documentSettingsMismatch).toEqual(['math.trailingPunctuation'])
    await app.dispose()
  })

  it('違う項目があると、開いたときにダイアログを 1 つ出す', async () => {
    const { app } = createFixture({
      openDocument: vi.fn<PlatformApi['openDocument']>().mockResolvedValue(OPENED_FILE),
      getSettings: vi.fn<PlatformApi['getSettings']>().mockResolvedValue(settingsWith({})),
    })
    await vi.waitFor(() => {
      expect(app.state.getSnapshot().settings.defaultDocumentSettings).toEqual(appDefault)
    })

    await app.run('file.open')

    expect(app.state.getSnapshot().dialog).toBe('documentSettingsMismatch')
    expect(app.state.getSnapshot().documentSettingsMismatch).toEqual(['math.trailingPunctuation'])
    await app.dispose()
  })

  it('「アプリの設定に合わせる」で文書の設定を書き換え、1 段で Undo できて未保存になる', async () => {
    const { app } = createFixture({
      openDocument: vi.fn<PlatformApi['openDocument']>().mockResolvedValue(OPENED_FILE),
      getSettings: vi.fn<PlatformApi['getSettings']>().mockResolvedValue(settingsWith({})),
    })
    await vi.waitFor(() => {
      expect(app.state.getSnapshot().settings.defaultDocumentSettings).toEqual(appDefault)
    })
    await app.run('file.open')

    const { cleanup } = mountTestEditor(app)
    await app.run('format.applyAppDocumentSettings')

    expect(app.state.getSnapshot().dialog).toBeNull()
    expect(app.state.getSnapshot().documentSettings.math.trailingPunctuation).toEqual(['。'])
    expect(app.state.getSnapshot().document.isDirty).toBe(true)
    expect(app.state.getSnapshot().document.canUndo).toBe(true)
    await app.run('edit.undo')
    expect(app.state.getSnapshot().documentSettings.math.trailingPunctuation).toEqual([',', '.'])
    cleanup()
    await app.dispose()
  })

  it('「このままにする」で閉じ、文書の設定は変えない', async () => {
    const { app } = createFixture({
      openDocument: vi.fn<PlatformApi['openDocument']>().mockResolvedValue(OPENED_FILE),
      getSettings: vi.fn<PlatformApi['getSettings']>().mockResolvedValue(settingsWith({})),
    })
    await vi.waitFor(() => {
      expect(app.state.getSnapshot().settings.defaultDocumentSettings).toEqual(appDefault)
    })
    await app.run('file.open')

    await app.run('view.closeDialog')

    expect(app.state.getSnapshot().dialog).toBeNull()
    expect(app.state.getSnapshot().documentSettings.math.trailingPunctuation).toEqual([',', '.'])
    expect(app.state.getSnapshot().document.isDirty).toBe(false)
    await app.dispose()
  })

  it('項目の集合が空なら、違っていてもダイアログを出さない', async () => {
    const { app } = createFixture({
      openDocument: vi.fn<PlatformApi['openDocument']>().mockResolvedValue(OPENED_FILE),
      getSettings: vi
        .fn<PlatformApi['getSettings']>()
        .mockResolvedValue(settingsWith({ documentSettingsDialogItems: [] })),
    })
    await vi.waitFor(() => {
      expect(app.state.getSnapshot().settings.defaultDocumentSettings).toEqual(appDefault)
    })

    await app.run('file.open')

    expect(app.state.getSnapshot().dialog).toBeNull()
    await app.dispose()
  })

  it('新規の文書は既定の文書の設定から作る', async () => {
    const { app } = createFixture({
      getSettings: vi.fn<PlatformApi['getSettings']>().mockResolvedValue(settingsWith({})),
    })
    await vi.waitFor(() => {
      expect(app.state.getSnapshot().settings.defaultDocumentSettings).toEqual(appDefault)
    })

    await app.run('file.new')

    expect(app.state.getSnapshot().documentSettings.math.trailingPunctuation).toEqual(['。'])
    await app.dispose()
  })
  it('起動時の最初の文書は、読み込んだ既定の文書の設定で作り直す', async () => {
    const { app } = createFixture({
      getSettings: vi.fn<PlatformApi['getSettings']>().mockResolvedValue(settingsWith({})),
    })

    await vi.waitFor(() => {
      expect(app.state.getSnapshot().documentSettings.math.trailingPunctuation).toEqual(['。'])
    })
    expect(app.state.getSnapshot().document.isDirty).toBe(false)
    await app.dispose()
  })

  it('設定の読み込みより先の新規は、文書 ID を保って既定の文書の設定を適用する', async () => {
    let resolveSettings: (settings: AppSettings) => void = () => undefined
    const { app, check } = createFixture({
      getSettings: vi.fn<PlatformApi['getSettings']>().mockReturnValue(
        new Promise<AppSettings>((resolve) => {
          resolveSettings = resolve
        }),
      ),
    })

    await vi.waitFor(() => {
      expect(check.mock.lastCall?.[0].meta.docId).toMatch(/^[0-9a-f]{32}$/)
    })
    const initialId = check.mock.lastCall?.[0].meta.docId
    await app.run('file.new')
    expect(app.state.getSnapshot().documentSettings.math.trailingPunctuation).toEqual([',', '.'])
    await vi.waitFor(() => {
      expect(check.mock.lastCall?.[0].meta.docId).toMatch(/^[0-9a-f]{32}$/)
      expect(check.mock.lastCall?.[0].meta.docId).not.toBe(initialId)
    })
    const id = check.mock.lastCall?.[0].meta.docId
    resolveSettings(settingsWith({}))

    await vi.waitFor(() => {
      const document = check.mock.lastCall?.[0]
      expect(document?.settings.math.trailingPunctuation).toEqual(['。'])
      expect(document?.meta.docId).toBe(id)
    })
    await app.dispose()
  })

  it('設定の読み込みより先に開いた文書も、読み込み後の既定の文書の設定と比べる', async () => {
    let resolveSettings: (settings: AppSettings) => void = () => undefined
    const { app } = createFixture({
      getSettings: vi.fn<PlatformApi['getSettings']>().mockReturnValue(
        new Promise<AppSettings>((resolve) => {
          resolveSettings = resolve
        }),
      ),
      openDocument: vi.fn<PlatformApi['openDocument']>().mockResolvedValue(OPENED_FILE),
    })

    const opening = app.run('file.open')
    resolveSettings(settingsWith({}))
    await opening

    expect(app.state.getSnapshot().dialog).toBe('documentSettingsMismatch')
    await app.dispose()
  })

  it('設定の読み込みに失敗しても、新規は既定値で作る', async () => {
    const { app } = createFixture({
      getSettings: vi.fn<PlatformApi['getSettings']>().mockRejectedValue(new Error('失敗')),
    })

    await app.run('file.new')

    expect(app.state.getSnapshot().documentSettings).toEqual(DEFAULT_APP_SETTINGS.defaultDocumentSettings)
    await app.dispose()
  })

  it('開く処理の途中で別のダイアログを開いても、閉じたあとに違いを確認する', async () => {
    let resolveOpen: (opened: OpenedFile) => void = () => undefined
    const { app } = createFixture({
      openDocument: vi.fn<PlatformApi['openDocument']>().mockReturnValue(
        new Promise<OpenedFile>((resolve) => {
          resolveOpen = resolve
        }),
      ),
      getSettings: vi.fn<PlatformApi['getSettings']>().mockResolvedValue(settingsWith({})),
    })
    await vi.waitFor(() => {
      expect(app.state.getSnapshot().settings.defaultDocumentSettings).toEqual(appDefault)
    })

    const opening = app.run('file.open')
    await app.run('format.openDocumentSettings')
    resolveOpen(OPENED_FILE)
    await opening
    expect(app.state.getSnapshot().dialog).toBe('documentSettings')

    await app.run('view.closeDialog')

    expect(app.state.getSnapshot().dialog).toBe('documentSettingsMismatch')
    await app.dispose()
  })
  it('設定の読み込みが遅れても、起動直後に打った本文と Undo を失わない', async () => {
    let resolveSettings: (settings: AppSettings) => void = () => undefined
    const { app } = createFixture({
      getSettings: vi.fn<PlatformApi['getSettings']>().mockReturnValue(
        new Promise<AppSettings>((resolve) => {
          resolveSettings = resolve
        }),
      ),
    })
    const { view, editor, cleanup } = mountTestEditor(app)
    editor.commands.insertContent(SAMPLE_TEXT)

    resolveSettings(settingsWith({}))

    await vi.waitFor(() => {
      expect(app.state.getSnapshot().settings.defaultDocumentSettings).toEqual(appDefault)
    })
    expect(view.textContent).toContain(SAMPLE_TEXT)
    expect(app.state.getSnapshot().document.isDirty).toBe(true)
    expect(app.state.getSnapshot().document.canUndo).toBe(true)
    // 入力した文書は替えず、既定との違いを確認する
    expect(app.state.getSnapshot().documentSettings.math.trailingPunctuation).toEqual([',', '.'])
    expect(app.state.getSnapshot().dialog).toBe('documentSettingsMismatch')
    cleanup()
    await app.dispose()
  })
})

describe('サンドボックスの警告（02 §8 の 7 の例外）', () => {
  it('サンドボックスを無効にして起動したら一度だけ警告し、文書を替えても閉じるまで残す', async () => {
    const isSandboxDisabled = vi.fn<NonNullable<PlatformApi['isSandboxDisabled']>>().mockResolvedValue(true)
    const { app } = createFixture({ kind: 'electron', isSandboxDisabled })

    await vi.waitFor(() => {
      expect(app.state.getSnapshot().notifications).toMatchObject([{ kind: 'sandboxDisabled', severity: 'warning' }])
    })
    expect(isSandboxDisabled).toHaveBeenCalledTimes(1)
    const [notification] = app.state.getSnapshot().notifications
    await app.run('file.new')
    expect(app.state.getSnapshot().notifications).toEqual([notification])
    await app.run('notification.dismiss', notification?.id ?? -1)
    expect(app.state.getSnapshot().notifications).toEqual([])
    await app.dispose()
  })

  // タイマーまで待つと、応答の後に続く処理（通知）は、非同期の段数によらず終わっている
  const settle = () => new Promise<void>((resolve) => setTimeout(resolve, 0))

  it('有効なとき・確かめられないとき・提供しないシェルでは警告しない', async () => {
    const enabled = vi.fn<NonNullable<PlatformApi['isSandboxDisabled']>>().mockResolvedValue(false)
    const failed = vi.fn<NonNullable<PlatformApi['isSandboxDisabled']>>().mockRejectedValue(new Error('ipc'))
    const { app } = createFixture({ kind: 'electron', isSandboxDisabled: enabled })
    const { app: failing } = createFixture({ kind: 'electron', isSandboxDisabled: failed })
    const { app: tauri } = createFixture({ kind: 'tauri' })

    await vi.waitFor(() => {
      expect(enabled).toHaveBeenCalledTimes(1)
      expect(failed).toHaveBeenCalledTimes(1)
    })
    await settle()
    for (const each of [app, failing, tauri]) {
      expect(each.state.getSnapshot().notifications).toEqual([])
    }
    await Promise.all([app.dispose(), failing.dispose(), tauri.dispose()])
  })

  it('dispose の後に応答が来たら警告しない', async () => {
    let resolveDisabled: (isDisabled: boolean) => void = () => undefined
    const isSandboxDisabled = vi.fn<NonNullable<PlatformApi['isSandboxDisabled']>>().mockReturnValue(
      new Promise<boolean>((resolve) => {
        resolveDisabled = resolve
      }),
    )
    const { app } = createFixture({ kind: 'electron', isSandboxDisabled })
    expect(isSandboxDisabled).toHaveBeenCalledTimes(1)

    await app.dispose()
    resolveDisabled(true)
    await settle()

    expect(app.state.getSnapshot().notifications).toEqual([])
  })
})

describe('アップデートの通知', () => {
  const pendingVersion = () => {
    let resolve!: (version: string) => void
    const promise = new Promise<string>((done) => {
      resolve = done
    })
    return { promise, resolve }
  }

  it('デスクトップで現在の版を一度だけ確認し、文書を替えても閉じるまで通知を残す', async () => {
    const checkForAppUpdate = vi.fn<NonNullable<PlatformApi['checkForAppUpdate']>>().mockResolvedValue('1.0.0-alpha.10')
    const { app } = createFixture({ kind: 'tauri', checkForAppUpdate })

    await vi.waitFor(() => {
      expect(app.state.getSnapshot().notifications).toMatchObject([
        { kind: 'appUpdateAvailable', severity: 'info', version: '1.0.0-alpha.10' },
      ])
    })
    expect(checkForAppUpdate).toHaveBeenCalledExactlyOnceWith(version, expect.any(AbortSignal))
    const [notification] = app.state.getSnapshot().notifications
    await app.run('file.new')
    expect(app.state.getSnapshot().notifications).toEqual([notification])
    await app.run('notification.dismiss', notification?.id ?? -1)
    expect(app.state.getSnapshot().notifications).toEqual([])
    await app.dispose()
  })

  it('通信エラーは表示せず、Web 版は更新を確認しない', async () => {
    const failure = Promise.reject(new TypeError('offline'))
    const checkForAppUpdate = vi.fn<NonNullable<PlatformApi['checkForAppUpdate']>>().mockReturnValue(failure)
    const { app } = createFixture({ kind: 'electron', checkForAppUpdate })
    const { app: web } = createFixture({ kind: 'web', checkForAppUpdate })

    await expect(failure).rejects.toThrow('offline')
    expect(checkForAppUpdate).toHaveBeenCalledTimes(1)
    expect(app.state.getSnapshot().notifications).toEqual([])
    expect(web.state.getSnapshot().notifications).toEqual([])
    await Promise.all([app.dispose(), web.dispose()])
  })

  it('5 秒で通信を打ち切り、遅れて返った版を通知しない', async () => {
    const timeout = new AbortController()
    const makeTimeout = vi.spyOn(AbortSignal, 'timeout').mockReturnValueOnce(timeout.signal)
    const pending = pendingVersion()
    const checkForAppUpdate = vi.fn<NonNullable<PlatformApi['checkForAppUpdate']>>().mockReturnValue(pending.promise)
    const { app } = createFixture({ kind: 'electron', checkForAppUpdate })
    try {
      expect(makeTimeout).toHaveBeenCalledWith(5000)
      const signal = checkForAppUpdate.mock.calls[0]?.[1]
      expect(signal?.aborted).toBe(false)
      timeout.abort()
      expect(signal?.aborted).toBe(true)
      pending.resolve('1.0.0-alpha.10')
      await pending.promise
      expect(app.state.getSnapshot().notifications).toEqual([])
    } finally {
      makeTimeout.mockRestore()
      await app.dispose()
    }
  })

  it('アプリを破棄したら通信を中止し、遅れて返った版を通知しない', async () => {
    const pending = pendingVersion()
    const checkForAppUpdate = vi.fn<NonNullable<PlatformApi['checkForAppUpdate']>>().mockReturnValue(pending.promise)
    const { app } = createFixture({ kind: 'tauri', checkForAppUpdate })
    const signal = checkForAppUpdate.mock.calls[0]?.[1]
    expect(signal?.aborted).toBe(false)

    await app.dispose()
    expect(signal?.aborted).toBe(true)
    pending.resolve('1.0.0-alpha.10')
    await pending.promise
    expect(app.state.getSnapshot().notifications).toEqual([])
  })
})

describe('バージョン情報（help.about）', () => {
  it('ダイアログを開閉でき、他ダイアログや数式編集中は開けない', async () => {
    const { app } = createFixture()
    expect(app.appVersion).toBe(version)
    expect(app.describe('help.about')).toMatchObject({
      labelKey: 'menu.help.about',
      shortcut: undefined,
      canRun: true,
    })

    const element = document.createElement('div')
    document.body.append(element)
    const unmount = app.mountEditor(element)

    await app.run('help.about')
    expect(app.state.getSnapshot().dialog).toBe('about')
    expect(app.describe('help.about').canRun).toBe(false)

    await app.run('view.closeDialog')
    expect(app.state.getSnapshot().dialog).toBeNull()
    expect(app.describe('help.about').canRun).toBe(true)

    await app.run('insert.inlineMath')
    expect(app.describe('help.about').canRun).toBe(false)

    unmount()
    element.remove()
    await app.dispose()
  })

  it('app.loadThirdPartyLicenses で本体・同梱フォント・Rust・npm の一覧を取得できる', async () => {
    const { app } = createFixture()
    const licenses = await app.loadThirdPartyLicenses()
    expect(licenses.app.name).toBe('Tepst')
    expect(licenses.fonts.length).toBe(4)
    expect(licenses.rust.length).toBeGreaterThan(0)
    expect(licenses.npm.length).toBeGreaterThan(0)
    await app.dispose()
  })
})

describe('エディタのズーム（#137）', () => {
  it('拡大・縮小・リセットで倍率が変わり、50〜200% の範囲に収めて設定へ保存する', async () => {
    const { app, setSettings } = createFixture()
    expect(app.state.getSnapshot().settings.editorZoom).toBe(100)
    expect(app.describe('view.zoomIn')).toMatchObject({
      labelKey: 'menu.view.zoomIn',
      shortcut: 'Mod-+',
      canRun: true,
    })
    expect(app.describe('view.zoomOut')).toMatchObject({
      labelKey: 'menu.view.zoomOut',
      shortcut: 'Mod--',
      canRun: true,
    })
    expect(app.describe('view.zoomReset')).toMatchObject({
      labelKey: 'menu.view.zoomReset',
      shortcut: 'Mod-0',
      canRun: false,
    })

    await app.run('view.zoomIn')
    expect(app.state.getSnapshot().settings.editorZoom).toBe(110)
    expect(app.describe('view.zoomReset').canRun).toBe(true)

    await app.run('view.zoomReset')
    expect(app.state.getSnapshot().settings.editorZoom).toBe(100)
    expect(app.describe('view.zoomReset').canRun).toBe(false)

    for (let i = 0; i < 6; i += 1) {
      await app.run('view.zoomOut')
    }
    expect(app.state.getSnapshot().settings.editorZoom).toBe(50)
    expect(app.describe('view.zoomOut').canRun).toBe(false)
    expect(app.describe('view.zoomReset').canRun).toBe(true)

    for (let i = 0; i < 16; i += 1) {
      await app.run('view.zoomIn')
    }
    expect(app.state.getSnapshot().settings.editorZoom).toBe(200)
    expect(app.describe('view.zoomIn').canRun).toBe(false)

    expect(setSettings.mock.lastCall?.[0]).toEqual({ editorZoom: 200 })
    await app.dispose()
  })

  it('起動時に保存済みの倍率を復元し、範囲外や不正値は正規化する', async () => {
    const saved = createFixture({
      getSettings: vi.fn<PlatformApi['getSettings']>().mockResolvedValue({
        ...DEFAULT_APP_SETTINGS,
        editorZoom: 150,
      }),
    })
    await expect.poll(() => saved.app.state.getSnapshot().isSettingsReady).toBe(true)
    expect(saved.app.state.getSnapshot().settings.editorZoom).toBe(150)
    await saved.app.dispose()

    const clamped = createFixture({
      getSettings: vi.fn<PlatformApi['getSettings']>().mockResolvedValue({
        ...DEFAULT_APP_SETTINGS,
        editorZoom: 240,
      }),
    })
    await expect.poll(() => clamped.app.state.getSnapshot().isSettingsReady).toBe(true)
    expect(clamped.app.state.getSnapshot().settings.editorZoom).toBe(200)
    await clamped.app.dispose()

    const invalid = createFixture({
      getSettings: vi.fn<PlatformApi['getSettings']>().mockResolvedValue({
        ...DEFAULT_APP_SETTINGS,
        editorZoom: Number.NaN,
      }),
    })
    await expect.poll(() => invalid.app.state.getSnapshot().isSettingsReady).toBe(true)
    expect(invalid.app.state.getSnapshot().settings.editorZoom).toBe(100)
    await invalid.app.dispose()
  })

  it('ズーム保存に失敗したときは通知を出し、100%・上限・下限でも同じ操作で再保存できる', async () => {
    const resetCase = createFixture({
      getSettings: vi.fn<PlatformApi['getSettings']>().mockResolvedValue({
        ...DEFAULT_APP_SETTINGS,
        editorZoom: 120,
      }),
    })
    await expect.poll(() => resetCase.app.state.getSnapshot().isSettingsReady).toBe(true)
    resetCase.setSettings.mockRejectedValueOnce({ code: 'IO', message: '設定を書き込めません' })

    await resetCase.app.run('view.zoomReset')
    expect(resetCase.app.state.getSnapshot().settings.editorZoom).toBe(100)
    expect(resetCase.app.state.getSnapshot().notifications).toMatchObject([
      { operation: 'saveSettings', errorCode: 'IO' },
    ])
    expect(resetCase.app.describe('view.zoomReset').canRun).toBe(true)

    await resetCase.app.run('view.zoomReset')
    expect(resetCase.setSettings).toHaveBeenNthCalledWith(1, { editorZoom: 100 })
    expect(resetCase.setSettings).toHaveBeenNthCalledWith(2, { editorZoom: 100 })
    expect(resetCase.app.state.getSnapshot().notifications).toEqual([])
    expect(resetCase.app.describe('view.zoomReset').canRun).toBe(false)
    await resetCase.app.dispose()

    const maxCase = createFixture({
      getSettings: vi.fn<PlatformApi['getSettings']>().mockResolvedValue({
        ...DEFAULT_APP_SETTINGS,
        editorZoom: 190,
      }),
    })
    await expect.poll(() => maxCase.app.state.getSnapshot().isSettingsReady).toBe(true)
    maxCase.setSettings.mockRejectedValueOnce({ code: 'IO', message: '設定を書き込めません' })

    await maxCase.app.run('view.zoomIn')
    expect(maxCase.app.state.getSnapshot().settings.editorZoom).toBe(200)
    expect(maxCase.app.state.getSnapshot().notifications).toMatchObject([
      { operation: 'saveSettings', errorCode: 'IO' },
    ])
    expect(maxCase.app.describe('view.zoomIn').canRun).toBe(true)

    await maxCase.app.run('view.zoomIn')
    expect(maxCase.setSettings).toHaveBeenNthCalledWith(2, { editorZoom: 200 })
    expect(maxCase.app.state.getSnapshot().notifications).toEqual([])
    expect(maxCase.app.describe('view.zoomIn').canRun).toBe(false)
    await maxCase.app.dispose()

    const minCase = createFixture({
      getSettings: vi.fn<PlatformApi['getSettings']>().mockResolvedValue({
        ...DEFAULT_APP_SETTINGS,
        editorZoom: 60,
      }),
    })
    await expect.poll(() => minCase.app.state.getSnapshot().isSettingsReady).toBe(true)
    minCase.setSettings.mockRejectedValueOnce({ code: 'IO', message: '設定を書き込めません' })

    await minCase.app.run('view.zoomOut')
    expect(minCase.app.state.getSnapshot().settings.editorZoom).toBe(50)
    expect(minCase.app.state.getSnapshot().notifications).toMatchObject([
      { operation: 'saveSettings', errorCode: 'IO' },
    ])
    expect(minCase.app.describe('view.zoomOut').canRun).toBe(true)

    await minCase.app.run('view.zoomOut')
    expect(minCase.setSettings).toHaveBeenNthCalledWith(2, { editorZoom: 50 })
    expect(minCase.app.state.getSnapshot().notifications).toEqual([])
    expect(minCase.app.describe('view.zoomOut').canRun).toBe(false)
    await minCase.app.dispose()

    const otherSettingFailure = createFixture()
    otherSettingFailure.setSettings.mockRejectedValueOnce({ code: 'IO', message: '設定を書き込めません' })
    await otherSettingFailure.app.run('view.openSettings')
    await otherSettingFailure.app.run('view.updatePreferences', { theme: 'dark' })
    expect(otherSettingFailure.app.state.getSnapshot().settings.editorZoom).toBe(100)
    expect(otherSettingFailure.app.describe('view.zoomReset').canRun).toBe(false)
    await otherSettingFailure.app.dispose()
  })
})
