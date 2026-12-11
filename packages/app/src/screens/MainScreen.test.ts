// 初版: Claude Code / Opus 5.5 / 2026-11-16 (#114)
// 画面の骨格とアイコンツールバー（04 §5）。実際の AppApi とエディタで確かめる
import { createAppApi } from '@tepst/app-core'
import { SELECTABLE_CLASS } from '@tepst/ui'
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest'
import { nextTick } from 'vue'

import { bootstrap } from '../bootstrap'

import type { Diagnostic, PlaceholderAction } from '@tepst/app-core'

const unmounts: (() => void)[] = []

interface TestEditor {
  readonly view: {
    readonly posAtCoords: () => { pos: number; inside: number } | null
    readonly coordsAtPos: () => { left: number; right: number; top: number; bottom: number }
  }
  readonly commands: {
    readonly selectAll: () => boolean
    readonly deleteSelection: () => boolean
    readonly setTextSelection: (position: number | { from: number; to: number }) => boolean
    readonly insertContent: (value: string | { type: string; attrs: Record<string, string | boolean> }) => boolean
    readonly splitBlock: () => boolean
  }
}

const SAMPLE_TEXT = 'こんにちは、Tepst。'
type OpenMathRenderer = Parameters<typeof createAppApi>[1]['openMathRenderer']
type RenderMath = Awaited<ReturnType<OpenMathRenderer>>['render']
type CheckMath = Parameters<typeof createAppApi>[1]['checkMath']
type Check = Awaited<ReturnType<Parameters<typeof createAppApi>[1]['open']>>['check']
type Preview = Awaited<ReturnType<Parameters<typeof createAppApi>[1]['open']>>['preview']
type Platform = Parameters<typeof createAppApi>[0]

const isTestEditor = (value: unknown): value is TestEditor =>
  typeof value === 'object' && value !== null && 'commands' in value

/**
 * 画面を起動する。最初の文書は空の段落 1 つなので、範囲を選べるよう `text`（既定は SAMPLE_TEXT）を打っておく。
 * 打った文字は DocStore への通知の debounce を待っている
 */
const startApp = (
  options: {
    readonly check?: Check
    readonly preview?: Preview
    readonly openMathRenderer?: OpenMathRenderer
    readonly checkMath?: CheckMath
    readonly documentFiles?: boolean
    readonly saveAsIo?: boolean
    readonly text?: string
    /** 渡すと、エンジンの PDF の出力がこの値で失敗する */
    readonly exportPdfError?: unknown
    readonly kind?: Parameters<typeof createAppApi>[0]['kind']
    readonly recentFiles?: readonly { readonly id: string; readonly name: string; readonly openedAt: string }[]
    readonly getSettings?: Platform['getSettings']
    readonly checkForAppUpdate?: Platform['checkForAppUpdate']
    /** 開発版だけの未実装の項目（04 §5.5）。省略すると本番版と同じく無し */
    readonly placeholderActions?: readonly PlaceholderAction[]
    readonly listAssets?: Platform['listAssets']
    readonly setAssetsExcluded?: Platform['setAssetsExcluded']
    /** 渡すと、同じ名前で PDF に出力できるようにする（`capabilities.sameNamePdf` を `true` にする。#556） */
    readonly saveSameNamePdf?: Platform['saveSameNamePdf']
  } = {},
) => {
  const exportPdfError = options.exportPdfError
  const check =
    options.check ??
    vi
      .fn<Check>()
      .mockImplementation((_doc, opts) =>
        Promise.resolve({ generation: opts.generation, pageCount: 1, diagnostics: [], elapsedMs: 1 }),
      )
  const open = vi.fn().mockResolvedValue({
    preview: options.preview ?? vi.fn(),
    check,
    exportPdf:
      exportPdfError === undefined
        ? vi.fn().mockResolvedValue(new Uint8Array())
        : vi.fn().mockRejectedValue(exportPdfError),
    close: vi.fn().mockResolvedValue(undefined),
  })
  const kind = options.kind ?? 'web'
  const openDocument = vi.fn().mockResolvedValue(null)
  const saveDocument = options.saveAsIo
    ? vi.fn().mockRejectedValue({ code: 'IO', message: '書けません' })
    : vi.fn().mockResolvedValue({ id: 'file-1', name: 'sample.tepst' })
  const setWindowTitle = vi.fn().mockResolvedValue(undefined)
  const setSettings = vi.fn<Platform['setSettings']>().mockResolvedValue(undefined)
  const openRecentFile = vi.fn().mockResolvedValue(null)
  let beforeCloseHandler: (() => boolean | Promise<boolean>) | undefined
  const requestClose = vi.fn().mockImplementation(async () => {
    await beforeCloseHandler?.()
  })
  const app = createAppApi(
    {
      kind,
      ...(options.checkForAppUpdate === undefined ? {} : { checkForAppUpdate: options.checkForAppUpdate }),
      capabilities: {
        documentFiles: options.documentFiles ?? false,
        images: options.documentFiles ?? false,
        overwriteSave: kind !== 'web',
        sameNamePdf: options.saveSameNamePdf !== undefined,
        systemFonts: false,
        git: false,
        plugins: false,
      },
      openDocument,
      saveDocument,
      createAssetStore: vi.fn().mockResolvedValue({ id: 'assets' }),
      pickImage: vi.fn(),
      importImage: vi.fn(),
      readAsset: vi.fn(),
      listAssets: options.listAssets ?? vi.fn(),
      setAssetsExcluded: options.setAssetsExcluded ?? vi.fn(),
      saveSameNamePdf: options.saveSameNamePdf ?? vi.fn(),
      saveBinary: vi.fn(),
      recentFiles: vi.fn().mockResolvedValue([...(options.recentFiles ?? [])]),
      openRecentFile,
      getSettings:
        options.getSettings ??
        vi.fn().mockResolvedValue({
          locale: 'ja',
          theme: 'light',
          defaultMathSyntax: 'typst',
          viewMode: 'editor',
          splitRatio: 0.5,
          editorZoom: 100,
          documentSettingsDialogItems: ['math.trailingPunctuation'],
        }),
      setSettings,
      setWindowTitle,
      requestClose,
      onBeforeClose: vi.fn((handler: () => boolean | Promise<boolean>) => {
        beforeCloseHandler = handler
        return () => {}
      }),
    },
    {
      open,
      openDocument: vi.fn(),
      writeDocument: vi.fn(),
      openMathRenderer: options.openMathRenderer ?? vi.fn(),
      engineVersion: vi.fn(),
      checkMath: options.checkMath ?? vi.fn(),
    },
    { placeholderActions: options.placeholderActions ?? [] },
  )
  const element = document.createElement('div')
  document.body.append(element)
  unmounts.push(bootstrap(app, element))
  const editor: unknown = Reflect.get(element.querySelector('.ProseMirror') ?? {}, 'editor')
  if (!isTestEditor(editor)) {
    throw new TypeError('エディタが取り付けられていない')
  }
  const text = options.text ?? SAMPLE_TEXT
  if (text !== '') {
    editor.commands.insertContent(text)
  }
  return {
    app,
    element,
    editor,
    openDocument,
    saveDocument,
    openRecentFile,
    setWindowTitle,
    setSettings,
    requestClose,
    triggerBeforeClose: () => Promise.resolve(beforeCloseHandler?.() ?? true),
  }
}

const button = (root: ParentNode, name: string): HTMLButtonElement => {
  const found = [...root.querySelectorAll('button')].find(
    (element) => (element.getAttribute('aria-label') ?? element.textContent.trim()) === name,
  )
  if (found === undefined) {
    throw new Error(`「${name}」のボタンが見つからない`)
  }
  return found
}

const settingControl = (root: ParentNode, name: string): HTMLElement | null =>
  [...root.querySelectorAll('label')].find((label) => label.textContent.trim() === name)?.control ?? null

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

const settingsSection = (name: string): HTMLElement => {
  const heading = [...document.querySelectorAll('[role="dialog"] section > h2')].find(
    (element) => element.textContent.trim() === name,
  )
  const section = heading?.parentElement
  if (section === undefined || section === null) throw new Error(`設定「${name}」がありません`)
  return section
}

const pressShortcut = (target: EventTarget, key: string, options: KeyboardEventInit = {}): boolean => {
  const event = new KeyboardEvent('keydown', { key, ctrlKey: true, bubbles: true, cancelable: true, ...options })
  target.dispatchEvent(event)
  return event.defaultPrevented
}

beforeEach(() => {
  // happy-dom には visualViewport が無い。Vuetify のダイアログが参照するので undefined を置く（TepstDialog.test.ts と同じ）
  vi.stubGlobal('visualViewport', undefined)
})

afterEach(() => {
  for (const unmount of unmounts.splice(0)) {
    unmount()
  }
  document.getSelection()?.removeAllRanges()
  document.body.innerHTML = ''
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

describe('本文のコンテキストメニュー（#305）', () => {
  const menuName = '本文のコンテキストメニュー'
  const currentMenu = (): HTMLElement | null =>
    document.querySelector<HTMLElement>(`[role="menu"][aria-label="${menuName}"]`)
  const menuItem = (label: string): HTMLElement | undefined =>
    [...(currentMenu()?.querySelectorAll<HTMLElement>('[role^="menuitem"]') ?? [])].find(
      (item) => item.querySelector('.v-list-item-title')?.textContent === label,
    )
  const rightClick = (target: Element): boolean =>
    !target.dispatchEvent(
      new MouseEvent('contextmenu', { button: 2, clientX: 40, clientY: 60, bubbles: true, cancelable: true }),
    )

  it('選択内の右クリックで書式を出し、選んだ範囲だけに適用する', async () => {
    const { element, editor } = startApp({ text: 'abcd' })
    editor.commands.setTextSelection({ from: 2, to: 4 })
    vi.spyOn(editor.view, 'posAtCoords').mockReturnValue({ pos: 3, inside: 0 })
    const proseMirror = element.querySelector('.ProseMirror')
    if (proseMirror === null) throw new Error('本文が無い')

    expect(rightClick(proseMirror)).toBe(true)
    await vi.waitFor(() => {
      expect(menuItem('太字')).toBeDefined()
    })
    expect(menuItem('やり直す')?.getAttribute('aria-disabled')).toBe('true')
    menuItem('太字')?.click()
    expect(proseMirror.querySelector('strong')?.textContent).toBe('bc')
  })

  it('Shift+F10 とメニューキーで開き、矢印で選択して Enter で実行し、Esc で本文へ戻る', async () => {
    const { app, element, editor } = startApp({ text: 'abcd' })
    editor.commands.selectAll()
    const proseMirror = element.querySelector<HTMLElement>('.ProseMirror')
    if (proseMirror === null) throw new Error('本文が無い')
    vi.spyOn(editor.view, 'coordsAtPos').mockReturnValue({ left: 20, right: 20, top: 30, bottom: 50 })
    app.focusEditor()

    expect(pressShortcut(proseMirror, 'F10', { ctrlKey: false, shiftKey: true })).toBe(true)
    await vi.waitFor(() => {
      expect(document.activeElement).toBe(menuItem('太字'))
    })
    pressShortcut(document.activeElement ?? document, 'ArrowDown', { ctrlKey: false })
    expect(document.activeElement).toBe(menuItem('斜体'))
    pressShortcut(document.activeElement ?? document, 'Enter', { ctrlKey: false })
    await vi.waitFor(() => {
      expect(document.activeElement).toBe(proseMirror)
    })
    expect(proseMirror.querySelector('em')?.textContent).toBe('abcd')

    expect(pressShortcut(proseMirror, 'ContextMenu', { ctrlKey: false })).toBe(true)
    await vi.waitFor(() => {
      expect(document.activeElement).toBe(menuItem('太字'))
    })
    expect(menuItem('斜体')?.getAttribute('aria-checked')).toBe('true')
    pressShortcut(document.activeElement ?? document, 'Escape', { ctrlKey: false })
    await vi.waitFor(() => {
      expect(document.activeElement).toBe(proseMirror)
    })
  })

  it('再び右クリックすると新しい対象のメニューを開き、本文の外をクリックすると閉じる', async () => {
    const { element, editor } = startApp({ text: 'abcdef' })
    const proseMirror = element.querySelector('.ProseMirror')
    if (proseMirror === null) throw new Error('本文が無い')
    editor.commands.setTextSelection({ from: 2, to: 4 })
    const hit = vi.spyOn(editor.view, 'posAtCoords').mockReturnValue({ pos: 3, inside: 0 })
    const rightDown = new MouseEvent('mousedown', { button: 2, bubbles: true, cancelable: true })
    expect(proseMirror.dispatchEvent(rightDown)).toBe(false)
    expect(rightClick(proseMirror)).toBe(true)
    await vi.waitFor(() => {
      expect(document.activeElement).toBe(menuItem('太字'))
    })

    hit.mockReturnValue({ pos: 6, inside: 0 })
    expect(rightClick(proseMirror)).toBe(true)
    await new Promise<void>((resolve) => {
      setTimeout(resolve, 0)
    })
    expect(menuItem('太字')).toBeUndefined()
    expect(menuItem('元に戻す')).toBeDefined()

    document.body.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }))
    document.body.click()
    await vi.waitFor(() => {
      expect(document.activeElement).toBe(proseMirror)
    })
  })

  it('全項目が無効でも読み上げ名のあるメニュー本体にフォーカスする', async () => {
    const { app, element, editor } = startApp({ text: '' })
    const proseMirror = element.querySelector('.ProseMirror')
    if (proseMirror === null) throw new Error('本文が無い')
    vi.spyOn(editor.view, 'coordsAtPos').mockReturnValue({ left: 20, right: 20, top: 30, bottom: 50 })
    // 表を挿入できない場所（コードブロックの中）にして、表の挿入をメニューに出さない（#382）。
    // 空のブロックの型を替えただけなので履歴には残らず、元に戻す・やり直すも無効のまま
    await app.run('edit.toggleCodeBlock')
    await vi.waitFor(() => {
      expect(app.describe('edit.undo').canRun).toBe(false)
    })
    expect(app.describe('insert.table').canRun).toBe(false)
    app.focusEditor()

    // 描画とフォーカス移動を待たずに Esc を押しても閉じられる。
    expect(pressShortcut(proseMirror, 'F10', { ctrlKey: false, shiftKey: true })).toBe(true)
    expect(pressShortcut(proseMirror, 'Escape', { ctrlKey: false })).toBe(true)
    await nextTick()
    expect(currentMenu()).toBeNull()

    expect(pressShortcut(proseMirror, 'F10', { ctrlKey: false, shiftKey: true })).toBe(true)
    await vi.waitFor(() => {
      expect(currentMenu()).not.toBeNull()
      expect(document.activeElement).toBe(currentMenu())
    })
    expect(menuItem('元に戻す')?.getAttribute('aria-disabled')).toBe('true')
    expect(menuItem('やり直す')?.getAttribute('aria-disabled')).toBe('true')
    pressShortcut(document.activeElement ?? document, 'Escape', { ctrlKey: false })
    await vi.waitFor(() => {
      expect(document.activeElement).toBe(proseMirror)
    })
  })

  it('リンクの操作で開いたダイアログにフォーカスを渡す', async () => {
    const { app, element, editor } = startApp()
    editor.commands.selectAll()
    const proseMirror = element.querySelector('.ProseMirror')
    if (proseMirror === null) throw new Error('本文が無い')
    vi.spyOn(editor.view, 'posAtCoords').mockReturnValue({ pos: 2, inside: 0 })

    expect(rightClick(proseMirror)).toBe(true)
    await vi.waitFor(() => {
      expect(menuItem('リンク…')).toBeDefined()
    })
    menuItem('リンク…')?.click()
    expect(app.state.getSnapshot().dialog).toBe('link')
    await vi.waitFor(() => {
      expect(document.activeElement?.closest('[role="dialog"]')).not.toBeNull()
    })
  })

  it('本文以外と IME 変換中では独自メニューを開かない', async () => {
    const { app, element } = startApp()
    const proseMirror = element.querySelector('.ProseMirror')
    if (proseMirror === null) throw new Error('本文が無い')

    expect(rightClick(element)).toBe(false)
    app.focusEditor()
    proseMirror.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true }))
    expect(app.isEditorComposing()).toBe(true)
    expect(rightClick(proseMirror)).toBe(false)
    expect(pressShortcut(proseMirror, 'F10', { ctrlKey: false, shiftKey: true, isComposing: true })).toBe(false)
    await nextTick()
    expect(currentMenu()).toBeNull()
  })
})

describe('本文のフォーカス（#326）', () => {
  // happy-dom はマウス押下の既定のフォーカス移動を行わないので、許された場合だけテストで補う。
  const mouseClick = (target: HTMLElement, nextFocus: HTMLElement): PointerEvent => {
    const down = new PointerEvent('pointerdown', { bubbles: true, cancelable: true })
    if (target.dispatchEvent(down)) nextFocus.focus()
    target.click()
    return down
  }

  it('ツールバー・ステータスバー・画面の空白のクリック後も、本文の選択範囲を保って入力できる', async () => {
    const { element, editor } = startApp({ text: '' })
    const content = element.querySelector('.ProseMirror')
    const status = element.querySelector<HTMLElement>('.main-screen__status-bar')
    const blank = element.querySelector<HTMLElement>('.main-screen__body')
    if (status === null || blank === null) throw new Error('画面の骨格が無い')
    const toolbarButton = button(element, '編集記号')
    await vi.waitFor(() => {
      expect(document.activeElement).toBe(content)
    })
    editor.commands.insertContent(SAMPLE_TEXT)
    editor.commands.selectAll()

    for (const target of [toolbarButton, status, blank]) {
      mouseClick(target, toolbarButton)
      expect(document.activeElement).toBe(content)
    }
    editor.commands.insertContent('入れ替え')
    expect(content?.textContent).toBe('入れ替え')
  })

  it('ポップアップ外のフォーカス要求はダイアログの入力を妨げず、閉じると本文に戻る', async () => {
    const { app, element } = startApp()
    const content = element.querySelector('.ProseMirror')
    const toolbarButton = button(element, '設定…')
    toolbarButton.focus()
    toolbarButton.click()
    await nextTick()
    const dialog = document.querySelector('[role="dialog"]')
    if (dialog === null) throw new Error('設定のダイアログが無い')
    const dialogButton = button(dialog, 'ダイアログを閉じる')
    dialogButton.focus()
    app.focusEditor()
    expect(document.activeElement).toBe(dialogButton)
    dialogButton.click()
    await vi.waitFor(() => {
      expect(document.activeElement).toBe(content)
    })
  })

  it('ツールバーからパレットを開くと検索欄に移り、Esc で閉じると本文に戻る', async () => {
    const { element } = startApp()
    const content = element.querySelector('.ProseMirror')
    const toolbarButton = button(element, 'コマンドパレット')
    mouseClick(toolbarButton, toolbarButton)
    await nextTick()
    const input = document.querySelector('input[role="combobox"]')
    if (input === null) throw new Error('パレットの検索欄が無い')
    await vi.waitFor(() => {
      expect(document.activeElement).toBe(input)
    })
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))
    await vi.waitFor(() => {
      expect(document.activeElement).toBe(content)
    })
  })

  it('本文の IME 変換中は画面のクリックで blur せず、変換の確定後はフォーカス復帰を再開する', async () => {
    const { app, element } = startApp({ text: '' })
    const content = element.querySelector('.ProseMirror')
    const status = element.querySelector<HTMLElement>('.main-screen__status-bar')
    if (content === null || status === null) throw new Error('本文かステータスバーが無い')
    await vi.waitFor(() => {
      expect(document.activeElement).toBe(content)
    })
    const toolbarButton = button(element, '編集記号')
    content.dispatchEvent(new CompositionEvent('compositionstart'))
    expect(app.isEditorComposing()).toBe(true)
    expect(mouseClick(status, toolbarButton).defaultPrevented).toBe(true)
    const menuButton = button(element, '表示')
    const paletteButton = button(element, 'コマンドパレット')
    expect(mouseClick(menuButton, menuButton).defaultPrevented).toBe(true)
    expect(mouseClick(paletteButton, paletteButton).defaultPrevented).toBe(true)
    expect(app.describe('view.openCommandPalette').canRun).toBe(false)
    await nextTick()
    expect(menuButton.getAttribute('aria-expanded')).toBe('false')
    expect(app.state.getSnapshot().commandPaletteOpen).toBe(false)
    expect(document.activeElement).toBe(content)
    expect(app.isEditorComposing()).toBe(true)

    content.dispatchEvent(new CompositionEvent('compositionend'))
    expect(mouseClick(status, toolbarButton).defaultPrevented).toBe(false)
    expect(document.activeElement).toBe(content)
    expect(app.describe('view.openCommandPalette').canRun).toBe(true)
    await nextTick()
    mouseClick(menuButton, menuButton)
    await vi.waitFor(() => {
      expect(menuButton.getAttribute('aria-expanded')).toBe('true')
    })
  })
})

describe('画面の骨格', () => {
  it('設定画面の変更をその場で反映し、再起動後も復元する', async () => {
    const first = startApp({ text: '' })
    let saved = first.app.state.getSnapshot().settings
    first.setSettings.mockImplementation((patch) => {
      saved = { ...saved, ...patch }
      return Promise.resolve()
    })
    button(first.element, '設定…').click()
    await nextTick()

    const dialog = document.querySelector('[role="dialog"]')
    if (dialog === null) throw new Error('設定のダイアログがありません')
    const change = (labelText: string, optionLabel: string, root: ParentNode = dialog): Promise<void> =>
      chooseOption(settingControl(root, labelText), optionLabel)

    await change('テーマ', 'ダーク')
    await change('数式の既定の入力形式', 'LaTeX')
    await change('プレビューの表示モード', '並べて表示')
    await change('表示言語', 'English')
    await nextTick()
    expect(dialog.textContent).toContain('Current document')
    expect(first.element.querySelector('.main-screen')?.classList.contains('v-theme--dark')).toBe(true)
    expect(document.documentElement.lang).toBe('en')
    await change('Paper size', 'US Letter', settingsSection('Current document'))
    await nextTick()
    const apply = button(dialog, 'Apply')
    expect(apply.disabled).toBe(false)
    apply.click()
    await nextTick()
    expect(first.app.state.getSnapshot().documentSettings.page.paper).toBe('us-letter')
    button(dialog, 'Close dialog').click()
    await first.app.run('edit.undo')
    expect(first.app.state.getSnapshot().documentSettings.page.paper).toBe('a4')
    await first.app.run('insert.inlineMath')
    expect(first.app.state.getSnapshot().mathEditing?.value.syntax).toBe('latex')
    await first.app.run('view.setSplitRatio', 0.7)

    unmounts.pop()?.()
    const restored = startApp({ text: '', getSettings: () => Promise.resolve(saved) })
    await expect
      .poll(() => restored.element.querySelector('[role="separator"]')?.getAttribute('aria-valuenow'))
      .toBe('70')
    expect(restored.app.state.getSnapshot().settings).toMatchObject({
      locale: 'en',
      theme: 'dark',
      defaultMathSyntax: 'latex',
      viewMode: 'split',
      splitRatio: 0.7,
    })
    expect(button(restored.element, 'Settings…')).toBeDefined()
    expect(restored.element.querySelector('.main-screen')?.classList.contains('v-theme--dark')).toBe(true)
  })

  it('既定の文書設定と確認対象を保存し、再起動後も設定画面と新規文書に反映する', async () => {
    const first = startApp({ text: '' })
    let saved = first.app.state.getSnapshot().settings
    first.setSettings.mockImplementation((patch) => {
      saved = { ...saved, ...patch }
      return Promise.resolve()
    })
    button(first.element, '設定…').click()
    await nextTick()

    const defaults = settingsSection('既定の文書設定')
    const paper = settingControl(defaults, '用紙サイズ')
    const punctuation = settingControl(defaults, '数式の句読点（別行数式の中へ移す句読点）')
    if (!(punctuation instanceof HTMLInputElement)) throw new Error('確認対象を選ぶスイッチがありません')
    expect(punctuation.checked).toBe(true)
    punctuation.click()
    await chooseOption(paper, 'US Letter')
    await nextTick()
    button(defaults, '既定の文書設定を保存').click()

    await expect.poll(() => saved.defaultDocumentSettings.page.paper).toBe('us-letter')
    expect(saved.documentSettingsDialogItems).toEqual([])
    expect(first.app.state.getSnapshot().documentSettings.page.paper).toBe('a4')
    expect(first.app.state.getSnapshot().document.isDirty).toBe(false)
    await first.app.run('view.closeDialog')
    await first.app.run('file.new')
    expect(first.app.state.getSnapshot().documentSettings.page.paper).toBe('us-letter')

    unmounts.pop()?.()
    const restored = startApp({ text: '', getSettings: () => Promise.resolve(saved) })
    await restored.app.run('view.openSettings')
    await nextTick()
    const restoredDefaults = settingsSection('既定の文書設定')
    // 選択欄の入力欄は、選んだ選択肢の表示名を持つ
    expect(settingControl(restoredDefaults, '用紙サイズ')).toHaveProperty('value', 'US Letter')
    expect(settingControl(restoredDefaults, '数式の句読点（別行数式の中へ移す句読点）')).toHaveProperty(
      'checked',
      false,
    )
    expect(restored.app.state.getSnapshot().documentSettings.page.paper).toBe('us-letter')
  })

  it('ツールバーの編集記号を切り替え、新規文書でも表示を保つ', async () => {
    const { app, element } = startApp({ text: '' })
    const toggle = button(element, '編集記号')
    const paragraphEnd = '.ProseMirror p.tepst-editing-paragraph'
    expect(toggle.getAttribute('aria-pressed')).toBe('false')
    expect(element.querySelector(paragraphEnd)).toBeNull()

    toggle.click()
    await nextTick()
    expect(toggle.getAttribute('aria-pressed')).toBe('true')
    expect(element.querySelector(paragraphEnd)).not.toBeNull()

    await app.run('file.new')
    expect(element.querySelector(paragraphEnd)).not.toBeNull()
    expect(app.state.getSnapshot().document.isDirty).toBe(false)

    toggle.click()
    await nextTick()
    expect(toggle.getAttribute('aria-pressed')).toBe('false')
    expect(element.querySelector(paragraphEnd)).toBeNull()
  })

  it('分割比率をドラッグしたポインターの終了でだけ確定する', async () => {
    const { app, element } = startApp({ text: '' })
    await app.run('view.togglePreview')
    await nextTick()

    const separator = element.querySelector<HTMLElement>('[role="separator"]')
    const body = element.querySelector<HTMLElement>('.main-screen__body')
    if (separator === null || body === null) throw new Error('分割ハンドルがありません')
    vi.spyOn(body, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 1000, 600))
    Object.assign(separator, {
      setPointerCapture: vi.fn(),
      hasPointerCapture: (pointerId: number) => pointerId === 1,
    })
    const sendPointer = (type: string, pointerId: number, clientX: number, isPrimary: boolean): void => {
      separator.dispatchEvent(new PointerEvent(type, { pointerId, clientX, isPrimary, button: 0 }))
    }

    sendPointer('pointerdown', 1, 500, true)
    sendPointer('pointermove', 1, 650, true)
    await nextTick()
    expect(separator.getAttribute('aria-valuenow')).toBe('65')
    sendPointer('pointerdown', 2, 650, false)
    sendPointer('pointerup', 2, 650, false)
    sendPointer('lostpointercapture', 2, 650, false)
    await nextTick()
    expect(app.state.getSnapshot().settings.splitRatio).toBe(0.5)
    expect(separator.getAttribute('aria-valuenow')).toBe('65')

    sendPointer('pointerup', 1, 700, true)
    await nextTick()
    expect(app.state.getSnapshot().settings.splitRatio).toBe(0.7)
  })

  it('変換を取り消して正本が変わらなくてもプレビューの組版待ちを解く', async () => {
    vi.useFakeTimers()
    const preview = vi.fn<Preview>((_doc, { generation }) =>
      Promise.resolve({ generation, pages: [{ index: 0, hash: 'a', svg: '<svg/>' }], diagnostics: [], elapsedMs: 1 }),
    )
    const { app, element, editor } = startApp({ preview, text: '基準' })
    await vi.advanceTimersByTimeAsync(200)
    await app.run('view.togglePreview')
    await vi.advanceTimersByTimeAsync(0)
    expect(preview).toHaveBeenCalledOnce()

    const dom = element.querySelector('.ProseMirror')
    dom?.dispatchEvent(new CompositionEvent('compositionstart'))
    editor.commands.insertContent('変換中')
    await vi.advanceTimersByTimeAsync(200)
    expect(preview).toHaveBeenCalledOnce()
    expect(app.state.getSnapshot().typesetting.isStale).toBe(true)

    editor.commands.selectAll()
    editor.commands.insertContent('基準')
    dom?.dispatchEvent(new CompositionEvent('compositionend'))
    await vi.advanceTimersByTimeAsync(200)
    expect(preview).toHaveBeenCalledTimes(2)
    expect(app.state.getSnapshot().typesetting.isStale).toBe(false)
  })

  it('IME 中は既に待っている組版も PDF 出力も呼ばず、確定後に再開する', async () => {
    vi.useFakeTimers()
    const check = vi
      .fn<Check>()
      .mockImplementation((_doc, opts) =>
        Promise.resolve({ generation: opts.generation, pageCount: 1, diagnostics: [], elapsedMs: 1 }),
      )
    const { app, element, editor } = startApp({ check, text: '' })
    await vi.advanceTimersByTimeAsync(0)
    editor.commands.insertContent('先の編集')
    await vi.advanceTimersByTimeAsync(150)
    const dom = element.querySelector('.ProseMirror')
    dom?.dispatchEvent(new CompositionEvent('compositionstart', { data: '' }))
    editor.commands.insertContent('変換中')
    await vi.advanceTimersByTimeAsync(5000)
    expect(check).toHaveBeenCalledOnce()
    expect(app.describe('file.exportPdf').canRun).toBe(false)
    await app.run('file.exportPdf')
    expect(check).toHaveBeenCalledOnce()
    dom?.dispatchEvent(new CompositionEvent('compositionend', { data: '変換中' }))
    await vi.advanceTimersByTimeAsync(1200)
    expect(check).toHaveBeenCalledTimes(2)
    expect(app.describe('file.exportPdf').canRun).toBe(true)
  })

  it('シナリオ 3: 式をエディタに入れると、ソースの代わりに本文で組まれた式を表示する', async () => {
    vi.stubGlobal('IntersectionObserver', undefined)
    const render = vi.fn<RenderMath>().mockResolvedValue({
      type: 'rendered',
      svg: '<svg xmlns="http://www.w3.org/2000/svg" width="10" height="6"/>',
      widthPt: 10.5,
      heightPt: 5.25,
      baselinePt: 2.625,
    })
    const close = vi.fn<Awaited<ReturnType<OpenMathRenderer>>['close']>().mockResolvedValue(undefined)
    const { element, editor } = startApp({ openMathRenderer: () => Promise.resolve({ render, close }) })
    editor.commands.insertContent({
      type: 'math',
      attrs: { id: 'm-1', display: false, src: 'frac(1, 2)', syntax: 'typst' },
    })
    const formula = element.querySelector('.tepst-math')
    expect(formula?.textContent).toBe('frac(1, 2)')
    await vi.waitFor(() => {
      expect(formula?.querySelector('img')).not.toBeNull()
    })
    const image = formula?.querySelector('img')
    expect(image?.alt).toBe('frac(1, 2)')
    expect(image?.style.width).toBe('1em')
    expect(image?.style.verticalAlign).toBe('-0.25em')
    expect(formula?.querySelector('svg')).toBeNull()
  })

  it('別行数式の画像も式のベースラインを本文のベースラインにそろえ、右端の句読点と高さを合わせる（#638）', async () => {
    vi.stubGlobal('IntersectionObserver', undefined)
    const render = vi.fn<RenderMath>().mockResolvedValue({
      type: 'rendered',
      svg: '<svg xmlns="http://www.w3.org/2000/svg" width="10" height="6"/>',
      widthPt: 10.5,
      heightPt: 21,
      baselinePt: 15.75,
    })
    const close = vi.fn<Awaited<ReturnType<OpenMathRenderer>>['close']>().mockResolvedValue(undefined)
    const { element, editor } = startApp({ openMathRenderer: () => Promise.resolve({ render, close }) })
    editor.commands.insertContent({ type: 'math', attrs: { id: 'm-1', display: true, src: 'x/y', syntax: 'typst' } })
    editor.commands.insertContent('.')
    const formula = element.querySelector('.tepst-math--display')
    await vi.waitFor(() => {
      expect(formula?.querySelector('img')).not.toBeNull()
    })
    expect(render).toHaveBeenCalledWith(expect.objectContaining({ mode: 'display' }))
    expect(formula?.querySelector('img')?.style.verticalAlign).toBe('-0.5em')
    expect(formula?.querySelector('.tepst-math__punctuation')?.textContent).toBe('.')
  })

  it('シナリオ 7: プレビューを閉じて入力を止めるとステータスバーのページ数が更新される', async () => {
    vi.useFakeTimers()
    const check = vi
      .fn<Check>()
      .mockImplementation((_doc, opts) =>
        Promise.resolve({ generation: opts.generation, pageCount: 2, diagnostics: [], elapsedMs: 15 }),
      )
    const { element, editor } = startApp({ check, text: '' })
    expect(element.querySelector('.main-screen__typesetting')?.textContent).toContain('ページ数: 不明')
    await vi.advanceTimersByTimeAsync(0)
    await nextTick()
    expect(element.querySelector('.main-screen__typesetting')?.textContent).toContain('ページ数: 2')
    check.mockImplementation((_doc, opts) =>
      Promise.resolve({ generation: opts.generation, pageCount: 3, diagnostics: [], elapsedMs: 20 }),
    )
    editor.commands.insertContent('ページを増やす本文')
    await nextTick()
    expect(element.querySelector('.main-screen__typesetting')?.textContent).toContain('値が古い')
    await vi.advanceTimersByTimeAsync(1149)
    expect(check).toHaveBeenCalledOnce()
    await vi.advanceTimersByTimeAsync(1)
    await nextTick()
    const text = element.querySelector('.main-screen__typesetting')?.textContent
    expect(text).toContain('ページ数: 3')
    expect(text).toContain('20 ms')
    expect(text).not.toContain('値が古い')
    expect(check.mock.lastCall?.[0].body).toMatchObject([{ children: [{ text: 'ページを増やす本文' }] }])
  })

  it('組版失敗は前のページ数と古い印を残し、診断の本文を HTML として解釈しない', async () => {
    vi.useFakeTimers()
    const check = vi
      .fn<Check>()
      .mockImplementation((_doc, opts) =>
        Promise.resolve({ generation: opts.generation, pageCount: 2, diagnostics: [], elapsedMs: 1 }),
      )
    const { element, editor } = startApp({ check, text: '' })
    await vi.advanceTimersByTimeAsync(0)
    check.mockImplementation((_doc, opts) =>
      Promise.resolve({
        generation: opts.generation,
        diagnostics: [{ severity: 'error', message: '<img src=x onerror=alert(1)>', hints: ['hint'] }],
        elapsedMs: 10,
      }),
    )
    editor.commands.insertContent('失敗する本文')
    await vi.advanceTimersByTimeAsync(1150)
    await nextTick()
    expect(element.querySelector('.main-screen__typesetting')?.textContent).toContain('ページ数: 2')
    expect(element.querySelector('.main-screen__typesetting')?.textContent).toContain('エラー: 1')
    expect(element.querySelector('.main-screen__typesetting')?.textContent).toContain('値が古い')
    expect(element.querySelector('.main-screen__diagnostics')?.textContent).toContain('<img src=x onerror=alert(1)>')
    expect(element.querySelector('.main-screen__diagnostics img')).toBeNull()
  })

  it('文書の保存済み表示と PDF 出力の失敗トーストが共存し、閉じるとフォーカスを戻す', async () => {
    const { app, element } = startApp({ documentFiles: true, exportPdfError: new Error('内部実装の詳細') })
    await app.run('file.save')
    await app.run('file.exportPdf')
    await nextTick()
    expect(element.querySelector('[aria-live="assertive"]')?.textContent).toContain('内部エラーが発生しました')
    expect(element.textContent).not.toContain('内部実装の詳細')
    expect(element.querySelector('.main-screen__status-bar')?.textContent).toContain('sample.tepst に保存しました')
    const editor = element.querySelector<HTMLElement>('.ProseMirror')
    editor?.focus()
    const dismiss = element.querySelector<HTMLButtonElement>('.tepst-toast__messages button')
    const move = new KeyboardEvent('keydown', { key: 'F8', bubbles: true, cancelable: true })
    editor?.dispatchEvent(move)
    expect(move.defaultPrevented).toBe(true)
    expect(document.activeElement).toBe(dismiss)
    dismiss?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
    await nextTick()
    expect(element.querySelector('.tepst-toast__messages button')).toBeNull()
    expect(document.activeElement).toBe(editor)
  })

  it('新しい配布版を情報のトーストで知らせる', async () => {
    const { element } = startApp({
      kind: 'tauri',
      checkForAppUpdate: vi.fn().mockResolvedValue('1.0.0-alpha.10'),
    })

    await vi.waitFor(() => {
      expect(element.querySelector('.tepst-toast [aria-live="polite"]')?.textContent).toContain(
        'Tepst の新しいバージョン 1.0.0-alpha.10 が GitHub Releases で公開されています。',
      )
    })
  })

  it('リスト内の Tab でインデントした後も F8 で通知に移動できる', async () => {
    const { app, editor, element } = startApp({ text: '', exportPdfError: new Error('PDF') })
    editor.commands.insertContent('<ul><li><p>最初</p></li><li><p>次</p></li></ul>')
    editor.commands.setTextSelection(9)
    const content = element.querySelector<HTMLElement>('.ProseMirror')
    if (content === null) throw new Error('エディタが見つからない')
    content.focus()
    const tab = new KeyboardEvent('keydown', { key: 'Tab', bubbles: true, cancelable: true })
    content.dispatchEvent(tab)
    expect(tab.defaultPrevented).toBe(true)
    expect(content.querySelector('ul ul')).not.toBeNull()

    const empty = new KeyboardEvent('keydown', { key: 'F8', bubbles: true, cancelable: true })
    content.dispatchEvent(empty)
    expect(empty.defaultPrevented).toBe(false)
    await app.run('file.exportPdf')
    await nextTick()

    content.dispatchEvent(new KeyboardEvent('keydown', { key: 'F8', isComposing: true, bubbles: true }))
    expect(document.activeElement).toBe(content)
    content.dispatchEvent(new KeyboardEvent('keydown', { key: 'F8', bubbles: true }))
    expect(document.activeElement).toBe(element.querySelector('.tepst-toast__messages button'))
  })

  it('通知（ステータスバー）と編集パネルを、通知の位置の基準になる同じ領域に置く', async () => {
    // jsdom はレイアウトを計算しないので、DOM の構造だけを確かめる。CSS（ステータスバーに position を付けない）は
    // MainScreen.vue の .main-screen__bottom のコメントで守る（#545）
    const { app, element } = startApp({ text: '', exportPdfError: new Error('PDF') })
    await app.run('file.exportPdf')
    await app.run('insert.inlineMath')
    await nextTick()
    const bottom = element.querySelector('.main-screen__bottom')
    const panel = element.querySelector('.math-editing-panel')
    const toast = element.querySelector('.tepst-toast__messages')
    if (bottom === null || panel === null || toast === null) throw new Error('パネルか通知が無い')
    expect(panel.parentElement).toBe(bottom)
    expect(bottom.contains(toast)).toBe(true)
    expect(toast.closest('.main-screen__status-bar')?.parentElement).toBe(bottom)
  })

  it('編集中の文書の組版に失敗したら、PDF 出力の失敗として画面に出す', async () => {
    const { app, element } = startApp({
      exportPdfError: { code: 'COMPILE', message: 'コンパイルに失敗した', detail: { diagnostics: [] } },
    })
    await app.run('file.exportPdf')
    await nextTick()
    const messages = [...element.querySelectorAll('[role="status"]')].map((node) => node.textContent.trim())
    expect(messages).toContain('組版に失敗しました')
  })

  it('使っていない画像の枚数と容量を確認のダイアログに出し、削除すると印を付けて知らせる（#503）', async () => {
    const setAssetsExcluded = vi.fn<Platform['setAssetsExcluded']>().mockResolvedValue()
    const { app, element } = startApp({
      kind: 'electron',
      documentFiles: true,
      check: (_doc, opts) =>
        Promise.resolve({ generation: opts.generation, pageCount: 1, diagnostics: [], elapsedMs: 1, usedAssets: [] }),
      listAssets: vi.fn<Platform['listAssets']>().mockResolvedValue([
        { id: 'assets/b.png', size: 1536, excluded: false },
        { id: 'assets/c.png', size: 1024, excluded: false },
      ]),
      setAssetsExcluded,
    })
    // 新しい文書は、保存して置き場を作るまで実行できない
    expect(app.describe('file.removeUnusedImages').canRun).toBe(false)
    await app.run('file.save')
    await app.run('file.removeUnusedImages')
    await nextTick()
    const dialog = document.querySelector('[role="dialog"]')
    expect(dialog?.textContent).toContain('使っていない画像を削除')
    expect(dialog?.textContent).toContain('2 個（合計 2.5 KiB）')
    if (dialog === null) throw new Error('ダイアログが無い')
    button(dialog, '削除').click()
    await vi.waitFor(() => {
      expect(setAssetsExcluded).toHaveBeenCalledExactlyOnceWith(
        { id: 'assets' },
        ['assets/b.png', 'assets/c.png'],
        true,
      )
    })
    await nextTick()
    expect(element.textContent).toContain('使っていない画像など 2 個を、次の保存でファイルから除きます。')
    expect(app.state.getSnapshot().document.isDirty).toBe(true)
  })

  it('同じ名前の PDF が別の文書のものなら確認のダイアログを出し、上書きすると書いて知らせる（#556）', async () => {
    const saveSameNamePdf = vi
      .fn<Platform['saveSameNamePdf']>()
      .mockResolvedValueOnce({ status: 'conflict', name: 'sample.pdf' })
      .mockResolvedValueOnce({ status: 'written', name: 'sample.pdf' })
    const { app, element } = startApp({ kind: 'electron', documentFiles: true, saveSameNamePdf })
    await app.run('file.save')
    await app.run('file.exportSameNamePdf')
    await nextTick()
    const dialog = document.querySelector('[role="dialog"]')
    expect(dialog?.textContent).toContain('同じ名前の PDF があります')
    expect(dialog?.textContent).toContain('sample.pdf は、この文書から出力した PDF ではないようです。')
    if (dialog === null) throw new Error('ダイアログが無い')
    expect(button(dialog, '別名で出力…')).toBeDefined()
    button(dialog, '上書き').click()
    await vi.waitFor(() => {
      expect(saveSameNamePdf).toHaveBeenLastCalledWith(
        { id: 'file-1', name: 'sample.tepst' },
        expect.any(Uint8Array),
        true,
      )
    })
    await vi.waitFor(() => {
      expect(element.textContent).toContain('PDF を sample.pdf に保存しました')
    })
  })

  it('名前を付けて保存の IO 失敗に、保存先の確認と、編集した内容を控えて開き直す案内を添える', async () => {
    const { app, element } = startApp({ documentFiles: true, saveAsIo: true })
    await app.run('file.saveAs')
    await nextTick()
    const message = element.querySelector('[aria-live="assertive"]')?.textContent
    expect(message).toContain('保存できませんでした')
    expect(message).toContain('保存先に書き込めるか')
    expect(message).toContain('編集した内容を控えて')
  })

  it('上書き保存の IO 失敗に、編集した内容を控えて開き直す案内を添える', async () => {
    const { app, element } = startApp({ documentFiles: true, saveAsIo: true })
    await app.run('file.save')
    await nextTick()
    const message = element.querySelector('[aria-live="assertive"]')?.textContent
    expect(message).toContain('保存できませんでした')
    expect(message).toContain('編集した内容を控えて')
    expect(message).not.toContain('保存先に書き込めるか')
  })

  it('既定の画面は、ツールバー・エディタ・ステータスバーだけで、プレビューを出さない', () => {
    const { element } = startApp()
    const screen = element.querySelector('.main-screen')

    expect([...(screen?.children ?? [])].map((child) => child.className)).toEqual([
      'main-screen__toolbar',
      'main-screen__body',
      'main-screen__bottom',
    ])
    expect(
      [...(element.querySelector('.main-screen__bottom')?.children ?? [])].map((child) => child.className),
    ).toEqual(['main-screen__status-bar tepst-selectable'])
    expect(element.querySelector('.main-toolbar')?.getAttribute('aria-label')).toBe('ツールバー')
    expect(element.querySelector('.main-screen__editor .ProseMirror')).not.toBeNull()
    expect(element.querySelector('.main-screen__status-bar [role="status"]')).not.toBeNull()
  })

  it('ステータスバーの診断などコピーが要る情報は選択できるクラスを持つ（#306）', () => {
    const { element } = startApp()
    expect(element.querySelector('.main-screen__status-bar')?.classList.contains(SELECTABLE_CLASS)).toBe(true)
    expect(element.querySelector('.main-toolbar')?.closest(`.${SELECTABLE_CLASS}`)).toBeNull()
  })

  it('主要な操作をタブのないアイコンツールバーに並べ、読み上げ名を付ける', () => {
    const { element } = startApp()
    const toolbar = element.querySelector('.main-toolbar')
    expect(toolbar).not.toBeNull()
    expect(element.querySelector('[role="tab"]')).toBeNull()
    const buttons = [...(toolbar?.querySelectorAll('button') ?? [])]
    expect(buttons.length).toBeGreaterThan(0)
    expect(
      buttons.every((item) => item.hasAttribute('aria-label') && item.querySelector('svg[aria-hidden="true"]')),
    ).toBe(true)
    for (const name of ['太字', '改ページ', '表を挿入', 'PDF に出力', 'コマンドパレット']) {
      expect(button(toolbar ?? element, name)).toBeDefined()
    }
  })
})

describe('ツールバーの操作', () => {
  it('範囲を選ぶと書式のボタンが押せるようになり、押すとエディタに書式が付く', async () => {
    const { element, editor } = startApp()
    const bold = button(element, '太字')

    editor.commands.selectAll()
    await nextTick()
    expect(bold.disabled).toBe(false)
    expect(bold.getAttribute('aria-pressed')).toBe('false')
    expect(bold.classList.contains('bg-primary')).toBe(false)
    expect(button(element, '改ページ').hasAttribute('aria-pressed')).toBe(false)
    bold.click()
    await vi.waitFor(() => {
      expect(element.querySelector('.ProseMirror strong')?.textContent).toBe(SAMPLE_TEXT)
      expect(bold.getAttribute('aria-pressed')).toBe('true')
      expect(bold.classList.contains('bg-primary')).toBe(true)
    })
    bold.click()
    await vi.waitFor(() => {
      expect(element.querySelector('.ProseMirror strong')).toBeNull()
      expect(bold.getAttribute('aria-pressed')).toBe('false')
    })
  })

  it('カーソルだけの太字切り替えを反映し、次に入力した字に太字を付ける', async () => {
    const { element, editor } = startApp()
    await nextTick()
    const bold = button(element, '太字')
    expect(bold.getAttribute('aria-pressed')).toBe('false')

    bold.click()
    await nextTick()
    expect(bold.getAttribute('aria-pressed')).toBe('true')
    editor.commands.insertContent('太字')
    expect(element.querySelector('.ProseMirror strong')?.textContent).toBe('太字')

    editor.commands.setTextSelection(2)
    await nextTick()
    expect(bold.getAttribute('aria-pressed')).toBe('false')
  })

  it('見出しのボタンで段落を見出しにする', async () => {
    const { element, editor } = startApp()
    editor.commands.setTextSelection(2)
    await nextTick()

    button(element, '見出し 1').click()

    await vi.waitFor(() => {
      expect(element.querySelector('.ProseMirror h1')?.textContent).toBe(SAMPLE_TEXT)
    })
  })

  it('改ページをツールバーから入れる', async () => {
    const { element, editor } = startApp()
    editor.commands.setTextSelection(2)
    await nextTick()

    button(element, '改ページ').click()
    await vi.waitFor(() => {
      expect(element.querySelector('.ProseMirror [data-tepst-page-break]')).not.toBeNull()
    })
  })

  it('取り消せるものが無いうちは「元に戻す」を押せず、編集すると押せる', async () => {
    const { element, editor } = startApp({ text: '' })
    const undo = button(element, '元に戻す')
    expect(undo.disabled).toBe(true)

    editor.commands.insertContent(SAMPLE_TEXT)
    await vi.waitFor(() => {
      expect(undo.disabled).toBe(false)
    })
  })

  it.each([
    {
      action: 'insert.inlineMath',
      panelSelector: '.math-editing-panel',
      source: 'x^2',
      savedBlock: { type: 'paragraph', children: [{ type: 'math', src: 'x^2' }] },
    },
    {
      action: 'insert.rawTypst',
      panelSelector: '.raw-typst-editing-panel',
      source: '#let value = 42',
      savedBlock: { type: 'rawTypst', src: '#let value = 42' },
    },
  ] as const)(
    'デスクトップでは $action の編集中も別名で保存できる',
    async ({ action, panelSelector, source, savedBlock }) => {
      const { app, element, saveDocument } = startApp({ kind: 'electron', documentFiles: true, text: '' })
      await app.run('file.save')
      expect(app.state.getSnapshot().document.fileName).toBe('sample.tepst')
      saveDocument.mockClear()

      await app.run(action)
      await nextTick()
      const input = element.querySelector<HTMLTextAreaElement>(`${panelSelector} textarea`)
      if (input === null) throw new Error('編集中の入力欄が無い')
      await vi.waitFor(() => {
        expect(document.activeElement).toBe(input)
      })
      input.value = source
      input.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertText' }))
      await nextTick()
      expect(button(element, 'コマンドパレット').disabled).toBe(true)

      button(element, '名前を付けて保存').click()

      await vi.waitFor(() => {
        expect(element.querySelector(panelSelector)).toBeNull()
        expect(saveDocument).toHaveBeenCalledOnce()
        expect(saveDocument.mock.lastCall?.[0]).toMatchObject({ document: { body: [savedBlock] } })
        expect(saveDocument.mock.lastCall?.[1]).toBeUndefined()
      })
    },
  )

  it.each([
    ['太字', /^太字 \((Ctrl\+B|⌘B)\)$/u],
    ['改ページ', /^改ページ$/u],
  ])('「%s」のボタンに乗せると、表示名と利用できるショートカットを出す', async (label, expected) => {
    const { element } = startApp()
    await nextTick()

    const target = button(element, label)
    expect(target.getAttribute('aria-label')).toBe(label)
    target.dispatchEvent(new MouseEvent('mouseenter'))
    await vi.waitFor(() => {
      const tooltip = document.getElementById(target.getAttribute('aria-describedby') ?? '')
      expect(tooltip?.textContent).toMatch(expected)
      expect(tooltip?.style.display).not.toBe('none')
    })
  })
})

describe('表の挿入とキー（#384）', () => {
  const rowCount = (element: Element): number => element.querySelectorAll('.ProseMirror table tr').length
  const insertTable = async (element: Element): Promise<void> => {
    // 選択の変更を画面が取り込むまで、ボタンは前の状態のまま
    await vi.waitFor(() => {
      expect(button(element, '表を挿入').disabled).toBe(false)
    })
    button(element, '表を挿入').click()
    await vi.waitFor(() => {
      expect(rowCount(element)).toBe(3)
    })
  }

  it('表の外ではツールバーから表を挿入できる', async () => {
    const { element, editor } = startApp()
    editor.commands.setTextSelection(2)
    await nextTick()
    expect(button(element, '表を挿入').disabled).toBe(false)
    await insertTable(element)
    expect(element.querySelectorAll('.ProseMirror table tr:first-child > *')).toHaveLength(3)
  })

  it('Ctrl+Enter（keyCode 13 付き）で、表の中では下に行を足し、表の外では何もしない', async () => {
    const { app, element, editor } = startApp()
    editor.commands.setTextSelection(2)
    const before = element.querySelector('.ProseMirror')?.innerHTML
    expect(pressShortcut(element.querySelector('.ProseMirror') ?? element, 'Enter', { keyCode: 13 })).toBe(true)
    // 実行が非同期でも、検査より後に文書が変わらないよう少し待つ
    await new Promise((resolve) => setTimeout(resolve, 50))
    expect(element.querySelector('.ProseMirror')?.innerHTML).toBe(before)
    await insertTable(element)
    expect(app.describe('table.addRowAfter').canRun).toBe(true)

    const prose = element.querySelector('.ProseMirror') ?? element
    expect(pressShortcut(prose, 'Enter', { keyCode: 13 })).toBe(true)
    await vi.waitFor(() => {
      expect(rowCount(element)).toBe(4)
    })
  })

  it('セルの中のコードブロックでは、Ctrl+Enter はコードブロックを抜けるだけで行を足さない', async () => {
    const { app, element, editor } = startApp()
    editor.commands.setTextSelection(2)
    await insertTable(element)
    await app.run('table.addRowAfter')
    expect(rowCount(element)).toBe(4)
    expect(button(element, 'コードブロック').disabled).toBe(false)
    button(element, 'コードブロック').click()
    await vi.waitFor(() => {
      expect(element.querySelector('.ProseMirror td pre, .ProseMirror th pre')).not.toBeNull()
    })
    // 空のコードブロックは、抜けると消えるので、中身を入れておく
    editor.commands.insertContent('x')

    pressShortcut(element.querySelector('.ProseMirror') ?? element, 'Enter', { keyCode: 13 })
    // コードブロックを抜けて、セルの中のコードブロックの後ろに段落ができる。行は増えない
    await vi.waitFor(() => {
      expect(element.querySelector('.ProseMirror td pre + p, .ProseMirror th pre + p')).not.toBeNull()
    })
    await new Promise((resolve) => setTimeout(resolve, 50))
    expect(rowCount(element)).toBe(4)
  })
})

describe('リンクのダイアログ', () => {
  const openLinkDialog = async () => {
    const started = startApp()
    started.editor.commands.selectAll()
    await nextTick()
    const open = button(started.element, 'リンク…')
    expect(open.disabled).toBe(false)
    open.click()
    await vi.waitFor(() => {
      expect(document.querySelector('input[type="url"]')).not.toBeNull()
    })
    const input = document.querySelector<HTMLInputElement>('input[type="url"]')
    if (input === null) {
      throw new Error('URL の入力欄が無い')
    }
    return { ...started, input }
  }

  const type = async (input: HTMLInputElement, value: string): Promise<void> => {
    input.value = value
    input.dispatchEvent(new Event('input'))
    await nextTick()
  }

  it('範囲を選んでいないと開けない', async () => {
    const { element, editor } = startApp()
    editor.commands.setTextSelection(2)
    await nextTick()

    expect(button(element, 'リンク…').disabled).toBe(true)
  })

  it('URL を入れて設定すると、選んでいた範囲にリンクが付き、ダイアログが閉じる', async () => {
    const { app, element, input } = await openLinkDialog()
    const submit = button(document, '設定')
    expect(submit.disabled).toBe(true)

    await type(input, 'https://example.com')
    expect(submit.disabled).toBe(false)
    submit.click()

    await vi.waitFor(() => {
      expect(element.querySelector('.ProseMirror a')?.getAttribute('data-tepst-url')).toBe('https://example.com')
      expect(app.state.getSnapshot().dialog).toBeNull()
    })
  })

  it('URL 欄では Web のファイル操作を実行せず、修飾キーなしの Enter で確定できる', async () => {
    const { app, element, input, openDocument, saveDocument } = await openLinkDialog()

    await type(input, 'mailto:a@example.com')
    input.focus()
    expect(pressShortcut(input, 'o')).toBe(true)
    expect(pressShortcut(input, 's')).toBe(true)
    expect(pressShortcut(input, 'F2', { shiftKey: true, keyCode: 113 })).toBe(false)
    await nextTick()
    expect(app.state.getSnapshot().dialog).toBe('link')
    expect(element.querySelector('.ProseMirror a')).toBeNull()
    expect(openDocument).not.toHaveBeenCalled()
    expect(saveDocument).not.toHaveBeenCalled()

    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))

    await vi.waitFor(() => {
      expect(element.querySelector('.ProseMirror a')?.getAttribute('data-tepst-url')).toBe('mailto:a@example.com')
    })
  })

  it('キャンセルするとリンクを付けずに閉じる', async () => {
    const { app, element, input } = await openLinkDialog()
    await type(input, 'https://example.com')

    button(document, 'キャンセル').click()

    await vi.waitFor(() => {
      expect(app.state.getSnapshot().dialog).toBeNull()
    })
    expect(element.querySelector('.ProseMirror a')).toBeNull()
  })

  it('許さない URL では何もせずに閉じ、エラーにもしない', async () => {
    const { app, element, input } = await openLinkDialog()

    await type(input, 'javascript:alert(1)')
    button(document, '設定').click()

    await vi.waitFor(() => {
      expect(app.state.getSnapshot().dialog).toBeNull()
    })
    expect(element.querySelector('.ProseMirror a')).toBeNull()
    expect(element.querySelector('[role="status"]')?.textContent).toBe('')
  })
})

describe('コマンドパレット', () => {
  const openPalette = async (element: Element): Promise<HTMLInputElement> => {
    button(element, 'コマンドパレット').click()
    await nextTick()
    await nextTick()
    const input = document.querySelector<HTMLInputElement>('.palette input')
    if (input === null) throw new Error('検索欄がない')
    return input
  }
  const searchPalette = async (input: HTMLInputElement, query: string): Promise<void> => {
    input.value = query
    input.dispatchEvent(new Event('input', { bubbles: true }))
    await nextTick()
  }
  it('翻訳した表示名で検索し、エディタの選択範囲に Action を実行する', async () => {
    const { app, element, editor } = startApp()
    editor.commands.selectAll()
    const input = await openPalette(element)
    await searchPalette(input, '太字')
    expect(document.querySelectorAll('.palette [role="option"]')).toHaveLength(1)
    input.focus()
    expect(pressShortcut(input, 'o')).toBe(true)
    expect(pressShortcut(input, 's', { repeat: true })).toBe(true)
    expect(pressShortcut(input, 'F2', { shiftKey: true, keyCode: 113 })).toBe(false)
    await nextTick()
    expect(app.state.getSnapshot().commandPaletteOpen).toBe(true)
    expect(element.querySelector('.ProseMirror strong')).toBeNull()

    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }))
    await vi.waitFor(() => {
      expect(app.state.getSnapshot().commandPaletteOpen).toBe(false)
    })
    await vi.waitFor(() => {
      expect(element.querySelector('.ProseMirror strong')?.textContent).toBe(SAMPLE_TEXT)
    })
    expect(document.activeElement).toBe(element.querySelector('.ProseMirror'))
  })
  it('各候補にショートカットを OS に合う表記で表示し、割り当てが無い Action には表示しない（#308）', async () => {
    const { element } = startApp()
    const input = await openPalette(element)
    await searchPalette(input, '太字')
    expect(document.querySelector('.palette [role="option"] kbd')?.textContent).toMatch(/^(Ctrl\+B|⌘B)$/u)
    await searchPalette(input, '編集記号')
    const option = document.querySelector('.palette [role="option"]')
    expect(option?.textContent).toContain('編集記号')
    expect(option?.querySelector('kbd')).toBeNull()
  })
  it('Action の ID（ASCII の名前）を各候補に小さく表示し、大文字小文字・全角半角を区別せず検索できる（#309）', async () => {
    const { element } = startApp()
    const input = await openPalette(element)
    const names = [...document.querySelectorAll('.palette [role="option"] .palette__name')].map(
      (name) => name.textContent,
    )
    expect(names).toContain('edit.toggleBold')
    expect(names).toContain('file.exportPdf')
    for (const query of ['edit.toggleBold', 'TOGGLEBOLD', 'ｔｏｇｇｌｅｂｏｌｄ']) {
      await searchPalette(input, query)
      const options = [...document.querySelectorAll('.palette [role="option"]')]
      expect(options).toHaveLength(1)
      expect(options[0]?.textContent).toContain('太字')
      expect(options[0]?.querySelector('.palette__name')?.textContent).toBe('edit.toggleBold')
    }
    // 日本語の表示名の検索は従来どおり
    await searchPalette(input, '太字')
    expect(document.querySelectorAll('.palette [role="option"]')).toHaveLength(1)
    await searchPalette(input, 'file.')
    expect(document.querySelectorAll('.palette [role="option"]').length).toBeGreaterThan(1)
  })
  it('PDF 出力の通知で一覧が更新されても、矢印で選んだ Action を維持する', async () => {
    const { app, element, editor } = startApp()
    editor.commands.selectAll()
    const input = await openPalette(element)
    const labels = [...document.querySelectorAll('.palette [role="option"]')]
    const italicIndex = labels.findIndex((option) => option.textContent.includes('斜体'))
    expect(italicIndex).toBeGreaterThan(0)
    for (let index = 0; index < italicIndex; index++) {
      input.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }))
      await nextTick()
    }
    await app.run('file.exportPdf') // モックの出力失敗でも AppState が通知され、一覧は再作成される。
    await nextTick()
    expect(document.getElementById(input.getAttribute('aria-activedescendant') ?? '')?.textContent).toContain('斜体')
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
    await vi.waitFor(() => {
      expect(element.querySelector('.ProseMirror em')?.textContent).toBe(SAMPLE_TEXT)
    })
  })
  it('無効な Action は表示して実行を拒み、検索が空振りしても操作を続けられる', async () => {
    const { app, element } = startApp()
    const input = await openPalette(element)
    await searchPalette(input, '名前を付けて保存')
    expect(document.querySelector('.palette [role="option"]')?.getAttribute('aria-disabled')).toBe('true')
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
    await nextTick()
    expect(app.state.getSnapshot().commandPaletteOpen).toBe(true)
    await searchPalette(input, '見つからない操作')
    expect(document.querySelector('.palette [role="status"]')?.textContent).toBe('一致する操作はありません')
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
    await nextTick()
    expect(app.state.getSnapshot().commandPaletteOpen).toBe(false)
  })
  it('画面内のメニューが無いデスクトップで、パレットからバージョン情報を開ける', async () => {
    const { app, element } = startApp({ kind: 'electron' })
    expect(element.querySelector('[role="menubar"][aria-label="メニュー"]')).toBeNull()
    const input = await openPalette(element)
    await searchPalette(input, 'バージョン情報')
    expect(document.querySelector('.palette [role="option"]')?.textContent).toContain('help.about')

    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
    await vi.waitFor(() => {
      expect(app.state.getSnapshot().dialog).toBe('about')
    })
  })
  it('キーボードで開閉し、別のダイアログが開いているときと IME の確定では開かない', async () => {
    const { app, element, editor } = startApp()
    document.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'P', ctrlKey: true, shiftKey: true, bubbles: true, isComposing: true }),
    )
    expect(app.state.getSnapshot().commandPaletteOpen).toBe(false)
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'P', ctrlKey: true, shiftKey: true, bubbles: true }))
    await nextTick()
    expect(app.state.getSnapshot().commandPaletteOpen).toBe(true)
    const repeatOpen = new KeyboardEvent('keydown', {
      key: 'P',
      ctrlKey: true,
      shiftKey: true,
      repeat: true,
      bubbles: true,
      cancelable: true,
    })
    document.dispatchEvent(repeatOpen)
    expect(repeatOpen.defaultPrevented).toBe(true)
    await app.run('view.closeCommandPalette')
    editor.commands.selectAll()
    await app.run('edit.openLinkDialog')
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'P', ctrlKey: true, shiftKey: true, bubbles: true }))
    expect(app.state.getSnapshot().dialog).toBe('link')
    expect(app.state.getSnapshot().commandPaletteOpen).toBe(false)
    expect(element.querySelector('.ProseMirror')).not.toBeNull()
  })
  it('リンクの Action は URL を入力するダイアログに移り、閉じたパレットはフォーカスを奪わない', async () => {
    const { app, element, editor } = startApp()
    editor.commands.selectAll()
    const input = await openPalette(element)
    await searchPalette(input, 'リンク…')
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
    await vi.waitFor(() => {
      expect(app.state.getSnapshot().dialog).toBe('link')
    })
    expect(app.state.getSnapshot().commandPaletteOpen).toBe(false)
    // パレットは閉じる（VDialog は閉じる動きが終わると中身を隠し、捨てる）
    await vi.waitFor(() => {
      const palette = document.querySelector<HTMLElement>('.palette')
      expect(palette === null || palette.style.display === 'none').toBe(true)
    })
    const linkDialog = [...document.querySelectorAll('[role="dialog"]')].find(
      (dialog) => dialog.querySelector('.palette') === null,
    )
    await vi.waitFor(() => {
      expect(linkDialog?.contains(document.activeElement)).toBe(true)
    })
    // happy-dom では Vuetify がコンテンツにフォーカスする。URL 欄に移した後もパレットが奪い返さない。
    const urlInput = linkDialog?.querySelector<HTMLInputElement>('input')
    expect(urlInput).not.toBeNull()
    urlInput?.focus()
    await nextTick()
    await nextTick()
    expect(document.activeElement).toBe(urlInput)
  })
})

describe('ファイル操作のショートカット', () => {
  it.each(['electron', 'tauri'] as const)('%s では新規・開く・保存・名前を付けて保存を実行する', async (kind) => {
    const { app, element, editor, openDocument, saveDocument } = startApp({ kind, documentFiles: true, text: '' })
    const target = element.querySelector('.ProseMirror') ?? element
    expect(pressShortcut(target, 'o')).toBe(true)
    expect(openDocument).toHaveBeenCalledTimes(1)
    await vi.waitFor(() => {
      expect(app.describe('file.save').canRun).toBe(true)
    })

    editor.commands.insertContent(SAMPLE_TEXT)
    editor.commands.selectAll()
    expect(pressShortcut(target, 'S', { shiftKey: true, keyCode: 83 })).toBe(true)
    expect(target.querySelector('s')).toBeNull()
    await vi.waitFor(() => {
      expect(app.state.getSnapshot().document.fileName).toBe('sample.tepst')
    })
    expect(saveDocument).toHaveBeenLastCalledWith(expect.anything(), undefined)
    expect(pressShortcut(target, 's')).toBe(true)
    await vi.waitFor(() => {
      expect(app.describe('file.new').canRun).toBe(true)
    })
    expect(saveDocument).toHaveBeenLastCalledWith(expect.anything(), { id: 'file-1', name: 'sample.tepst' })

    expect(pressShortcut(target, 'n')).toBe(true)
    expect(app.state.getSnapshot().document.fileName).toBeNull()
    expect(target.textContent).toBe('')
  })

  it('Web では予約済みの Mod+N を残し、代替キーで新規を実行してブラウザの開く・保存を抑止する', () => {
    const { app, element, openDocument, saveDocument } = startApp()
    const target = element.querySelector<HTMLElement>('.ProseMirror') ?? element
    expect(pressShortcut(target, 'n')).toBe(false)
    expect(pressShortcut(target, 'o')).toBe(true)
    expect(pressShortcut(target, 's')).toBe(true)
    expect(pressShortcut(target, 'S', { shiftKey: true, keyCode: 83 })).toBe(true)
    expect(openDocument).not.toHaveBeenCalled()
    expect(saveDocument).not.toHaveBeenCalled()
    expect(target.textContent).toContain(SAMPLE_TEXT)
    const input = document.createElement('input')
    element.append(input)
    input.focus()
    expect(pressShortcut(input, 'o')).toBe(true)
    expect(pressShortcut(input, 's')).toBe(true)
    expect(pressShortcut(input, 'F2', { shiftKey: true, keyCode: 113 })).toBe(false)
    target.focus()
    expect(document.activeElement).toBe(target)
    expect(pressShortcut(target, 'F2', { shiftKey: true, keyCode: 113 })).toBe(true)
    expect(app.state.getSnapshot().dialog).toBe('discard')
  })

  it('IME 確定の通知が届かなくても、Web の新規で入力済みの本文を破棄する前に確認する', () => {
    const { app, element, editor } = startApp({ text: '' })
    const target = element.querySelector<HTMLElement>('.ProseMirror') ?? element
    target.focus()
    expect(document.activeElement).toBe(target)
    target.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true }))
    editor.commands.insertContent('日本語')
    expect(app.state.getSnapshot().document.isDirty).toBe(false)

    expect(pressShortcut(target, 'F2', { shiftKey: true, keyCode: 113, isComposing: true })).toBe(false)
    expect(app.state.getSnapshot().dialog).toBeNull()
    expect(pressShortcut(target, 'F2', { shiftKey: true, keyCode: 113 })).toBe(true)
    expect(app.state.getSnapshot().dialog).toBe('discard')
    expect(app.state.getSnapshot().document.isDirty).toBe(true)
    expect(target.textContent).toBe('日本語')
  })

  it('macOS では Ctrl でなく Command を使う', () => {
    const userAgent = vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue('Macintosh')
    onTestFinished(() => {
      userAgent.mockRestore()
    })
    const { element, openDocument } = startApp({ kind: 'electron', documentFiles: true, text: '' })
    expect(pressShortcut(element, 'o')).toBe(false)
    expect(pressShortcut(element, 'o', { metaKey: true })).toBe(false)
    expect(pressShortcut(element, 'o', { ctrlKey: false, metaKey: true })).toBe(true)
    expect(openDocument).toHaveBeenCalledTimes(1)
  })

  it('本文以外の入力・IME・別のダイアログに割り込まず、長押しで操作を繰り返さない', async () => {
    const { app, element, editor, saveDocument } = startApp({ kind: 'tauri', documentFiles: true })
    const target = element.querySelector('.ProseMirror') ?? element
    const input = document.createElement('input')
    element.append(input)
    expect(pressShortcut(input, 's')).toBe(false)
    expect(pressShortcut(target, 's', { isComposing: true })).toBe(false)
    expect(pressShortcut(target, 's', { keyCode: 229 })).toBe(false)
    expect(pressShortcut(target, 's', { repeat: true })).toBe(true)
    await app.run('view.openCommandPalette')
    expect(app.state.getSnapshot().commandPaletteOpen).toBe(true)
    expect(pressShortcut(target, 's')).toBe(false)
    await app.run('view.closeCommandPalette')
    editor.commands.selectAll()
    await app.run('edit.openLinkDialog')
    expect(app.state.getSnapshot().dialog).toBe('link')
    expect(pressShortcut(target, 's')).toBe(false)
    expect(saveDocument).not.toHaveBeenCalled()
  })

  it('ProseMirror が既定の動作を止める Ctrl+B・Ctrl+I・Ctrl+Z・Ctrl+Y も、本文のショートカットとして実行する（#436）', async () => {
    const { app, element, editor } = startApp({ kind: 'tauri', documentFiles: true })
    const target = element.querySelector<HTMLElement>('.ProseMirror') ?? element
    target.focus()
    editor.commands.insertContent('abc')
    // 保存を境目にして、打った文字と書式を別の Undo の段にする
    await app.run('file.save')
    const text = target.textContent
    expect(text).toContain('abc')
    editor.commands.selectAll()

    // 実際のブラウザのキーと同じく keyCode を付ける。ProseMirror は Ctrl だけを押した B・I・Y・Z を keyCode で見て、
    // ブラウザの既定の書式・Undo を止める（captureKeyDown）
    expect(pressShortcut(target, 'b', { keyCode: 66 })).toBe(true)
    expect(target.querySelector('strong')).not.toBeNull()
    // 保存を境目にして、太字と斜体を別の Undo の段にする（Undo・Redo で斜体だけが戻ることを確かめる）
    await app.run('file.save')
    expect(pressShortcut(target, 'i', { keyCode: 73 })).toBe(true)
    expect(target.querySelector('em')).not.toBeNull()

    expect(pressShortcut(target, 'z', { keyCode: 90 })).toBe(true)
    expect(target.querySelector('em')).toBeNull()
    expect(target.querySelector('strong')).not.toBeNull()
    expect(pressShortcut(target, 'y', { keyCode: 89 })).toBe(true)
    expect(target.querySelector('em')).not.toBeNull()
    expect(pressShortcut(target, 'z', { keyCode: 90 })).toBe(true)
    expect(target.querySelector('em')).toBeNull()
    expect(pressShortcut(target, 'Z', { shiftKey: true, keyCode: 90 })).toBe(true)
    expect(target.querySelector('em')).not.toBeNull()
    expect(target.textContent).toBe(text)
  })

  it('アプリ全体のリスナーから書式・ブロック・リンク・数式・表示・PDF 出力のショートカットを実行できる', async () => {
    const { app, element, editor } = startApp({
      kind: 'tauri',
      documentFiles: true,
      exportPdfError: { code: 'COMPILE', message: 'fail' },
      openMathRenderer: vi.fn().mockResolvedValue({
        render: vi.fn().mockResolvedValue({
          type: 'rendered',
          svg: '<svg viewBox="0 0 10 10"></svg>',
          widthPt: 10,
          heightPt: 10,
          baselinePt: 8,
        }),
        close: vi.fn().mockResolvedValue(undefined),
      }),
    })
    const target = element.querySelector<HTMLElement>('.ProseMirror') ?? element
    target.focus()

    // インライン書式（Mod-Shift-s と衝突しない Mod-Shift-x で取り消し線）
    editor.commands.selectAll()
    expect(pressShortcut(target, 'b')).toBe(true)
    expect(pressShortcut(target, 'i')).toBe(true)
    expect(pressShortcut(target, 'u')).toBe(true)
    expect(pressShortcut(target, 'X', { shiftKey: true })).toBe(true)
    expect(pressShortcut(target, 'e')).toBe(true)
    expect(target.querySelector('strong')).not.toBeNull()
    expect(target.querySelector('em')).not.toBeNull()
    expect(target.querySelector('u')).not.toBeNull()
    expect(target.querySelector('s')).not.toBeNull()
    expect(target.querySelector('code')).not.toBeNull()
    // マークをもう一度押して外す（コードブロック変換はマーク無しの段落で行う）
    expect(pressShortcut(target, 'b')).toBe(true)
    expect(pressShortcut(target, 'i')).toBe(true)
    expect(pressShortcut(target, 'u')).toBe(true)
    expect(pressShortcut(target, 'X', { shiftKey: true })).toBe(true)
    expect(pressShortcut(target, 'e')).toBe(true)
    expect(target.querySelector('strong')).toBeNull()
    expect(target.querySelector('code')).toBeNull()

    // 見出し・表題・段落・リスト（Shift+記号と keyCode フォールバック含む）・引用・コードブロック
    expect(pressShortcut(target, '1', { altKey: true })).toBe(true)
    expect(target.querySelector('h1')).not.toBeNull()
    expect(pressShortcut(target, '2', { altKey: true })).toBe(true)
    expect(target.querySelector('h2')).not.toBeNull()
    expect(pressShortcut(target, '3', { altKey: true })).toBe(true)
    expect(target.querySelector('h3')).not.toBeNull()
    expect(pressShortcut(target, 't', { altKey: true })).toBe(true)
    expect(target.querySelector('.tepst-title')).not.toBeNull()
    expect(pressShortcut(target, '0', { altKey: true })).toBe(true)
    expect(target.querySelector('.tepst-title')).toBeNull()
    expect(target.querySelector('p')).not.toBeNull()

    expect(pressShortcut(target, '(', { shiftKey: true, keyCode: 56 })).toBe(true)
    expect(target.querySelector('ul')).not.toBeNull()
    expect(pressShortcut(target, '7', { shiftKey: true })).toBe(true)
    expect(target.querySelector('ol')).not.toBeNull()
    expect(pressShortcut(target, '7', { shiftKey: true })).toBe(true)
    expect(pressShortcut(target, 'B', { shiftKey: true, keyCode: 66 })).toBe(true)
    expect(target.querySelector('blockquote')).not.toBeNull()
    expect(pressShortcut(target, 'B', { shiftKey: true, keyCode: 66 })).toBe(true)

    expect(pressShortcut(target, 'c', { altKey: true })).toBe(true)
    expect(target.querySelector('pre')).not.toBeNull()
    // 保存を境目にして「コードブロック解除」を独立した Undo の段にする
    await app.run('file.save')
    expect(pressShortcut(target, 'c', { altKey: true })).toBe(true)
    expect(target.querySelector('pre')).toBeNull()

    // Undo・Redo（長押しでも実際に取り消せ、履歴が空でもブラウザ既定の Undo を止める）
    expect(pressShortcut(target, 'z', { repeat: true })).toBe(true)
    expect(target.querySelector('pre')).not.toBeNull()
    expect(pressShortcut(target, 'y')).toBe(true)
    expect(target.querySelector('pre')).toBeNull()
    expect(pressShortcut(target, 'z')).toBe(true)
    expect(target.querySelector('pre')).not.toBeNull()
    expect(pressShortcut(target, 'Z', { shiftKey: true })).toBe(true)
    expect(target.querySelector('pre')).toBeNull()

    // リンクダイアログ・数式挿入・プレビュー・PDF 出力・設定ダイアログ
    editor.commands.selectAll()
    expect(pressShortcut(target, 'k')).toBe(true)
    expect(app.state.getSnapshot().dialog).toBe('link')
    await app.run('view.closeDialog')

    expect(pressShortcut(target, 'm', { altKey: true })).toBe(true)
    expect(app.state.getSnapshot().mathEditing?.mode).toBe('inline')
    await app.run('math.cancel')

    target.focus()
    expect(pressShortcut(target, 'M', { altKey: true, shiftKey: true })).toBe(true)
    expect(app.state.getSnapshot().mathEditing?.mode).toBe('display')
    await app.run('math.cancel')

    target.focus()
    expect(pressShortcut(target, 'p', { altKey: true })).toBe(true)
    expect(app.state.getSnapshot().settings.viewMode).toBe('split')

    expect(pressShortcut(target, 'e', { altKey: true })).toBe(true)
    await vi.waitFor(() => {
      expect(app.state.getSnapshot().pdfExport.status).toBe('failed')
    })

    expect(pressShortcut(target, ',')).toBe(true)
    expect(app.state.getSnapshot().dialog).toBe('settings')
  })

  it('macOS では Option 文字（µ）の Mod-Alt-m を受け付け、Mod-y はやり直しにしない', async () => {
    const userAgent = vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue('Macintosh')
    onTestFinished(() => {
      userAgent.mockRestore()
    })
    const { app, element } = startApp({
      openMathRenderer: vi.fn().mockResolvedValue({
        render: vi.fn().mockResolvedValue({
          type: 'rendered',
          svg: '<svg viewBox="0 0 10 10"></svg>',
          widthPt: 10,
          heightPt: 10,
          baselinePt: 8,
        }),
        close: vi.fn().mockResolvedValue(undefined),
      }),
    })
    const target = element.querySelector<HTMLElement>('.ProseMirror') ?? element
    target.focus()

    expect(pressShortcut(target, 'z', { ctrlKey: false, metaKey: true })).toBe(true)
    expect(pressShortcut(target, 'y', { ctrlKey: false, metaKey: true })).toBe(false)
    expect(app.state.getSnapshot().document.canRedo).toBe(true)

    expect(pressShortcut(target, 'µ', { code: 'KeyM', ctrlKey: false, metaKey: true, altKey: true })).toBe(true)
    expect(app.state.getSnapshot().mathEditing?.mode).toBe('inline')
    await app.run('math.cancel')
  })

  it('本文以外の入力欄・IME・AltGraph では編集ショートカットを横取りしない', async () => {
    const { app, element, editor } = startApp({
      openMathRenderer: vi.fn().mockResolvedValue({
        render: vi.fn().mockResolvedValue({
          type: 'rendered',
          svg: '<svg viewBox="0 0 10 10"></svg>',
          widthPt: 10,
          heightPt: 10,
          baselinePt: 8,
        }),
        close: vi.fn().mockResolvedValue(undefined),
      }),
    })
    const target = element.querySelector<HTMLElement>('.ProseMirror') ?? element
    editor.commands.selectAll()

    // IME 変換中・PC の AltGraph 記号入力では発火も抑止もしない
    expect(pressShortcut(target, 'b', { isComposing: true })).toBe(false)
    expect(pressShortcut(target, 'b', { keyCode: 229 })).toBe(false)
    const altGraphEvent = new KeyboardEvent('keydown', {
      key: '€',
      code: 'KeyE',
      ctrlKey: true,
      altKey: true,
      bubbles: true,
      cancelable: true,
    })
    Object.defineProperty(altGraphEvent, 'getModifierState', { value: (name: string) => name === 'AltGraph' })
    target.dispatchEvent(altGraphEvent)
    expect(altGraphEvent.defaultPrevented).toBe(false)
    expect(target.querySelector('strong')).toBeNull()

    // 数式編集パネルの textarea 内では Mod-z / Mod-b / Mod-Alt-m を横取りしない
    await app.run('insert.inlineMath')
    await nextTick()
    const mathInput = element.querySelector<HTMLTextAreaElement>('.tepst-math-source-editor textarea')
    expect(mathInput).not.toBeNull()
    if (mathInput !== null) {
      mathInput.focus()
      expect(pressShortcut(mathInput, 'z')).toBe(false)
      expect(pressShortcut(mathInput, 'b')).toBe(false)
      expect(pressShortcut(mathInput, 'm', { altKey: true })).toBe(false)
    }

    // リンクダイアログの input 内でも横取りしない
    await app.run('math.cancel')
    target.focus()
    editor.commands.selectAll()
    await app.run('edit.openLinkDialog')
    await nextTick()
    const linkInput = document.querySelector<HTMLInputElement>('[role="dialog"] input')
    expect(linkInput).not.toBeNull()
    if (linkInput !== null) {
      linkInput.focus()
      expect(pressShortcut(linkInput, 'z')).toBe(false)
      expect(pressShortcut(linkInput, 'b')).toBe(false)
    }
  })

  it('ファイル名と未保存の印をウィンドウのタイトルに出す（04 §5）', async () => {
    vi.useFakeTimers()
    onTestFinished(() => {
      vi.useRealTimers()
    })
    const { app, editor, setWindowTitle } = startApp({ kind: 'tauri', documentFiles: true, text: '' })
    await nextTick()
    expect(setWindowTitle).toHaveBeenLastCalledWith('無題 - Tepst')

    // 編集して未保存にすると ● が付く
    editor.commands.insertContent('本文')
    vi.advanceTimersByTime(150)
    await nextTick()
    expect(setWindowTitle).toHaveBeenLastCalledWith('● 無題 - Tepst')

    // 保存するとファイル名が出て未保存の印が消える
    await app.run('file.save')
    await nextTick()
    expect(setWindowTitle).toHaveBeenLastCalledWith('sample.tepst - Tepst')

    // 保存後に再び編集するとファイル名に ● が付く
    editor.commands.insertContent('追記')
    vi.advanceTimersByTime(150)
    await nextTick()
    expect(setWindowTitle).toHaveBeenLastCalledWith('● sample.tepst - Tepst')
  })

  it('未保存のまま閉じると確認ダイアログが出る（08 §2.4 シナリオ 6）', async () => {
    const { app, triggerBeforeClose } = startApp({ kind: 'electron', documentFiles: true })
    const closePromise = triggerBeforeClose()
    await nextTick()
    await nextTick()

    expect(app.state.getSnapshot().dialog).toBe('discard')
    const dialog = document.querySelector('[role="dialog"]')
    expect(dialog?.textContent).toContain('未保存の変更')

    button(document, '変更を破棄').click()
    await expect(closePromise).resolves.toBe(true)
  })

  it('「最近使ったファイル」のアイコンから履歴の文書を開ける', async () => {
    const { app, element, openRecentFile } = startApp({
      kind: 'electron',
      documentFiles: true,
      text: '',
      recentFiles: [
        { id: 'recent-1', name: 'report.tepst', openedAt: '2026-11-19T00:00:00Z' },
        { id: 'recent-2', name: 'notes.tepst', openedAt: '2026-11-18T00:00:00Z' },
      ],
    })
    await vi.waitFor(() => {
      expect(app.state.getSnapshot().recentFiles).toHaveLength(2)
    })
    const content = element.querySelector('.ProseMirror')
    const recent = button(element, '最近使ったファイル')
    expect(recent.previousElementSibling).toBe(button(element, '開く'))
    recent.focus()
    recent.click()
    await vi.waitFor(() => {
      expect(recent.getAttribute('aria-expanded')).toBe('true')
    })
    const items = [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')]
    expect(items.map((item) => item.textContent.trim())).toEqual(['report.tepst', 'notes.tepst'])
    await vi.waitFor(() => {
      expect(document.activeElement?.contains(items[0] ?? null)).toBe(true)
    })
    expect(document.activeElement).not.toBe(document.body)
    items[0]?.click()
    await vi.waitFor(() => {
      expect(openRecentFile).toHaveBeenCalledWith('recent-1')
      expect(document.activeElement).toBe(content)
    })
  })
})

describe('画面内のメニュー（04 §5.6）', () => {
  // 開発版の一覧（dev-placeholders）は apps/* の入口だけが import できるので、同じ形のものをここで作る
  const placeholders: readonly PlaceholderAction[] = [
    { id: 'dev.placeholder.edit.cut', label: '切り取り', menu: { slot: 'edit.clipboard' } },
    { id: 'dev.placeholder.help.checkUpdate', label: '更新を確認', menu: { slot: 'help.info' } },
    { id: 'dev.placeholder.debug.ping', label: '疎通の確認（ping）', menu: { slot: 'debug', submenu: 'デバッグ' } },
  ]
  const menuButtons = (element: Element): HTMLButtonElement[] => [
    ...element.querySelectorAll<HTMLButtonElement>('[role="menubar"][aria-label="メニュー"] button'),
  ]
  const openMenu = async (element: Element, label: string): Promise<HTMLElement> => {
    // VMenu は取り付けの次の tick で起点のボタンにリスナーを付ける
    await nextTick()
    const target = menuButtons(element).find((candidate) => candidate.textContent.trim() === label)
    if (target === undefined) throw new Error(`${label} のメニューが無い`)
    target.click()
    await vi.waitFor(() => {
      expect(target.getAttribute('aria-expanded')).toBe('true')
    })
    const list = document.querySelector<HTMLElement>(`[role="menu"][aria-label="${label}"]`)
    if (list === null) throw new Error(`${label} の中身が無い`)
    return list
  }
  const itemsOf = (list: HTMLElement): HTMLElement[] =>
    [...list.children].filter(
      (child): child is HTMLElement => child.getAttribute('role')?.startsWith('menuitem') ?? false,
    )
  const itemOf = (list: HTMLElement, label: string): HTMLElement => {
    const found = itemsOf(list).find((item) => item.textContent.includes(label))
    if (found === undefined) throw new Error(`${label} の項目が無い`)
    return found
  }
  const openSubmenu = async (list: HTMLElement, label: string): Promise<HTMLElement> => {
    await nextTick()
    itemOf(list, label).click()
    const selector = `[role="menu"][aria-label="${label}"]`
    await vi.waitFor(() => {
      expect(document.querySelector(selector)).not.toBeNull()
    })
    const submenu = document.querySelector<HTMLElement>(selector)
    if (submenu === null) throw new Error(`${label} のサブメニューが無い`)
    return submenu
  }

  it('デスクトップの本番版は画面内にメニューを出さず（OS のメニューバーに出す。01 Q-09）、開発版は出す', () => {
    expect(startApp({ kind: 'electron' }).element.querySelector('[role="menubar"][aria-label="メニュー"]')).toBeNull()
    const development = startApp({ kind: 'electron', placeholderActions: placeholders })
    expect(development.element.querySelector('[role="menubar"][aria-label="メニュー"]')).not.toBeNull()
  })

  it('本番版は ファイル / 編集 / 挿入 / 書式 / 表示 / ヘルプ を出し、未実装の項目を出さない', async () => {
    const { element } = startApp()
    expect(menuButtons(element).map((target) => target.textContent.trim())).toEqual([
      'ファイル',
      '編集',
      '挿入',
      '書式',
      '表示',
      'ヘルプ',
    ])
    const edit = await openMenu(element, '編集')
    expect(itemsOf(edit).map((item) => item.textContent.trim())).toEqual([
      expect.stringContaining('元に戻す') as string,
      expect.stringContaining('やり直す') as string,
      '数式を編集…',
      '数式のインライン／別行を切り替え',
      'Typst ソースを編集…',
      '図を編集…',
      'キャプションを追加',
      expect.stringContaining('コマンドパレット') as string,
    ])
    expect(document.body.innerHTML).not.toContain('dev.placeholder')
    expect(document.body.textContent).not.toContain('切り取り')
  })

  it('メニューにフォーカスを渡し、Esc で閉じると本文に戻す', async () => {
    const { app, element } = startApp()
    const content = element.querySelector('.ProseMirror')
    const activator = button(element, '表示')
    activator.focus()
    const list = await openMenu(element, '表示')
    await vi.waitFor(() => {
      expect(document.activeElement).toBe(list)
    })
    app.focusEditor()
    expect(document.activeElement).toBe(list)
    document.activeElement?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
    await vi.waitFor(() => {
      expect(document.activeElement).toBe(content)
    })
  })

  it('メニューの外をダブルクリックしても選んだステータスの文字を保つ', async () => {
    const { app, element } = startApp()
    const focusEditor = vi.spyOn(app, 'focusEditor')
    const activator = button(element, '表示')
    activator.focus()
    const list = await openMenu(element, '表示')
    const status = element.querySelector('.main-screen__typesetting')
    const text = status?.firstChild
    const selection = document.getSelection()
    if (status === null || text === undefined || text === null || selection === null) {
      throw new Error('ステータスの文字を選べない')
    }
    await vi.waitFor(() => {
      expect(document.activeElement).toBe(list)
    })

    // メニューの外で文字を選ぶダブルクリックの既定動作を補う。
    status.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, detail: 1 }))
    status.dispatchEvent(new MouseEvent('click', { bubbles: true, detail: 1 }))
    status.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, detail: 2 }))
    selection.setBaseAndExtent(text, 0, text, 4)
    status.dispatchEvent(new MouseEvent('click', { bubbles: true, detail: 2 }))
    await vi.waitFor(() => {
      expect(activator.getAttribute('aria-expanded')).toBe('false')
    })

    expect(focusEditor).not.toHaveBeenCalled()
    expect(selection.toString()).toBe(text.textContent?.slice(0, 4))
  })

  it('メニューから Action を実行し、ショートカットを OS に合う表記で出す', async () => {
    const { element, editor } = startApp()
    editor.commands.selectAll()
    const format = await openMenu(element, '書式')
    const text = await openSubmenu(format, '文字')
    const bold = itemOf(text, '太字')
    expect(bold.querySelector('kbd')?.textContent).toMatch(/^(Ctrl\+B|⌘B)$/u)
    // チェック付きの項目（トグル）は、現在の状態を示す
    expect(bold.getAttribute('role')).toBe('menuitemcheckbox')
    expect(bold.getAttribute('aria-checked')).toBe('false')
    bold.click()
    await vi.waitFor(() => {
      expect(element.querySelector('.ProseMirror strong')?.textContent).toBe(SAMPLE_TEXT)
    })
    // メニューを閉じた後も、続けて打てるようにエディタにフォーカスがある（04 §5.1）
    await vi.waitFor(() => {
      expect(document.activeElement).toBe(element.querySelector('.ProseMirror'))
    })
  })

  it('実行できない Action は押せない状態で出す', async () => {
    const { element } = startApp({ text: '' })
    const insert = await openMenu(element, '挿入')
    expect(itemOf(insert, 'リンクを解除').getAttribute('aria-disabled')).toBe('true')
    expect(itemOf(insert, 'インライン数式').getAttribute('aria-disabled')).toBeNull()
  })

  it('補正に多数のセルが必要な貼り付けを見送り、警告を表示する', async () => {
    const { app, element } = startApp({ text: '' })
    const editor = element.querySelector('.ProseMirror')
    if (editor === null) throw new TypeError('エディタが無い')
    const data = new DataTransfer()
    data.setData(
      'text/html',
      `<table><tbody><tr><td colspan="65">先頭</td></tr>${'<tr><td>本文</td></tr>'.repeat(65)}</tbody></table>`,
    )
    const event = new Event('paste', { bubbles: true, cancelable: true })
    Object.defineProperty(event, 'clipboardData', { value: data })
    editor.dispatchEvent(event)

    expect(editor.querySelector('table')).toBeNull()
    expect(app.state.getSnapshot().document).toMatchObject({ isDirty: false, canUndo: false })
    expect(app.state.getSnapshot().notifications.at(-1)).toMatchObject({
      kind: 'tableRepairTooLarge',
      severity: 'warning',
    })
    await vi.waitFor(() => {
      expect(element.querySelector('.main-screen__status-bar')?.textContent).toContain('必要なセルが多すぎる')
    })
  })

  it('開発版は未実装の項目とヘルプ・デバッグのメニューを出し、押すと「未実装」の通知を出す', async () => {
    const { app, element } = startApp({ placeholderActions: placeholders })
    expect(menuButtons(element).map((target) => target.textContent.trim())).toEqual([
      'ファイル',
      '編集',
      '挿入',
      '書式',
      '表示',
      'ヘルプ',
      'デバッグ',
    ])
    const edit = await openMenu(element, '編集')
    const cut = itemOf(edit, '切り取り')
    // 未実装でも押せなくしない（04 §5.5）
    expect(cut.getAttribute('aria-disabled')).toBeNull()
    cut.click()
    await vi.waitFor(() => {
      expect(app.state.getSnapshot().notifications.at(-1)).toMatchObject({ kind: 'notImplemented', label: '切り取り' })
    })
    await vi.waitFor(() => {
      expect(element.querySelector('.main-screen__status-bar')?.textContent).toContain('「切り取り」は未実装です')
    })
  })

  const debugActions: readonly PlaceholderAction[] = [
    {
      id: 'dev.placeholder.debug.toastWarning',
      label: 'トーストの見本（警告）',
      menu: { slot: 'debug', submenu: 'デバッグ' },
      run: (context) => {
        context.notify('warning', '警告の見本')
        return Promise.resolve()
      },
    },
    {
      id: 'dev.placeholder.debug.throwError',
      label: '意図的なエラー',
      menu: { slot: 'debug', submenu: 'デバッグ' },
      run: () => Promise.reject(Object.assign(new Error('意図的'), { code: 'IO' })),
    },
  ]
  const statusBarOf = (element: Element): string => element.querySelector('.main-screen__status-bar')?.textContent ?? ''

  it('デバッグの項目（開発版）は処理を実行し、開発者向けの文言をそのままトーストに出す（#322）', async () => {
    const { element } = startApp({ placeholderActions: debugActions })
    itemOf(await openMenu(element, 'デバッグ'), 'トーストの見本（警告）').click()
    await vi.waitFor(() => {
      expect(statusBarOf(element)).toContain('警告の見本')
    })
    expect(statusBarOf(element)).not.toContain('未実装')
  })

  it('デバッグの意図的なエラーは、TepstError のコードの文言で操作の失敗をトーストに出す（#322）', async () => {
    const { element } = startApp({ placeholderActions: debugActions })
    itemOf(await openMenu(element, 'デバッグ'), '意図的なエラー').click()
    await vi.waitFor(() => {
      expect(statusBarOf(element)).toContain('開発版の操作 — ファイルの読み書きに失敗しました')
    })
    // 既定の INTERNAL に落ちていない
    expect(statusBarOf(element)).not.toContain('内部エラー')
  })

  it('最近使ったファイルが無いときは、押せない項目だけをサブメニューに出す', async () => {
    const { element } = startApp({ kind: 'electron', documentFiles: true, text: '', placeholderActions: placeholders })
    const file = await openMenu(element, 'ファイル')
    const recent = await openSubmenu(file, '最近使ったファイルを開く')
    expect(itemsOf(recent).map((item) => [item.textContent.trim(), item.getAttribute('aria-disabled')])).toEqual([
      ['（最近使ったファイルはありません）', 'true'],
    ])
  })

  it('最近使ったファイルのサブメニューから文書を開ける', async () => {
    const { app, element, openRecentFile } = startApp({
      kind: 'electron',
      documentFiles: true,
      text: '',
      recentFiles: [{ id: 'recent-1', name: 'report.tepst', openedAt: '2026-11-19T00:00:00Z' }],
      placeholderActions: placeholders,
    })
    await vi.waitFor(() => {
      expect(app.state.getSnapshot().recentFiles).toHaveLength(1)
    })
    const file = await openMenu(element, 'ファイル')
    const recent = await openSubmenu(file, '最近使ったファイルを開く')
    itemOf(recent, 'report.tepst').click()
    await vi.waitFor(() => {
      expect(openRecentFile).toHaveBeenCalledWith('recent-1')
    })
  })

  it('挿入メニューから水平線を入れる', async () => {
    const { element, editor } = startApp()
    editor.commands.setTextSelection(2)
    itemOf(await openMenu(element, '挿入'), '水平線').click()
    await vi.waitFor(() => {
      expect(element.querySelector('.ProseMirror hr')).not.toBeNull()
    })
  })

  const openTableMenu = async (element: Element): Promise<HTMLElement> =>
    openSubmenu(await openMenu(element, '挿入'), '表')

  it('表の外で「表」のメニューから表を挿入でき、行追加と削除は無効になる', async () => {
    const { element, editor } = startApp()
    editor.commands.setTextSelection(2)
    const beforeInsert = await openTableMenu(element)
    expect(itemOf(beforeInsert, '下に行を挿入').getAttribute('aria-disabled')).toBe('true')
    expect(itemOf(beforeInsert, '表を削除').getAttribute('aria-disabled')).toBe('true')
    itemOf(beforeInsert, '表を挿入').click()
    await vi.waitFor(() => {
      expect(element.querySelectorAll('.ProseMirror table tr')).toHaveLength(3)
    })
  })

  it('表の中で「表」のメニューにショートカットと見出しの状態が出て、行を追加できる', async () => {
    const { app, element, editor } = startApp()
    editor.commands.setTextSelection(2)
    await app.run('insert.table')
    const tableMenu = await openTableMenu(element)
    const addRow = itemOf(tableMenu, '下に行を挿入')
    expect(addRow.getAttribute('aria-disabled')).toBeNull()
    expect(addRow.querySelector('kbd')?.textContent).toMatch(/^(Ctrl\+Enter|⌘Enter)$/u)
    expect(itemOf(tableMenu, '見出し行').getAttribute('aria-checked')).toBe('true')
    expect(itemOf(tableMenu, '表を削除').getAttribute('aria-disabled')).toBeNull()
    addRow.click()
    await vi.waitFor(() => {
      expect(element.querySelectorAll('.ProseMirror table tr')).toHaveLength(4)
    })
  })

  it('ヘルプメニューからバージョン情報ダイアログを開き、検索と全文展開ができる（#147）', async () => {
    const { app, element } = startApp()
    const help = await openMenu(element, 'ヘルプ')
    itemOf(help, 'バージョン情報…').click()

    await vi.waitFor(() => {
      expect(document.querySelector<HTMLElement>('[role="dialog"]')?.textContent).toContain('XITS / XITS Math')
    })
    const aboutDialog = document.querySelector<HTMLElement>('[role="dialog"]')
    if (aboutDialog === null) throw new Error('ダイアログが無い')

    expect(aboutDialog.textContent).toContain(app.appVersion)
    expect(aboutDialog.textContent).toContain('MIT')
    expect(aboutDialog.textContent).toContain('DejaVu Sans Mono')
    expect(aboutDialog.textContent).toContain('Noto Serif JP')
    expect(aboutDialog.textContent).toContain('Noto Sans JP')
    expect(aboutDialog.textContent).toContain('typst')
    expect(aboutDialog.textContent).toContain('vue')
    // 情報表示部分はコピーできるよう SELECTABLE_CLASS を持つ
    expect(aboutDialog.querySelectorAll(`.${SELECTABLE_CLASS}`).length).toBeGreaterThan(0)

    const searchInput = aboutDialog.querySelector<HTMLInputElement>('input')
    if (searchInput === null) throw new Error('検索欄が無い')
    searchInput.value = 'XITS'
    searchInput.dispatchEvent(new Event('input', { bubbles: true }))
    await vi.waitFor(() => {
      expect(aboutDialog.textContent).not.toContain('Noto Serif JP')
    })
    expect(aboutDialog.textContent).toContain('XITS / XITS Math')

    const xitsDetails = [...aboutDialog.querySelectorAll('details')].find((node) =>
      node.parentElement?.textContent.includes('XITS / XITS Math'),
    )
    if (xitsDetails === undefined) throw new Error('XITS の details が無い')
    xitsDetails.open = true
    xitsDetails.dispatchEvent(new Event('toggle'))
    await vi.waitFor(() => {
      expect(xitsDetails.querySelector('pre')?.textContent).toContain('SIL OPEN FONT LICENSE')
    })

    // 展開済み項目を別の検索で一度非表示にして戻しても、open 属性と本文描画の状態が一致する
    searchInput.value = 'vue'
    searchInput.dispatchEvent(new Event('input', { bubbles: true }))
    await vi.waitFor(() => {
      expect(aboutDialog.textContent).not.toContain('XITS / XITS Math')
    })
    searchInput.value = ''
    searchInput.dispatchEvent(new Event('input', { bubbles: true }))
    await vi.waitFor(() => {
      expect(aboutDialog.textContent).toContain('XITS / XITS Math')
    })
    const restoredXitsDetails = [...aboutDialog.querySelectorAll('details')].find((node) =>
      node.parentElement?.textContent.includes('XITS / XITS Math'),
    )
    expect(restoredXitsDetails?.open).toBe(true)
    expect(restoredXitsDetails?.querySelector('pre')?.textContent).toContain('SIL OPEN FONT LICENSE')

    searchInput.value = 'nonexistent-package-xyz'
    searchInput.dispatchEvent(new Event('input', { bubbles: true }))
    await vi.waitFor(() => {
      expect(aboutDialog.textContent).toContain('一致する項目はありません。')
    })

    button(aboutDialog, 'ダイアログを閉じる').click()
    await vi.waitFor(() => {
      expect(app.state.getSnapshot().dialog).toBeNull()
    })
  })

  it('第三者ライセンス一覧の読み込みに失敗してもエラーを表示し、開き直すと再試行できる（#147）', async () => {
    const { app, element } = startApp()
    vi.spyOn(app, 'loadThirdPartyLicenses').mockRejectedValueOnce(new Error('load failed'))

    itemOf(await openMenu(element, 'ヘルプ'), 'バージョン情報…').click()
    await vi.waitFor(() => {
      const alert = document.querySelector<HTMLElement>('[role="dialog"] .about-dialog__status[role="alert"]')
      expect(alert?.textContent).toContain('ライセンス一覧を読み込めませんでした。')
    })

    const dialog = document.querySelector<HTMLElement>('[role="dialog"]')
    if (dialog === null) throw new Error('ダイアログが無い')
    button(dialog, 'ダイアログを閉じる').click()
    await vi.waitFor(() => {
      expect(app.state.getSnapshot().dialog).toBeNull()
    })

    await app.run('help.about')
    await vi.waitFor(() => {
      expect(document.querySelector<HTMLElement>('[role="dialog"]')?.textContent).toContain('XITS / XITS Math')
    })
  })

  it('キーボードだけでメニューとサブメニューを開き、太字を実行してトグル状態と本文フォーカスを追従させる（#473）', async () => {
    const { element, editor } = startApp()
    editor.commands.selectAll()
    const proseMirror = element.querySelector('.ProseMirror')
    if (proseMirror === null) throw new Error('本文が無い')

    await nextTick()
    const firstTop = menuButtons(element)[0]
    if (firstTop === undefined) throw new Error('メニューが無い')
    firstTop.focus()
    // ファイル → 編集 → 挿入 → 書式
    pressShortcut(document.activeElement ?? document, 'ArrowRight', { ctrlKey: false })
    pressShortcut(document.activeElement ?? document, 'ArrowRight', { ctrlKey: false })
    pressShortcut(document.activeElement ?? document, 'ArrowRight', { ctrlKey: false })
    expect(document.activeElement?.textContent.trim()).toBe('書式')

    pressShortcut(document.activeElement ?? document, 'ArrowDown', { ctrlKey: false })
    await vi.waitFor(() => {
      const formatMenu = document.querySelector<HTMLElement>('[role="menu"][aria-label="書式"]')
      expect(formatMenu).not.toBeNull()
      expect(document.activeElement).toBe(formatMenu === null ? null : itemOf(formatMenu, '文字'))
    })

    pressShortcut(document.activeElement ?? document, 'ArrowRight', { ctrlKey: false })
    await vi.waitFor(() => {
      const textMenu = document.querySelector<HTMLElement>('[role="menu"][aria-label="文字"]')
      expect(textMenu).not.toBeNull()
      expect(document.activeElement).toBe(textMenu === null ? null : itemOf(textMenu, '太字'))
    })

    pressShortcut(document.activeElement ?? document, 'Enter', { ctrlKey: false })
    await vi.waitFor(() => {
      expect(proseMirror.querySelector('strong')?.textContent).toBe(SAMPLE_TEXT)
      expect(document.activeElement).toBe(proseMirror)
    })

    // 再び同じメニューをキーボードで開くとチェック状態が true になっている
    firstTop.focus()
    pressShortcut(firstTop, 'ArrowRight', { ctrlKey: false })
    pressShortcut(document.activeElement ?? document, 'ArrowRight', { ctrlKey: false })
    pressShortcut(document.activeElement ?? document, 'ArrowRight', { ctrlKey: false })
    pressShortcut(document.activeElement ?? document, 'Enter', { ctrlKey: false })
    await vi.waitFor(() => {
      expect(document.querySelector('[role="menu"][aria-label="書式"]')).not.toBeNull()
    })
    pressShortcut(document.activeElement ?? document, 'ArrowRight', { ctrlKey: false })
    await vi.waitFor(() => {
      const textMenu = document.querySelector<HTMLElement>('[role="menu"][aria-label="文字"]')
      expect(textMenu === null ? null : itemOf(textMenu, '太字').getAttribute('aria-checked')).toBe('true')
    })
  })

  it('サブメニューから Esc で親項目に戻り、もう一度 Esc で閉じて本文に戻る（#473）', async () => {
    const { element } = startApp()
    const proseMirror = element.querySelector('.ProseMirror')
    if (proseMirror === null) throw new Error('本文が無い')
    await nextTick()
    const formatButton = menuButtons(element).find((candidate) => candidate.textContent.trim() === '書式')
    if (formatButton === undefined) throw new Error('書式メニューが無い')
    formatButton.focus()
    pressShortcut(formatButton, 'Enter', { ctrlKey: false })
    await vi.waitFor(() => {
      const formatMenu = document.querySelector<HTMLElement>('[role="menu"][aria-label="書式"]')
      expect(formatMenu).not.toBeNull()
      expect(document.activeElement).toBe(formatMenu === null ? null : itemOf(formatMenu, '文字'))
    })

    pressShortcut(document.activeElement ?? document, 'ArrowRight', { ctrlKey: false })
    await vi.waitFor(() => {
      expect(document.querySelector('[role="menu"][aria-label="文字"]')).not.toBeNull()
    })

    pressShortcut(document.activeElement ?? document, 'Escape', { ctrlKey: false })
    await vi.waitFor(() => {
      const formatMenu = document.querySelector<HTMLElement>('[role="menu"][aria-label="書式"]')
      expect(formatMenu).not.toBeNull()
      expect(document.activeElement).toBe(formatMenu === null ? null : itemOf(formatMenu, '文字'))
    })

    pressShortcut(document.activeElement ?? document, 'Escape', { ctrlKey: false })
    await vi.waitFor(() => {
      expect(formatButton.getAttribute('aria-expanded')).toBe('false')
      expect(document.activeElement).toBe(proseMirror)
    })
  })

  it('メニューを開いた状態で Tab を押すと閉じて本文へ引き戻さない（#473）', async () => {
    const { app, element } = startApp()
    const focusEditor = vi.spyOn(app, 'focusEditor')
    await nextTick()
    const viewButton = menuButtons(element).find((candidate) => candidate.textContent.trim() === '表示')
    if (viewButton === undefined) throw new Error('表示メニューが無い')
    viewButton.focus()
    pressShortcut(viewButton, 'ArrowDown', { ctrlKey: false })
    await vi.waitFor(() => {
      expect(viewButton.getAttribute('aria-expanded')).toBe('true')
    })

    focusEditor.mockClear()
    const tabEvent = new KeyboardEvent('keydown', { key: 'Tab', bubbles: true, cancelable: true })
    document.activeElement?.dispatchEvent(tabEvent)
    // ブラウザの既定 Tab 移動がメニューバーの起点ボタンから始まるよう、同期的にフォーカスを戻して止めない
    expect(tabEvent.defaultPrevented).toBe(false)
    expect(document.activeElement).toBe(viewButton)
    expect(
      menuButtons(element)
        .filter((candidate) => candidate !== viewButton)
        .every((candidate) => candidate.getAttribute('tabindex') === '-1'),
    ).toBe(true)

    // ブラウザの Tab で次の操作要素（ツールバーの先頭ボタン）へ移った後も、本文へ引き戻されない
    const nextControl = button(element, '新規')
    nextControl.focus()
    await vi.waitFor(() => {
      expect(viewButton.getAttribute('aria-expanded')).toBe('false')
    })
    await nextTick()
    expect(document.activeElement).toBe(nextControl)
    expect(focusEditor).not.toHaveBeenCalled()
  })

  it('キーボードでダイアログを開く Action を実行するとダイアログにフォーカスを渡し、閉じると本文に戻る（#473）', async () => {
    const { app, element, editor } = startApp()
    editor.commands.selectAll()
    const proseMirror = element.querySelector('.ProseMirror')
    if (proseMirror === null) throw new Error('本文が無い')
    await nextTick()
    const insertButton = menuButtons(element).find((candidate) => candidate.textContent.trim() === '挿入')
    if (insertButton === undefined) throw new Error('挿入メニューが無い')
    insertButton.focus()
    pressShortcut(insertButton, 'ArrowDown', { ctrlKey: false })
    await vi.waitFor(() => {
      const insertMenu = document.querySelector<HTMLElement>('[role="menu"][aria-label="挿入"]')
      expect(insertMenu).not.toBeNull()
      expect(document.activeElement).toBe(insertMenu === null ? null : itemOf(insertMenu, 'インライン数式'))
    })

    const insertMenu = document.querySelector<HTMLElement>('[role="menu"][aria-label="挿入"]')
    if (insertMenu === null) throw new Error('挿入メニューが無い')
    const linkItem = itemOf(insertMenu, 'リンク…')
    for (let step = 0; step < 20 && document.activeElement !== linkItem; step += 1) {
      pressShortcut(document.activeElement ?? document, 'ArrowDown', { ctrlKey: false })
    }
    expect(document.activeElement).toBe(linkItem)

    pressShortcut(document.activeElement ?? document, 'Enter', { ctrlKey: false })
    await vi.waitFor(() => {
      expect(app.state.getSnapshot().dialog).toBe('link')
      expect(document.activeElement?.closest('[role="dialog"]')).not.toBeNull()
    })

    const dialog = document.querySelector('[role="dialog"]')
    if (dialog === null) throw new Error('ダイアログが無い')
    button(dialog, 'キャンセル').click()
    await vi.waitFor(() => {
      expect(app.state.getSnapshot().dialog).toBeNull()
      expect(document.activeElement).toBe(proseMirror)
    })
  })
})

/** 要素をマウスで押して離す。`detail` は続けてのクリックの何回目か。mousedown の既定の動作（余白ならフォーカスが外れる）を補う */
const pressWithMouse = (target: Element, detail: number): void => {
  const init = { bubbles: true, cancelable: true, button: 0, detail }
  if (target.dispatchEvent(new MouseEvent('mousedown', init)) && document.activeElement instanceof HTMLElement) {
    document.activeElement.blur()
  }
  target.dispatchEvent(new MouseEvent('mouseup', init))
  target.dispatchEvent(new MouseEvent('click', init))
}

describe('数式の編集（04 §4.4）', () => {
  /** テストから使う ProseMirror の表示の一部。app は editor-core を import しないので、形だけを確かめる */
  interface TestView {
    readonly dom: HTMLElement
    // eslint-disable-next-line @typescript-eslint/naming-convention -- ProseMirror の EditorView の名前
    readonly nodeDOM: (position: number) => Node | null
    readonly posAtCoords: (coords: { left: number; top: number }) => { pos: number; inside: number } | null
  }

  const isTestView = (value: unknown): value is TestView =>
    typeof value === 'object' && value !== null && 'dom' in value && 'nodeDOM' in value && 'posAtCoords' in value

  /** 段落の先頭（位置 1）にインラインの式 `x` を置いて起動する。描画器は src を SVG の中身に入れて返す */
  const startMathApp = (checkMath: CheckMath = vi.fn()) => {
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
    vi.stubGlobal('IntersectionObserver', ImmediateIntersectionObserver)
    const render = vi.fn<RenderMath>((request) => {
      if (request.src === 'compile' || request.src === 'internal') {
        // eslint-disable-next-line @typescript-eslint/prefer-promise-reject-errors -- エンジンは TepstError の形（{ code, message }）で失敗する
        return Promise.reject({ code: request.src === 'compile' ? 'COMPILE' : 'INTERNAL', message: '失敗' })
      }
      return Promise.resolve(
        request.src === 'bad'
          ? {
              type: 'failed',
              diagnostics: [{ severity: 'error', message: '式が正しくありません', hints: ['括弧を閉じる'] }],
            }
          : {
              type: 'rendered',
              svg: `<svg xmlns="http://www.w3.org/2000/svg" data-src="${request.src}"/>`,
              widthPt: 10.5,
              heightPt: 5.25,
              baselinePt: 2.625,
            },
      )
    })
    const close = vi.fn<Awaited<ReturnType<OpenMathRenderer>>['close']>().mockResolvedValue(undefined)
    const started = startApp({
      kind: 'electron',
      documentFiles: true,
      text: '',
      openMathRenderer: () => Promise.resolve({ render, close }),
      checkMath,
    })
    started.editor.commands.insertContent({
      type: 'math',
      attrs: { id: 'm-1', display: false, src: 'x', syntax: 'typst' },
    })
    const view: unknown = Reflect.get(started.editor, 'view')
    if (!isTestView(view)) throw new TypeError('エディタの表示が無い')
    return { ...started, view, render }
  }

  let clickTime = Date.now()

  /**
   * 本文の式をクリックする。happy-dom には座標のヒットテストが無いので、ProseMirror が見つける位置を渡す。
   * ProseMirror は 500ms 以内の近いクリックをダブルクリックとして扱うので、クリックごとに時刻を 1 秒進める
   * （続けてのクリックにするときは `elapsedMs` を短くする）
   */
  const clickMath = (view: TestView, position: number, elapsedMs = 1000): void => {
    const target = view.nodeDOM(position)
    if (!(target instanceof HTMLElement)) throw new TypeError('数式の要素が見つからない')
    const locate = vi.spyOn(view, 'posAtCoords').mockReturnValue({ pos: position, inside: position })
    clickTime += elapsedMs
    const now = vi.spyOn(Date, 'now').mockReturnValue(clickTime)
    const down = new MouseEvent('mousedown', { bubbles: true, cancelable: true, button: 0 })
    // happy-dom は mousedown の既定の動作（本文へフォーカスを移す）をしないので、止められていなければ補う
    if (target.dispatchEvent(down)) view.dom.focus()
    target.dispatchEvent(new MouseEvent('mouseup', { bubbles: true, button: 0 }))
    now.mockRestore()
    locate.mockRestore()
  }

  const panel = (root: ParentNode): HTMLElement | null => root.querySelector('.math-editing-panel')

  const sourceInput = (root: ParentNode): HTMLTextAreaElement => {
    const input = panel(root)?.querySelector('textarea')
    if (!(input instanceof HTMLTextAreaElement)) throw new TypeError('数式のソースの入力欄が無い')
    return input
  }

  const typeSource = (input: HTMLTextAreaElement, src: string): void => {
    input.value = src
    input.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertText' }))
  }

  const pressSubmit = (input: HTMLTextAreaElement): void => {
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', ctrlKey: true, bubbles: true, cancelable: true }))
  }

  /** 本文の式の表示。画像があればその代替テキスト（src）、無ければ表示の文字列 */
  const shownFormulas = (root: ParentNode, mode: 'inline' | 'display' = 'inline'): string[] =>
    [...root.querySelectorAll(`.ProseMirror .tepst-math--${mode}`)].map(
      (formula) => formula.querySelector('img')?.alt ?? formula.textContent,
    )

  it('式のクリックで編集部品が開き、入力欄にフォーカスし、式を隠さないよう本文を動かす', async () => {
    const scroll = vi.spyOn(Element.prototype, 'scrollIntoView').mockImplementation(() => {})
    onTestFinished(() => {
      scroll.mockRestore()
    })
    const { app, element, view } = startMathApp()
    expect(panel(element)).toBeNull()

    clickMath(view, 1)
    await nextTick()
    await nextTick()

    expect(app.state.getSnapshot().mathEditing).toMatchObject({ mode: 'inline', value: { src: 'x', syntax: 'typst' } })
    expect(panel(element)?.textContent).toContain('インライン数式の編集')
    expect(panel(element)?.textContent).toContain('構文: Typst')
    const input = sourceInput(element)
    expect(input.value).toBe('x')
    expect(document.activeElement).toBe(input)
    // 編集中の式は本文で選択したままで、それを見える範囲に入れる
    expect(scroll.mock.contexts).toContain(view.nodeDOM(1))
  })

  it.each([
    { label: 'ダブルクリック', count: 2 },
    { label: 'トリプルクリック', count: 3 },
  ])('式の$label の後も編集部品が開いていて、入力欄にフォーカスがある', async ({ count }) => {
    const { app, element, view } = startMathApp()
    clickMath(view, 1)
    await nextTick()
    await nextTick()
    const input = sourceInput(element)

    for (let index = 1; index < count; index += 1) {
      clickMath(view, 1, 100)
      await nextTick()
      await nextTick()
    }

    expect(app.state.getSnapshot().mathEditing).toMatchObject({ value: { src: 'x' }, isEdited: false })
    // 閉じて開き直したのではなく、開いたままである
    expect(sourceInput(element)).toBe(input)
    expect(document.activeElement).toBe(input)
  })

  it.each(['余白', '確定', '取り消し'])(
    '式を開いたクリックの続きが編集部品の「%s」に当たっても、開いたままで入力欄のフォーカスを保つ',
    async (label) => {
      const { app, element, view } = startMathApp()
      clickMath(view, 1)
      await nextTick()
      await nextTick()
      const input = sourceInput(element)
      const section = panel(element)
      if (section === null) throw new Error('編集部品が無い')
      const target = label === '余白' ? section : button(section, label)

      pressWithMouse(target, 2)
      pressWithMouse(target, 3)
      await nextTick()

      expect(app.state.getSnapshot().mathEditing).not.toBeNull()
      expect(sourceInput(element)).toBe(input)
      expect(document.activeElement).toBe(input)
    },
  )

  it('編集部品の中の 1 回のクリックと、中で始めたダブルクリックは妨げない', async () => {
    const { app, element, view } = startMathApp()
    clickMath(view, 1)
    await nextTick()
    const input = sourceInput(element)
    const presses: boolean[] = []
    input.addEventListener('mousedown', (event) => presses.push(event.defaultPrevented))
    pressWithMouse(input, 2)
    expect(presses).toEqual([])
    pressWithMouse(input, 1)
    pressWithMouse(input, 2)
    expect(presses).toEqual([false, false])

    const section = panel(element)
    if (section === null) throw new Error('編集部品が無い')
    pressWithMouse(button(section, '取り消し'), 1)
    await nextTick()
    expect(app.state.getSnapshot().mathEditing).toBeNull()

    // 閉じて開き直したら、また開いたクリックの続きを受け止める
    clickMath(view, 1)
    await nextTick()
    const reopened = panel(element)
    if (reopened === null) throw new Error('編集部品が無い')
    pressWithMouse(button(reopened, '取り消し'), 2)
    expect(app.state.getSnapshot().mathEditing).not.toBeNull()
    // キーボードで押したボタン（click の detail が 0）は動く
    button(reopened, '取り消し').click()
    expect(app.state.getSnapshot().mathEditing).toBeNull()
  })

  it('入力すると組版結果を出し、失敗したら診断を出す', async () => {
    const { app, element, view, render } = startMathApp()
    clickMath(view, 1)
    await nextTick()
    const input = sourceInput(element)
    await vi.waitFor(() => {
      expect(panel(element)?.querySelector('img')?.src).toContain(encodeURIComponent('data-src="x"'))
    })

    typeSource(input, 'x^2')
    // 結果が届くまでは、直前の値の画像を残す
    expect(app.state.getSnapshot().mathEditing).toMatchObject({
      value: { src: 'x^2' },
      preview: { status: 'rendered', svg: expect.stringContaining('data-src="x"') as string },
    })
    await nextTick()
    // 入力の直後も画像を消さず、組版中の文言に替えない
    expect(panel(element)?.querySelector('img')).not.toBeNull()
    expect(panel(element)?.textContent).not.toContain('組版中')
    await vi.waitFor(() => {
      expect(panel(element)?.querySelector('img')?.src).toContain(encodeURIComponent('data-src="x^2"'))
    })
    expect(panel(element)?.querySelector('img')?.alt).toBe('x^2')
    expect(render).toHaveBeenCalledWith(expect.objectContaining({ src: 'x^2', mode: 'inline' }))
    // 組版結果の SVG は画像として読み、DOM に展開しない
    expect(panel(element)?.querySelector('svg[data-src]')).toBeNull()

    typeSource(input, 'bad')
    await vi.waitFor(() => {
      expect(panel(element)?.textContent).toContain('組版できませんでした')
    })
    // 診断の補足も続けて出す（ステータスバーと同じ）
    expect(panel(element)?.textContent).toContain('式が正しくありません — 括弧を閉じる')
  })

  it('エンジンの失敗は、組版の失敗（COMPILE）なら重ねて書かず、ほかはエラーの文言を出す', async () => {
    const { app, element, view } = startMathApp()
    clickMath(view, 1)
    await nextTick()
    const input = sourceInput(element)

    typeSource(input, 'internal')
    await vi.waitFor(() => {
      expect(panel(element)?.textContent).toContain('内部エラーが発生しました')
    })
    expect(panel(element)?.textContent).toContain('組版できませんでした')

    typeSource(input, 'compile')
    await vi.waitFor(() => {
      expect(app.state.getSnapshot().mathEditing?.preview).toMatchObject({ status: 'failed', errorCode: 'COMPILE' })
    })
    await nextTick()
    expect(panel(element)?.textContent).toContain('組版できませんでした')
    expect(panel(element)?.textContent).not.toContain('組版に失敗しました')
    expect(panel(element)?.textContent).not.toContain('内部エラー')
  })

  it('組版を待つ間は直前の部品の高さを保ち、結果が出たら保つのをやめる', async () => {
    const { element, view, render } = startMathApp()
    clickMath(view, 1)
    await nextTick()
    await vi.waitFor(() => {
      expect(panel(element)?.querySelector('img')).not.toBeNull()
    })
    const box = panel(element)?.querySelector<HTMLElement>('.math-editing-panel__editor')
    if (box === null || box === undefined) throw new TypeError('部品の枠が無い')
    // happy-dom にはレイアウトが無いので、画像を出している間の高さを与える
    vi.spyOn(box, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 300, 120))

    let finish = (): void => {}
    render.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finish = () => {
            resolve({ type: 'failed', diagnostics: [] })
          }
        }),
    )

    typeSource(sourceInput(element), 'x^2')
    // 入力が止まっても結果が届かないときだけ、組版中の文言に替わる
    await vi.waitFor(() => {
      expect(panel(element)?.querySelector('img')).toBeNull()
    })
    expect(panel(element)?.textContent).toContain('組版中')
    expect(box.style.minBlockSize).toBe('120px')
    // 待つ間に続けて打っても、最初に測った高さのまま
    typeSource(sourceInput(element), 'x^22')
    await nextTick()
    expect(box.style.minBlockSize).toBe('120px')
    finish()

    await vi.waitFor(() => {
      expect(panel(element)?.querySelector('img')?.src).toContain(encodeURIComponent('data-src="x^22"'))
    })
    expect(box.style.minBlockSize).toBe('')
  })

  it('IME の変換中は、組版中ではなく変換の確定を待っていると出す', async () => {
    const { element, view } = startMathApp()
    clickMath(view, 1)
    await nextTick()
    const input = sourceInput(element)
    input.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true }))
    input.value = 'あ'
    input.dispatchEvent(
      new InputEvent('input', { bubbles: true, inputType: 'insertCompositionText', isComposing: true }),
    )
    await nextTick()

    expect(panel(element)?.textContent).toContain('変換を確定すると組版します')
    expect(panel(element)?.textContent).not.toContain('組版中')
  })

  it('数式の IME 変換中は画面からのフォーカス復帰で確定しない', async () => {
    const { app, element, view } = startMathApp()
    clickMath(view, 1)
    await nextTick()
    const input = sourceInput(element)
    input.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true }))
    typeSource(input, '変換中')
    expect(document.activeElement).toBe(input)
    expect(app.state.getSnapshot().mathEditing?.isComposing).toBe(true)

    // ステータスバーを押したときのブラウザ既定の blur と IME 確定を補う。
    const status = element.querySelector<HTMLElement>('.main-screen__status-bar')
    if (status === null) throw new Error('ステータスバーが無い')
    status.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }))
    input.blur()
    input.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true }))
    status.click()
    expect(document.activeElement).not.toBe(view.dom)
    expect(app.state.getSnapshot().mathEditing).toMatchObject({ isComposing: false, value: { src: '変換中' } })

    input.focus()
    pressSubmit(input)
    await vi.waitFor(() => {
      expect(document.activeElement).toBe(view.dom)
    })
    expect(app.state.getSnapshot().mathEditing).toBeNull()
  })

  it('本文の領域が狭まったときだけ式を見せ直し、広がったときはスクロールを動かさない', async () => {
    const observers = new Map<ResizeObserverCallback, Set<Element>>()
    const stubObserver = { observe() {}, unobserve() {}, disconnect() {} } as unknown as ResizeObserver
    vi.stubGlobal(
      'ResizeObserver',
      class {
        readonly #callback: ResizeObserverCallback
        readonly #targets = new Set<Element>()
        constructor(callback: ResizeObserverCallback) {
          this.#callback = callback
          observers.set(callback, this.#targets)
        }
        observe(target: Element): void {
          this.#targets.add(target)
        }
        unobserve(target: Element): void {
          this.#targets.delete(target)
        }
        disconnect(): void {
          observers.delete(this.#callback)
        }
      },
    )
    const triggerBodyResize = (): void => {
      for (const [callback, targets] of observers) {
        const entries = [...targets].map(
          (target) => ({ target, contentRect: { width: 800, height: bodyHeight } }) as unknown as ResizeObserverEntry,
        )
        callback(entries, stubObserver)
      }
    }
    let bodyHeight = 600
    const clientHeight = vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockImplementation(() => bodyHeight)
    const scroll = vi.spyOn(Element.prototype, 'scrollIntoView').mockImplementation(() => {})
    onTestFinished(() => {
      clientHeight.mockRestore()
      scroll.mockRestore()
    })
    const { view } = startMathApp()
    clickMath(view, 1)
    await nextTick()
    await nextTick()
    scroll.mockClear()

    bodyHeight = 400
    triggerBodyResize()
    expect(scroll).toHaveBeenCalledOnce()
    bodyHeight = 500
    triggerBodyResize()
    expect(scroll).toHaveBeenCalledOnce()
  })

  it('パネルの取り消しのボタンでの Esc でも取り消し、ツールバーへフォーカスを移しても閉じない', async () => {
    const { app, element, view } = startMathApp()
    clickMath(view, 1)
    await nextTick()
    typeSource(sourceInput(element), 'changed')

    button(element, '新規').focus()
    await nextTick()
    expect(app.state.getSnapshot().mathEditing?.value.src).toBe('changed')
    expect(panel(element)).not.toBeNull()

    const cancel = button(panel(element) ?? element, '取り消し')
    cancel.focus()
    cancel.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))
    await nextTick()
    expect(panel(element)).toBeNull()
    expect(shownFormulas(element)).toEqual(['x'])
  })

  it('Ctrl+Enter で確定すると本文の式が替わり、エディタにフォーカスが戻る', async () => {
    const { app, element, view } = startMathApp()
    const editorHost = element.querySelector('.main-screen__editor')
    expect(editorHost).not.toBeNull()
    expect(editorHost?.classList.contains('main-screen__editor--math-editing')).toBe(false)
    clickMath(view, 1)
    await nextTick()
    expect(editorHost?.classList.contains('main-screen__editor--math-editing')).toBe(true)
    const input = sourceInput(element)
    typeSource(input, 'y')
    pressSubmit(input)
    await nextTick()

    expect(app.state.getSnapshot().mathEditing).toBeNull()
    expect(panel(element)).toBeNull()
    expect(editorHost?.classList.contains('main-screen__editor--math-editing')).toBe(false)
    expect(document.activeElement).toBe(view.dom)
    await vi.waitFor(() => {
      expect(shownFormulas(element)).toEqual(['y'])
    })
  })

  it('確定のボタンでも確定する', async () => {
    const { element, view } = startMathApp()
    clickMath(view, 1)
    await nextTick()
    typeSource(sourceInput(element), 'z')
    button(panel(element) ?? element, '確定').click()
    await nextTick()

    expect(panel(element)).toBeNull()
    await vi.waitFor(() => {
      expect(shownFormulas(element)).toEqual(['z'])
    })
  })

  it('Esc と取り消しのボタンでは文書を変えず、開いて閉じただけでは未保存にならない', async () => {
    const { app, element, view, setWindowTitle } = startMathApp()
    await app.run('file.save')
    expect(app.state.getSnapshot().document.isDirty).toBe(false)

    clickMath(view, 1)
    await nextTick()
    const input = sourceInput(element)
    typeSource(input, 'changed')
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))
    await nextTick()
    expect(panel(element)).toBeNull()
    expect(document.activeElement).toBe(view.dom)

    clickMath(view, 1)
    await nextTick()
    typeSource(sourceInput(element), 'changed')
    button(panel(element) ?? element, '取り消し').click()
    await nextTick()
    expect(panel(element)).toBeNull()

    // 編集しないで確定しても文書は変わらない
    clickMath(view, 1)
    await nextTick()
    pressSubmit(sourceInput(element))
    await nextTick()
    expect(panel(element)).toBeNull()

    await new Promise((resolve) => setTimeout(resolve, 200))
    await nextTick()
    expect(app.state.getSnapshot().document.isDirty).toBe(false)
    expect(setWindowTitle).toHaveBeenLastCalledWith('sample.tepst - Tepst')
    expect(shownFormulas(element)).toEqual(['x'])
    // Undo の段も増えていない（1 回の Undo で、式を入れる前に戻る）
    await app.run('edit.undo')
    expect(shownFormulas(element)).toEqual([])
  })

  it('本文にフォーカスが移ると、編集中の値を確定して閉じる', async () => {
    const { app, element, view } = startMathApp()
    clickMath(view, 1)
    await nextTick()
    typeSource(sourceInput(element), 'w')

    view.dom.focus()
    await nextTick()

    expect(app.state.getSnapshot().mathEditing).toBeNull()
    expect(panel(element)).toBeNull()
    await vi.waitFor(() => {
      expect(shownFormulas(element)).toEqual(['w'])
    })
  })

  it('本文にフォーカスが移ってから句読点を外へ移しても、別の段落の入力位置を保つ', async () => {
    let finishCheck = () => {}
    const pendingCheck = new Promise<Awaited<ReturnType<CheckMath>>>((resolve) => {
      finishCheck = () => {
        resolve({ type: 'valid' })
      }
    })
    const { app, element, view, editor } = startMathApp(() => pendingCheck)
    editor.commands.setTextSelection(2)
    editor.commands.splitBlock()
    editor.commands.insertContent('本文')
    clickMath(view, 1)
    await nextTick()
    typeSource(sourceInput(element), 'y,')

    // happy-dom では、クリックで起きるフォーカスと選択の移動をそれぞれ再現する。
    view.dom.focus()
    expect(app.state.getSnapshot().mathEditing?.isCommitting).toBe(true)
    editor.commands.setTextSelection(5)
    finishCheck()
    await vi.waitFor(() => {
      expect(app.state.getSnapshot().mathEditing).toBeNull()
    })
    expect(view.dom.querySelector('p')?.textContent).toMatch(/,$/)

    editor.commands.insertContent('追')
    expect(view.dom.querySelectorAll('p')[1]?.textContent).toBe('本追文')
  })

  it('編集中に本文の別の式をクリックすると、確定してから次の式を開く', async () => {
    const { app, element, view, editor } = startMathApp()
    editor.commands.setTextSelection(2)
    editor.commands.insertContent({
      type: 'math',
      attrs: { id: 'm-2', display: false, src: 'second', syntax: 'typst' },
    })
    clickMath(view, 1)
    await nextTick()
    typeSource(sourceInput(element), 'first')

    // クリックの mousedown で本文にフォーカスが移ってから、editor-core が次の式を開く
    view.dom.focus()
    clickMath(view, 2)
    await nextTick()
    await nextTick()

    expect(app.state.getSnapshot().mathEditing?.value.src).toBe('second')
    expect(sourceInput(element).value).toBe('second')
    await vi.waitFor(() => {
      expect(shownFormulas(element)).toEqual(['first', 'second'])
    })
  })

  it.each([
    { label: 'インライン数式', mode: 'inline', title: 'インライン数式の編集' },
    { label: 'ディスプレイ数式', mode: 'display', title: 'ディスプレイ数式の編集' },
  ] as const)('ツールバーの「$label」で空の式を入れて開き、編集して確定できる', async ({ label, mode, title }) => {
    const { app, element } = startMathApp()
    await nextTick()
    button(element, label).click()
    await nextTick()
    await nextTick()

    expect(app.state.getSnapshot().mathEditing).toMatchObject({ mode, value: { src: '', syntax: 'typst' } })
    expect(panel(element)?.textContent).toContain(title)
    const input = sourceInput(element)
    expect(document.activeElement).toBe(input)
    // 編集中は、式の挿入のボタンを押せない（編集部品が開いているので、ほかの編集の command も止まる。04 §4.4）
    expect(button(element, label).disabled).toBe(true)

    typeSource(input, 'a+b')
    pressSubmit(input)
    await nextTick()
    expect(panel(element)).toBeNull()
    await vi.waitFor(() => {
      expect(shownFormulas(element, mode)).toContain('a+b')
    })
    expect(button(element, label).disabled).toBe(false)
  })
})

describe('RawTypst ブロックの編集', () => {
  interface TestView {
    readonly dom: HTMLElement
    // eslint-disable-next-line @typescript-eslint/naming-convention -- ProseMirror の EditorView の名前
    readonly nodeDOM: (position: number) => Node | null
    readonly posAtCoords: (coords: { left: number; top: number }) => { pos: number; inside: number } | null
  }

  const isTestView = (value: unknown): value is TestView =>
    typeof value === 'object' && value !== null && 'dom' in value && 'nodeDOM' in value && 'posAtCoords' in value

  const startRawTypstApp = (
    options: { readonly check?: Check; readonly kind?: 'web' | 'electron' } = {},
  ): ReturnType<typeof startApp> & { readonly view: TestView } => {
    const started = startApp({
      kind: options.kind ?? 'web',
      documentFiles: true,
      text: '',
      ...(options.check === undefined ? {} : { check: options.check }),
    })
    const view: unknown = Reflect.get(started.editor, 'view')
    if (!isTestView(view)) throw new TypeError('エディタの表示が無い')
    return { ...started, view }
  }

  const rawTypstPanel = (root: ParentNode): HTMLElement | null => root.querySelector('.raw-typst-editing-panel')

  const rawTypstInput = (root: ParentNode): HTMLTextAreaElement => {
    const input = rawTypstPanel(root)?.querySelector('textarea')
    if (!(input instanceof HTMLTextAreaElement)) throw new TypeError('RawTypst の入力欄が無い')
    return input
  }

  const rawTypstSources = (root: ParentNode): string[] =>
    [...root.querySelectorAll('.ProseMirror .tepst-raw-typst__source')].map((node) => node.textContent)

  type SaveRequest = Parameters<Platform['saveDocument']>[0]
  const isSaveRequest = (value: unknown): value is SaveRequest =>
    typeof value === 'object' && value !== null && 'document' in value
  const savedDocumentFrom = (mock: {
    readonly mock: { readonly lastCall?: readonly unknown[] | undefined }
  }): SaveRequest['document'] => {
    const request: unknown = mock.mock.lastCall?.[0]
    if (!isSaveRequest(request)) throw new TypeError('保存された文書が無い')
    return request.document
  }

  const paragraphId = '019a3000-0000-7000-8000-000000000021'
  const rangedRawId = '019a3000-0000-7000-8000-000000000022'
  const rangeLessRawId = '019a3000-0000-7000-8000-000000000023'
  const quoteId = '019a3000-0000-7000-8000-000000000024'
  const sourceWithError = '😀\r\n#unknown_fn()'
  const unknownFunction: Diagnostic = {
    severity: 'error',
    message: 'unknown variable: unknown_fn',
    blockId: rangedRawId,
    range: { start: 5, end: 15 },
    hints: ['check the function name'],
  }
  const rangeLess: Diagnostic = { severity: 'error', message: 'unclosed string', blockId: rangeLessRawId, hints: [] }
  const invalidRange: Diagnostic = {
    severity: 'warning',
    message: 'out-of-bounds range',
    blockId: rangedRawId,
    range: { start: 5, end: 200 },
    hints: [],
  }
  const otherBlock: Diagnostic = { severity: 'warning', message: 'paragraph warning', blockId: paragraphId, hints: [] }

  const openDocumentWithRawTypstDiagnostics = async (
    diagnostics: () => Diagnostic[] = () => [unknownFunction, rangeLess, invalidRange, otherBlock],
  ) => {
    vi.useFakeTimers()
    const started = startRawTypstApp({
      check: (doc, { generation }) =>
        Promise.resolve({
          generation,
          elapsedMs: 1,
          diagnostics: doc.body.some((block) => block.id === quoteId) ? diagnostics() : [],
        }),
    })
    const { app, openDocument, saveDocument } = started
    await app.run('file.save')
    openDocument.mockResolvedValueOnce({
      document: {
        ...savedDocumentFrom(saveDocument),
        body: [
          { type: 'paragraph', id: paragraphId, children: [{ type: 'text', text: '本文' }] },
          { type: 'blockquote', id: quoteId, children: [{ type: 'rawTypst', id: rangedRawId, src: sourceWithError }] },
          { type: 'rawTypst', id: rangeLessRawId, src: '#"test' },
        ],
      },
      handle: { id: 'raw-with-diagnostics', name: 'raw-with-diagnostics.tepst' },
      assets: { id: 'assets' },
      signs: { hasBom: false, unmarkedIds: 0, invalidIds: 0, duplicateIds: 0, canonical: 'matched', detected: false },
    })
    await app.run('file.open')
    await vi.advanceTimersByTimeAsync(0)
    await nextTick()
    return started
  }

  const diagnosticRow = (root: ParentNode, diagnostic: Diagnostic): HTMLLIElement => {
    const row = [...root.querySelectorAll<HTMLLIElement>('.main-screen__diagnostics li')].find((item) =>
      item.textContent.includes(diagnostic.message),
    )
    if (row === undefined) throw new Error(`診断が無い（${diagnostic.message}）`)
    return row
  }

  it('診断から引用内の RawTypst を開き、サロゲートペア・CRLF の後の UTF-16 範囲を選ぶ', async () => {
    const { app, element } = await openDocumentWithRawTypstDiagnostics()
    const row = diagnosticRow(element, unknownFunction)
    expect(row.textContent).toContain('check the function name')
    expect(diagnosticRow(element, otherBlock).querySelector('button')).toBeNull()
    const openSource = button(row, 'Typst ソースを開く')
    expect(document.getElementById(openSource.getAttribute('aria-describedby') ?? '')?.textContent).toContain(
      unknownFunction.message,
    )

    button(diagnosticRow(element, invalidRange), 'Typst ソースを開く').click()
    await nextTick()
    const input = rawTypstInput(element)
    expect(document.activeElement).toBe(input)
    expect(element.querySelector('blockquote .tepst-raw-typst.ProseMirror-selectednode')).not.toBeNull()
    expect(input.selectionStart).toBe(input.selectionEnd)

    openSource.click()
    await nextTick()
    expect(document.activeElement).toBe(input)
    expect(input.value.slice(input.selectionStart, input.selectionEnd)).toBe('unknown_fn')
    expect(input.selectionStart).toBe(4)
    expect(input.selectionEnd).toBe(14)
    expect(app.state.getSnapshot().document.isDirty).toBe(false)

    input.setSelectionRange(0, 0)
    openSource.click()
    await nextTick()
    expect(input.selectionStart).toBe(4)
    expect(input.selectionEnd).toBe(14)

    button(diagnosticRow(element, rangeLess), 'Typst ソースを開く').click()
    await nextTick()
    const rangeLessInput = rawTypstInput(element)
    expect(document.activeElement).toBe(rangeLessInput)
    expect(rangeLessInput.value).toBe('#"test')
    expect(rangeLessInput.selectionStart).toBe(rangeLessInput.selectionEnd)
  })

  it('未確定のソースや本文が変わった後は古い範囲を選ばず、削除したブロックへは移動しない', async () => {
    const { app, element, editor } = await openDocumentWithRawTypstDiagnostics()
    const row = diagnosticRow(element, unknownFunction)
    const openSource = button(row, 'Typst ソースを開く')
    openSource.click()
    await nextTick()
    await vi.advanceTimersByTimeAsync(1)
    const input = rawTypstInput(element)

    input.value = '#unknown_fn(1)'
    input.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertText' }))
    await nextTick()
    expect(app.state.getSnapshot().rawTypstEditing?.src).toBe('#unknown_fn(1)')
    input.setSelectionRange(0, 0)
    openSource.click()
    await nextTick()
    expect(app.state.getSnapshot().rawTypstEditing?.diagnosticSelection?.range).toBeUndefined()
    expect(input.value).toBe('#unknown_fn(1)')
    expect(input.selectionStart).toBe(0)
    expect(input.selectionEnd).toBe(0)

    await app.run('rawTypst.cancel')
    expect(editor.commands.setTextSelection(1)).toBe(true)
    expect(editor.commands.insertContent('追記')).toBe(true)
    expect(app.state.getSnapshot().typesetting.isStale).toBe(true)
    openSource.click()
    await nextTick()
    const staleInput = rawTypstInput(element)
    expect(staleInput.value).toBe('😀\n#unknown_fn()')
    expect(staleInput.selectionStart).toBe(staleInput.selectionEnd)

    await app.run('rawTypst.cancel')
    expect(editor.commands.deleteSelection()).toBe(true)
    await nextTick()
    expect(diagnosticRow(element, unknownFunction).querySelector('button')).toBeNull()
    await app.run('rawTypst.openDiagnostic', unknownFunction)
    expect(rawTypstPanel(element)).toBeNull()
  })

  it('次の検査結果で消えた診断のボタンから、同じ行位置に来た別の診断へフォーカスを移さない', async () => {
    let diagnostics = [unknownFunction]
    const { element, editor } = await openDocumentWithRawTypstDiagnostics(() => diagnostics)
    const oldButton = button(diagnosticRow(element, unknownFunction), 'Typst ソースを開く')
    oldButton.focus()
    expect(document.activeElement).toBe(oldButton)

    diagnostics = [rangeLess]
    expect(editor.commands.setTextSelection(1)).toBe(true)
    expect(editor.commands.insertContent('追記')).toBe(true)
    expect(document.activeElement).toBe(oldButton)
    await vi.advanceTimersByTimeAsync(1200)
    await nextTick()

    const newButton = button(diagnosticRow(element, rangeLess), 'Typst ソースを開く')
    expect(oldButton.isConnected).toBe(false)
    expect(document.activeElement).not.toBe(newButton)
  })

  let clickTime = Date.now()

  const clickRawTypst = (view: TestView, position: number): void => {
    const target = view.nodeDOM(position)
    if (!(target instanceof HTMLElement)) throw new TypeError('RawTypst の要素が見つからない')
    const locate = vi.spyOn(view, 'posAtCoords').mockReturnValue({ pos: position, inside: position })
    clickTime += 1000
    const now = vi.spyOn(Date, 'now').mockReturnValue(clickTime)
    target.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, button: 0 }))
    target.dispatchEvent(new MouseEvent('mouseup', { bubbles: true, button: 0 }))
    now.mockRestore()
    locate.mockRestore()
  }

  it('開いたクリックの続きが編集部品のボタンや余白に当たっても、開いたままで入力欄のフォーカスを保つ', async () => {
    const { app, element, view } = startRawTypstApp()
    await app.run('insert.rawTypst')
    await app.run('rawTypst.edit', '#x', false)
    await app.run('rawTypst.commit')
    await nextTick()
    const position = [0, 1, 2, 3].find((candidate) => {
      const node = view.nodeDOM(candidate)
      return node instanceof HTMLElement && node.classList.contains('tepst-raw-typst')
    })
    if (position === undefined) throw new Error('RawTypst の位置が分からない')
    clickRawTypst(view, position)
    await nextTick()
    await nextTick()
    const input = rawTypstInput(element)
    const section = rawTypstPanel(element)
    if (section === null) throw new Error('編集部品が無い')
    expect(document.activeElement).toBe(input)

    pressWithMouse(button(section, '取り消し'), 2)
    pressWithMouse(section, 3)
    expect(app.state.getSnapshot().rawTypstEditing).not.toBeNull()
    expect(document.activeElement).toBe(input)

    pressWithMouse(button(section, '取り消し'), 1)
    expect(app.state.getSnapshot().rawTypstEditing).toBeNull()
  })

  it('メニューから挿入して複数行の Typst ソースを編集・確定し、保存と組版と再読込に渡る', async () => {
    vi.useFakeTimers()
    const check = vi
      .fn<Check>()
      .mockImplementation((_doc, opts) =>
        Promise.resolve({ generation: opts.generation, pageCount: 1, diagnostics: [], elapsedMs: 1 }),
      )
    const { app, element, openDocument, saveDocument } = startRawTypstApp({ check })
    await nextTick()
    await vi.advanceTimersByTimeAsync(0)

    const insertButton = [
      ...element.querySelectorAll<HTMLButtonElement>('[role="menubar"][aria-label="メニュー"] button'),
    ].find((candidate) => candidate.textContent.trim() === '挿入')
    if (insertButton === undefined) throw new Error('挿入のメニューが無い')
    insertButton.click()
    await vi.waitFor(() => {
      expect(insertButton.getAttribute('aria-expanded')).toBe('true')
    })
    const menuItem = [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find((item) =>
      item.textContent.includes('Typst ソースのブロック'),
    )
    if (menuItem === undefined) throw new Error('挿入メニューに Typst ソースのブロックが無い')
    menuItem.click()
    await nextTick()
    await nextTick()
    await vi.advanceTimersByTimeAsync(200)

    expect(app.state.getSnapshot().rawTypstEditing).not.toBeNull()
    const input = rawTypstInput(element)
    expect(document.activeElement).toBe(input)

    const source = '  #let value = 42\n#value  '
    input.value = source
    input.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertText' }))
    expect(app.state.getSnapshot().rawTypstEditing).toMatchObject({ src: source, isEdited: true })
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', ctrlKey: true, bubbles: true, cancelable: true }))
    await nextTick()

    expect(rawTypstPanel(element)).toBeNull()
    expect(app.state.getSnapshot().rawTypstEditing).toBeNull()
    expect(rawTypstSources(element)).toEqual([source])

    await vi.advanceTimersByTimeAsync(1200)
    expect(check.mock.lastCall?.[0].body).toMatchObject([{ type: 'rawTypst', src: source }])

    await app.run('file.save')
    expect(saveDocument).toHaveBeenCalledOnce()
    const savedDoc = savedDocumentFrom(saveDocument)
    expect(savedDoc.body).toMatchObject([{ type: 'rawTypst', src: source }])

    // 新規作成後に保存した文書を開き直しても元のソースと組版が保たれる
    await app.run('file.new')
    await nextTick()
    expect(rawTypstSources(element)).toEqual([])

    openDocument.mockResolvedValueOnce({
      document: savedDoc,
      handle: { id: 'file-1', name: 'sample.tepst' },
      assets: { id: 'assets' },
      signs: { hasBom: false, unmarkedIds: 0, invalidIds: 0, duplicateIds: 0, canonical: 'matched', detected: false },
    })
    await app.run('file.open')
    await nextTick()
    await vi.advanceTimersByTimeAsync(0)

    expect(rawTypstSources(element)).toEqual([source])
    expect(check.mock.lastCall?.[0].body).toEqual(savedDoc.body)
  })

  it('既存の RawTypst を開いて変更せずに閉じると isDirty も Undo も増えず、編集後の focusin で確定する', async () => {
    const { app, element, openDocument, saveDocument, view } = startRawTypstApp()
    const initialSrc = '#let x = 1\n#x'
    await app.run('insert.rawTypst')
    await app.run('rawTypst.edit', initialSrc, false)
    await app.run('rawTypst.commit')
    await app.run('file.save')
    const savedDoc = savedDocumentFrom(saveDocument)

    openDocument.mockResolvedValueOnce({
      document: savedDoc,
      handle: { id: 'file-1', name: 'sample.tepst' },
      assets: { id: 'assets' },
      signs: { hasBom: false, unmarkedIds: 0, invalidIds: 0, duplicateIds: 0, canonical: 'matched', detected: false },
    })
    await app.run('file.open')
    await nextTick()
    expect(app.state.getSnapshot().document.isDirty).toBe(false)
    expect(app.describe('edit.undo').canRun).toBe(false)

    clickRawTypst(view, 0)
    await nextTick()
    await nextTick()

    expect(rawTypstPanel(element)?.textContent).toContain('Typst ソースの編集')
    const input = rawTypstInput(element)
    expect(input.value).toBe(initialSrc)

    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))
    await nextTick()
    expect(rawTypstPanel(element)).toBeNull()
    expect(app.state.getSnapshot().document.isDirty).toBe(false)
    expect(app.describe('edit.undo').canRun).toBe(false)

    // 選択された状態で Enter を押して再度開き、変更してから本文へフォーカスを移すと確定して閉じる
    view.dom.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', keyCode: 13, bubbles: true, cancelable: true }))
    await nextTick()
    await nextTick()
    expect(rawTypstPanel(element)).not.toBeNull()

    const reopened = rawTypstInput(element)
    reopened.value = '#let x = 2\n#x'
    reopened.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertText' }))
    view.dom.dispatchEvent(new FocusEvent('focusin', { bubbles: true }))
    await nextTick()

    expect(rawTypstPanel(element)).toBeNull()
    expect(rawTypstSources(element)).toEqual(['#let x = 2\n#x'])
    expect(app.state.getSnapshot().document.isDirty).toBe(true)
  })
})

describe('エディタのズーム（#137）', () => {
  it('Action とショートカットで本文と数式 SVG の倍率を変え、上下限で既定のズームを抑止し、設定に保存して復元する', async () => {
    vi.stubGlobal('IntersectionObserver', undefined)
    const render = vi.fn<RenderMath>().mockResolvedValue({
      type: 'rendered',
      svg: '<svg xmlns="http://www.w3.org/2000/svg" width="10" height="6"/>',
      widthPt: 10.5,
      heightPt: 5.25,
      baselinePt: 2.625,
    })
    const close = vi.fn<Awaited<ReturnType<OpenMathRenderer>>['close']>().mockResolvedValue(undefined)
    const first = startApp({ openMathRenderer: () => Promise.resolve({ render, close }) })
    let saved = first.app.state.getSnapshot().settings
    first.setSettings.mockImplementation((patch) => {
      saved = { ...saved, ...patch }
      return Promise.resolve()
    })

    const editorPane = first.element.querySelector<HTMLElement>('.main-screen__editor')
    expect(editorPane?.style.fontSize).toBe('100%')

    // 数式を挿入し、em 単位で描画されることを確かめる
    first.editor.commands.insertContent({
      type: 'math',
      attrs: { id: 'm-zoom', display: false, src: 'x^2', syntax: 'typst' },
    })
    await vi.waitFor(() => {
      expect(editorPane?.querySelector('.tepst-math__image')).not.toBeNull()
    })
    const mathImage = editorPane?.querySelector<HTMLImageElement>('.tepst-math__image')
    expect(editorPane).not.toBeNull()
    expect(mathImage).not.toBeNull()
    expect(mathImage?.style.width).toBe('1em')
    expect(mathImage?.style.height).toBe('0.5em')
    expect(mathImage?.style.verticalAlign).toBe('-0.25em')
    const initialMathFontSize =
      mathImage !== null && mathImage !== undefined ? getComputedStyle(mathImage).fontSize : ''
    const renderCountBeforeZoom = render.mock.calls.length

    const target = first.element.querySelector('.ProseMirror') ?? first.element
    expect(pressShortcut(target, '+', { code: 'NumpadAdd' })).toBe(true)
    await nextTick()
    expect(editorPane?.style.fontSize).toBe('110%')

    expect(pressShortcut(target, '=', { code: 'Equal' })).toBe(true)
    await nextTick()
    expect(editorPane?.style.fontSize).toBe('120%')

    expect(pressShortcut(target, '+', { code: 'Equal', shiftKey: true })).toBe(true)
    await nextTick()
    expect(editorPane?.style.fontSize).toBe('130%')

    // 拡大中も数式 SVG は再組版せず、editorPane から継承する font-size と em 単位で拡大される
    expect(mathImage?.style.width).toBe('1em')
    expect(mathImage?.style.height).toBe('0.5em')
    expect(mathImage?.style.verticalAlign).toBe('-0.25em')
    expect(render.mock.calls.length).toBe(renderCountBeforeZoom)
    if (editorPane !== null && mathImage !== null && mathImage !== undefined) {
      const zoomedEditorFontSize = getComputedStyle(editorPane).fontSize
      const zoomedMathFontSize = getComputedStyle(mathImage).fontSize
      expect(zoomedMathFontSize).toBe(zoomedEditorFontSize)
      expect(zoomedMathFontSize).not.toBe(initialMathFontSize)
      let current: HTMLElement | null = mathImage
      while (current !== null && current !== editorPane) {
        expect(current.style.fontSize).toBe('')
        current = current.parentElement
      }
    }

    expect(pressShortcut(target, '-', { code: 'Minus' })).toBe(true)
    await nextTick()
    expect(editorPane?.style.fontSize).toBe('120%')

    // NumLock オフのテンキー 0/Ins（Ctrl+Insert のコピー等）はズームリセットに奪われない
    expect(pressShortcut(target, 'Insert', { code: 'Numpad0' })).toBe(false)
    await nextTick()
    expect(first.app.state.getSnapshot().settings.editorZoom).toBe(120)
    expect(editorPane?.style.fontSize).toBe('120%')

    expect(pressShortcut(target, '0', { code: 'Digit0' })).toBe(true)
    await nextTick()
    expect(editorPane?.style.fontSize).toBe('100%')

    // 元の倍率に戻した後も em 指定のまま再組版は走らない
    expect(mathImage?.style.width).toBe('1em')
    expect(mathImage?.style.height).toBe('0.5em')
    expect(render.mock.calls.length).toBe(renderCountBeforeZoom)

    // プレビューのズームとは独立している
    await first.app.run('view.togglePreview')
    await nextTick()
    button(first.element, '拡大').click()
    await nextTick()
    expect(first.element.querySelector('.preview-pane')?.textContent).toContain('125%')
    expect(editorPane?.style.fontSize).toBe('100%')

    // 上限（200%）と下限（50%）を超えてもブラウザ既定ズームを抑止し、範囲に収める
    for (let i = 0; i < 12; i += 1) {
      expect(pressShortcut(target, '=', { code: 'Equal' })).toBe(true)
    }
    await nextTick()
    expect(first.app.state.getSnapshot().settings.editorZoom).toBe(200)
    expect(editorPane?.style.fontSize).toBe('200%')

    for (let i = 0; i < 16; i += 1) {
      expect(pressShortcut(target, '-', { code: 'Minus' })).toBe(true)
    }
    await nextTick()
    expect(first.app.state.getSnapshot().settings.editorZoom).toBe(50)
    expect(editorPane?.style.fontSize).toBe('50%')

    // Action で元に戻せる
    await first.app.run('view.zoomIn')
    await nextTick()
    expect(editorPane?.style.fontSize).toBe('60%')
    await first.app.run('view.zoomReset')
    await nextTick()
    expect(editorPane?.style.fontSize).toBe('100%')
    await first.app.run('view.zoomIn')
    await nextTick()
    expect(saved.editorZoom).toBe(110)

    // 再起動で設定が復元される
    unmounts.pop()?.()
    const restored = startApp({ getSettings: () => Promise.resolve(saved) })
    await expect.poll(() => restored.app.state.getSnapshot().settings.editorZoom).toBe(110)
    await nextTick()
    expect(restored.element.querySelector<HTMLElement>('.main-screen__editor')?.style.fontSize).toBe('110%')
  })

  it('Web 版では設定ダイアログや数式入力欄の中でもブラウザの既定ズームを抑止し、アプリ倍率は変えない', async () => {
    vi.stubGlobal('visualViewport', undefined)
    const { app, element } = startApp({ kind: 'web' })
    await expect.poll(() => app.state.getSnapshot().isSettingsReady).toBe(true)
    await app.run('view.zoomIn')
    await app.run('view.zoomIn')
    expect(app.state.getSnapshot().settings.editorZoom).toBe(120)

    const zoomCases = [
      { key: '=', code: 'Equal' },
      { key: '-', code: 'Minus' },
      { key: '0', code: 'Digit0' },
    ] as const

    await app.run('view.openSettings')
    await nextTick()
    const dialog = document.querySelector<HTMLElement>('[role="dialog"]')
    expect(dialog).not.toBeNull()
    if (dialog !== null) {
      for (const { key, code } of zoomCases) {
        expect(pressShortcut(dialog, key, { code })).toBe(true)
        await nextTick()
        expect(app.state.getSnapshot().settings.editorZoom).toBe(120)
      }
    }

    await app.run('view.closeDialog')
    await nextTick()

    await app.run('insert.inlineMath')
    await nextTick()
    const mathInput = element.querySelector<HTMLTextAreaElement>('.tepst-math-source-editor textarea')
    expect(mathInput).not.toBeNull()
    if (mathInput !== null) {
      mathInput.focus()
      for (const { key, code } of zoomCases) {
        expect(pressShortcut(mathInput, key, { code })).toBe(true)
        await nextTick()
        expect(app.state.getSnapshot().settings.editorZoom).toBe(120)
      }
    }
  })
})
