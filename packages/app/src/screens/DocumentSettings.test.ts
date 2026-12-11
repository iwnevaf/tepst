// 初版: Antigravity / Gemini 4 Neon / 2026-11-20 (#133)
// 書式設定の画面（F-02）。同梱フォント・段落の揃え・文書全体の設定・Undo・数式の再描画を確かめる
import { createAppApi } from '@tepst/app-core'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { nextTick } from 'vue'

import { bootstrap } from '../bootstrap'

const unmounts: (() => void)[] = []
type OpenMathRenderer = Parameters<typeof createAppApi>[1]['openMathRenderer']
type RenderMath = Awaited<ReturnType<OpenMathRenderer>>['render']
type ExportPdf = Awaited<ReturnType<Parameters<typeof createAppApi>[1]['open']>>['exportPdf']

interface TestEditor {
  readonly commands: {
    readonly insertContent: (value: string | { type: string; attrs: Record<string, string | boolean> }) => boolean
    readonly setTextSelection: (position: number) => boolean
    readonly setNodeSelection: (position: number) => boolean
  }
}

const isTestEditor = (value: unknown): value is TestEditor =>
  typeof value === 'object' && value !== null && 'commands' in value

const startApp = () => {
  const check = vi
    .fn()
    .mockImplementation((_doc, opts: { generation: number }) =>
      Promise.resolve({ generation: opts.generation, pageCount: 1, diagnostics: [], elapsedMs: 1 }),
    )
  const exportPdf = vi.fn<ExportPdf>().mockResolvedValue(new Uint8Array([0x25, 0x50, 0x44, 0x46]))
  const open = vi.fn().mockResolvedValue({
    preview: vi.fn(),
    check,
    exportPdf,
    close: vi.fn().mockResolvedValue(undefined),
  })
  const renderMath = vi.fn<RenderMath>().mockImplementation((request) =>
    Promise.resolve({
      type: 'rendered',
      svg: '<svg xmlns="http://www.w3.org/2000/svg"></svg>',
      widthPt: request.style.size === '12pt' ? 21 : 10.5,
      heightPt: 10.5,
      baselinePt: 8,
    }),
  )
  const openMathRenderer = vi.fn().mockResolvedValue({
    render: renderMath,
    close: vi.fn().mockResolvedValue(undefined),
  })
  const openDocument = vi.fn().mockResolvedValue(null)
  const app = createAppApi(
    {
      kind: 'web',
      capabilities: {
        documentFiles: true,
        images: true,
        overwriteSave: false,
        sameNamePdf: false,
        systemFonts: false,
        git: false,
        plugins: false,
      },
      openDocument,
      saveDocument: vi.fn().mockResolvedValue(null),
      createAssetStore: vi.fn().mockResolvedValue({ id: 'assets' }),
      pickImage: vi.fn(),
      importImage: vi.fn(),
      readAsset: vi.fn(),
      listAssets: vi.fn(),
      setAssetsExcluded: vi.fn(),
      saveSameNamePdf: vi.fn(),
      saveBinary: vi.fn().mockResolvedValue({ id: 'pdf', name: 'document.pdf' }),
      recentFiles: vi.fn().mockResolvedValue([]),
      openRecentFile: vi.fn().mockResolvedValue(null),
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
      open,
      openDocument: vi.fn(),
      writeDocument: vi.fn(),
      openMathRenderer,
      checkMath: vi.fn(),
      engineVersion: vi.fn(),
    },
  )
  const element = document.createElement('div')
  document.body.append(element)
  unmounts.push(bootstrap(app, element))
  const editor: unknown = Reflect.get(element.querySelector('.ProseMirror') ?? {}, 'editor')
  if (!isTestEditor(editor)) {
    throw new TypeError('エディタが取り付けられていない')
  }
  return { app, element, editor, check, exportPdf, renderMath, openDocument }
}

const findButton = (root: ParentNode, text: string): HTMLButtonElement => {
  const button = [...root.querySelectorAll('button')].find((candidate) => candidate.getAttribute('aria-label') === text)
  if (!(button instanceof HTMLButtonElement)) {
    throw new Error(`ボタン「${text}」が見つからない`)
  }
  return button
}

const openMenuItem = async (root: Element, menu: string, label: string): Promise<HTMLElement> => {
  await nextTick()
  const target = [...root.querySelectorAll<HTMLButtonElement>('[role="menubar"][aria-label="メニュー"] button')].find(
    (candidate) => candidate.textContent.trim() === menu,
  )
  if (target === undefined) throw new Error(`${menu} のメニューが見つからない`)
  target.click()
  await vi.waitFor(() => {
    expect(target.getAttribute('aria-expanded')).toBe('true')
  })
  const item = [
    ...document.querySelectorAll<HTMLElement>(`[role="menu"][aria-label="${menu}"] [role^="menuitem"]`),
  ].find((candidate) => candidate.textContent.trim() === label)
  if (item === undefined) throw new Error(`「${label}」の項目が見つからない`)
  return item
}

const findSelectByLabel = (root: ParentNode, labelText: string): HTMLInputElement => {
  const label = [...root.querySelectorAll('label')].find((candidate) => candidate.textContent.trim() === labelText)
  const id = label?.getAttribute('for')
  const select = id ? root.querySelector(`#${CSS.escape(id)}`) : null
  if (!(select instanceof HTMLInputElement) || select.getAttribute('role') !== 'combobox') {
    throw new Error(`選択欄「${labelText}」が見つからない`)
  }
  return select
}

// 選択欄（TepstSelect。Vuetify の VSelect）で、表示名が optionLabel の選択肢を選ぶ。
// 生の select ではなくなったので（#365）、値を直接書き込まず、ユーザーと同じくメニューを開いて選択肢をクリックする
const chooseOption = async (control: Element | null, optionLabel: string): Promise<void> => {
  if (!(control instanceof HTMLInputElement) || control.getAttribute('role') !== 'combobox') {
    throw new Error(`選択欄が見つからない（${optionLabel} を選ぶ）`)
  }
  control.focus()
  control.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }))
  await nextTick()
  await nextTick()
  const menu = document.getElementById(control.getAttribute('aria-controls') ?? '')
  const option = [...(menu?.querySelectorAll<HTMLElement>('[role="option"]') ?? [])].find(
    (candidate) => candidate.textContent.trim() === optionLabel,
  )
  if (option === undefined) throw new Error(`選択肢「${optionLabel}」が見つからない`)
  option.click()
  await nextTick()
}

const findInputByLabel = (root: ParentNode, labelText: string): HTMLInputElement => {
  const label = [...root.querySelectorAll('label')].find((candidate) => candidate.textContent.trim() === labelText)
  const id = label?.getAttribute('for')
  const input = id ? root.querySelector(`#${CSS.escape(id)}`) : null
  if (!(input instanceof HTMLInputElement)) {
    throw new Error(`入力欄「${labelText}」が見つからない`)
  }
  return input
}

const findSwitchByLabel = (root: ParentNode, labelText: string): HTMLInputElement => {
  const input = findInputByLabel(root, labelText)
  if (input.getAttribute('role') !== 'switch') {
    throw new Error(`スイッチ「${labelText}」が見つからない`)
  }
  return input
}

class ImmediateIntersectionObserver {
  readonly #callback: IntersectionObserverCallback
  constructor(callback: IntersectionObserverCallback) {
    this.#callback = callback
  }
  observe(target: Element): void {
    queueMicrotask(() => {
      this.#callback(
        [{ target, isIntersecting: true } as IntersectionObserverEntry],
        this as unknown as IntersectionObserver,
      )
    })
  }
  unobserve(): void {}
  disconnect(): void {}
}

beforeEach(() => {
  vi.stubGlobal('visualViewport', undefined)
  vi.stubGlobal('IntersectionObserver', ImmediateIntersectionObserver)
})

afterEach(() => {
  for (const unmount of unmounts.splice(0)) {
    unmount()
  }
  document.body.innerHTML = ''
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

describe('書式設定の画面（F-02）', () => {
  it('書式メニューから文書設定を開き、同梱フォントとページ設定を変更して Undo できる', async () => {
    const { app, element, editor, exportPdf, renderMath } = startApp()
    editor.commands.insertContent({
      type: 'math',
      attrs: { id: 'm-1', display: false, syntax: 'typst', src: 'a + b' },
    })
    await vi.waitFor(() => {
      expect(renderMath).toHaveBeenCalledTimes(1)
    })

    const settingsItem = await openMenuItem(element, '書式', '文書設定…')
    settingsItem.click()
    await nextTick()

    const dialog = document.body.querySelector('[role="dialog"]')
    expect(dialog).not.toBeNull()
    if (dialog === null) return

    const latinSelect = findSelectByLabel(dialog, '欧文フォント')
    const cjkSelect = findSelectByLabel(dialog, '和文フォント')
    const paperSelect = findSelectByLabel(dialog, '用紙サイズ')
    const orientationSelect = findSelectByLabel(dialog, '向き')
    const sizeInput = findInputByLabel(dialog, '文字サイズ')

    await chooseOption(latinSelect, 'DejaVu Sans Mono')
    await chooseOption(cjkSelect, 'Noto Sans JP')
    await chooseOption(paperSelect, 'A5')
    await chooseOption(orientationSelect, '横')
    sizeInput.value = '12pt'
    sizeInput.dispatchEvent(new Event('input', { bubbles: true }))
    await nextTick()

    findButton(dialog, '適用').click()
    await vi.waitFor(() => {
      expect(app.state.getSnapshot().dialog).toBeNull()
    })
    expect(app.state.getSnapshot().documentSettings.text.font).toEqual(['DejaVu Sans Mono', 'Noto Sans JP'])
    expect(app.state.getSnapshot().documentSettings.text.size).toBe('12pt')
    expect(app.state.getSnapshot().documentSettings.page.paper).toBe('a5')
    expect(app.state.getSnapshot().documentSettings.page.orientation).toBe('landscape')

    // 数式の見た目に関わる設定を変えたので本文の式が描き直される（widthPt=21 → 2em）
    await vi.waitFor(() => {
      expect(renderMath).toHaveBeenCalledTimes(2)
    })
    expect(renderMath.mock.calls[1]?.[0].style.font).toEqual(['DejaVu Sans Mono', 'Noto Sans JP'])
    expect(renderMath.mock.calls[1]?.[0].style.size).toBe('12pt')
    await vi.waitFor(() => {
      const img = element.querySelector<HTMLImageElement>('.tepst-math__image')
      expect(img?.style.width).toBe('2em')
    })

    // PDF 出力にも反映される
    await app.run('file.exportPdf')
    expect(exportPdf.mock.calls[0]?.[0].settings.page.paper).toBe('a5')

    // Undo で元に戻り、本文の数式の表示も元の設定（widthPt=10.5 → 1em）へ描き直される
    await app.run('edit.undo')
    expect(app.state.getSnapshot().documentSettings.text.size).toBe('10.5pt')
    expect(app.state.getSnapshot().documentSettings.page.paper).toBe('a4')
    expect(renderMath).toHaveBeenCalledTimes(2)
    await vi.waitFor(() => {
      const img = element.querySelector<HTMLImageElement>('.tepst-math__image')
      expect(img?.style.width).toBe('1em')
    })
  })

  it('アクションボタンはダイアログ下部のアクション領域に配置され、フォント未変更時は元の配列を保つ', async () => {
    const { app } = startApp()
    const current = app.state.getSnapshot().documentSettings
    await app.run('format.updateDocumentSettings', {
      ...current,
      text: { ...current.text, font: ['XITS', 'Libertinus Serif', 'Noto Serif JP'] },
    })

    await app.run('format.openDocumentSettings')
    await nextTick()

    const dialog = document.body.querySelector('[role="dialog"]')
    expect(dialog).not.toBeNull()
    if (dialog === null) return

    const actions = dialog.querySelector('.v-card-actions')
    expect(actions?.querySelector('button[aria-label="キャンセル"]')).toBeInstanceOf(HTMLButtonElement)
    expect(actions?.querySelector('button[aria-label="適用"]')).toBeInstanceOf(HTMLButtonElement)
    expect(findButton(dialog, '適用').disabled).toBe(true)

    // 用紙サイズだけを変えて適用しても、元の 3 要素フォント配列を壊さない
    await chooseOption(findSelectByLabel(dialog, '用紙サイズ'), 'A5')
    await nextTick()

    findButton(dialog, '適用').click()
    await vi.waitFor(() => {
      expect(app.state.getSnapshot().dialog).toBeNull()
    })
    expect(app.state.getSnapshot().documentSettings.page.paper).toBe('a5')
    expect(app.state.getSnapshot().documentSettings.text.font).toEqual(['XITS', 'Libertinus Serif', 'Noto Serif JP'])
  })

  it('不正なサイズ・段数では適用ボタンを無効にし、見出し番号の末尾空白を書き換えない', async () => {
    const { app } = startApp()
    const current = app.state.getSnapshot().documentSettings
    await app.run('format.updateDocumentSettings', {
      ...current,
      heading: { numbering: '1.1 ' },
    })

    await app.run('format.openDocumentSettings')
    await nextTick()

    const dialog = document.body.querySelector('[role="dialog"]')
    expect(dialog).not.toBeNull()
    if (dialog === null) return

    // 開いた直後は未変更のまま（見出し番号の末尾空白が trim されない）
    expect(findButton(dialog, '適用').disabled).toBe(true)

    const sizeInput = findInputByLabel(dialog, '文字サイズ')
    sizeInput.value = '0pt'
    sizeInput.dispatchEvent(new Event('input', { bubbles: true }))
    await nextTick()
    expect(findButton(dialog, '適用').disabled).toBe(true)

    sizeInput.value = '10.5pt'
    sizeInput.dispatchEvent(new Event('input', { bubbles: true }))
    const columnsInput = findInputByLabel(dialog, '段数')
    columnsInput.value = '1e1'
    columnsInput.dispatchEvent(new Event('input', { bubbles: true }))
    await nextTick()
    expect(findButton(dialog, '適用').disabled).toBe(true)

    columnsInput.value = '0x2'
    columnsInput.dispatchEvent(new Event('input', { bubbles: true }))
    await nextTick()
    expect(findButton(dialog, '適用').disabled).toBe(true)
  })

  it('書式タブから段落の揃えを変更できる', async () => {
    const { element, editor } = startApp()
    editor.commands.insertContent('揃える段落')
    editor.commands.setTextSelection(2)
    await nextTick()

    findButton(element, '中央揃え').click()
    await nextTick()

    const paragraph = element.querySelector('.ProseMirror p')
    expect(paragraph?.getAttribute('style')).toContain('text-align: center')
  })

  it('文書設定で段落の字下げと別行数式の句読点を設定・Undo できる', async () => {
    const { app } = startApp()

    await app.run('format.openDocumentSettings')
    await nextTick()

    const dialog = document.body.querySelector('[role="dialog"]')
    expect(dialog).not.toBeNull()
    if (dialog === null) return

    // 段落の字下げを ON にすると既定値 1em が入り、量を変えられる。不正値では適用できない
    const indentSwitch = findSwitchByLabel(dialog, '段落の字下げ')
    expect(indentSwitch.checked).toBe(false)
    indentSwitch.click() // ON にする（VSwitch は click で切り替える。#365）
    await nextTick()

    const indentInput = findInputByLabel(dialog, '字下げの量')
    expect(indentInput.value).toBe('1em')
    indentInput.value = '0em'
    indentInput.dispatchEvent(new Event('input', { bubbles: true }))
    await nextTick()
    expect(findButton(dialog, '適用').disabled).toBe(true)

    indentInput.value = '2em'
    indentInput.dispatchEvent(new Event('input', { bubbles: true }))

    // 句読点のスイッチを切り替える（'.' を外し、'。' を足す）
    const periodSwitch = findSwitchByLabel(dialog, '半角ピリオド (.)')
    expect(periodSwitch.checked).toBe(true)
    periodSwitch.click() // OFF にする（VSwitch は click で切り替える。#365）

    const ideographicPeriodSwitch = findSwitchByLabel(dialog, '句点 (。)')
    expect(ideographicPeriodSwitch.checked).toBe(false)
    ideographicPeriodSwitch.click() // ON にする（VSwitch は click で切り替える。#365）
    await nextTick()

    findButton(dialog, '適用').click()
    await vi.waitFor(() => {
      expect(app.state.getSnapshot().dialog).toBeNull()
    })

    expect(app.state.getSnapshot().documentSettings.text.firstLineIndent).toBe('2em')
    expect(app.state.getSnapshot().documentSettings.math.trailingPunctuation).toEqual([',', '。'])

    // OFF にすると省略に戻る
    await app.run('format.openDocumentSettings')
    await nextTick()
    const reopened = document.body.querySelector('[role="dialog"]')
    if (reopened === null) throw new Error('ダイアログが開かなかった')
    const indentSwitchAgain = findSwitchByLabel(reopened, '段落の字下げ')
    indentSwitchAgain.click() // OFF にする（VSwitch は click で切り替える。#365）
    await nextTick()
    findButton(reopened, '適用').click()
    await vi.waitFor(() => {
      expect(app.state.getSnapshot().dialog).toBeNull()
    })
    expect(app.state.getSnapshot().documentSettings.text.firstLineIndent).toBeUndefined()

    await app.run('edit.undo')
    expect(app.state.getSnapshot().documentSettings.text.firstLineIndent).toBe('2em')
    await app.run('edit.undo')
    expect(app.state.getSnapshot().documentSettings.text.firstLineIndent).toBeUndefined()
    expect(app.state.getSnapshot().documentSettings.math.trailingPunctuation).toEqual([',', '.'])
  })

  it('編集メニューとコマンドパレットから数式のインライン／別行を切り替えられる', async () => {
    const { app, element, editor, exportPdf } = startApp()
    const toggleItem = await openMenuItem(element, '編集', '数式のインライン／別行を切り替え')
    expect(toggleItem.getAttribute('aria-disabled')).toBe('true')

    editor.commands.insertContent({
      type: 'math',
      attrs: { id: 'm-1', display: false, syntax: 'typst', src: 'a + b' },
    })
    editor.commands.setNodeSelection(1)
    await nextTick()

    expect(toggleItem.getAttribute('aria-disabled')).toBeNull()
    expect(toggleItem.getAttribute('aria-checked')).toBe('false')
    toggleItem.click()
    await nextTick()

    expect(app.describe('edit.toggleMathDisplay').pressed).toBe(true)
    await app.run('file.exportPdf')
    expect(exportPdf.mock.calls[0]?.[0].body[0]).toMatchObject({
      children: [{ type: 'math', id: 'm-1', display: true, syntax: 'typst', src: 'a + b' }],
    })

    // コマンドパレットからも切り替えられる
    await app.run('view.openCommandPalette')
    await nextTick()
    const paletteItem = [...document.body.querySelectorAll('.palette [role="option"]')].find((option) =>
      option.textContent.includes('数式のインライン／別行を切り替え'),
    )
    expect(paletteItem).toBeInstanceOf(HTMLElement)
    if (paletteItem instanceof HTMLElement) {
      paletteItem.click()
    }
    await vi.waitFor(() => {
      expect(app.describe('edit.toggleMathDisplay').pressed).toBe(false)
    })

    await app.run('file.exportPdf')
    const restoredParagraph = exportPdf.mock.calls[1]?.[0].body[0]
    if (restoredParagraph?.type !== 'paragraph') {
      throw new Error('段落が出力されなかった')
    }
    expect(restoredParagraph.children).toEqual([{ type: 'math', id: 'm-1', syntax: 'typst', src: 'a + b' }])
  })

  it('句読点をすべて OFF にして空配列で適用・Undo できる', async () => {
    const { app } = startApp()

    await app.run('format.openDocumentSettings')
    await nextTick()
    const dialog = document.body.querySelector('[role="dialog"]')
    if (dialog === null) throw new Error('ダイアログが開かなかった')

    for (const label of ['半角カンマ (,)', '半角ピリオド (.)']) {
      const toggle = findSwitchByLabel(dialog, label)
      expect(toggle.checked).toBe(true)
      toggle.click() // OFF にする（VSwitch は click で切り替える。#365）
    }
    await nextTick()

    findButton(dialog, '適用').click()
    await vi.waitFor(() => {
      expect(app.state.getSnapshot().dialog).toBeNull()
    })
    expect(app.state.getSnapshot().documentSettings.math.trailingPunctuation).toEqual([])

    await app.run('edit.undo')
    expect(app.state.getSnapshot().documentSettings.math.trailingPunctuation).toEqual([',', '.'])
  })

  it('順序が異なる句読点を含む文書では未変更時に元の順序を保ち、スイッチ操作で定義順に正規化する', async () => {
    const { app, openDocument } = startApp()
    const baseSettings = app.state.getSnapshot().documentSettings

    // 1. 順序が異なるだけの既存文書: 未変更なら適用無効、他項目変更時は元の順序を保つ
    openDocument.mockResolvedValueOnce({
      document: {
        schemaVersion: 1,
        meta: { title: '', author: '', lang: 'ja', createdAt: '', generator: '' },
        settings: { ...baseSettings, math: { trailingPunctuation: ['.', ','] } },
        body: [],
      },
      handle: { id: 'doc-1', name: 'order.tepst' },
      assets: { id: 'assets' },
      signs: { hasBom: false, unmarkedIds: 0, invalidIds: 0, duplicateIds: 0, canonical: 'matched', detected: false },
    })
    await app.run('file.open')
    await app.run('format.openDocumentSettings')
    await nextTick()

    const orderDialog = document.body.querySelector('[role="dialog"]')
    if (orderDialog === null) throw new Error('ダイアログが開かなかった')
    expect(findButton(orderDialog, '適用').disabled).toBe(true)

    await chooseOption(findSelectByLabel(orderDialog, '用紙サイズ'), 'A5')
    await nextTick()
    findButton(orderDialog, '適用').click()
    await vi.waitFor(() => {
      expect(app.state.getSnapshot().dialog).toBeNull()
    })
    expect(app.state.getSnapshot().documentSettings.math.trailingPunctuation).toEqual(['.', ','])

    // スイッチを 1 つ操作すると 8 文字の定義順に正規化される
    await app.run('format.openDocumentSettings')
    await nextTick()
    const normalizedDialog = document.body.querySelector('[role="dialog"]')
    if (normalizedDialog === null) throw new Error('ダイアログが開かなかった')
    const ideographicPeriodSwitch = findSwitchByLabel(normalizedDialog, '句点 (。)')
    ideographicPeriodSwitch.click() // ON にする（VSwitch は click で切り替える。#365）
    await nextTick()
    findButton(normalizedDialog, '適用').click()
    await vi.waitFor(() => {
      expect(app.state.getSnapshot().dialog).toBeNull()
    })
    expect(app.state.getSnapshot().documentSettings.math.trailingPunctuation).toEqual([',', '.', '。'])
  })

  it('範囲外の句読点を含む文書ではエラーを示し、スイッチ操作で正規化して回復できる', async () => {
    const { app, openDocument } = startApp()
    const baseSettings = app.state.getSnapshot().documentSettings

    openDocument.mockResolvedValueOnce({
      document: {
        schemaVersion: 1,
        meta: { title: '', author: '', lang: 'ja', createdAt: '', generator: '' },
        settings: { ...baseSettings, math: { trailingPunctuation: [',', '!'] } },
        body: [],
      },
      handle: { id: 'doc-2', name: 'invalid.tepst' },
      assets: { id: 'assets' },
      signs: { hasBom: false, unmarkedIds: 0, invalidIds: 0, duplicateIds: 0, canonical: 'matched', detected: false },
    })
    await app.run('file.open')
    await app.run('format.openDocumentSettings')
    await nextTick()

    const invalidDialog = document.body.querySelector('[role="dialog"]')
    if (invalidDialog === null) throw new Error('ダイアログが開かなかった')
    expect(invalidDialog.querySelector('.document-settings-form__error')?.textContent).toContain(
      '対応していない句読点または重複',
    )
    expect(findButton(invalidDialog, '適用').disabled).toBe(true)

    const periodSwitch = findSwitchByLabel(invalidDialog, '半角ピリオド (.)')
    periodSwitch.click() // ON にする（VSwitch は click で切り替える。#365）
    await nextTick()
    expect(invalidDialog.querySelector('.document-settings-form__error')).toBeNull()
    expect(findButton(invalidDialog, '適用').disabled).toBe(false)

    findButton(invalidDialog, '適用').click()
    await vi.waitFor(() => {
      expect(app.state.getSnapshot().dialog).toBeNull()
    })
    expect(app.state.getSnapshot().documentSettings.math.trailingPunctuation).toEqual([',', '.'])
  })
})
