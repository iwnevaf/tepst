// 初版: Claude Code / claude-opus-5-5 / 2026-10-31 (#25)
import { createAppApi } from '@tepst/app-core'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { nextTick } from 'vue'

import { bootstrap } from './bootstrap'

type PlatformArg = Parameters<typeof createAppApi>[0]
type EngineArg = Parameters<typeof createAppApi>[1]
type SaveBinary = PlatformArg['saveBinary']
type Session = Awaited<ReturnType<EngineArg['open']>>
type ExportPdf = Session['exportPdf']

const PDF_BYTES = new Uint8Array([0x25, 0x50, 0x44, 0x46])

interface FixtureOverrides {
  readonly appOptions?: Parameters<typeof createAppApi>[2]
  readonly exportPdf?: ExportPdf
  readonly saveBinary?: SaveBinary
  readonly saveDocument?: PlatformArg['saveDocument']
  readonly nativeMenu?: NonNullable<PlatformArg['nativeMenu']>
  readonly recentFiles?: PlatformArg['recentFiles']
  readonly openRecentFile?: PlatformArg['openRecentFile']
}

const unmounts: (() => void)[] = []

/** 実際の AppApi をテスト用の Platform・Engine で作り、画面を起動する */
const startApp = (overrides: FixtureOverrides = {}) => {
  const exportPdf = overrides.exportPdf ?? vi.fn<ExportPdf>().mockResolvedValue(PDF_BYTES)
  const saveBinary = overrides.saveBinary ?? vi.fn<SaveBinary>().mockResolvedValue({ id: 'file-1', name: 'saved.pdf' })
  const close = vi.fn<() => Promise<void>>().mockResolvedValue()
  const app = createAppApi(
    {
      kind: overrides.nativeMenu === undefined ? 'web' : 'electron',
      capabilities: {
        documentFiles: overrides.nativeMenu !== undefined,
        images: overrides.nativeMenu !== undefined,
        overwriteSave: false,
        sameNamePdf: false,
        systemFonts: false,
        git: false,
        plugins: false,
      },
      ...(overrides.nativeMenu === undefined ? {} : { nativeMenu: overrides.nativeMenu }),
      openDocument: vi.fn(),
      saveDocument: overrides.saveDocument ?? vi.fn(),
      createAssetStore: vi.fn().mockResolvedValue({ id: 'assets' }),
      pickImage: vi.fn(),
      importImage: vi.fn(),
      readAsset: vi.fn(),
      listAssets: vi.fn(),
      setAssetsExcluded: vi.fn(),
      saveSameNamePdf: vi.fn(),
      saveBinary,
      recentFiles: overrides.recentFiles ?? vi.fn().mockResolvedValue([]),
      openRecentFile: overrides.openRecentFile ?? vi.fn(),
      getSettings: vi.fn().mockResolvedValue({
        locale: 'ja',
        theme: 'light',
        defaultMathSyntax: 'typst',
        viewMode: 'editor',
        splitRatio: 0.5,
        editorZoom: 100,
      }),
      setSettings: vi.fn().mockResolvedValue(undefined),
      setWindowTitle: vi.fn().mockResolvedValue(undefined),
      requestClose: vi.fn().mockResolvedValue(undefined),
      onBeforeClose: vi.fn().mockReturnValue(() => {}),
    },
    {
      open: vi.fn<EngineArg['open']>().mockResolvedValue({
        preview: vi.fn<Session['preview']>(),
        check: vi
          .fn<Session['check']>()
          .mockImplementation((_doc, opts) =>
            Promise.resolve({ generation: opts.generation, pageCount: 1, diagnostics: [], elapsedMs: 1 }),
          ),
        exportPdf,
        close,
      }),
      openDocument: vi.fn<EngineArg['openDocument']>(),
      writeDocument: vi.fn<EngineArg['writeDocument']>(),
      openMathRenderer: vi.fn<EngineArg['openMathRenderer']>(),
      engineVersion: vi.fn(),
      checkMath: vi.fn<EngineArg['checkMath']>(),
    },
    overrides.appOptions,
  )
  const element = document.createElement('div')
  document.body.append(element)
  unmounts.push(bootstrap(app, element))
  const status = element.querySelector('[role="status"]')
  if (status === null) {
    throw new Error('画面の状態の表示が見つからない')
  }
  return { app, element, status, saveBinary }
}

const pdfButton = (element: Element): HTMLButtonElement => {
  const button = [...element.querySelectorAll('button')].find(
    (button) => button.getAttribute('aria-label') === 'PDF に出力',
  )
  if (button === undefined) {
    throw new Error('PDF 出力のボタンが見つからない')
  }
  return button
}

afterEach(() => {
  for (const unmount of unmounts.splice(0)) {
    unmount()
  }
  document.body.innerHTML = ''
  vi.unstubAllGlobals()
})

describe('bootstrap', () => {
  it('OS メニューに翻訳・状態・履歴を反映し、現在の項目だけを実行して破棄時に購読を解除する', async () => {
    vi.stubGlobal('visualViewport', undefined)
    type NativeMenuApi = NonNullable<PlatformArg['nativeMenu']>
    const setMenus = vi.fn<NativeMenuApi['setMenus']>()
    const unsubscribe = vi.fn()
    const subscribe = vi.fn<NativeMenuApi['subscribe']>().mockReturnValue(unsubscribe)
    const recentFiles = vi.fn<PlatformArg['recentFiles']>().mockResolvedValue([])
    recentFiles.mockResolvedValueOnce([{ id: 'r1', name: 'example.tepst', openedAt: '2026-11-30T00:00:00Z' }])
    const openRecentFile = vi.fn<PlatformArg['openRecentFile']>().mockRejectedValue({ code: 'IO', message: 'gone' })
    const saveDocument = vi.fn<PlatformArg['saveDocument']>().mockResolvedValue({ id: 'saved', name: 'saved.tepst' })
    const runDebug = vi.fn<() => Promise<void>>().mockResolvedValue()
    const { app } = startApp({
      nativeMenu: { setMenus, subscribe },
      recentFiles,
      openRecentFile,
      saveDocument,
      appOptions: {
        placeholderActions: [
          {
            id: 'dev.placeholder.visible',
            label: '動作確認',
            menu: { slot: 'debug', submenu: 'デバッグ' },
            run: runDebug,
          },
          { id: 'dev.placeholder.hidden', label: '表示されない項目', menu: { slot: 'debug' } },
        ],
      },
    })
    const run = vi.spyOn(app, 'run')
    const select = subscribe.mock.calls[0]?.[0]
    if (select === undefined) throw new Error('OS メニューの選択の購読がありません')
    const latest = () => setMenus.mock.lastCall?.[0]
    const recentItems = () => latest()?.[0]?.items.find((entry) => entry.type === 'submenu')?.items
    const item = (id: string) =>
      latest()
        ?.flatMap(({ items }) => items)
        .find((entry) => entry.type === 'item' && entry.id === `action:${id}`)
    expect(subscribe).toHaveBeenCalledOnce()
    expect(latest()?.[0]?.label).toBe('ファイル')
    expect(latest()?.at(-1)).toEqual({
      label: 'デバッグ',
      items: [{ type: 'item', id: 'placeholder:dev.placeholder.visible', label: '動作確認' }],
    })
    expect(recentItems()).toMatchObject([{ id: 'recent:', disabled: true }])
    expect(item('view.togglePreview')).toMatchObject({ checked: false, shortcut: 'Mod-Alt-p' })

    await vi.waitFor(() => {
      expect(recentItems()).toEqual([{ type: 'item', id: 'recent:r1', label: 'example.tepst', disabled: false }])
    })
    select('action:view.openSettings')
    await nextTick()
    expect(item('file.open')).toMatchObject({ disabled: true })
    select('recent:r1')
    expect(openRecentFile).not.toHaveBeenCalled()
    const beforeThemeChange = setMenus.mock.calls.length
    await app.run('view.updatePreferences', { theme: 'dark' })
    await nextTick()
    expect(setMenus).toHaveBeenCalledTimes(beforeThemeChange)
    await app.run('view.updatePreferences', { locale: 'en' })
    await nextTick()
    expect(latest()?.[0]?.label).toBe('File')

    await app.run('view.closeDialog')
    run.mockClear()
    select('unknown')
    select('action:notification.dismiss')
    expect(run).not.toHaveBeenCalled()
    select('placeholder:dev.placeholder.hidden')
    expect(app.state.getSnapshot().notifications.some((notification) => notification.kind === 'notImplemented')).toBe(
      false,
    )
    select('placeholder:dev.placeholder.visible')
    expect(runDebug).toHaveBeenCalledOnce()
    select('action:view.togglePreview')
    await nextTick()
    expect(run).toHaveBeenCalledExactlyOnceWith('view.togglePreview')
    expect(item('view.togglePreview')).toMatchObject({ checked: true })

    select('recent:r1')
    await vi.waitFor(() => {
      expect(app.state.getSnapshot().fileOperation.status).toBe('failed')
    })
    await app.run('file.save')
    await vi.waitFor(() => {
      expect(recentItems()).toMatchObject([{ id: 'recent:', disabled: true }])
    })
    select('recent:r1')
    expect(openRecentFile).toHaveBeenCalledExactlyOnceWith('r1')

    unmounts.pop()?.()
    expect(unsubscribe).toHaveBeenCalledOnce()
    run.mockClear()
    select('action:view.togglePreview')
    expect(run).not.toHaveBeenCalled()
  })

  it('PDF 出力のアイコンに i18n の読み上げ名を付ける', () => {
    const { element, status } = startApp()
    const button = pdfButton(element)

    expect(button.getAttribute('aria-label')).toBe('PDF に出力')
    expect(button.disabled).toBe(false)
    expect(status.textContent).toBe('')
  })

  it('ボタンを押すと AppApi を通して PDF を保存し、結果を表示する', async () => {
    const { app, element, saveBinary } = startApp()
    const button = pdfButton(element)

    button.click()
    await vi.waitFor(() => {
      expect(app.state.getSnapshot().pdfExport.status).toBe('succeeded')
    })
    await nextTick()

    expect(saveBinary).toHaveBeenCalledOnce()
    expect(element.querySelector('[aria-live="polite"]')?.textContent).toBe('PDF を saved.pdf に保存しました')
  })

  it('出力の間はボタンを押せず、進み具合を表示する', async () => {
    let finishExport: (data: Uint8Array<ArrayBuffer>) => void = () => undefined
    const exportPdf = vi.fn<ExportPdf>(
      () =>
        new Promise((resolve) => {
          finishExport = resolve
        }),
    )
    const { app, element, status } = startApp({ exportPdf })
    const button = pdfButton(element)

    button.click()
    await nextTick()
    expect(button.disabled).toBe(true)
    expect(status.textContent).toBe('PDF を出力しています')

    await vi.waitFor(() => {
      expect(exportPdf).toHaveBeenCalled()
    })
    finishExport(PDF_BYTES)
    await vi.waitFor(() => {
      expect(app.state.getSnapshot().pdfExport.status).toBe('succeeded')
    })
    await nextTick()
    expect(button.disabled).toBe(false)
  })

  it('失敗したらエラーコードから引いた文言を表示する', async () => {
    const exportPdf = vi.fn<ExportPdf>().mockRejectedValue({ code: 'COMPILE', message: '開発者向けの文' })
    const { app, element, status } = startApp({ exportPdf })
    const button = pdfButton(element)

    button.click()
    await vi.waitFor(() => {
      expect(app.state.getSnapshot().pdfExport.status).toBe('failed')
    })
    await nextTick()

    expect(status.textContent).toBe('組版に失敗しました')
  })

  it('AppApi を通してエディタを取り付け、取り外すとエディタも外す', () => {
    const app = createAppApi(
      {
        kind: 'web',
        capabilities: {
          documentFiles: false,
          images: false,
          overwriteSave: false,
          sameNamePdf: false,
          systemFonts: false,
          git: false,
          plugins: false,
        },
        openDocument: vi.fn(),
        saveDocument: vi.fn(),
        createAssetStore: vi.fn().mockResolvedValue({ id: 'assets' }),
        pickImage: vi.fn(),
        importImage: vi.fn(),
        readAsset: vi.fn(),
        listAssets: vi.fn(),
        setAssetsExcluded: vi.fn(),
        saveSameNamePdf: vi.fn(),
        saveBinary: vi.fn(),
        recentFiles: vi.fn().mockResolvedValue([]),
        openRecentFile: vi.fn(),
        getSettings: vi.fn().mockResolvedValue({
          locale: 'ja',
          theme: 'light',
          defaultMathSyntax: 'typst',
          viewMode: 'editor',
          splitRatio: 0.5,
          editorZoom: 100,
        }),
        setSettings: vi.fn().mockResolvedValue(undefined),
        setWindowTitle: vi.fn().mockResolvedValue(undefined),
        requestClose: vi.fn().mockResolvedValue(undefined),
        onBeforeClose: vi.fn().mockReturnValue(() => {}),
      },
      {
        open: vi.fn(),
        openDocument: vi.fn(),
        writeDocument: vi.fn(),
        openMathRenderer: vi.fn(),
        checkMath: vi.fn(),
        engineVersion: vi.fn(),
      },
    )
    const unmountEditor = vi.fn()
    const mountEditor = vi.spyOn(app, 'mountEditor').mockReturnValue(unmountEditor)
    const element = document.createElement('div')

    const unmount = bootstrap(app, element)
    expect(mountEditor).toHaveBeenCalledExactlyOnceWith(
      element.querySelector('.main-screen__editor'),
      expect.any(Function),
    )
    unmount()

    expect(unmountEditor).toHaveBeenCalledOnce()
  })

  it('取り外すと状態の購読をやめる', () => {
    const app = createAppApi(
      {
        kind: 'web',
        capabilities: {
          documentFiles: false,
          images: false,
          overwriteSave: false,
          sameNamePdf: false,
          systemFonts: false,
          git: false,
          plugins: false,
        },
        openDocument: vi.fn(),
        saveDocument: vi.fn(),
        createAssetStore: vi.fn().mockResolvedValue({ id: 'assets' }),
        pickImage: vi.fn(),
        importImage: vi.fn(),
        readAsset: vi.fn(),
        listAssets: vi.fn(),
        setAssetsExcluded: vi.fn(),
        saveSameNamePdf: vi.fn(),
        saveBinary: vi.fn(),
        recentFiles: vi.fn().mockResolvedValue([]),
        openRecentFile: vi.fn(),
        getSettings: vi.fn().mockResolvedValue({
          locale: 'ja',
          theme: 'light',
          defaultMathSyntax: 'typst',
          viewMode: 'editor',
          splitRatio: 0.5,
          editorZoom: 100,
        }),
        setSettings: vi.fn().mockResolvedValue(undefined),
        setWindowTitle: vi.fn().mockResolvedValue(undefined),
        requestClose: vi.fn().mockResolvedValue(undefined),
        onBeforeClose: vi.fn().mockReturnValue(() => {}),
      },
      {
        open: vi.fn(),
        openDocument: vi.fn(),
        writeDocument: vi.fn(),
        openMathRenderer: vi.fn(),
        checkMath: vi.fn(),
        engineVersion: vi.fn(),
      },
    )
    const unsubscribe = vi.fn()
    const subscribe = vi.spyOn(app.state, 'subscribe').mockReturnValue(unsubscribe)
    const element = document.createElement('div')

    const unmount = bootstrap(app, element)
    expect(subscribe).toHaveBeenCalledOnce()
    unmount()

    expect(unsubscribe).toHaveBeenCalledOnce()
  })
})
