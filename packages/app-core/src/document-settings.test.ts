// 初版: Antigravity / Gemini 4 Neon / 2026-11-20 (#133)
// @vitest-environment happy-dom
// 文書設定と段落の揃えの Action（F-02）
import { DEFAULT_APP_SETTINGS } from '@tepst/platform'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { createAppApi } from './app-api'
import {
  BUNDLED_CJK_FONTS,
  BUNDLED_LATIN_FONTS,
  MATH_TRAILING_PUNCTUATION_OPTIONS,
  isSameDocumentSettings,
  isValidColumns,
  isValidDocumentSettings,
  isValidFirstLineIndent,
  isValidHeadingNumbering,
  isValidLang,
  isValidLeading,
  isValidMargin,
  isValidPaper,
  isValidTextSize,
  isValidTrailingPunctuation,
  joinTextFonts,
  splitTextFonts,
} from './document-settings'

import type { DocumentSettings, EngineApi, EngineSession, PlatformApi } from '@tepst/platform'

const createFixture = () => {
  const exportPdf = vi.fn<EngineSession['exportPdf']>().mockResolvedValue(new Uint8Array([0x25, 0x50, 0x44, 0x46]))
  const close = vi.fn<EngineSession['close']>().mockResolvedValue()
  const preview = vi.fn<EngineSession['preview']>()
  const check = vi
    .fn<EngineSession['check']>()
    .mockImplementation((_doc, opts) =>
      Promise.resolve({ generation: opts.generation, pageCount: 1, diagnostics: [], elapsedMs: 1, usedAssets: [] }),
    )
  const open = vi.fn<EngineApi['open']>().mockResolvedValue({ preview, check, exportPdf, close })
  const renderMath = vi.fn().mockResolvedValue({
    type: 'rendered',
    svg: '<svg xmlns="http://www.w3.org/2000/svg"></svg>',
    widthPt: 10,
    heightPt: 10,
    baselinePt: 8,
  })
  const engine: EngineApi = {
    openDocument: vi.fn(),
    writeDocument: vi.fn(),
    open,
    openMathRenderer: vi.fn<EngineApi['openMathRenderer']>().mockResolvedValue({
      render: renderMath,
      close: vi.fn().mockResolvedValue(undefined),
    }),
    engineVersion: vi.fn(),
    checkMath: vi.fn<EngineApi['checkMath']>(),
  }
  const platform: PlatformApi = {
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
    saveBinary: vi.fn().mockResolvedValue({ id: 'pdf', name: 'document.pdf' }),
    recentFiles: vi.fn().mockResolvedValue([]),
    openRecentFile: vi.fn(),
    getSettings: vi.fn().mockResolvedValue({
      locale: 'ja',
      theme: 'light',
      defaultMathSyntax: 'typst',
      viewMode: 'editor',
      splitRatio: 0.5,
      editorZoom: 100,
      defaultDocumentSettings: DEFAULT_APP_SETTINGS.defaultDocumentSettings,
      documentSettingsDialogItems: DEFAULT_APP_SETTINGS.documentSettingsDialogItems,
    }),
    setSettings: vi.fn().mockResolvedValue(undefined),
    setWindowTitle: vi.fn().mockResolvedValue(undefined),
    requestClose: vi.fn().mockResolvedValue(undefined),
    onBeforeClose: vi.fn().mockReturnValue(() => {}),
  }
  return { app: createAppApi(platform, engine), check, exportPdf, renderMath }
}

afterEach(() => {
  vi.useRealTimers()
  document.body.innerHTML = ''
})

describe('文書設定の検証とフォント補助', () => {
  it('文字サイズ・行間・余白・用紙・段数・言語・見出し番号の妥当性を判定する', () => {
    expect(isValidTextSize('10.5pt')).toBe(true)
    expect(isValidTextSize('0pt')).toBe(false)
    expect(isValidTextSize('0.0pt')).toBe(false)
    expect(isValidTextSize('.5pt')).toBe(false)
    expect(isValidTextSize('1.0em')).toBe(false)
    expect(isValidTextSize(`${'9'.repeat(310)}pt`)).toBe(false)

    expect(isValidLeading('1.0em')).toBe(true)
    expect(isValidLeading('0pt')).toBe(true)
    expect(isValidLeading('.5em')).toBe(false)
    expect(isValidLeading('50%')).toBe(false)
    expect(isValidLeading(`${'9'.repeat(310)}em`)).toBe(false)

    expect(isValidMargin('20mm')).toBe(true)
    expect(isValidMargin('0mm')).toBe(true)
    expect(isValidMargin('10%')).toBe(true)
    expect(isValidMargin('.5mm')).toBe(false)
    expect(isValidMargin('-5mm')).toBe(false)
    expect(isValidMargin(`${'9'.repeat(310)}mm`)).toBe(false)

    expect(isValidPaper('a4')).toBe(true)
    expect(isValidPaper('jis-b5')).toBe(true)
    expect(isValidPaper('A4')).toBe(false)
    expect(isValidPaper('b99')).toBe(false)
    expect(isValidPaper('a4 ')).toBe(false)

    expect(isValidColumns(1)).toBe(true)
    expect(isValidColumns(1000)).toBe(true)
    expect(isValidColumns(0)).toBe(false)
    expect(isValidColumns(1001)).toBe(false)
    expect(isValidColumns(1.5)).toBe(false)

    expect(isValidLang('ja')).toBe(true)
    expect(isValidLang('en')).toBe(true)
    expect(isValidLang('j')).toBe(false)
    expect(isValidLang('ja-JP')).toBe(false)

    expect(isValidHeadingNumbering(undefined)).toBe(true)
    expect(isValidHeadingNumbering('1.1')).toBe(true)
    expect(isValidHeadingNumbering('')).toBe(false)
    expect(isValidHeadingNumbering('---')).toBe(false)

    expect(isValidFirstLineIndent(undefined)).toBe(true)
    expect(isValidFirstLineIndent('1em')).toBe(true)
    expect(isValidFirstLineIndent('10.5pt')).toBe(true)
    expect(isValidFirstLineIndent('0em')).toBe(false)
    expect(isValidFirstLineIndent('-1em')).toBe(false)
    expect(isValidFirstLineIndent('10%')).toBe(false)
    expect(isValidFirstLineIndent('')).toBe(false)
    expect(isValidFirstLineIndent(null as unknown as string)).toBe(false)

    expect(isValidTrailingPunctuation([])).toBe(true)
    expect(isValidTrailingPunctuation(MATH_TRAILING_PUNCTUATION_OPTIONS)).toBe(true)
    expect(isValidTrailingPunctuation([',', ','])).toBe(false)
    expect(isValidTrailingPunctuation(['!'])).toBe(false)
    expect(isValidTrailingPunctuation([1] as unknown as string[])).toBe(false)
  })

  it('欧文フォントと和文フォントを相互に変換し、単一・逆順の配列も壊さない', () => {
    // 欧文の候補に和文フォントを混ぜない（S1）
    for (const font of BUNDLED_CJK_FONTS) {
      expect((BUNDLED_LATIN_FONTS as readonly string[]).includes(font)).toBe(false)
    }
    expect(splitTextFonts(['XITS', 'Noto Serif JP'])).toEqual({ latin: 'XITS', cjk: 'Noto Serif JP' })
    expect(splitTextFonts(['Noto Serif JP', 'XITS'])).toEqual({ latin: 'XITS', cjk: 'Noto Serif JP' })
    expect(splitTextFonts(['XITS'])).toEqual({ latin: 'XITS', cjk: '' })
    expect(joinTextFonts('XITS', 'Noto Sans JP')).toEqual(['XITS', 'Noto Sans JP'])
    expect(joinTextFonts('XITS', '')).toEqual(['XITS'])
    expect(joinTextFonts('Noto Sans JP', 'Noto Sans JP')).toEqual(['Noto Sans JP'])
    // 既存文書の欧文欄に和文フォントがある状態で別の和文フォントを選んだら、選んだ和文フォントを先にする
    expect(joinTextFonts('Noto Sans JP', 'Noto Serif JP')).toEqual(['Noto Serif JP', 'Noto Sans JP'])
  })

  it('キー順が異なる同じ文書設定を同一と判定する', () => {
    const a: DocumentSettings = {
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
    }
    const b: DocumentSettings = {
      plugins: [],
      template: 'default',
      math: { trailingPunctuation: [',', '.'] },
      heading: { numbering: '1.1' },
      text: { justify: true, leading: '1.0em', lang: 'ja', size: '10.5pt', font: ['XITS', 'Noto Serif JP'] },
      page: {
        columns: 1,
        margin: { right: '20mm', left: '20mm', bottom: '25mm', top: '25mm' },
        orientation: 'portrait',
        paper: 'a4',
      },
    }
    expect(isSameDocumentSettings(a, b)).toBe(true)
  })
})

describe('文書設定の Action（F-02）', () => {
  it('設定の変更がプレビュー検査・PDF 出力に反映され、Undo で元に戻る', async () => {
    vi.useFakeTimers()
    const { app, check, exportPdf } = createFixture()
    const host = document.createElement('div')
    document.body.append(host)
    const unmount = app.mountEditor(host)

    await vi.runAllTimersAsync()
    check.mockClear()

    await app.run('format.openDocumentSettings')
    expect(app.state.getSnapshot().dialog).toBe('documentSettings')

    const initial = app.state.getSnapshot().documentSettings
    const updated: DocumentSettings = {
      ...initial,
      page: {
        ...initial.page,
        paper: 'a5',
        orientation: 'landscape',
        margin: { top: '15mm', bottom: '15mm', left: '12mm', right: '12mm' },
        columns: 2,
      },
      text: {
        ...initial.text,
        font: ['DejaVu Sans Mono', 'Noto Sans JP'],
        size: '12pt',
        leading: '1.5em',
        justify: false,
        lang: 'en',
        firstLineIndent: '1em',
      },
      heading: {},
      math: { trailingPunctuation: [',', '。'] },
    }

    expect(isValidDocumentSettings(updated)).toBe(true)
    await app.run('format.updateDocumentSettings', updated)
    expect(app.state.getSnapshot().documentSettings).toEqual(updated)
    expect(app.state.getSnapshot().document.isDirty).toBe(true)
    expect(app.state.getSnapshot().document.canUndo).toBe(true)

    // 裏の組版（プレビュー検査）に変更が反映される
    await vi.advanceTimersByTimeAsync(1100)
    expect(check).toHaveBeenCalled()
    expect(check.mock.calls.at(-1)?.[0].settings).toEqual(updated)

    // PDF 出力にも変更が反映される
    await app.run('file.exportPdf')
    expect(exportPdf).toHaveBeenCalledTimes(1)
    expect(exportPdf.mock.calls[0]?.[0].settings).toEqual(updated)

    // Undo で元に戻る
    await app.run('edit.undo')
    expect(app.state.getSnapshot().documentSettings).toEqual(initial)
    expect(app.state.getSnapshot().document.isDirty).toBe(false)

    unmount()
    await app.dispose()
  })

  it('不正な設定や同じ設定では文書を変更しない', async () => {
    const { app } = createFixture()
    const initial = app.state.getSnapshot().documentSettings

    await app.run('format.updateDocumentSettings', initial)
    expect(app.state.getSnapshot().document.canUndo).toBe(false)

    await app.run('format.updateDocumentSettings', {
      ...initial,
      text: { ...initial.text, size: '0pt' },
    })
    expect(app.state.getSnapshot().documentSettings).toEqual(initial)
    expect(app.state.getSnapshot().document.canUndo).toBe(false)

    expect(
      isValidDocumentSettings({
        ...initial,
        text: { ...initial.text, firstLineIndent: '1em' },
        math: { trailingPunctuation: [] },
      }),
    ).toBe(true)

    const badIndent: DocumentSettings = { ...initial, text: { ...initial.text } }
    Reflect.set(badIndent.text, 'firstLineIndent', null)
    expect(isValidDocumentSettings(badIndent)).toBe(false)
    expect(isValidDocumentSettings({ ...initial, text: { ...initial.text, firstLineIndent: '0em' } })).toBe(false)

    const badPunctuation: DocumentSettings = { ...initial, math: { trailingPunctuation: [] } }
    Reflect.set(badPunctuation.math, 'trailingPunctuation', [1])
    expect(isValidDocumentSettings(badPunctuation)).toBe(false)
    expect(isValidDocumentSettings({ ...initial, math: { trailingPunctuation: [',', ','] } })).toBe(false)
    expect(isValidDocumentSettings({ ...initial, math: { trailingPunctuation: ['!'] } })).toBe(false)

    await app.dispose()
  })
})
