// 初版: Claude Code / Opus 5.5 / 2026-12-04 (#503)
// @vitest-environment happy-dom
import { DEFAULT_APP_SETTINGS } from '@tepst/platform'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { createAppApi } from './app-api'
import { SAMPLE_DOCUMENT } from './test-document'
import { findUnusedImages, keepUsedImages, referencedAssetIds } from './unused-images'

import type { Unsubscribe } from './store'
import type { CheckUsedAssets } from './unused-images'
import type {
  AssetStoreHandle,
  CheckResult,
  EngineApi,
  EngineSession,
  OpenedFile,
  PlatformApi,
  StoredAsset,
  TepstDocument,
} from '@tepst/platform'

const STORE: AssetStoreHandle = { id: 'opened-assets' }

/**
 * 図が `a.png` を、評価されない `RawTypst` が `c.dat` を指す文書。`d.png` は組み立てたパスで読む（組版の一覧にだけ出る）。
 * `b.png` はどこからも使わない
 */
const DOCUMENT: TepstDocument = {
  ...SAMPLE_DOCUMENT,
  body: [
    {
      type: 'paragraph',
      id: '019a3000-0000-7000-8000-000000000051',
      children: [{ type: 'text', text: 'abc' }],
    },
    { type: 'figure', id: '019a3000-0000-7000-8000-000000000052', asset: 'assets/a.png', caption: [] },
    { type: 'rawTypst', id: '019a3000-0000-7000-8000-000000000053', src: '#if false [#read("/assets/c.dat")]' },
  ],
}

const LISTED: readonly StoredAsset[] = [
  { id: 'assets/a.png', size: 10, excluded: false },
  { id: 'assets/b.png', size: 20, excluded: false },
  { id: 'assets/c.dat', size: 5, excluded: false },
  { id: 'assets/d.png', size: 7, excluded: false },
  { id: 'assets/sub/e.png', size: 3, excluded: false },
]

/** 置き場の一覧と印を持つ、`listAssets`・`setAssetsExcluded` の偽物 */
const createImageStore = (listed: readonly StoredAsset[] = LISTED) => {
  const excluded = new Set<string>()
  const listAssets = vi.fn<PlatformApi['listAssets']>(() =>
    Promise.resolve(listed.map((asset) => ({ ...asset, excluded: excluded.has(asset.id) }))),
  )
  const setAssetsExcluded = vi.fn<PlatformApi['setAssetsExcluded']>((_store, ids, isExcluded) => {
    for (const id of ids) {
      if (isExcluded) excluded.add(id)
      else excluded.delete(id)
    }
    return Promise.resolve()
  })
  return { excluded, listAssets, setAssetsExcluded }
}

describe('referencedAssetIds', () => {
  it('図・RawTypst・未知のノードの中の文字列に現れる ID を返す', () => {
    const document: TepstDocument = {
      ...DOCUMENT,
      body: [...DOCUMENT.body, { type: 'somePlugin', nested: [{ type: 'figure', asset: 'assets/sub/e.png' }] }],
    }
    expect(
      referencedAssetIds(
        document,
        LISTED.map((asset) => asset.id),
      ),
    ).toEqual(new Set(['assets/a.png', 'assets/c.dat', 'assets/sub/e.png']))
    // 大文字・小文字まで一致するものだけ（組版も完全一致で読む。03 §3）
    expect(referencedAssetIds(document, ['assets/A.png'])).toEqual(new Set())
  })
})

describe('findUnusedImages', () => {
  it('文字列に現れず、組版でも読まなかったものだけを返す', async () => {
    const images = createImageStore()
    const check = vi.fn<CheckUsedAssets>().mockResolvedValue(['assets/a.png', 'assets/d.png'])
    await expect(
      findUnusedImages(images, check, { ...DOCUMENT, body: [...DOCUMENT.body.slice(0, 3)] }, STORE),
    ).resolves.toEqual({
      status: 'found',
      assets: [
        { id: 'assets/b.png', size: 20, excluded: false },
        { id: 'assets/sub/e.png', size: 3, excluded: false },
      ],
    })
    expect(check).toHaveBeenCalledExactlyOnceWith(expect.anything(), STORE)
  })

  it('組版で確かめられなければ notChecked、候補が無ければ組版せずに none', async () => {
    const images = createImageStore()
    await expect(findUnusedImages(images, () => Promise.resolve(undefined), DOCUMENT, STORE)).resolves.toEqual({
      status: 'notChecked',
    })
    const check = vi.fn<CheckUsedAssets>()
    await expect(findUnusedImages(createImageStore([]), check, DOCUMENT, STORE)).resolves.toEqual({
      status: 'none',
    })
    expect(check).not.toHaveBeenCalled()
  })

  it('印のあるものは、もう一度は対象にしない', async () => {
    const images = createImageStore()
    images.excluded.add('assets/b.png')
    const result = await findUnusedImages(images, () => Promise.resolve(['assets/d.png']), DOCUMENT, STORE)
    expect(result).toEqual({ status: 'found', assets: [{ id: 'assets/sub/e.png', size: 3, excluded: false }] })
  })
})

describe('keepUsedImages', () => {
  it('印のあるもののうち、使っているものの印を外す', async () => {
    const images = createImageStore()
    for (const id of ['assets/a.png', 'assets/b.png', 'assets/c.dat', 'assets/d.png']) images.excluded.add(id)
    const check = vi.fn<CheckUsedAssets>().mockResolvedValue(['assets/a.png', 'assets/d.png'])

    await expect(keepUsedImages(images, check, DOCUMENT, STORE)).resolves.toBe('marked')
    expect([...images.excluded]).toEqual(['assets/b.png'])
    // 残りも使い始めたら、全部外す
    check.mockResolvedValue(['assets/b.png'])
    await expect(keepUsedImages(images, check, DOCUMENT, STORE)).resolves.toBe('none')
    expect(images.excluded.size).toBe(0)
    // 印が無ければ組版しない
    check.mockClear()
    await expect(keepUsedImages(images, check, DOCUMENT, STORE)).resolves.toBe('none')
    expect(check).not.toHaveBeenCalled()
  })

  it('組版で確かめられなければ、全部の印を外す。外せなければ投げる', async () => {
    const images = createImageStore()
    images.excluded.add('assets/b.png')
    await expect(keepUsedImages(images, () => Promise.resolve(undefined), DOCUMENT, STORE)).resolves.toBe('ignored')
    expect(images.excluded.size).toBe(0)

    images.excluded.add('assets/b.png')
    const failure = { code: 'INTERNAL', message: 'x' }
    images.setAssetsExcluded.mockRejectedValueOnce(failure)
    await expect(keepUsedImages(images, () => Promise.resolve(['assets/b.png']), DOCUMENT, STORE)).rejects.toBe(failure)
  })
})

// ここからは AppApi の Action（04 §2.1 の「使っていない画像の削除」）

interface TestEditor {
  readonly commands: {
    readonly insertContent: (value: string) => boolean
  }
}

const isTestEditor = (value: unknown): value is TestEditor =>
  typeof value === 'object' && value !== null && 'commands' in value

const OPENED: OpenedFile = {
  document: DOCUMENT,
  handle: { id: 'opaque', name: 'images.tepst' },
  assets: STORE,
  signs: { hasBom: false, unmarkedIds: 0, invalidIds: 0, duplicateIds: 0, canonical: 'matched', detected: false },
}

const deferred = <T>() => {
  let resolve: (value: T) => void = () => undefined
  const promise = new Promise<T>((onResolve) => {
    resolve = onResolve
  })
  return { promise, resolve }
}

const unmounts: Unsubscribe[] = []

afterEach(() => {
  for (const unmount of unmounts.splice(0)) unmount()
  document.body.replaceChildren()
})

const createFixture = async ({ hasImages = true }: { readonly hasImages?: boolean } = {}) => {
  const images = createImageStore()
  /** 組版で読んだ一覧。`undefined` は組版の失敗（枠にした内容がある） */
  const used: { value: readonly string[] | undefined } = { value: ['assets/a.png', 'assets/d.png'] }
  /** 組版を止める（待つ間の編集を確かめる） */
  const gate: { value: Promise<void> | undefined } = { value: undefined }
  const events: string[] = []
  // 裏の組版（世代が 1 から）と分けて、削除・保存の検査（世代 0。renderPdf と同じ）だけを記録し、止める
  const check = vi.fn<EngineSession['check']>(async (_document, { generation }) => {
    const result: CheckResult = { generation, pageCount: 1, diagnostics: [], elapsedMs: 1 }
    if (generation !== 0) return result
    await gate.value
    events.push('check')
    return used.value === undefined ? result : { ...result, usedAssets: [...used.value] }
  })
  const session: EngineSession = {
    preview: vi.fn(),
    check,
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
  const setAssetsExcluded = vi.fn<PlatformApi['setAssetsExcluded']>(async (store, ids, isExcluded) => {
    events.push(`${isExcluded ? 'mark' : 'unmark'} ${ids.join(',')}`)
    await images.setAssetsExcluded(store, ids, isExcluded)
  })
  const saveDocument = vi.fn<PlatformApi['saveDocument']>(() => {
    events.push(`save ${[...images.excluded].join(',')}`)
    return Promise.resolve(OPENED.handle)
  })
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
    saveDocument,
    createAssetStore: vi.fn<PlatformApi['createAssetStore']>().mockResolvedValue({ id: 'new-assets' }),
    pickImage: vi.fn(),
    importImage: vi.fn(),
    readAsset: vi.fn<PlatformApi['readAsset']>().mockRejectedValue({ code: 'IO', message: 'x' }),
    listAssets: images.listAssets,
    setAssetsExcluded,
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
  unmounts.push(app.mountEditor(element))
  const editor = (): TestEditor => {
    const value: unknown = Reflect.get(element.querySelector('.ProseMirror') ?? {}, 'editor')
    if (!isTestEditor(value)) throw new TypeError('エディタが取り付けられていない')
    return value
  }
  await vi.waitFor(() => {
    expect(app.state.getSnapshot().isSettingsReady).toBe(true)
  })
  const notifications = () => app.state.getSnapshot().notifications.map((notification) => notification.kind)
  return { app, editor, images, used, gate, events, check, setAssetsExcluded, saveDocument, notifications }
}

type Fixture = Awaited<ReturnType<typeof createFixture>>

/** 開いて、使っていない画像（`b.png`・`sub/e.png`）の確認のダイアログまで進める */
const openAndSearch = async (f: Fixture): Promise<void> => {
  await f.app.run('file.open')
  expect(f.app.describe('file.removeUnusedImages').canRun).toBe(true)
  await f.app.run('file.removeUnusedImages')
  expect(f.app.state.getSnapshot()).toMatchObject({
    dialog: 'removeUnusedImages',
    unusedImages: { count: 2, totalBytes: 23 },
  })
}

describe('使っていない画像の削除（file.removeUnusedImages）', () => {
  it('確認すると印を付けて未保存にし、保存の前に組版で確かめ直してから、印を残して保存する', async () => {
    const f = await createFixture()
    await openAndSearch(f)
    expect(f.app.state.getSnapshot().document.isDirty).toBe(false)

    await f.app.run('file.confirmRemoveUnusedImages')
    expect(f.app.state.getSnapshot()).toMatchObject({
      dialog: null,
      unusedImages: null,
      document: { isDirty: true },
    })
    expect(f.setAssetsExcluded).toHaveBeenCalledExactlyOnceWith(STORE, ['assets/b.png', 'assets/sub/e.png'], true)
    expect(f.notifications()).toContain('unusedImagesRemoved')

    f.events.length = 0
    await f.app.run('file.save')
    expect(f.events).toEqual(['check', 'save assets/b.png,assets/sub/e.png'])
    expect(f.app.state.getSnapshot().document.isDirty).toBe(false)
    // 印は残るので、次の保存でも確かめ直す
    f.events.length = 0
    await f.app.run('file.save')
    expect(f.events).toEqual(['check', 'save assets/b.png,assets/sub/e.png'])
  })

  it('印を付けた後に組版で読むようになった画像は、保存の前に印を外す', async () => {
    const f = await createFixture()
    await openAndSearch(f)
    await f.app.run('file.confirmRemoveUnusedImages')

    f.events.length = 0
    f.used.value = ['assets/a.png', 'assets/b.png']
    await f.app.run('file.save')
    expect(f.events).toEqual(['check', 'unmark assets/b.png', 'save assets/sub/e.png'])
  })

  it('保存の前に組版で確かめられなければ、印を全部外して保存し、削除しなかったことを知らせる', async () => {
    const f = await createFixture()
    await openAndSearch(f)
    await f.app.run('file.confirmRemoveUnusedImages')

    f.events.length = 0
    f.used.value = undefined
    await f.app.run('file.save')
    expect(f.events).toEqual(['check', 'unmark assets/b.png,assets/sub/e.png', 'save '])
    expect(f.notifications()).toContain('unusedImagesKept')
    // 印が無くなったので、次の保存では組版しない
    f.events.length = 0
    await f.app.run('file.save')
    expect(f.events).toEqual(['save '])
  })

  it('組版で確かめられず保存を取り消した・失敗したときは、次に成功した保存で、削除しなかったことを知らせる', async () => {
    const f = await createFixture()
    await openAndSearch(f)
    await f.app.run('file.confirmRemoveUnusedImages')

    f.used.value = undefined
    f.saveDocument.mockResolvedValueOnce(null)
    await f.app.run('file.save')
    expect(f.notifications()).not.toContain('unusedImagesKept')
    expect(f.app.state.getSnapshot().document.isDirty).toBe(true)
    // 印は外れているので組版しないが、削除しなかったことは、成功した保存で知らせる
    f.events.length = 0
    await f.app.run('file.save')
    expect(f.events).toEqual(['save '])
    expect(f.notifications()).toContain('unusedImagesKept')

    const g = await createFixture()
    await openAndSearch(g)
    await g.app.run('file.confirmRemoveUnusedImages')
    g.used.value = undefined
    g.saveDocument.mockRejectedValueOnce({ code: 'IO', message: 'x' })
    await g.app.run('file.save')
    expect(g.notifications()).not.toContain('unusedImagesKept')
    expect(g.notifications()).toContain('operationFailed')
    await g.app.run('file.save')
    expect(g.notifications()).toContain('unusedImagesKept')
  })

  it('印を外せなければ保存しない', async () => {
    const f = await createFixture()
    await openAndSearch(f)
    await f.app.run('file.confirmRemoveUnusedImages')

    f.used.value = ['assets/b.png']
    f.setAssetsExcluded.mockRejectedValueOnce({ code: 'INTERNAL', message: 'x' })
    await f.app.run('file.save')
    expect(f.saveDocument).not.toHaveBeenCalled()
    expect(f.app.state.getSnapshot()).toMatchObject({
      document: { isDirty: true },
      fileOperation: { status: 'failed', operation: 'save' },
    })
  })

  it('組版に失敗した・文書に誤りがあるときは、ダイアログを出さずに知らせる', async () => {
    const f = await createFixture()
    await f.app.run('file.open')
    f.used.value = undefined
    await f.app.run('file.removeUnusedImages')
    expect(f.app.state.getSnapshot().dialog).toBeNull()
    expect(f.notifications()).toContain('unusedImagesNotChecked')
    expect(f.setAssetsExcluded).not.toHaveBeenCalled()
  })

  it('使っていない画像が無ければ、そう知らせる', async () => {
    const f = await createFixture()
    await f.app.run('file.open')
    f.used.value = ['assets/b.png', 'assets/d.png', 'assets/sub/e.png']
    await f.app.run('file.removeUnusedImages')
    expect(f.app.state.getSnapshot().dialog).toBeNull()
    expect(f.notifications()).toContain('noUnusedImages')
  })

  it('確認を取り消せば、印を付けず未保存にもしない', async () => {
    const f = await createFixture()
    await openAndSearch(f)
    await f.app.run('view.closeDialog')
    expect(f.app.describe('file.confirmRemoveUnusedImages').canRun).toBe(false)
    expect(f.setAssetsExcluded).not.toHaveBeenCalled()
    expect(f.app.state.getSnapshot()).toMatchObject({ unusedImages: null, document: { isDirty: false } })
    f.events.length = 0
    await f.app.run('file.save')
    expect(f.events).toEqual(['save '])
  })

  it('組版を待つ間に編集したら、ダイアログを出さずにやり直させる', async () => {
    const f = await createFixture()
    await f.app.run('file.open')
    const checking = deferred<undefined>()
    f.gate.value = checking.promise
    const running = f.app.run('file.removeUnusedImages')
    await vi.waitFor(() => {
      expect(f.check).toHaveBeenCalledWith(expect.anything(), { generation: 0 })
    })
    // 探す間は、保存などのファイル操作を始めない
    expect(f.app.describe('file.save').canRun).toBe(false)
    f.editor().commands.insertContent('x')
    checking.resolve(undefined)
    await running
    expect(f.app.state.getSnapshot().dialog).toBeNull()
    expect(f.notifications()).toContain('unusedImagesChanged')
    expect(f.setAssetsExcluded).not.toHaveBeenCalled()
  })

  it('探す間にコマンドパレットを開くと、閉じずに通知する', async () => {
    const f = await createFixture()
    await f.app.run('file.open')
    const checking = deferred<undefined>()
    f.gate.value = checking.promise
    const running = f.app.run('file.removeUnusedImages')
    await vi.waitFor(() => {
      expect(f.check).toHaveBeenCalledWith(expect.anything(), { generation: 0 })
    })
    await f.app.run('view.openCommandPalette')
    checking.resolve(undefined)
    await running
    expect(f.app.state.getSnapshot()).toMatchObject({
      dialog: null,
      commandPaletteOpen: true,
      unusedImages: null,
    })
    expect(f.notifications()).toContain('unusedImagesChanged')
    expect(f.app.describe('file.confirmRemoveUnusedImages').canRun).toBe(false)
    expect(f.setAssetsExcluded).not.toHaveBeenCalled()
  })

  it('確認の間に編集したら、印を付けずにやり直させる', async () => {
    const f = await createFixture()
    await openAndSearch(f)
    f.editor().commands.insertContent('x')
    await f.app.run('file.confirmRemoveUnusedImages')
    expect(f.setAssetsExcluded).not.toHaveBeenCalled()
    expect(f.notifications()).toContain('unusedImagesChanged')
  })

  it('印を付けられなければ失敗を知らせ、保存の前には確かめ直す', async () => {
    const f = await createFixture()
    await openAndSearch(f)
    f.setAssetsExcluded.mockRejectedValueOnce({ code: 'IO', message: 'x' })
    await f.app.run('file.confirmRemoveUnusedImages')
    expect(f.app.state.getSnapshot().notifications).toContainEqual(
      expect.objectContaining({ kind: 'operationFailed', operation: 'removeUnusedImages', errorCode: 'IO' }),
    )
    expect(f.app.state.getSnapshot().document.isDirty).toBe(false)
    f.events.length = 0
    await f.app.run('file.save')
    // 印が無いことを一覧で確かめたので、組版せずに保存する
    expect(f.events).toEqual(['save '])
  })

  it('保存に失敗したら、未保存と印のまま残す', async () => {
    const f = await createFixture()
    await openAndSearch(f)
    await f.app.run('file.confirmRemoveUnusedImages')
    f.saveDocument.mockRejectedValueOnce({ code: 'IO', message: 'x' })
    await f.app.run('file.save')
    expect(f.app.state.getSnapshot().document.isDirty).toBe(true)
    expect([...f.images.excluded]).toEqual(['assets/b.png', 'assets/sub/e.png'])
    f.events.length = 0
    await f.app.run('file.save')
    expect(f.events).toEqual(['check', 'save assets/b.png,assets/sub/e.png'])
  })

  it('置き場の無い新しい文書・画像を使えない環境では実行できない', async () => {
    const f = await createFixture()
    expect(f.app.describe('file.removeUnusedImages').canRun).toBe(false)
    const web = await createFixture({ hasImages: false })
    expect(web.app.describe('file.removeUnusedImages').canRun).toBe(false)
  })

  it('新規で文書を替えると、未保存の印も外れる', async () => {
    const f = await createFixture()
    await openAndSearch(f)
    await f.app.run('file.confirmRemoveUnusedImages')
    expect(f.app.state.getSnapshot().document.isDirty).toBe(true)
    await f.app.run('file.new')
    expect(f.app.state.getSnapshot().dialog).toBe('discard')
    await f.app.run('file.confirmDiscard')
    expect(f.app.state.getSnapshot().document.isDirty).toBe(false)
  })
})
