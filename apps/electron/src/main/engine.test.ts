// 初版: Claude Code / claude-opus-5-5 / 2026-10-31 (#27)

import { describe, expect, it, vi } from 'vitest'

import { createEngineTransport } from './engine'

const FONTS_DIR = '/app/resources/fonts'
const PACKAGES_CACHE_DIR = '/app/cache/packages'

const createNative = () => {
  const engine = {
    preview: vi.fn().mockResolvedValue('{"generation":1,"pages":[],"diagnostics":[],"elapsedMs":0}'),
    check: vi.fn().mockResolvedValue('{"generation":2,"pageCount":1,"diagnostics":[],"elapsedMs":0}'),
    exportPdf: vi.fn().mockResolvedValue(Buffer.from([1, 2, 3])),
    close: vi.fn().mockResolvedValue(undefined),
  }
  const renderer = {
    render: vi.fn().mockResolvedValue('{"type":"failed","diagnostics":[]}'),
    close: vi.fn(),
  }
  const fonts = { kind: 'fonts' }
  const packages = { kind: 'packages' }
  const files = {
    open: vi.fn(),
    save: vi.fn(),
    saveAs: vi.fn(),
    checkAssetStore: vi.fn(),
    createAssetStore: vi.fn(),
    importImageFile: vi.fn(),
    importImageBytes: vi.fn(),
    readAsset: vi.fn(),
    listAssets: vi.fn(),
    setAssetsExcluded: vi.fn(),
    saveSameNamePdf: vi.fn(),
    removeWorkDirs: vi.fn(),
    pathForToken: vi.fn(),
  }
  const fileEngine = { ...engine, exportPdf: vi.fn().mockResolvedValue(Buffer.from([4])) }
  return {
    engine,
    fileEngine,
    renderer,
    fonts,
    packages,
    files,
    native: {
      openDocument: vi.fn(),
      writeDocument: vi.fn(),
      engineVersion: vi.fn(),
      checkMath: vi.fn(),
      // eslint-disable-next-line @typescript-eslint/naming-convention -- napi の公開するクラスの名前
      Fonts: { load: vi.fn<(dir: string) => object>(() => fonts) },
      // eslint-disable-next-line @typescript-eslint/naming-convention -- napi の公開するクラスの名前
      Packages: { open: vi.fn<(cacheDir: string) => object>(() => packages) },
      // eslint-disable-next-line @typescript-eslint/naming-convention -- napi の公開するクラスの名前
      Engine: {
        open: vi.fn<(fonts: object, packages: object) => typeof engine>(() => engine),
        openWithAssets: vi.fn((_fonts: object, _packages: object, _files: unknown, token: string) => {
          if (token !== 'token') {
            // eslint-disable-next-line @typescript-eslint/only-throw-error -- napi の例外の代わり
            throw { code: 'INTERNAL', message: '覚えのない置き場' }
          }
          return fileEngine
        }),
      },
      // eslint-disable-next-line @typescript-eslint/naming-convention -- napi の公開するクラスの名前
      MathRenderer: { open: vi.fn<(fonts: object) => typeof renderer>(() => renderer) },
    },
  }
}

describe('createEngineTransport', () => {
  it('エンジンの版とビルド識別子をフォントを読み込まずに napi から取得する', async () => {
    const { native, files } = createNative()
    native.engineVersion.mockReturnValue('{"version":"1.0.0-alpha.0","buildId":"a1b2c3d4"}')
    const transport = createEngineTransport(native, files, FONTS_DIR, PACKAGES_CACHE_DIR)

    await expect(transport.engineVersion()).resolves.toEqual({ version: '1.0.0-alpha.0', buildId: 'a1b2c3d4' })
    expect(native.engineVersion).toHaveBeenCalledExactlyOnceWith()
    expect(native.Fonts.load).not.toHaveBeenCalled()
    expect(native.Packages.open).not.toHaveBeenCalled()
  })

  it('版を返す関数を持たない古いアドオンや古い形式の返り値では、版の取得だけが失敗し、ほかの操作は使える', async () => {
    const { native, files } = createNative()
    native.checkMath.mockResolvedValue('{"type":"valid"}')
    // 型の上では必須だが、#392 より前にビルドした .node には無い
    const oldNative: Partial<typeof native> = { ...native }
    delete oldNative.engineVersion
    const transport = createEngineTransport(oldNative as typeof native, files, FONTS_DIR, PACKAGES_CACHE_DIR)

    await expect(transport.engineVersion()).rejects.toBeInstanceOf(TypeError)
    await expect(transport.checkMath('{"src":"x","syntax":"typst"}')).resolves.toEqual({ type: 'valid' })

    // #397 より前にビルドした .node はプレーン文字列を返す
    native.engineVersion.mockReturnValue('1.0.0-alpha.0')
    const prevTransport = createEngineTransport(native, files, FONTS_DIR, PACKAGES_CACHE_DIR)
    await expect(prevTransport.engineVersion()).rejects.toBeInstanceOf(SyntaxError)
  })

  it('数式の書き方の検査は要求の JSON を napi に渡し、結果をオブジェクトにする', async () => {
    const { native, files } = createNative()
    native.checkMath.mockResolvedValue('{"type":"valid"}')
    const transport = createEngineTransport(native, files, FONTS_DIR, PACKAGES_CACHE_DIR)

    await expect(transport.checkMath('{"src":"x","syntax":"typst"}')).resolves.toEqual({ type: 'valid' })
    expect(native.checkMath).toHaveBeenCalledWith('{"src":"x","syntax":"typst"}')
    // 数式の描画とフォントは使わない
    expect(native.Fonts.load).not.toHaveBeenCalled()
  })

  it('文書の読み書きは形式を JSON の文字列にして napi に渡し、開いた結果をオブジェクトにする', async () => {
    const { native, files } = createNative()
    const opened = { document: { schemaVersion: 1 }, signs: { detected: false } }
    native.openDocument.mockResolvedValue(JSON.stringify(opened))
    native.writeDocument.mockResolvedValue('canonical')
    const transport = createEngineTransport(native, files, FONTS_DIR, PACKAGES_CACHE_DIR)

    await expect(transport.openDocument('text', 'folder')).resolves.toEqual(opened)
    await expect(transport.writeDocument('doc', 'package')).resolves.toBe('canonical')
    expect(native.openDocument).toHaveBeenCalledWith('text', '"folder"')
    expect(native.writeDocument).toHaveBeenCalledWith('doc', '"package"')
  })

  it('セッション ID で napi の Engine を呼び、PDF を Uint8Array で返す', async () => {
    const { engine, native, files } = createNative()
    const transport = createEngineTransport(native, files, FONTS_DIR, PACKAGES_CACHE_DIR)

    const sessionId = await transport.open()
    const pdf = await transport.exportPdf(sessionId, '{}', '{}')

    expect(engine.exportPdf).toHaveBeenCalledWith('{}', '{}')
    expect(Buffer.isBuffer(pdf)).toBe(false)
    expect(Array.from(pdf)).toEqual([1, 2, 3])
  })

  it('preview・check は napi の返す JSON をオブジェクトにする', async () => {
    const { engine, native, files } = createNative()
    const transport = createEngineTransport(native, files, FONTS_DIR, PACKAGES_CACHE_DIR)

    const sessionId = await transport.open()
    await expect(transport.preview(sessionId, 'doc', 'p')).resolves.toEqual({
      generation: 1,
      pages: [],
      diagnostics: [],
      elapsedMs: 0,
    })
    await expect(transport.check(sessionId, 'doc', 'c')).resolves.toEqual({
      generation: 2,
      pageCount: 1,
      diagnostics: [],
      elapsedMs: 0,
    })
    expect(engine.preview).toHaveBeenCalledWith('doc', 'p')
    expect(engine.check).toHaveBeenCalledWith('doc', 'c')
  })

  it('数式の描画は描画の ID で napi の MathRenderer を呼び、JSON をオブジェクトにする', async () => {
    const { renderer, native, files } = createNative()
    const transport = createEngineTransport(native, files, FONTS_DIR, PACKAGES_CACHE_DIR)

    const rendererId = await transport.openMathRenderer()
    await expect(transport.renderMath(rendererId, 'req')).resolves.toEqual({ type: 'failed', diagnostics: [] })
    expect(renderer.render).toHaveBeenCalledWith('req')

    await transport.closeMathRenderer(rendererId)
    expect(renderer.close).toHaveBeenCalledOnce()
    await expect(transport.renderMath(rendererId, 'req')).rejects.toMatchObject({ code: 'INTERNAL' })
    // セッションの ID とは別に数える
    await expect(transport.exportPdf(rendererId, '{}', '{}')).rejects.toMatchObject({ code: 'INTERNAL' })
  })

  it('native の close が失敗しても ID を回収し、開き直せる', async () => {
    const { engine, renderer, native, files } = createNative()
    const transport = createEngineTransport(native, files, FONTS_DIR, PACKAGES_CACHE_DIR)
    const sessionId = await transport.open()
    const rendererId = await transport.openMathRenderer()
    engine.close.mockRejectedValueOnce(new Error('panic 後の破棄の失敗'))
    renderer.close.mockImplementationOnce(() => {
      throw new Error('panic 後の破棄の失敗')
    })

    await expect(transport.close(sessionId)).rejects.toThrow('panic 後の破棄の失敗')
    await expect(transport.closeMathRenderer(rendererId)).rejects.toThrow('panic 後の破棄の失敗')
    await expect(transport.exportPdf(sessionId, '{}', '{}')).rejects.toMatchObject({ code: 'INTERNAL' })
    await expect(transport.renderMath(rendererId, 'req')).rejects.toMatchObject({ code: 'INTERNAL' })
    expect(engine.exportPdf).not.toHaveBeenCalled()
    expect(renderer.render).not.toHaveBeenCalled()
    const nextSession = await transport.open()
    const nextRenderer = await transport.openMathRenderer()
    expect(nextSession).not.toBe(sessionId)
    expect(nextRenderer).not.toBe(rendererId)
    await expect(transport.exportPdf(nextSession, '{}', '{}')).resolves.toEqual(new Uint8Array([1, 2, 3]))
    await expect(transport.renderMath(nextRenderer, 'req')).resolves.toEqual({ type: 'failed', diagnostics: [] })
  })

  it('同梱フォントは初めて開くときに 1 回だけ読み、セッションと数式の描画に渡す', async () => {
    const { fonts, packages, native, files } = createNative()
    const transport = createEngineTransport(native, files, FONTS_DIR, PACKAGES_CACHE_DIR)
    expect(native.Fonts.load).not.toHaveBeenCalled()
    expect(native.Packages.open).not.toHaveBeenCalled()

    await transport.open()
    await transport.openMathRenderer()
    await transport.open('token')

    expect(native.Fonts.load).toHaveBeenCalledOnce()
    expect(native.Fonts.load).toHaveBeenCalledWith(FONTS_DIR)
    expect(native.Packages.open).toHaveBeenCalledOnce()
    expect(native.Packages.open).toHaveBeenCalledWith(PACKAGES_CACHE_DIR)
    expect(native.Engine.open).toHaveBeenCalledWith(fonts, packages)
    expect(native.Engine.openWithAssets).toHaveBeenCalledWith(fonts, packages, files, 'token')
    expect(native.MathRenderer.open).toHaveBeenCalledWith(fonts)
  })

  it('同梱フォントを読めなければ開けず、次に開くときに読み直す', async () => {
    const { native, files } = createNative()
    const failure = { code: 'IO', message: '同梱フォントを読めません' }
    native.Fonts.load.mockImplementationOnce(() => {
      // eslint-disable-next-line @typescript-eslint/only-throw-error -- napi の例外を main で { code, message } にした形を模す
      throw failure
    })
    const transport = createEngineTransport(native, files, FONTS_DIR, PACKAGES_CACHE_DIR)

    await expect(transport.open()).rejects.toBe(failure)
    expect(native.Engine.open).not.toHaveBeenCalled()
    await expect(transport.open()).resolves.toBe(1)
    expect(native.Fonts.load).toHaveBeenCalledTimes(2)
  })

  it('置き場の ID があれば、その置き場の画像を読むセッションを開く', async () => {
    const { fileEngine, fonts, packages, native, files } = createNative()
    const transport = createEngineTransport(native, files, FONTS_DIR, PACKAGES_CACHE_DIR)

    const sessionId = await transport.open('token')
    expect(native.Engine.openWithAssets).toHaveBeenCalledWith(fonts, packages, files, 'token')
    await expect(transport.exportPdf(sessionId, '{}', '{}')).resolves.toEqual(new Uint8Array([4]))
    expect(fileEngine.exportPdf).toHaveBeenCalledOnce()

    await expect(transport.open('unknown')).rejects.toMatchObject({ code: 'INTERNAL' })
    // renderer から文字列でない値が届いても napi に渡さない
    await expect(transport.open(1 as unknown as string)).rejects.toMatchObject({ code: 'INTERNAL' })
    expect(native.Engine.openWithAssets).toHaveBeenCalledTimes(2)
  })

  it('閉じたセッションは使えない', async () => {
    const { engine, native, files } = createNative()
    const transport = createEngineTransport(native, files, FONTS_DIR, PACKAGES_CACHE_DIR)

    const sessionId = await transport.open()
    await transport.close(sessionId)

    expect(engine.close).toHaveBeenCalledOnce()
    await expect(transport.exportPdf(sessionId, '{}', '{}')).rejects.toMatchObject({ code: 'INTERNAL' })
  })

  it('close の待機中でも管理表から先にセッションを外し、他のセッションを妨げない', async () => {
    const { engine, fileEngine, native, files } = createNative()
    let releaseClose: (() => void) | undefined
    engine.close.mockImplementationOnce(
      () =>
        new Promise<void>((resolve) => {
          releaseClose = resolve
        }),
    )
    const transport = createEngineTransport(native, files, FONTS_DIR, PACKAGES_CACHE_DIR)
    const first = await transport.open()
    const second = await transport.open('token')

    const closing = transport.close(first)
    await expect(transport.exportPdf(first, '{}', '{}')).rejects.toMatchObject({ code: 'INTERNAL' })
    await expect(transport.exportPdf(second, '{}', '{}')).resolves.toEqual(new Uint8Array([4]))
    expect(fileEngine.exportPdf).toHaveBeenCalledOnce()

    releaseClose?.()
    await closing
  })
})
