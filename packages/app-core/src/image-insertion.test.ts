// 初版: Claude Code / Opus 5.5 / 2026-12-02 (#492)
// @vitest-environment happy-dom
import { DEFAULT_APP_SETTINGS } from '@tepst/platform'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { MAX_IMAGE_FILE_BYTES, createAppApi } from './app-api'
import { SAMPLE_DOCUMENT } from './test-document'

import type { Unsubscribe } from './store'
import type {
  AssetStoreHandle,
  EngineApi,
  EngineSession,
  OpenedFile,
  PickedAsset,
  PlatformApi,
  TepstDocument,
} from '@tepst/platform'

interface TestEditor {
  readonly commands: {
    readonly setTextSelection: (position: number) => boolean
  }
}

const isTestEditor = (value: unknown): value is TestEditor =>
  typeof value === 'object' && value !== null && 'commands' in value

const PARAGRAPH_ID = '019a3000-0000-7000-8000-000000000031'
const OPENED_STORE: AssetStoreHandle = { id: 'opened-assets' }
const NEW_STORE: AssetStoreHandle = { id: 'new-assets' }
const PICKED: PickedAsset = { id: 'assets/cat.png' }

const OPENED: OpenedFile = {
  document: {
    ...SAMPLE_DOCUMENT,
    body: [{ type: 'paragraph', id: PARAGRAPH_ID, children: [{ type: 'text', text: 'abc' }] }],
  },
  handle: { id: 'opaque', name: 'image.tepst' },
  assets: OPENED_STORE,
  signs: { hasBom: false, unmarkedIds: 0, invalidIds: 0, duplicateIds: 0, canonical: 'matched', detected: false },
}

const deferred = <T>() => {
  let resolve: (value: T) => void = () => undefined
  let reject: (reason: unknown) => void = () => undefined
  const promise = new Promise<T>((onResolve, onReject) => {
    resolve = onResolve
    reject = onReject
  })
  return { promise, resolve, reject }
}

const unmounts: Unsubscribe[] = []

const createFixture = async ({ hasImages = true }: { readonly hasImages?: boolean } = {}) => {
  const saved: { document: TepstDocument; assets: AssetStoreHandle }[] = []
  const session: EngineSession = {
    preview: vi.fn(),
    check: vi.fn<EngineSession['check']>((_document, { generation }) =>
      Promise.resolve({ generation, pageCount: 1, diagnostics: [], elapsedMs: 1 }),
    ),
    exportPdf: vi.fn(),
    close: vi.fn<EngineSession['close']>().mockResolvedValue(),
  }
  const engine: EngineApi = {
    openDocument: vi.fn(),
    writeDocument: vi.fn(),
    open: vi.fn<EngineApi['open']>().mockResolvedValue(session),
    openMathRenderer: vi.fn<EngineApi['openMathRenderer']>().mockResolvedValue({
      render: vi.fn(),
      close: vi.fn().mockResolvedValue(undefined),
    }),
    engineVersion: vi.fn(),
    checkMath: vi.fn(),
  }
  const pickImage = vi.fn<PlatformApi['pickImage']>().mockResolvedValue(PICKED)
  const createAssetStore = vi.fn<PlatformApi['createAssetStore']>().mockResolvedValue(NEW_STORE)
  // 取り込んだバイト列の中身（テストのファイルの名前）を、ID にする
  const importImage = vi.fn<PlatformApi['importImage']>((_store, data) =>
    Promise.resolve({ id: `assets/${new TextDecoder().decode(data)}` }),
  )
  const platform: PlatformApi = {
    kind: hasImages ? 'electron' : 'web',
    capabilities: {
      documentFiles: hasImages,
      images: hasImages,
      overwriteSave: hasImages,
      sameNamePdf: false,
      systemFonts: false,
      git: false,
      plugins: false,
    },
    openDocument: vi.fn<PlatformApi['openDocument']>().mockResolvedValue(OPENED),
    saveDocument: vi.fn<PlatformApi['saveDocument']>((file) => {
      saved.push({ document: file.document, assets: file.assets })
      return Promise.resolve({ id: 'saved', name: 'saved.tepst' })
    }),
    createAssetStore,
    pickImage,
    importImage,
    // 表示の画像は読めない（「画像がありません」の文言を確かめる）
    readAsset: vi.fn<PlatformApi['readAsset']>().mockRejectedValue({ code: 'IO', message: 'x' }),
    listAssets: vi.fn(),
    setAssetsExcluded: vi.fn(),
    saveSameNamePdf: vi.fn(),
    saveBinary: vi.fn(),
    recentFiles: vi.fn<PlatformApi['recentFiles']>().mockResolvedValue([]),
    openRecentFile: vi.fn(),
    getSettings: vi.fn<PlatformApi['getSettings']>().mockResolvedValue({ ...DEFAULT_APP_SETTINGS }),
    setSettings: vi.fn<PlatformApi['setSettings']>().mockResolvedValue(),
    setWindowTitle: vi.fn<PlatformApi['setWindowTitle']>().mockResolvedValue(),
    requestClose: vi.fn<PlatformApi['requestClose']>().mockResolvedValue(),
    onBeforeClose: vi.fn<PlatformApi['onBeforeClose']>(() => () => {}),
  }
  const app = createAppApi(platform, engine)
  const element = document.createElement('div')
  document.body.append(element)
  const unmount = app.mountEditor(element)
  unmounts.push(unmount)
  const editor = (): TestEditor => {
    const value: unknown = Reflect.get(element.querySelector('.ProseMirror') ?? {}, 'editor')
    if (!isTestEditor(value)) throw new TypeError('エディタが取り付けられていない')
    return value
  }
  // 設定を読み終えるまでは挿入できない（白紙の文書を作り直すことがあるため）
  expect(app.describe('insert.image').canRun).toBe(false)
  await vi.waitFor(() => {
    expect(app.state.getSnapshot().isSettingsReady).toBe(true)
  })
  return { app, element, editor, unmount, saved, pickImage, createAssetStore, importImage }
}

/** 保存した文書の図（ID は生成されるので形だけ見る） */
const figuresOf = (document: TepstDocument | undefined) => document?.body.filter((block) => block.type === 'figure')

afterEach(async () => {
  while (unmounts.length > 0) unmounts.pop()?.()
  document.body.innerHTML = ''
  await Promise.resolve()
})

describe('画像の挿入（insert.image。#492）', () => {
  it('未保存の新しい文書では置き場を作って取り込み、幅 50%・中央・キャプション無しの図を入れる。Undo の 1 段になる', async () => {
    const f = await createFixture()
    expect(f.app.describe('insert.image')).toMatchObject({ labelKey: 'menu.insert.image', canRun: true })

    await f.app.run('insert.image')
    expect(f.createAssetStore).toHaveBeenCalledOnce()
    expect(f.pickImage).toHaveBeenCalledExactlyOnceWith(NEW_STORE)
    expect(f.app.state.getSnapshot().document).toMatchObject({ isDirty: true, canUndo: true })
    // ステータスバーの表示（ファイル操作）は替えない
    expect(f.app.state.getSnapshot().fileOperation).toEqual({ status: 'idle' })

    await f.app.run('file.saveAs')
    expect(f.saved.at(-1)?.assets).toEqual(NEW_STORE)
    expect(figuresOf(f.saved.at(-1)?.document)).toEqual([
      { type: 'figure', id: expect.any(String) as string, asset: PICKED.id, width: '50%', caption: [] },
    ])

    await f.app.run('edit.undo')
    await f.app.run('file.save')
    expect(figuresOf(f.saved.at(-1)?.document)).toEqual([])
  })

  it('開いた文書では、その置き場に取り込み、今の選択位置に入れる', async () => {
    const f = await createFixture()
    await f.app.run('file.open')
    // 段落 `abc` の末尾
    expect(f.editor().commands.setTextSelection(4)).toBe(true)

    await f.app.run('insert.image')
    expect(f.createAssetStore).not.toHaveBeenCalled()
    expect(f.pickImage).toHaveBeenCalledExactlyOnceWith(OPENED_STORE)

    await f.app.run('file.save')
    expect(f.saved.at(-1)?.assets).toEqual(OPENED_STORE)
    expect(f.saved.at(-1)?.document.body.map((block) => block.type)).toEqual(['paragraph', 'figure'])
  })

  it('キャンセルでは文書も履歴も変えない', async () => {
    const f = await createFixture()
    await f.app.run('file.open')
    f.pickImage.mockResolvedValueOnce(null)

    await f.app.run('insert.image')
    expect(f.app.state.getSnapshot().document).toMatchObject({ isDirty: false, canUndo: false })
    expect(f.app.state.getSnapshot().notifications).toEqual([])
  })

  it('取り込みの失敗（形式・上限・読み込み）は通知に出し、文書を変えない', async () => {
    const f = await createFixture()
    await f.app.run('file.open')
    f.pickImage.mockRejectedValueOnce({ code: 'INVALID_DOCUMENT', message: 'unsupported' })

    await f.app.run('insert.image')
    expect(f.app.state.getSnapshot().notifications).toEqual([
      {
        id: expect.any(Number) as number,
        severity: 'error',
        kind: 'operationFailed',
        operation: 'insertImage',
        errorCode: 'INVALID_DOCUMENT',
      },
    ])
    expect(f.app.state.getSnapshot().document).toMatchObject({ isDirty: false, canUndo: false })
    // 失敗の後は、また実行できる
    expect(f.app.describe('insert.image').canRun).toBe(true)

    // 置き場を作れなかったときも同じ
    const g = await createFixture()
    g.createAssetStore.mockRejectedValueOnce({ code: 'IO', message: 'x' })
    await g.app.run('insert.image')
    expect(g.app.state.getSnapshot().notifications).toMatchObject([{ operation: 'insertImage', errorCode: 'IO' }])
    expect(g.pickImage).not.toHaveBeenCalled()
  })

  it('ダイアログを待つ間は、ほかのファイル操作と画像の挿入を始めない。戻ったときの選択位置に入れる', async () => {
    const f = await createFixture()
    await f.app.run('file.open')
    const picking = deferred<PickedAsset | null>()
    f.pickImage.mockReturnValueOnce(picking.promise)

    const running = f.app.run('insert.image')
    await vi.waitFor(() => {
      expect(f.pickImage).toHaveBeenCalledOnce()
    })
    for (const id of ['insert.image', 'file.new', 'file.open', 'file.save', 'file.saveAs'] as const) {
      expect(f.app.describe(id).canRun, id).toBe(false)
    }
    await f.app.run('file.open')
    expect(f.app.state.getSnapshot().document.fileName).toBe('image.tepst')

    // 待つ間に選択を段落の先頭へ移した
    expect(f.editor().commands.setTextSelection(1)).toBe(true)
    picking.resolve(PICKED)
    await running
    expect(f.app.describe('file.new').canRun).toBe(true)

    await f.app.run('file.save')
    expect(f.saved.at(-1)?.document.body.map((block) => block.type)).toEqual(['figure', 'paragraph'])
  })

  it('待つ間にエディタを外したら、戻っても入れない', async () => {
    const f = await createFixture()
    await f.app.run('file.open')
    const picking = deferred<PickedAsset | null>()
    f.pickImage.mockReturnValueOnce(picking.promise)

    const running = f.app.run('insert.image')
    await vi.waitFor(() => {
      expect(f.pickImage).toHaveBeenCalledOnce()
    })
    f.unmount()
    picking.resolve(PICKED)
    await running
    expect(f.app.state.getSnapshot().document).toMatchObject({ isDirty: false, canUndo: false })
  })

  it('戻ったときにダイアログが開いていたら、入れずに捨てる', async () => {
    const f = await createFixture()
    await f.app.run('file.open')
    const picking = deferred<PickedAsset | null>()
    f.pickImage.mockReturnValueOnce(picking.promise)

    const running = f.app.run('insert.image')
    await vi.waitFor(() => {
      expect(f.pickImage).toHaveBeenCalledOnce()
    })
    await f.app.run('help.about')
    expect(f.app.state.getSnapshot().dialog).toBe('about')
    picking.resolve(PICKED)
    await running
    expect(f.app.state.getSnapshot().document).toMatchObject({ isDirty: false, canUndo: false })
    expect(f.app.state.getSnapshot().notifications).toEqual([])
  })

  it('画像を使えない環境（Web）では実行できない', async () => {
    const f = await createFixture({ hasImages: false })
    expect(f.app.describe('insert.image').canRun).toBe(false)
    await f.app.run('insert.image')
    expect(f.pickImage).not.toHaveBeenCalled()
    expect(f.createAssetStore).not.toHaveBeenCalled()
  })

  it('数式・RawTypst の編集中とダイアログ中は実行できない', async () => {
    const f = await createFixture()
    await f.app.run('insert.rawTypst')
    expect(f.app.describe('insert.image').canRun).toBe(false)
    await f.app.run('rawTypst.cancel')
    expect(f.app.describe('insert.image').canRun).toBe(true)
    await f.app.run('help.about')
    expect(f.app.describe('insert.image').canRun).toBe(false)
  })
})

describe('図の文言（updateEditorLabels。#492）', () => {
  it('画面の翻訳で文言を引き、言語を替えると表示中の図の文言も替わる', async () => {
    const f = await createFixture()
    const translations: Record<string, string> = {
      'editor.figure.loading': '画像を読み込んでいます…',
      'editor.figure.missing': '画像がありません',
    }
    f.app.updateEditorLabels((key) => translations[key] ?? key)
    await f.app.run('insert.image')
    // happy-dom では図が画面に入った合図が来ないので、読み込み中のまま
    const placeholder = (): string | null | undefined =>
      f.element.querySelector('.tepst-figure__placeholder')?.textContent
    expect(placeholder()).toBe('画像を読み込んでいます…')

    f.app.updateEditorLabels((key) => (key === 'editor.figure.loading' ? 'Loading image…' : key))
    expect(placeholder()).toBe('Loading image…')

    // 後で取り付けたエディタにも渡す
    f.unmount()
    unmounts.push(f.app.mountEditor(f.element))
    expect(placeholder()).toBe('Loading image…')
  })
})

/** 中身が名前の PNG のファイル（取り込みの偽物は、中身を ID にする） */
const png = (name: string): File => new File([name], name, { type: 'image/png' })

/** 画像のファイルを貼り付ける。既定の動作を止めたかを返す */
const pasteFiles = (element: HTMLElement, files: readonly File[], strings: Readonly<Record<string, string>> = {}) => {
  const data = new DataTransfer()
  for (const file of files) data.items.add(file)
  for (const [type, value] of Object.entries(strings)) data.setData(type, value)
  const event = new Event('paste', { bubbles: true, cancelable: true })
  Object.defineProperty(event, 'clipboardData', { value: data })
  element.querySelector('.ProseMirror')?.dispatchEvent(event)
  return event.defaultPrevented
}

const figureAssets = (document: TepstDocument | undefined): unknown[] =>
  document?.body.flatMap((block) => (block.type === 'figure' ? [block.asset] : [])) ?? []

describe('画像のドロップ・貼り付け（#493）', () => {
  it('未保存の新しい文書では置き場を作って取り込み、選択位置に入れる', async () => {
    const f = await createFixture()
    expect(pasteFiles(f.element, [png('a.png')])).toBe(true)
    await vi.waitFor(() => {
      expect(f.app.state.getSnapshot().document.isDirty).toBe(true)
    })
    expect(f.createAssetStore).toHaveBeenCalledOnce()
    expect(f.importImage).toHaveBeenCalledExactlyOnceWith(NEW_STORE, new TextEncoder().encode('a.png'))
    await f.app.run('file.saveAs')
    expect(f.saved.at(-1)?.assets).toEqual(NEW_STORE)
    expect(figuresOf(f.saved.at(-1)?.document)).toEqual([
      { type: 'figure', id: expect.any(String) as string, asset: 'assets/a.png', width: '50%', caption: [] },
    ])
  })

  it('開いた文書では、その置き場に、複数の画像を順に入れる。1 枚の失敗・上限の超過はほかを止めない', async () => {
    const f = await createFixture()
    await f.app.run('file.open')
    expect(f.editor().commands.setTextSelection(4)).toBe(true)
    // 1 枚ずつ順に取り込むので、2 枚目（bad.png）だけを失敗させる
    f.importImage
      .mockResolvedValueOnce({ id: 'assets/1.png' })
      .mockRejectedValueOnce({ code: 'INVALID_DOCUMENT', message: 'x' })
    const large = png('large.png')
    Object.defineProperty(large, 'size', { value: MAX_IMAGE_FILE_BYTES + 1 })
    const readLarge = vi.spyOn(large, 'arrayBuffer')
    // 上限ちょうどは取り込める
    const limit = png('limit.png')
    Object.defineProperty(limit, 'size', { value: MAX_IMAGE_FILE_BYTES })

    pasteFiles(f.element, [png('1.png'), png('bad.png'), large, limit, png('2.png')])
    await vi.waitFor(() => {
      expect(f.importImage).toHaveBeenCalledTimes(4)
    })
    await f.app.run('file.save')
    expect(f.saved.at(-1)?.assets).toEqual(OPENED_STORE)
    expect(figureAssets(f.saved.at(-1)?.document)).toEqual(['assets/1.png', 'assets/limit.png', 'assets/2.png'])
    expect(f.saved.at(-1)?.document.body.map((block) => block.type)).toEqual([
      'paragraph',
      'figure',
      'figure',
      'figure',
    ])
    expect(readLarge).not.toHaveBeenCalled()
    expect(f.app.state.getSnapshot().notifications).toMatchObject([
      { kind: 'operationFailed', operation: 'insertImage', errorCode: 'INVALID_DOCUMENT' },
    ])
  })

  it('取り込みを待つ間の編集をまたいで、貼った位置に入れる', async () => {
    const f = await createFixture()
    await f.app.run('file.open')
    expect(f.editor().commands.setTextSelection(4)).toBe(true)
    const importing = deferred<PickedAsset>()
    f.importImage.mockReturnValueOnce(importing.promise)
    pasteFiles(f.element, [png('a.png')])
    await vi.waitFor(() => {
      expect(f.importImage).toHaveBeenCalledOnce()
    })
    // 待つ間に選択を段落の先頭へ移した
    expect(f.editor().commands.setTextSelection(1)).toBe(true)
    importing.resolve({ id: 'assets/a.png' })
    await vi.waitFor(() => {
      expect(f.app.state.getSnapshot().document.isDirty).toBe(true)
    })
    await f.app.run('file.save')
    expect(f.saved.at(-1)?.document.body.map((block) => block.type)).toEqual(['paragraph', 'figure'])
  })

  it('取り込みを待つ間に文書を替えたら、新しい文書に入れない', async () => {
    const f = await createFixture()
    await f.app.run('file.open')
    const importing = deferred<PickedAsset>()
    f.importImage.mockReturnValueOnce(importing.promise)
    pasteFiles(f.element, [png('a.png'), png('b.png')])
    await vi.waitFor(() => {
      expect(f.importImage).toHaveBeenCalledOnce()
    })
    await f.app.run('file.new')
    importing.resolve({ id: 'assets/a.png' })
    await Promise.resolve()
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(f.importImage).toHaveBeenCalledOnce()
    expect(f.app.state.getSnapshot().document).toMatchObject({ isDirty: false, canUndo: false })
  })

  it('ファイルを読む間に文書を替えたら、新しい文書の置き場に取り込まない', async () => {
    const f = await createFixture()
    await f.app.run('file.open')
    const file = png('a.png')
    const reading = deferred<ArrayBuffer>()
    vi.spyOn(file, 'arrayBuffer').mockReturnValueOnce(reading.promise)
    pasteFiles(f.element, [file, png('b.png')])
    await f.app.run('file.new')
    reading.resolve(new TextEncoder().encode('a.png').buffer)
    await new Promise((resolve) => setTimeout(resolve, 0))
    // 置き場の無い新しい文書に、置き場を作らない
    expect(f.importImage).not.toHaveBeenCalled()
    expect(f.createAssetStore).not.toHaveBeenCalled()
    expect(f.app.state.getSnapshot().document).toMatchObject({ isDirty: false, canUndo: false })
  })

  it('ダイアログ・編集の間と、画像を使えない環境（Web）では取り込まない', async () => {
    const f = await createFixture()
    await f.app.run('help.about')
    pasteFiles(f.element, [png('a.png')])
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(f.importImage).not.toHaveBeenCalled()

    const g = await createFixture({ hasImages: false })
    // 画像を扱わないので、貼り付けの既定の動作は止めない（文字・HTML の貼り付けのまま）
    expect(pasteFiles(g.element, [png('a.png')])).toBe(false)
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(g.importImage).not.toHaveBeenCalled()
    expect(g.createAssetStore).not.toHaveBeenCalled()
  })

  it('取り込みを待つ間にダイアログを開いたら、入れずに捨てる', async () => {
    const f = await createFixture()
    await f.app.run('file.open')
    const importing = deferred<PickedAsset>()
    f.importImage.mockReturnValueOnce(importing.promise)
    pasteFiles(f.element, [png('a.png')])
    await vi.waitFor(() => {
      expect(f.importImage).toHaveBeenCalledOnce()
    })
    await f.app.run('help.about')
    importing.resolve({ id: 'assets/a.png' })
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(f.app.state.getSnapshot().document).toMatchObject({ isDirty: false, canUndo: false })
  })
})
