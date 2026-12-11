// 初版: Claude Code / claude-opus-5-5 / 2026-10-31 (#26)

import { DEFAULT_APP_SETTINGS } from '@tepst/platform'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { createWebPlatform } from './platform'

import type { AppSettings, TepstDocument } from '@tepst/platform'

describe('createWebPlatform', () => {
  afterEach(() => {
    vi.restoreAllMocks()
    localStorage.clear()
  })

  it('渡された名前でダウンロードさせ、同じ名前を返す', async () => {
    const createObjectUrl = vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:pdf')
    const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockReturnValue()

    const handle = await createWebPlatform().saveBinary(new Uint8Array([1, 2, 3]), 'document.pdf', [])

    expect(handle).toEqual({ id: 'document.pdf', name: 'document.pdf' })
    expect(createObjectUrl).toHaveBeenCalledOnce()
    expect(click.mock.contexts).toEqual([expect.objectContaining({ href: 'blob:pdf', download: 'document.pdf' })])
  })

  it('文書を開く・保存するは使えない機能にし、呼ぶと INTERNAL で失敗する', async () => {
    const platform = createWebPlatform()

    expect(platform.capabilities.documentFiles).toBe(false)
    expect(platform.capabilities.overwriteSave).toBe(false)
    await expect(platform.openDocument()).rejects.toMatchObject({ code: 'INTERNAL' })
    await expect(platform.saveDocument({ document: emptyDocument(), assets: { id: 'assets' } })).rejects.toMatchObject({
      code: 'INTERNAL',
    })
    await expect(platform.recentFiles()).resolves.toEqual([])
    await expect(platform.openRecentFile('recent-1')).rejects.toMatchObject({ code: 'INTERNAL' })
  })

  it('同じ名前で PDF を出力するは使えない機能にし、呼ぶと INTERNAL で失敗する（#555）', async () => {
    const platform = createWebPlatform()

    expect(platform.capabilities.sameNamePdf).toBe(false)
    await expect(
      platform.saveSameNamePdf({ id: 'token', name: 'a.tepst' }, new Uint8Array([1]), false),
    ).rejects.toMatchObject({ code: 'INTERNAL' })
  })

  it('画像の置き場は使えない機能にし、呼ぶと INTERNAL で失敗する', async () => {
    const platform = createWebPlatform()

    expect(platform.capabilities.images).toBe(false)
    await expect(platform.createAssetStore()).rejects.toMatchObject({ code: 'INTERNAL' })
    await expect(platform.pickImage({ id: 'assets' })).rejects.toMatchObject({ code: 'INTERNAL' })
    await expect(platform.importImage({ id: 'assets' }, new Uint8Array([1]))).rejects.toMatchObject({
      code: 'INTERNAL',
    })
    await expect(platform.readAsset({ id: 'assets' }, 'assets/a.png')).rejects.toMatchObject({ code: 'INTERNAL' })
    await expect(platform.listAssets({ id: 'assets' })).rejects.toMatchObject({ code: 'INTERNAL' })
    await expect(platform.setAssetsExcluded({ id: 'assets' }, [], true)).rejects.toMatchObject({ code: 'INTERNAL' })
  })

  it('既定の文書の設定とダイアログの項目を保存し、別のインスタンスから読み直せる', async () => {
    const customized = {
      ...DEFAULT_APP_SETTINGS.defaultDocumentSettings,
      math: { trailingPunctuation: ['。'] },
    }
    await createWebPlatform().setSettings({
      defaultDocumentSettings: customized,
      documentSettingsDialogItems: [],
    })

    const reopened = await createWebPlatform().getSettings()
    expect(reopened.defaultDocumentSettings).toEqual(customized)
    expect(reopened.documentSettingsDialogItems).toEqual([])
  })

  it('構造の壊れた既定の文書の設定は保存を拒み、保存済みの壊れた値は既定値で読む', async () => {
    const platform = createWebPlatform()
    const broken = {
      ...DEFAULT_APP_SETTINGS.defaultDocumentSettings,
      text: { ...DEFAULT_APP_SETTINGS.defaultDocumentSettings.text, font: 'XITS' },
    }
    await expect(
      platform.setSettings({ defaultDocumentSettings: broken as unknown as AppSettings['defaultDocumentSettings'] }),
    ).rejects.toMatchObject({ code: 'INTERNAL' })

    window.localStorage.setItem(
      'tepst:settings',
      JSON.stringify({
        theme: 'dark',
        editorZoom: 'invalid',
        defaultDocumentSettings: broken,
        documentSettingsDialogItems: [1],
      }),
    )
    const settings = await createWebPlatform().getSettings()
    expect(settings.theme).toBe('dark')
    expect(settings.editorZoom).toBe(100)
    expect(settings.defaultDocumentSettings).toEqual(DEFAULT_APP_SETTINGS.defaultDocumentSettings)
    expect(settings.documentSettingsDialogItems).toEqual(DEFAULT_APP_SETTINGS.documentSettingsDialogItems)
  })

  it('設定を localStorage に保存して別のインスタンスから読み直せる', async () => {
    const first = createWebPlatform()
    await expect(first.getSettings()).resolves.toEqual({
      locale: 'ja',
      theme: 'light',
      defaultMathSyntax: 'typst',
      viewMode: 'editor',
      splitRatio: 0.5,
      editorZoom: 100,
      defaultDocumentSettings: DEFAULT_APP_SETTINGS.defaultDocumentSettings,
      documentSettingsDialogItems: DEFAULT_APP_SETTINGS.documentSettingsDialogItems,
    })

    await first.setSettings({ locale: 'en', theme: 'dark', splitRatio: 0.95, editorZoom: 124.6 })

    const reopened = createWebPlatform()
    await expect(reopened.getSettings()).resolves.toEqual({
      locale: 'en',
      theme: 'dark',
      defaultMathSyntax: 'typst',
      viewMode: 'editor',
      splitRatio: 0.8,
      editorZoom: 125,
      defaultDocumentSettings: DEFAULT_APP_SETTINGS.defaultDocumentSettings,
      documentSettingsDialogItems: DEFAULT_APP_SETTINGS.documentSettingsDialogItems,
    })
    await reopened.setSettings({ theme: undefined, locale: 'ja', editorZoom: 10 } as unknown as Partial<AppSettings>)
    await expect(reopened.getSettings()).resolves.toEqual({
      locale: 'ja',
      theme: 'dark',
      defaultMathSyntax: 'typst',
      viewMode: 'editor',
      splitRatio: 0.8,
      editorZoom: 50,
      defaultDocumentSettings: DEFAULT_APP_SETTINGS.defaultDocumentSettings,
      documentSettingsDialogItems: DEFAULT_APP_SETTINGS.documentSettingsDialogItems,
    })
    await expect(reopened.setSettings({ splitRatio: Number.NaN })).rejects.toMatchObject({ code: 'INTERNAL' })
    await expect(reopened.setSettings({ editorZoom: Number.NaN })).rejects.toMatchObject({ code: 'INTERNAL' })
    await expect(reopened.setSettings({ editorZoom: '120' as unknown as number })).rejects.toMatchObject({
      code: 'INTERNAL',
    })
    await expect(reopened.setSettings({ theme: 'invalid' as unknown as 'dark' })).rejects.toMatchObject({
      code: 'INTERNAL',
    })
  })

  it('localStorage にアクセスできないときは設定の保存を IO エラーにする', async () => {
    vi.spyOn(globalThis, 'localStorage', 'get').mockImplementation(() => {
      throw new DOMException('blocked', 'SecurityError')
    })

    const platform = createWebPlatform()
    await expect(platform.getSettings()).resolves.toMatchObject({ theme: 'light' })
    await expect(platform.setSettings({ theme: 'dark' })).rejects.toMatchObject({ code: 'IO' })
  })

  it('ウィンドウのタイトルを設定し、onBeforeClose と beforeunload の登録・解除ができる', async () => {
    const platform = createWebPlatform()
    await platform.setWindowTitle('● 無題 - Tepst')
    expect(document.title).toBe('● 無題 - Tepst')

    const handler = vi.fn().mockReturnValueOnce(false).mockReturnValueOnce(true)
    const unsubscribe = platform.onBeforeClose(handler)

    // false を返すと beforeunload をキャンセルする
    const blocked = new Event('beforeunload', { cancelable: true })
    window.dispatchEvent(blocked)
    expect(blocked.defaultPrevented).toBe(true)

    // true を返すと beforeunload をキャンセルしない
    const allowed = new Event('beforeunload', { cancelable: true })
    window.dispatchEvent(allowed)
    expect(allowed.defaultPrevented).toBe(false)

    // 解除後は beforeunload でも requestClose でも呼ばれない
    unsubscribe()
    const afterUnsubscribe = new Event('beforeunload', { cancelable: true })
    window.dispatchEvent(afterUnsubscribe)
    expect(afterUnsubscribe.defaultPrevented).toBe(false)
    await platform.requestClose()
    expect(handler).toHaveBeenCalledTimes(2)
  })
})

const emptyDocument = (): TepstDocument => ({
  schemaVersion: 1,
  meta: { title: '', author: '', lang: 'ja', createdAt: '2026-11-16T00:00:00Z', generator: 'tepst/1.0.0-alpha.0' },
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
})
