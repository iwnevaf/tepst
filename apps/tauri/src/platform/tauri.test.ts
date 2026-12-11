// 初版: Claude Code / claude-opus-5-5 / 2026-10-31 (#28)

import { invoke } from '@tauri-apps/api/core'
import { listen } from '@tauri-apps/api/event'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import { createTauriEngine } from './engine'
import { createTauriPlatform } from './platform'

import type { MathRenderRequest, TepstDocument } from '@tepst/platform'

vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn() }))
vi.mock('@tauri-apps/api/event', () => ({ listen: vi.fn() }))

const invokeMock = vi.mocked(invoke)
const listenMock = vi.mocked(listen)

describe('Tauri の実装', () => {
  beforeEach(() => {
    invokeMock.mockReset()
    listenMock.mockReset()
  })

  it('エンジンの操作を 03 §5 の名前のコマンドで呼び、PDF を Uint8Array にする', async () => {
    const previewResult = { generation: 1, pages: [], diagnostics: [], elapsedMs: 0 }
    const checkResult = { generation: 2, pageCount: 1, diagnostics: [], elapsedMs: 0 }
    invokeMock
      .mockResolvedValueOnce(5)
      .mockResolvedValueOnce(previewResult)
      .mockResolvedValueOnce(checkResult)
      .mockResolvedValueOnce(new Uint8Array([1, 2]).buffer)
      .mockResolvedValueOnce(null)
    const doc = {
      schemaVersion: 1,
      meta: {
        title: '無題',
        author: '',
        lang: 'ja',
        createdAt: '2026-10-30T02:00:00Z',
        generator: 'tepst/1.0.0-alpha.0',
      },
      settings: {
        page: {
          paper: 'a4',
          orientation: 'portrait',
          margin: { top: '25mm', bottom: '25mm', left: '20mm', right: '20mm' },
          columns: 1,
        },
        text: { font: ['XITS', 'Noto Serif JP'], size: '10.5pt', lang: 'ja', leading: '1.0em', justify: true },
        heading: { numbering: '1.1' },
        math: { trailingPunctuation: [',', '.'] },
        template: 'default',
        plugins: [],
      },
      body: [],
    } satisfies TepstDocument

    const session = await createTauriEngine().open()
    await expect(session.preview(doc, { generation: 1, isFullRefresh: false })).resolves.toEqual(previewResult)
    await expect(session.check(doc, { generation: 2 })).resolves.toEqual(checkResult)
    const pdf = await session.exportPdf(doc)
    await session.close()

    expect(pdf).toEqual(new Uint8Array([1, 2]))
    const docJson = JSON.stringify(doc)
    expect(invokeMock.mock.calls).toEqual([
      ['engine_open'],
      ['engine_preview', { sessionId: 5, docJson, optsJson: '{"generation":1,"isFullRefresh":false}' }],
      ['engine_check', { sessionId: 5, docJson, optsJson: '{"generation":2}' }],
      ['engine_export_pdf', { sessionId: 5, docJson, optsJson: '{}' }],
      ['engine_close', { sessionId: 5 }],
    ])
  })

  it('数式の描画を 03 §5 の名前のコマンドで呼ぶ', async () => {
    const rendered = { type: 'rendered', svg: '<svg/>', widthPt: 1, heightPt: 2, baselinePt: 1 }
    invokeMock.mockResolvedValueOnce(3).mockResolvedValueOnce(rendered).mockResolvedValueOnce(null)
    const request: MathRenderRequest = {
      src: 'x',
      syntax: 'typst',
      mode: 'display',
      style: { font: [], size: '10.5pt', lang: 'ja', leading: '1.0em' },
    }

    const renderer = await createTauriEngine().openMathRenderer()
    await expect(renderer.render(request)).resolves.toEqual(rendered)
    await renderer.close()

    expect(invokeMock.mock.calls).toEqual([
      ['engine_open_math_renderer'],
      ['engine_render_math', { rendererId: 3, requestJson: JSON.stringify(request) }],
      ['engine_close_math_renderer', { rendererId: 3 }],
    ])
  })

  it('エンジンの版とビルド識別子を引数なしのコマンドで取得する', async () => {
    const expected = { version: '1.0.0-alpha.0', buildId: 'a1b2c3d4' }
    invokeMock.mockResolvedValue(expected)

    await expect(createTauriEngine().engineVersion()).resolves.toEqual(expected)
    expect(invokeMock).toHaveBeenCalledExactlyOnceWith('engine_version')
  })

  it('数式の書き方の検査を 03 §5 の名前のコマンドで呼ぶ', async () => {
    invokeMock.mockResolvedValueOnce({ type: 'valid' })

    await expect(createTauriEngine().checkMath('x,', 'typst')).resolves.toEqual({ type: 'valid' })

    expect(invokeMock.mock.calls).toEqual([['engine_check_math', { requestJson: '{"src":"x,","syntax":"typst"}' }]])
  })

  it('saveBinary はバイト列を本文、残りをヘッダで渡す', async () => {
    invokeMock.mockResolvedValueOnce(null)
    const data = new Uint8Array([1])
    const filters = [{ name: 'PDF', extensions: ['pdf'] }]

    await expect(createTauriPlatform().saveBinary(data, '文書.pdf', filters)).resolves.toBeNull()

    const [command, body, options] = invokeMock.mock.calls[0] ?? []
    expect(command).toBe('platform_save_binary')
    expect(body).toBe(data)
    const header = options?.headers instanceof Headers ? null : (options?.headers as Record<string, string>)
    expect(JSON.parse(decodeURIComponent(header?.['Tepst-Save-Options'] ?? ''))).toEqual({
      suggestedName: '文書.pdf',
      filters,
    })
  })

  it('saveSameNamePdf はバイト列を本文、トークンと上書きの指定をヘッダで渡す（#555）', async () => {
    const written = { status: 'written', name: '文書.pdf' }
    invokeMock.mockResolvedValueOnce(written)
    const data = new Uint8Array([1])
    const platform = createTauriPlatform()

    expect(platform.capabilities.sameNamePdf).toBe(true)
    await expect(platform.saveSameNamePdf({ id: 'token', name: '文書.tepst' }, data, true)).resolves.toEqual(written)

    const [command, body, options] = invokeMock.mock.calls[0] ?? []
    expect(command).toBe('platform_save_same_name_pdf')
    expect(body).toBe(data)
    const header = options?.headers instanceof Headers ? null : (options?.headers as Record<string, string>)
    expect(JSON.parse(decodeURIComponent(header?.['Tepst-Same-Name-Pdf'] ?? ''))).toEqual({
      file: 'token',
      overwrite: true,
    })
  })

  it('saveSameNamePdf は形の誤った引数を、コマンドを呼ばずに INTERNAL で断る', async () => {
    const platform = createTauriPlatform()
    const handle = { id: 'token', name: 'a.tepst' }
    const data = new Uint8Array([1])
    for (const [file, bytes, overwrite] of [
      [null, data, false],
      [{ id: 1 }, data, false],
      [handle, [1], false],
      [handle, data, 'yes'],
    ] as const) {
      await expect(
        platform.saveSameNamePdf(
          file as unknown as { id: string; name: string },
          bytes as unknown as Uint8Array<ArrayBuffer>,
          overwrite as unknown as boolean,
        ),
      ).rejects.toMatchObject({ code: 'INTERNAL' })
    }
    expect(invokeMock).not.toHaveBeenCalled()
  })

  it('文書を開く・保存するを 03 §5.1 の名前のコマンドで呼び、パスではなくトークンだけを渡す', async () => {
    const handle = { id: 'token', name: 'a.tepst' }
    invokeMock.mockResolvedValueOnce(null).mockResolvedValueOnce(handle).mockResolvedValueOnce(null)
    const document = { schemaVersion: 1, body: [] } as unknown as TepstDocument
    const platform = createTauriPlatform()

    expect(platform.capabilities.documentFiles).toBe(true)
    await expect(platform.openDocument()).resolves.toBeNull()
    await expect(platform.saveDocument({ document, assets: { id: 'assets' } }, handle)).resolves.toEqual(handle)
    await expect(platform.saveDocument({ document, assets: { id: 'assets' } })).resolves.toBeNull()

    const docJson = JSON.stringify(document)
    expect(invokeMock.mock.calls).toEqual([
      ['platform_open_document'],
      ['platform_save_document', { docJson, storeId: 'assets', target: 'token' }],
      ['platform_save_document', { docJson, storeId: 'assets', target: null }],
    ])
  })

  it('文字列でない置き場の ID は、コマンドを呼ばずに INTERNAL にする（Tauri は null を引数が無いのと同じに読むため）', async () => {
    const engine = createTauriEngine()
    for (const assets of [null, 1, { id: 'store' }]) {
      await expect(engine.open({ assets: { id: assets as unknown as string } })).rejects.toMatchObject({
        code: 'INTERNAL',
      })
    }
    expect(invokeMock).not.toHaveBeenCalled()
  })

  it('画像の置き場を 03 §5.1 の名前のコマンドで使い、バイト列は本文、置き場はヘッダで渡す', async () => {
    const asset = { id: 'assets/a.png' }
    const failure = { code: 'INVALID_DOCUMENT', message: '対応していない画像です' }
    invokeMock
      .mockResolvedValueOnce({ id: 'store' })
      .mockResolvedValueOnce(asset)
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce(asset)
      .mockRejectedValueOnce(failure)
    const platform = createTauriPlatform()
    const data = new Uint8Array([1])

    expect(platform.capabilities.images).toBe(true)
    const store = await platform.createAssetStore()
    await expect(platform.pickImage(store)).resolves.toEqual(asset)
    // キャンセル
    await expect(platform.pickImage(store)).resolves.toBeNull()
    await expect(platform.importImage(store, data)).resolves.toEqual(asset)
    // ヘッダに書けない文字のトークンも、Rust が INTERNAL で断れるように渡す
    await expect(platform.importImage({ id: '置き場' }, data)).rejects.toBe(failure)

    expect(invokeMock.mock.calls).toEqual([
      ['platform_create_asset_store'],
      ['platform_pick_image', { storeId: 'store' }],
      ['platform_pick_image', { storeId: 'store' }],
      ['platform_import_image', data, { headers: { 'Tepst-Asset-Store': 'store' } }],
      ['platform_import_image', data, { headers: { 'Tepst-Asset-Store': encodeURIComponent('置き場') } }],
    ])
  })

  it('置き場の画像を生のバイト列で読み、末尾の 1 バイトを形式にする', async () => {
    const response = (bytes: readonly number[]): ArrayBuffer => new Uint8Array(bytes).buffer
    invokeMock
      .mockResolvedValueOnce(response([1, 2, 3, 0]))
      .mockResolvedValueOnce(response([9, 4]))
      .mockResolvedValueOnce(response([1, 5]))
      .mockResolvedValueOnce(response([]))
      .mockResolvedValueOnce([1, 0])
    const platform = createTauriPlatform()
    const store = { id: 'store' }

    const png = await platform.readAsset(store, 'assets/a.png')
    expect(png.type).toBe('image/png')
    expect([...png.data]).toEqual([1, 2, 3])
    const svg = await platform.readAsset(store, 'assets/a.svg')
    expect(svg.type).toBe('image/svg+xml')
    expect([...svg.data]).toEqual([9])
    // 知らない形式・空・バイト列でない応答は INTERNAL
    for (let index = 0; index < 3; index += 1) {
      await expect(platform.readAsset(store, 'assets/b.png')).rejects.toMatchObject({ code: 'INTERNAL' })
    }
    expect(invokeMock.mock.calls).toEqual(
      ['assets/a.png', 'assets/a.svg', 'assets/b.png', 'assets/b.png', 'assets/b.png'].map((id) => [
        'platform_read_asset',
        { storeId: 'store', id },
      ]),
    )

    // 文字列でない置き場・ID は、コマンドを呼ばずに断る
    invokeMock.mockClear()
    for (const [badStore, id] of [
      [{ id: null }, 'assets/a.png'],
      [{ id: { id: 'store' } }, 'assets/a.png'],
      [null, 'assets/a.png'],
      [undefined, 'assets/a.png'],
      ['store', 'assets/a.png'],
      [store, null],
      [store, 1],
    ] as const) {
      await expect(
        platform.readAsset(badStore as unknown as { id: string }, id as unknown as string),
      ).rejects.toMatchObject({ code: 'INTERNAL' })
    }
    expect(invokeMock).not.toHaveBeenCalled()
  })

  it('置き場のアセットの一覧と、保存で書かない印をコマンドに渡す（#503）', async () => {
    const listed = [{ id: 'assets/a.png', size: 2, excluded: false }]
    invokeMock.mockResolvedValueOnce(listed).mockResolvedValueOnce(null)
    const platform = createTauriPlatform()
    const store = { id: 'store' }

    await expect(platform.listAssets(store)).resolves.toBe(listed)
    await expect(platform.setAssetsExcluded(store, ['assets/a.png'], true)).resolves.toBeUndefined()
    expect(invokeMock.mock.calls).toEqual([
      ['platform_list_assets', { storeId: 'store' }],
      ['platform_set_assets_excluded', { storeId: 'store', ids: ['assets/a.png'], excluded: true }],
    ])

    // 形の誤りは、コマンドを呼ばずに断る
    invokeMock.mockClear()
    for (const badStore of [{ id: null }, null, 'store']) {
      await expect(platform.listAssets(badStore as unknown as { id: string })).rejects.toMatchObject({
        code: 'INTERNAL',
      })
    }
    for (const [badStore, ids, isExcluded] of [
      [{ id: null }, [], true],
      [store, null, true],
      [store, [1], true],
      [store, [], null],
    ] as const) {
      await expect(
        platform.setAssetsExcluded(
          badStore as unknown as { id: string },
          ids as unknown as string[],
          isExcluded as unknown as boolean,
        ),
      ).rejects.toMatchObject({ code: 'INTERNAL' })
    }
    expect(invokeMock).not.toHaveBeenCalled()
  })

  it('設定・最近使ったファイル・ウィンドウタイトル・閉じる前の確認をコマンド経由で行う', async () => {
    const unlisten = vi.fn()
    let emitBeforeClose: (() => void) | undefined
    listenMock.mockImplementation((_event, handler) => {
      emitBeforeClose = () => {
        handler({ event: 'tepst://before-close', id: 1, payload: undefined })
      }
      return Promise.resolve(unlisten)
    })
    const settings = {
      locale: 'ja',
      theme: 'dark',
      defaultMathSyntax: 'typst',
      viewMode: 'editor',
      splitRatio: 0.5,
      editorZoom: 100,
    }
    const recent = [{ id: 'recent-1', name: 'doc.tepst', openedAt: '2026-11-19T00:00:00Z' }]
    invokeMock
      .mockResolvedValueOnce(recent)
      .mockResolvedValueOnce(settings)
      .mockResolvedValueOnce(undefined)
      .mockResolvedValueOnce(undefined)
      .mockResolvedValueOnce(undefined)
      .mockResolvedValueOnce(undefined)
      .mockResolvedValueOnce(undefined)
      .mockResolvedValueOnce(undefined)

    const platform = createTauriPlatform()
    await expect(platform.recentFiles()).resolves.toEqual(recent)
    await expect(platform.getSettings()).resolves.toEqual(settings)
    await platform.setSettings({ theme: 'dark' })
    await platform.setWindowTitle('● doc.tepst - Tepst')
    await platform.requestClose()

    const canClose = vi
      .fn()
      .mockResolvedValueOnce(false)
      .mockRejectedValueOnce(new Error('boom'))
      .mockResolvedValueOnce(true)
    const unsubscribe = platform.onBeforeClose(canClose)

    // listen の完了後に platform_set_close_guard(true) が呼ばれる
    await vi.waitFor(() => {
      expect(invokeMock.mock.calls).toContainEqual(['platform_set_close_guard', { enabled: true }])
    })

    // 1 回目: false なので platform_confirm_close を呼ばない
    emitBeforeClose?.()
    await vi.waitFor(() => {
      expect(canClose).toHaveBeenCalledTimes(1)
    })
    expect(invokeMock.mock.calls.some(([command]) => command === 'platform_confirm_close')).toBe(false)

    // 2 回目: reject しても未処理エラーにならず、platform_confirm_close を呼ばない
    emitBeforeClose?.()
    await vi.waitFor(() => {
      expect(canClose).toHaveBeenCalledTimes(2)
    })
    expect(invokeMock.mock.calls.some(([command]) => command === 'platform_confirm_close')).toBe(false)

    // 3 回目: true なので platform_confirm_close を呼ぶ
    emitBeforeClose?.()
    await vi.waitFor(() => {
      expect(invokeMock.mock.calls.some(([command]) => command === 'platform_confirm_close')).toBe(true)
    })

    unsubscribe()
    await vi.waitFor(() => {
      expect(unlisten).toHaveBeenCalledTimes(1)
    })
    expect(invokeMock.mock.calls).toContainEqual(['platform_set_close_guard', { enabled: true }])
    expect(invokeMock.mock.calls).toContainEqual(['platform_set_close_guard', { enabled: false }])
    expect(invokeMock.mock.calls).toContainEqual(['platform_set_settings', { patchJson: '{"theme":"dark"}' }])
    expect(invokeMock.mock.calls).toContainEqual(['platform_set_window_title', { title: '● doc.tepst - Tepst' }])
    expect(invokeMock.mock.calls).toContainEqual(['platform_request_close'])

    await expect(platform.setSettings({ editorZoom: Number.NaN })).rejects.toMatchObject({ code: 'INTERNAL' })
  })
})
