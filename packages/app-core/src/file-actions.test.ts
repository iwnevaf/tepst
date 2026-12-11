// 初版: Codex / Sol 6 / 2026-11-17 (#117)
// 文書ファイル Action の手順と、開いた文書の基準を確かめる。
// @vitest-environment happy-dom
import { createBlockId } from '@tepst/editor-core'
import { DEFAULT_APP_SETTINGS } from '@tepst/platform'
import { describe, expect, it, vi } from 'vitest'

import { version } from '../package.json'
import { createAppApi } from './app-api'
import { SAMPLE_DOCUMENT } from './test-document'

import type {
  AssetStoreHandle,
  DocumentFile,
  EngineApi,
  EngineSession,
  FileHandle,
  OpenedFile,
  PlatformApi,
  TepstDocument,
} from '@tepst/platform'

const HANDLE: FileHandle = { id: 'opaque', name: 'sample.tepst' }
const ASSETS: AssetStoreHandle = { id: 'assets' }
const SIGNS: OpenedFile['signs'] = {
  hasBom: false,
  unmarkedIds: 1,
  invalidIds: 0,
  duplicateIds: 0,
  canonical: 'mismatched',
  detected: true,
}

const fixture = (
  open: EngineApi['open'] = vi.fn(),
  kind: PlatformApi['kind'] = 'electron',
  associatedFiles?: PlatformApi['associatedFiles'],
) => {
  let file: TepstDocument = SAMPLE_DOCUMENT
  let beforeCloseHandler: (() => boolean | Promise<boolean>) | undefined
  const recentList = [{ id: 'recent-1', name: 'sample.tepst', openedAt: '2026-11-19T00:00:00Z' }]
  const openDocument = vi.fn<PlatformApi['openDocument']>(() =>
    Promise.resolve({
      document: file,
      handle: HANDLE,
      assets: ASSETS,
      signs: SIGNS,
    }),
  )
  const saveDocument = vi.fn<PlatformApi['saveDocument']>((data: DocumentFile) => {
    file = data.document
    return Promise.resolve(HANDLE)
  })
  const createAssetStore = vi
    .fn<PlatformApi['createAssetStore']>()
    .mockImplementation(() => Promise.resolve({ id: `new-${String(createAssetStore.mock.calls.length)}` }))
  const recentFiles = vi.fn<PlatformApi['recentFiles']>().mockResolvedValue(recentList)
  const openRecentFile = vi.fn<PlatformApi['openRecentFile']>(() =>
    Promise.resolve({
      document: file,
      handle: HANDLE,
      assets: ASSETS,
      signs: { ...SIGNS, detected: false },
    }),
  )
  const getSettings = vi.fn<PlatformApi['getSettings']>().mockResolvedValue({
    locale: 'en',
    theme: 'dark',
    defaultMathSyntax: 'latex',
    viewMode: 'editor',
    splitRatio: 0.5,
    editorZoom: 100,
    defaultDocumentSettings: DEFAULT_APP_SETTINGS.defaultDocumentSettings,
    documentSettingsDialogItems: DEFAULT_APP_SETTINGS.documentSettingsDialogItems,
  })
  const setSettings = vi.fn<PlatformApi['setSettings']>().mockResolvedValue()
  const setWindowTitle = vi.fn<PlatformApi['setWindowTitle']>().mockResolvedValue()
  const requestClose = vi.fn<PlatformApi['requestClose']>().mockImplementation(async () => {
    await beforeCloseHandler?.()
  })
  const unsubscribeBeforeClose = vi.fn()
  const onBeforeClose = vi.fn<PlatformApi['onBeforeClose']>((handler) => {
    beforeCloseHandler = handler
    return unsubscribeBeforeClose
  })
  const platform: PlatformApi = {
    kind,
    capabilities: {
      documentFiles: kind !== 'web',
      images: kind !== 'web',
      overwriteSave: kind !== 'web',
      sameNamePdf: false,
      systemFonts: false,
      git: false,
      plugins: false,
    },
    openDocument,
    ...(associatedFiles === undefined ? {} : { associatedFiles }),
    saveDocument,
    createAssetStore,
    pickImage: vi.fn(),
    importImage: vi.fn(),
    readAsset: vi.fn(),
    listAssets: vi.fn(),
    setAssetsExcluded: vi.fn(),
    saveSameNamePdf: vi.fn(),
    saveBinary: vi.fn(),
    recentFiles,
    openRecentFile,
    getSettings,
    setSettings,
    setWindowTitle,
    requestClose,
    onBeforeClose,
  }
  const app = createAppApi(platform, {
    open,
    openDocument: vi.fn(),
    writeDocument: vi.fn(),
    openMathRenderer: vi.fn(),
    engineVersion: vi.fn(),
    checkMath: vi.fn(),
  })
  return {
    app,
    openDocument,
    saveDocument,
    createAssetStore,
    recentFiles,
    openRecentFile,
    getSettings,
    setSettings,
    setWindowTitle,
    requestClose,
    unsubscribeBeforeClose,
    triggerBeforeClose: () => Promise.resolve(beforeCloseHandler?.() ?? true),
  }
}

/** エディタに文字を打つ（Tiptap の command を DOM の参照から呼ぶ。app-core は Tiptap を import しない） */
const typeText = (host: HTMLElement, text: string): void => {
  host
    .querySelector<HTMLElement & { editor?: { commands: { insertContent: (value: string) => boolean } } }>(
      '.ProseMirror',
    )
    ?.editor?.commands.insertContent(text)
}

describe('ファイル Action', () => {
  it('新しい文書の置き場は初めての保存で作り、上書きでも使い続け、次の新しい文書では作り直す', async () => {
    const session: EngineSession = {
      check: (_doc, { generation }) =>
        Promise.resolve({ generation, diagnostics: [], elapsedMs: 1, pageCount: 1, usedAssets: [] }),
      close: () => Promise.resolve(),
      preview: vi.fn(),
      exportPdf: vi.fn(),
    }
    const open = vi.fn<EngineApi['open']>().mockResolvedValue(session)
    const { app, saveDocument, createAssetStore } = fixture(open)
    await vi.waitFor(() => {
      expect(app.state.getSnapshot()).toMatchObject({ isSettingsReady: true, typesetting: { isStale: false } })
    })
    const before = open.mock.calls.length
    expect(createAssetStore).not.toHaveBeenCalled()

    await app.run('file.save')
    await app.run('file.save')
    expect(saveDocument.mock.calls.map(([{ assets }, target]) => [assets.id, target])).toEqual([
      ['new-1', undefined],
      ['new-1', HANDLE],
    ])
    // 置き場ができたら、その画像を読むセッションに開き直す
    await vi.waitFor(() => {
      expect(open.mock.calls.slice(before)).toEqual([[{ assets: { id: 'new-1' } }]])
    })

    await app.run('file.new')
    await app.run('file.save')
    expect(saveDocument.mock.lastCall?.[0].assets.id).toBe('new-2')
    expect(createAssetStore).toHaveBeenCalledTimes(2)
    await app.dispose()
  })

  it('新規文書に一意な文書 ID を付け、名前を付けて保存しても保持する', async () => {
    const { app, saveDocument } = fixture()
    try {
      await app.run('file.save')
      await app.run('file.saveAs')
      await app.run('file.new')
      await app.run('file.save')

      const [first, renamed, second] = saveDocument.mock.calls.map(([input]) => input.document.meta.docId)
      expect(first).toMatch(/^[0-9a-f]{32}$/)
      expect(renamed).toBe(first)
      expect(second).toMatch(/^[0-9a-f]{32}$/)
      expect(second).not.toBe(first)
    } finally {
      await app.dispose()
    }
  })

  it('置き場を作れなければ保存の失敗にし、次の保存で作り直す', async () => {
    const { app, saveDocument, createAssetStore } = fixture()
    createAssetStore.mockRejectedValueOnce({ code: 'IO', message: '作れません' })

    await app.run('file.save')
    expect(saveDocument).not.toHaveBeenCalled()
    expect(app.state.getSnapshot().fileOperation).toEqual({ status: 'failed', errorCode: 'IO', operation: 'save' })

    await app.run('file.save')
    expect(saveDocument).toHaveBeenCalledOnce()
    await app.dispose()
  })

  it('保存をキャンセルした文書の置き場を、次の保存でも使う', async () => {
    const { app, saveDocument, createAssetStore } = fixture()
    saveDocument.mockResolvedValueOnce(null)

    await app.run('file.save')
    await app.run('file.save')
    expect(saveDocument.mock.calls.map(([{ assets }]) => assets.id)).toEqual(['new-1', 'new-1'])
    expect(createAssetStore).toHaveBeenCalledOnce()
    await app.dispose()
  })

  it('起動時の関連付けから文書を開き、一時的な購読を解除する', async () => {
    const openNext = vi
      .fn()
      .mockResolvedValue({ document: SAMPLE_DOCUMENT, handle: HANDLE, assets: ASSETS, signs: SIGNS })
    const unsubscribe = vi.fn()
    const { app, openDocument } = fixture(undefined, 'electron', {
      openNext,
      subscribe: (listener) => {
        listener()
        return unsubscribe
      },
    })
    await vi.waitFor(() => {
      expect(app.state.getSnapshot().document.fileName).toBe(HANDLE.name)
    })
    expect(openDocument).not.toHaveBeenCalled()
    expect(openNext).toHaveBeenCalledTimes(1)
    await app.dispose()
    expect(unsubscribe).toHaveBeenCalledTimes(1)
  })

  it('関連付けが続けて届いたとき、破棄確認を上書きせず、取り消しても後続を受け付ける', async () => {
    let notifyPending = (): void => undefined
    const openNext = vi
      .fn()
      .mockResolvedValueOnce({ document: SAMPLE_DOCUMENT, handle: HANDLE, assets: ASSETS, signs: SIGNS })
      .mockResolvedValueOnce({
        document: SAMPLE_DOCUMENT,
        handle: { ...HANDLE, name: 'next.tepst' },
        assets: ASSETS,
        signs: SIGNS,
      })
    const { app } = fixture(undefined, 'electron', {
      openNext,
      subscribe: (listener) => {
        notifyPending = listener
        return vi.fn()
      },
    })
    const host = document.createElement('div')
    document.body.append(host)
    app.mountEditor(host)
    typeText(host, '未保存の編集')
    notifyPending()
    await vi.waitFor(() => {
      expect(app.state.getSnapshot().dialog).toBe('discard')
    })
    notifyPending()
    await Promise.resolve()
    expect(openNext).toHaveBeenCalledTimes(1)
    expect(app.state.getSnapshot().document.fileName).toBeNull()
    await app.run('view.closeDialog')
    expect(app.state.getSnapshot().document.isDirty).toBe(true)
    await vi.waitFor(() => {
      expect(app.state.getSnapshot().dialog).toBe('discard')
    })
    await app.run('file.confirmDiscard')
    expect(app.state.getSnapshot().document.fileName).toBe('next.tepst')
    expect(openNext).toHaveBeenCalledTimes(2)
    await app.dispose()
    host.remove()
  })

  it('後続の関連付けを続けて処理しても、開けなかったことを通知に残す', async () => {
    let notifyPending = (): void => undefined
    const openNext = vi
      .fn<NonNullable<PlatformApi['associatedFiles']>['openNext']>()
      .mockImplementationOnce(() => {
        // ネイティブ側は、キューに次の文書があれば今回の読み込み中に通知する。
        notifyPending()
        return Promise.reject(Object.assign(new Error('文書を開けませんでした'), { code: 'IO' }))
      })
      .mockResolvedValueOnce({ document: SAMPLE_DOCUMENT, handle: HANDLE, assets: ASSETS, signs: SIGNS })
    const { app } = fixture(undefined, 'electron', {
      openNext,
      subscribe: (listener) => {
        notifyPending = listener
        return vi.fn()
      },
    })
    notifyPending()
    await vi.waitFor(() => {
      expect(app.state.getSnapshot().document.fileName).toBe(HANDLE.name)
    })
    expect(openNext).toHaveBeenCalledTimes(2)
    expect(app.state.getSnapshot().notifications).toContainEqual(
      expect.objectContaining({ kind: 'operationFailed', operation: 'open', errorCode: 'IO' }),
    )
    await app.dispose()
  })
  it('新規文書に Rust の既定値・現在の作成日時・印付き id を使う', async () => {
    const { app, saveDocument } = fixture()
    await app.run('file.new')
    expect(app.state.getSnapshot().document.isDirty).toBe(false)
    await app.run('file.save')
    const saved = saveDocument.mock.calls[0]?.[0].document
    expect(saved?.body).toEqual([]) // 空の編集段落は保存時に落とす
    expect(saved?.settings.page.paper).toBe('a4')
    expect(saved?.meta.generator).toBe(`tepst/${version}`)
    expect(Date.parse(saved?.meta.createdAt ?? '')).not.toBeNaN()
    expect(app.state.getSnapshot().document.isDirty).toBe(false)
  })

  it('編集済み本文とメタを保存し、再オープン後の保存でも保持する', async () => {
    const { app, saveDocument } = fixture()
    await app.run('file.open')
    const host = document.createElement('div')
    document.body.append(host)
    const detach = app.mountEditor(host)
    const editor = host.querySelector<HTMLElement & { editor?: { commands: { selectAll: () => boolean } } }>(
      '.ProseMirror',
    )?.editor
    editor?.commands.selectAll()
    await app.run('edit.toggleBold')
    await app.run('file.save')
    const saved = saveDocument.mock.calls[0]?.[0].document
    expect(saved?.body).toEqual([
      { ...SAMPLE_DOCUMENT.body[0], children: [{ type: 'text', text: 'こんにちは、Tepst。', marks: ['bold'] }] },
    ])
    expect(saved?.meta).toEqual(SAMPLE_DOCUMENT.meta)
    await app.run('file.open')
    await app.run('file.save')
    expect(saveDocument.mock.calls[1]?.[0].document).toEqual(saved)
    expect(saveDocument.mock.calls[1]?.[1]).toEqual(HANDLE)
    detach()
    host.remove()
  })

  it('開いて修復した id は未保存にせず、外部ツール通知を開くたび一度表示する', async () => {
    const { app } = fixture()
    await app.run('file.open')
    expect(app.state.getSnapshot().document).toMatchObject({ fileName: 'sample.tepst', isDirty: false })
    const first = app.state.getSnapshot().notifications[0]
    expect(first).toMatchObject({ severity: 'warning', kind: 'externalTool' })
    if (first === undefined) throw new Error('外部ツールの通知がありません')
    await app.run('notification.dismiss', first.id)
    expect(app.state.getSnapshot().notifications).toEqual([])
    await app.run('file.open')
    const second = app.state.getSnapshot().notifications[0]
    expect(second).toMatchObject({ severity: 'warning', kind: 'externalTool' })
    expect(second?.id).not.toBe(first.id)
    await app.run('notification.dismiss', first.id)
    expect(app.state.getSnapshot().notifications).toEqual([second])
  })

  it('修復済み id と正規形でない空段落をエディタに開いても未保存にしない', async () => {
    const { app, openDocument } = fixture()
    const repaired = {
      ...SAMPLE_DOCUMENT,
      body: [
        {
          type: 'paragraph' as const,
          id: createBlockId(),
          children: [{ type: 'text' as const, text: '修復後', marks: [] }],
        },
        { type: 'paragraph' as const, id: createBlockId(), children: [] },
      ],
    }
    openDocument.mockResolvedValueOnce({ document: repaired, handle: HANDLE, assets: ASSETS, signs: SIGNS })
    const host = document.createElement('div')
    document.body.append(host)
    const detach = app.mountEditor(host)
    await app.run('file.open')
    await new Promise((resolve) => {
      setTimeout(resolve, 200)
    })
    expect(app.state.getSnapshot().document.isDirty).toBe(false)
    await app.run('file.save')
    expect(app.state.getSnapshot().document.isDirty).toBe(false)
    detach()
    host.remove()
  })

  it('保存と開くの失敗後も未保存文書と操作可能な状態を保つ', async () => {
    const { app, openDocument, saveDocument } = fixture()
    const host = document.createElement('div')
    document.body.append(host)
    const detach = app.mountEditor(host)
    // 最初の文書は空の段落 1 つなので、文字を打って未保存にする
    typeText(host, '編集')
    saveDocument.mockRejectedValueOnce({ code: 'IO', message: '書けません' })
    await app.run('file.save')
    expect(app.state.getSnapshot().fileOperation).toEqual({ status: 'failed', errorCode: 'IO', operation: 'save' })
    expect(app.state.getSnapshot().notifications).toMatchObject([
      { severity: 'error', kind: 'operationFailed', operation: 'save', errorCode: 'IO' },
    ])
    expect(app.state.getSnapshot().document.isDirty).toBe(true)
    expect(app.describe('file.save').canRun).toBe(true)
    await app.run('file.save')
    expect(app.state.getSnapshot().document.isDirty).toBe(false)
    openDocument.mockRejectedValueOnce({ code: 'IO', message: '読めません' })
    await app.run('file.open')
    expect(app.state.getSnapshot().fileOperation).toEqual({ status: 'failed', errorCode: 'IO', operation: 'open' })
    expect(app.describe('file.open').canRun).toBe(true)
    await app.run('file.open')
    expect(app.state.getSnapshot().document.isDirty).toBe(false)
    detach()
    host.remove()
  })

  it('保存中は開く操作を拒否し、名前を付けて保存には target を渡さない', async () => {
    const { app, openDocument, saveDocument } = fixture()
    let finish: ((handle: FileHandle) => void) | undefined
    saveDocument.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finish = resolve
        }),
    )
    const saving = app.run('file.saveAs')
    expect(app.describe('file.open').canRun).toBe(false)
    await app.run('file.open')
    expect(openDocument).not.toHaveBeenCalled()
    // 書き出しは、置き場を作ってから始まる
    await vi.waitFor(() => {
      expect(saveDocument).toHaveBeenCalledOnce()
    })
    finish?.(HANDLE)
    await saving
    expect(saveDocument.mock.calls[0]?.[1]).toBeUndefined()
    expect(app.state.getSnapshot().document.fileName).toBe('sample.tepst')
  })

  it('裏の組版は開いた文書の置き場の画像を読み、名前を付けて保存の後も読み続け、新規文書では置き場を渡さない', async () => {
    const destination = { id: 'destination', name: 'renamed.tepst' }
    const figure = { type: 'figure' as const, id: createBlockId(), asset: 'assets/sample.png', caption: [] }
    const documentWithImage = { ...SAMPLE_DOCUMENT, body: [figure] }
    const missingImage = { severity: 'error' as const, message: '画像が見つかりません', hints: [] }
    const close = vi.fn<EngineSession['close']>().mockResolvedValue()
    const open = vi.fn<EngineApi['open']>((init) =>
      Promise.resolve({
        check: (doc, { generation }) => {
          const hasImage = doc.body.some((block) => block.type === 'figure' && block.asset === figure.asset)
          const isMissing = hasImage && init?.assets === undefined
          return Promise.resolve({
            generation,
            diagnostics: isMissing ? [missingImage] : [],
            elapsedMs: 1,
            ...(isMissing ? {} : { pageCount: 1 }),
          })
        },
        close,
        preview: vi.fn(),
        exportPdf: vi.fn(),
      }),
    )
    const { app, openDocument, saveDocument, createAssetStore } = fixture(open)
    const expectChecked = () =>
      vi.waitFor(() => {
        expect(app.state.getSnapshot().typesetting).toMatchObject({ diagnostics: [], pageCount: 1, isStale: false })
      })
    try {
      await expectChecked()
      openDocument.mockResolvedValueOnce({ document: documentWithImage, handle: HANDLE, assets: ASSETS, signs: SIGNS })
      await app.run('file.open')
      await expectChecked()
      expect(open.mock.calls).toEqual([[], [{ assets: ASSETS }]])
      expect(close).toHaveBeenCalledOnce()

      // 置き場は文書のものなので、名前を付けて保存でファイルが替わっても、同じ置き場を渡し、セッションを開き直さない。
      const openedTypesetting = app.state.getSnapshot().typesetting
      saveDocument.mockResolvedValueOnce(destination)
      await app.run('file.saveAs')
      expect(saveDocument).toHaveBeenLastCalledWith(expect.objectContaining({ assets: ASSETS }), undefined)
      saveDocument.mockResolvedValueOnce({ ...destination })
      await app.run('file.save')
      expect(saveDocument).toHaveBeenLastCalledWith(expect.objectContaining({ assets: ASSETS }), destination)
      expect(app.state.getSnapshot().document.fileName).toBe(destination.name)
      expect(app.state.getSnapshot().typesetting).toBe(openedTypesetting)
      expect(createAssetStore).not.toHaveBeenCalled()
      expect(open).toHaveBeenCalledTimes(2)
      expect(close).toHaveBeenCalledOnce()

      await app.run('file.new')
      await expectChecked()
      expect(open.mock.calls).toEqual([[], [{ assets: ASSETS }], []])
      expect(close).toHaveBeenCalledTimes(2)
    } finally {
      await app.dispose()
    }
    expect(close).toHaveBeenCalledTimes(3)
  })

  it('セッションの準備に失敗した後の初回保存では、作った置き場で開き直す', async () => {
    const open = vi
      .fn<EngineApi['open']>()
      .mockRejectedValueOnce({ code: 'IO', message: 'failed' })
      .mockResolvedValue({
        check: (_doc, { generation }) => Promise.resolve({ generation, diagnostics: [], pageCount: 1, elapsedMs: 1 }),
        close: vi.fn(),
        preview: vi.fn(),
        exportPdf: vi.fn(),
      })
    const { app } = fixture(open)
    try {
      await vi.waitFor(() => {
        expect(app.state.getSnapshot().typesetting.errorCode).toBe('IO')
      })
      await app.run('file.save')
      await vi.waitFor(() => {
        expect(app.state.getSnapshot().typesetting).toMatchObject({ errorCode: null, pageCount: 1 })
      })
      expect(open.mock.calls).toEqual([[], [{ assets: { id: 'new-1' } }]])
    } finally {
      await app.dispose()
    }
  })

  it('ファイル選択を待つ間に編集したら、読み込み前に破棄を確認する', async () => {
    const { app, openDocument } = fixture()
    let finish: ((opened: OpenedFile) => void) | undefined
    openDocument.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finish = resolve
        }),
    )
    const host = document.createElement('div')
    document.body.append(host)
    const detach = app.mountEditor(host)
    const opening = app.run('file.open')
    // 最初の文書は空の段落 1 つなので、文字を打って未保存にする
    typeText(host, '編集')
    finish?.({ document: SAMPLE_DOCUMENT, handle: HANDLE, assets: ASSETS, signs: SIGNS })
    await opening
    expect(app.state.getSnapshot().dialog).toBe('discard')
    expect(app.state.getSnapshot().document.isDirty).toBe(true)
    await app.run('file.confirmDiscard')
    expect(openDocument).toHaveBeenCalledOnce()
    expect(app.state.getSnapshot().document.isDirty).toBe(false)
    expect(document.activeElement).toBe(host.querySelector('.ProseMirror'))
    detach()
    host.remove()
  })

  it('未保存の変更を破棄する前に確認し、キャンセルでは文書を保つ', async () => {
    const { app, openDocument } = fixture()
    const host = document.createElement('div')
    document.body.append(host)
    const detach = app.mountEditor(host)
    // 最初の文書は空の段落 1 つなので、文字を打って未保存にする
    typeText(host, '編集')
    await app.run('file.open')
    // 開く直前の flush が debounce 中の編集を確定する。
    expect(app.state.getSnapshot().document.isDirty).toBe(true)
    expect(app.state.getSnapshot().dialog).toBe('discard')
    expect(openDocument).not.toHaveBeenCalled()
    await app.run('view.closeDialog')
    expect(app.state.getSnapshot().document.isDirty).toBe(true)
    await app.run('file.open')
    await app.run('file.confirmDiscard')
    expect(openDocument).toHaveBeenCalledOnce()
    expect(app.state.getSnapshot().document.isDirty).toBe(false)
    detach()
    host.remove()
  })

  it('起動時に設定と最近使ったファイルを読み込み、最近使ったファイルを開ける', async () => {
    const { app, openRecentFile } = fixture()
    await vi.waitFor(() => {
      expect(app.state.getSnapshot().settings.theme).toBe('dark')
      expect(app.state.getSnapshot().recentFiles).toHaveLength(1)
    })

    await app.run('file.openRecent', 'recent-1')
    expect(openRecentFile).toHaveBeenCalledWith('recent-1')
    expect(app.state.getSnapshot().document.fileName).toBe('sample.tepst')
  })

  it('未保存で閉じるときは確認ダイアログを出し、キャンセルで取り消し、破棄で閉じるを許可する', async () => {
    const { app, triggerBeforeClose, requestClose, unsubscribeBeforeClose } = fixture()
    const host = document.createElement('div')
    document.body.append(host)
    const detach = app.mountEditor(host)

    // 未編集ならそのまま閉じるを許可する
    await expect(triggerBeforeClose()).resolves.toBe(true)
    expect(app.state.getSnapshot().dialog).toBeNull()

    // 編集して未保存にする
    typeText(host, '未保存の編集')
    const closePromise = triggerBeforeClose()
    expect(app.state.getSnapshot().document.isDirty).toBe(true)
    expect(app.state.getSnapshot().dialog).toBe('discard')

    // キャンセルすると false が返って閉じない
    await app.run('view.closeDialog')
    await expect(closePromise).resolves.toBe(false)
    expect(app.state.getSnapshot().dialog).toBeNull()

    // もう一度閉じて、破棄を選ぶと true が返って閉じる
    const secondClose = triggerBeforeClose()
    expect(app.state.getSnapshot().dialog).toBe('discard')
    await app.run('file.confirmDiscard')
    await expect(secondClose).resolves.toBe(true)

    // file.close はデスクトップで requestClose を呼ぶ（未保存なので確認ダイアログが出る）
    const closeAction = app.run('file.close')
    expect(requestClose).toHaveBeenCalledOnce()
    expect(app.state.getSnapshot().dialog).toBe('discard')
    await app.run('file.confirmDiscard')
    await closeAction

    await app.dispose()
    expect(unsubscribeBeforeClose).toHaveBeenCalledOnce()
    detach()
    host.remove()
  })

  it.each([false, true])('デスクトップでは保留中の設定保存を待って閉じる (未保存文書 %s)', async (isDirty) => {
    const { app, setSettings, triggerBeforeClose } = fixture()
    const host = document.createElement('div')
    document.body.append(host)
    const detach = app.mountEditor(host)
    if (isDirty) typeText(host, '未保存の編集')

    let finishFirst = (): void => {}
    let finishSecond = (): void => {}
    setSettings
      .mockImplementationOnce(
        () =>
          new Promise<void>((resolve) => {
            finishFirst = resolve
          }),
      )
      .mockImplementationOnce(
        () =>
          new Promise<void>((resolve) => {
            finishSecond = resolve
          }),
      )
    await app.run('view.openSettings')
    const first = app.run('view.updatePreferences', { defaultMathSyntax: 'typst' })
    const second = app.run('view.updatePreferences', { theme: 'light' })
    await app.run('view.closeDialog')

    const closed = vi.fn()
    const close = (async () => {
      closed(await triggerBeforeClose())
    })()
    const confirmation = isDirty ? app.run('file.confirmDiscard') : undefined
    expect(setSettings).toHaveBeenCalledExactlyOnceWith({ defaultMathSyntax: 'typst' })
    expect(closed).not.toHaveBeenCalled()

    finishFirst()
    await first
    await expect.poll(() => setSettings.mock.calls.length).toBe(2)
    expect(setSettings).toHaveBeenLastCalledWith({ theme: 'light' })
    expect(closed).not.toHaveBeenCalled()

    finishSecond()
    await Promise.all([second, close, confirmation])
    expect(closed).toHaveBeenCalledExactlyOnceWith(true)
    await app.dispose()
    detach()
    host.remove()
  })

  it('Web 版の file.close は未保存の確認を経て新しい無題の文書に戻す', async () => {
    const { app, requestClose } = fixture(vi.fn(), 'web')
    const host = document.createElement('div')
    document.body.append(host)
    const detach = app.mountEditor(host)
    typeText(host, '未保存')

    await app.run('file.close')
    expect(requestClose).not.toHaveBeenCalled()
    expect(app.state.getSnapshot().dialog).toBe('discard')

    await app.run('file.confirmDiscard')
    expect(app.state.getSnapshot().document.isDirty).toBe(false)
    expect(app.state.getSnapshot().document.fileName).toBeNull()
    detach()
    host.remove()
  })

  it('別の確認ダイアログ表示中に onBeforeClose が来ても pendingDiscard を上書きしない', async () => {
    const { app, triggerBeforeClose } = fixture()
    const host = document.createElement('div')
    document.body.append(host)
    const detach = app.mountEditor(host)
    typeText(host, '未保存の編集')

    // 新規作成の破棄確認ダイアログを開く
    await app.run('file.new')
    expect(app.state.getSnapshot().dialog).toBe('discard')

    // その最中にウィンドウを閉じる要求が来ても即座に拒否され、既存の確認ダイアログを上書きしない
    await expect(triggerBeforeClose()).resolves.toBe(false)
    expect(app.state.getSnapshot().dialog).toBe('discard')

    // 「変更を破棄」を押すと新規作成が実行され、新しい無題の文書になる
    await app.run('file.confirmDiscard')
    expect(app.state.getSnapshot().document.isDirty).toBe(false)
    expect(app.state.getSnapshot().dialog).toBeNull()
    detach()
    host.remove()
  })
})
