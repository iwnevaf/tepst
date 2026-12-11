// 初版: Claude Code / Opus 5.5 / 2026-12-02 (#494)
// 図の編集パネル（04 §4.3.1）。実際の AppApi とエディタで、キーボードだけで開く・変える・閉じることと、フォーカスの戻り先、
// 誤った幅の表示、IME の変換中、キャプションの追加を確かめる
import { createAppApi } from '@tepst/app-core'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { nextTick } from 'vue'

import { bootstrap } from '../bootstrap'

type Platform = Parameters<typeof createAppApi>[0]
type SaveRequest = Parameters<Platform['saveDocument']>[0]

const unmounts: (() => void)[] = []

/** 図の NodeView は画面に入った図だけが画像を借りる。happy-dom には無いので、何もしない観測者を置く */
class SilentObserver {
  observe(): void {}
  unobserve(): void {}
  disconnect(): void {}
}

interface TestEditor {
  readonly commands: { readonly insertContent: (value: string) => boolean }
}

const isTestEditor = (value: unknown): value is TestEditor =>
  typeof value === 'object' && value !== null && 'commands' in value

const isSaveRequest = (value: unknown): value is SaveRequest =>
  typeof value === 'object' && value !== null && 'document' in value

/** 画面を起動し、ファイル選択から図（幅 50%・中央）を 1 つ入れて選んだ状態にする */
const startWithFigure = async () => {
  const saveDocument = vi.fn<Platform['saveDocument']>().mockResolvedValue({ id: 'file-1', name: 'figure.tepst' })
  const app = createAppApi(
    {
      kind: 'electron',
      capabilities: {
        documentFiles: true,
        images: true,
        overwriteSave: true,
        sameNamePdf: false,
        systemFonts: false,
        git: false,
        plugins: false,
      },
      openDocument: vi.fn().mockResolvedValue(null),
      saveDocument,
      createAssetStore: vi.fn().mockResolvedValue({ id: 'assets' }),
      pickImage: vi.fn().mockResolvedValue({ id: 'assets/cat.png' }),
      importImage: vi.fn(),
      readAsset: vi.fn().mockRejectedValue({ code: 'IO', message: 'x' }),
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
      onBeforeClose: vi.fn(() => () => {}),
    },
    {
      open: vi.fn().mockResolvedValue({
        preview: vi.fn(),
        check: vi.fn().mockResolvedValue({ generation: 0, pageCount: 1, diagnostics: [], elapsedMs: 1 }),
        exportPdf: vi.fn(),
        close: vi.fn().mockResolvedValue(undefined),
      }),
      openDocument: vi.fn(),
      writeDocument: vi.fn(),
      openMathRenderer: vi.fn(),
      engineVersion: vi.fn(),
      checkMath: vi.fn(),
    },
  )
  const element = document.createElement('div')
  document.body.append(element)
  unmounts.push(bootstrap(app, element))
  await vi.waitFor(() => {
    expect(app.describe('insert.image').canRun).toBe(true)
  })
  await app.run('insert.image')
  const proseMirror = element.querySelector('.ProseMirror')
  if (!(proseMirror instanceof HTMLElement)) throw new TypeError('本文が無い')
  /** 保存した文書の最初の図 */
  const savedFigure = async () => {
    await app.run('file.save')
    const request: unknown = saveDocument.mock.lastCall?.[0]
    if (!isSaveRequest(request)) throw new TypeError('保存された文書が無い')
    return request.document.body.find((block) => block.type === 'figure')
  }
  return { app, element, proseMirror, savedFigure }
}

const panelOf = (root: ParentNode): HTMLElement | null => root.querySelector('.figure-editing-panel')

const controlOf = (root: ParentNode, name: string): HTMLInputElement => {
  const control = [...root.querySelectorAll('label')].find((label) => label.textContent.trim() === name)?.control
  if (!(control instanceof HTMLInputElement)) throw new Error(`入力欄「${name}」が無い`)
  return control
}

const buttonOf = (root: ParentNode, name: string): HTMLButtonElement => {
  const found = [...root.querySelectorAll('button')].find(
    (element) => (element.getAttribute('aria-label') ?? element.textContent.trim()) === name,
  )
  if (found === undefined) throw new Error(`「${name}」のボタンが無い`)
  return found
}

const press = (target: EventTarget, key: string, init: KeyboardEventInit = {}): void => {
  target.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...init }))
}

const typeInto = (input: HTMLInputElement, value: string): void => {
  input.value = value
  input.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertText' }))
}

/** 選択欄をキーボードで開き、表示名が `label` の選択肢を選ぶ */
const chooseOption = async (control: HTMLInputElement, label: string): Promise<void> => {
  control.focus()
  press(control, 'Enter')
  await nextTick()
  await nextTick()
  const menu = document.getElementById(control.getAttribute('aria-controls') ?? '')
  const option = [...(menu?.querySelectorAll<HTMLElement>('[role="option"]') ?? [])].find(
    (candidate) => candidate.textContent.trim() === label,
  )
  if (option === undefined) throw new Error(`選択肢「${label}」が無い`)
  option.click()
  await nextTick()
}

/** 本文で図を選んだまま Enter を押して、パネルを開く */
const openWithEnter = async (proseMirror: HTMLElement): Promise<void> => {
  press(proseMirror, 'Enter')
  await nextTick()
  await nextTick()
}

beforeEach(() => {
  vi.stubGlobal('visualViewport', undefined)
  vi.stubGlobal('IntersectionObserver', SilentObserver)
})

afterEach(() => {
  for (const unmount of unmounts.splice(0)) unmount()
  document.body.innerHTML = ''
  vi.unstubAllGlobals()
})

describe('図の編集パネル（#494）', () => {
  it('図を選んで Enter で開き、幅の欄にフォーカスする。% を変えて Enter で確定し、本文にフォーカスを戻す', async () => {
    const f = await startWithFigure()
    await openWithEnter(f.proseMirror)
    const panel = panelOf(f.element)
    if (panel === null) throw new Error('パネルが開かない')
    await vi.waitFor(() => {
      expect(document.activeElement).toBe(controlOf(panel, '幅'))
    })
    expect(controlOf(panel, '幅').value).toBe('本文の幅に対する割合（%）')
    expect(controlOf(panel, '配置').value).toBe('中央')

    const percent = controlOf(panel, '割合（%）')
    expect(percent.value).toBe('50')
    typeInto(percent, '35')
    await chooseOption(controlOf(panel, '配置'), '右')
    percent.focus()
    press(percent, 'Enter')
    await nextTick()

    expect(panelOf(f.element)).toBeNull()
    expect(f.proseMirror.contains(document.activeElement)).toBe(true)
    expect(await f.savedFigure()).toMatchObject({ width: '35%', align: 'right' })
  })

  it('Esc で取り消すと、文書を変えずに本文へフォーカスを戻す', async () => {
    const f = await startWithFigure()
    await openWithEnter(f.proseMirror)
    const panel = panelOf(f.element)
    if (panel === null) throw new Error('パネルが開かない')
    typeInto(controlOf(panel, '割合（%）'), '10')
    press(controlOf(panel, '割合（%）'), 'Escape')
    await nextTick()
    expect(panelOf(f.element)).toBeNull()
    expect(f.proseMirror.contains(document.activeElement)).toBe(true)
    expect(await f.savedFigure()).toMatchObject({ width: '50%' })
  })

  it('開いている選択欄のメニューを閉じる Esc では、パネルを閉じない', async () => {
    const f = await startWithFigure()
    await openWithEnter(f.proseMirror)
    const panel = panelOf(f.element)
    if (panel === null) throw new Error('パネルが開かない')
    const align = controlOf(panel, '配置')
    align.focus()
    press(align, 'Enter')
    await nextTick()
    await nextTick()
    expect(align.getAttribute('aria-expanded')).toBe('true')
    press(align, 'Escape')
    await nextTick()
    expect(panelOf(f.element)).not.toBeNull()
    // メニューが閉じた後の Esc は、パネルを閉じる
    await vi.waitFor(() => {
      expect(align.getAttribute('aria-expanded')).toBe('false')
    })
    press(align, 'Escape')
    await nextTick()
    expect(panelOf(f.element)).toBeNull()
  })

  it('幅の誤りは理由を出して確定のボタンを押せなくし、変換中は誤りを出さない', async () => {
    const f = await startWithFigure()
    await openWithEnter(f.proseMirror)
    const panel = panelOf(f.element)
    if (panel === null) throw new Error('パネルが開かない')
    const percent = controlOf(panel, '割合（%）')

    typeInto(percent, '150')
    await nextTick()
    expect(panel.textContent).toContain('0 より大きく 100 以下の数を入力してください')
    expect(buttonOf(panel, '確定').disabled).toBe(true)
    press(percent, 'Enter')
    await nextTick()
    expect(panelOf(f.element)).not.toBeNull()

    percent.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true }))
    typeInto(percent, 'ｇ')
    await nextTick()
    expect(f.app.state.getSnapshot().figureEditing?.isComposing).toBe(true)
    // 誤りの文言は消えるときに遷移があるので、消えるのを待つ
    await vi.waitFor(() => {
      expect(panel.textContent).not.toContain('数を入力してください')
    })
    percent.value = '２０'
    percent.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true }))
    await nextTick()
    expect(f.app.state.getSnapshot().figureEditing).toMatchObject({ isComposing: false, widthError: null })
    expect(buttonOf(panel, '確定').disabled).toBe(false)
    buttonOf(panel, '確定').click()
    await nextTick()
    expect(await f.savedFigure()).toMatchObject({ width: '20%' })
  })

  it('元の大きさを選ぶと % の欄を隠し、確定で width を消す', async () => {
    const f = await startWithFigure()
    await openWithEnter(f.proseMirror)
    const panel = panelOf(f.element)
    if (panel === null) throw new Error('パネルが開かない')
    await chooseOption(controlOf(panel, '幅'), '元の大きさ')
    expect(() => controlOf(panel, '割合（%）')).toThrow()
    press(controlOf(panel, '幅'), 'Enter', { ctrlKey: true })
    await nextTick()
    expect(panelOf(f.element)).toBeNull()
    expect(await f.savedFigure()).not.toHaveProperty('width')
  })

  it('パネルの「キャプションを追加」で確定して閉じ、キャプションの中で続けて打てる。足した後は押せない', async () => {
    const f = await startWithFigure()
    await openWithEnter(f.proseMirror)
    const panel = panelOf(f.element)
    if (panel === null) throw new Error('パネルが開かない')
    typeInto(controlOf(panel, '割合（%）'), '60')
    buttonOf(panel, 'キャプションを追加').click()
    await nextTick()
    expect(panelOf(f.element)).toBeNull()
    expect(f.proseMirror.contains(document.activeElement)).toBe(true)
    expect(f.element.querySelector('.ProseMirror figcaption')).not.toBeNull()
    expect(f.app.describe('figure.addCaption').canRun).toBe(false)
    // 選択はキャプションの中にあるので、打った文字がキャプションに入る
    const editor: unknown = Reflect.get(f.proseMirror, 'editor')
    if (!isTestEditor(editor)) throw new TypeError('エディタが無い')
    editor.commands.insertContent('猫')
    expect(await f.savedFigure()).toMatchObject({ width: '60%', caption: [{ type: 'text', text: '猫' }] })
  })
})
