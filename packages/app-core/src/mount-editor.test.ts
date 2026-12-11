// 初版: Claude Code / claude-opus-5-5 / 2026-11-03 (#111)
// @vitest-environment happy-dom
import { DEFAULT_APP_SETTINGS } from '@tepst/platform'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { createAppApi } from './app-api'

import type { Unsubscribe } from './store'

/** テストから使う Tiptap のエディタの一部。app-core は Tiptap を import しないので、形だけを確かめる */
interface TestEditor {
  readonly commands: {
    readonly insertContentAt: (position: number, text: string) => boolean
    readonly insertContent: (text: string) => boolean
  }
}

const isTestEditor = (value: unknown): value is TestEditor =>
  typeof value === 'object' && value !== null && 'commands' in value

const unmounts: Unsubscribe[] = []

const createFixture = () => {
  const app = createAppApi(
    {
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
        defaultDocumentSettings: DEFAULT_APP_SETTINGS.defaultDocumentSettings,
        documentSettingsDialogItems: DEFAULT_APP_SETTINGS.documentSettingsDialogItems,
      }),
      setSettings: vi.fn().mockResolvedValue(undefined),
      setWindowTitle: vi.fn().mockResolvedValue(undefined),
      requestClose: vi.fn().mockResolvedValue(undefined),
      onBeforeClose: vi.fn().mockReturnValue(() => {}),
    },
    {
      open: vi.fn(),
      openDocument: vi.fn(),
      writeDocument: vi.fn(),
      openMathRenderer: vi.fn(),
      checkMath: vi.fn(),
      engineVersion: vi.fn(),
    },
  )
  const mount = () => {
    const element = document.createElement('div')
    document.body.append(element)
    const unmount = app.mountEditor(element)
    unmounts.push(unmount)
    return { element, unmount }
  }
  return { app, mount }
}

/** Tiptap が DOM に付ける参照からエディタを取り出す */
const getEditor = (element: HTMLElement): TestEditor => {
  const editor: unknown = Reflect.get(element.querySelector('.ProseMirror') ?? {}, 'editor')
  if (!isTestEditor(editor)) {
    throw new TypeError('エディタが取り付けられていない')
  }
  return editor
}

beforeEach(() => {
  vi.useFakeTimers()
})

afterEach(() => {
  for (const unmount of unmounts.splice(0)) {
    unmount()
  }
  document.body.innerHTML = ''
  vi.useRealTimers()
})

describe('AppApi.mountEditor', () => {
  it('初期文書にフォーカスと選択範囲を置き、コマンドの挿入が文書状態へ届く', async () => {
    const { app, mount } = createFixture()
    const { element } = mount()
    await Promise.resolve()

    expect(document.activeElement).toBe(element.querySelector('.ProseMirror'))
    expect(document.activeElement?.getAttribute('contenteditable')).toBe('true')
    expect(element.querySelector('.ProseMirror')?.contains(document.getSelection()?.anchorNode ?? null)).toBe(true)
    getEditor(element).commands.insertContent('起動時の入力')
    vi.advanceTimersByTime(150)
    expect(element.querySelector('p')?.textContent).toBe('起動時の入力')
    expect(app.state.getSnapshot().document.isDirty).toBe(true)
  })

  it.each([false, true])('待機中に別の対象へ移したフォーカスを奪わない（blur=%s）', async (shouldBlur) => {
    const { mount } = createFixture()
    mount()
    const button = document.createElement('button')
    document.body.append(button)
    button.focus()
    if (shouldBlur) button.blur()
    const active = document.activeElement
    await Promise.resolve()

    expect(document.activeElement).toBe(active)
  })

  it('取り付け前から別の対象にあるフォーカスを奪わない', async () => {
    const { mount } = createFixture()
    const input = document.createElement('input')
    document.body.append(input)
    input.focus()
    mount()
    await Promise.resolve()

    expect(document.activeElement).toBe(input)
  })

  it('待機中にウィンドウを離れたらフォーカスしない', async () => {
    const { mount } = createFixture()
    const { element } = mount()
    window.dispatchEvent(new Event('blur'))
    await Promise.resolve()

    expect(document.activeElement).not.toBe(element.querySelector('.ProseMirror'))
  })

  it('待機中に取り外したエディタと再取り付けたエディタにはフォーカスしない', async () => {
    const { mount } = createFixture()
    mount().unmount()
    const { element } = mount()
    await Promise.resolve()

    expect(document.activeElement).not.toBe(element.querySelector('.ProseMirror'))
  })

  it('待機中に初期文書を新規文書へ替えたらフォーカスしない', async () => {
    const { app, mount } = createFixture()
    const { element } = mount()
    await app.run('file.new')
    await Promise.resolve()

    expect(document.activeElement).not.toBe(element.querySelector('.ProseMirror'))
  })

  it('起動後の新規文書と再取り付けではフォーカスを繰り返さない', async () => {
    const { app, mount } = createFixture()
    mount()
    await Promise.resolve()
    const input = document.createElement('input')
    document.body.append(input)
    input.focus()
    await app.run('file.new')
    mount()
    await Promise.resolve()

    expect(document.activeElement).toBe(input)
  })

  it('最初の状態では文書は未保存でなく、ファイルも無い', () => {
    const { app } = createFixture()

    expect(app.state.getSnapshot().document).toEqual({
      fileName: null,
      isDirty: false,
      canUndo: false,
      canRedo: false,
    })
  })

  it('要素にエディタを取り付けて文書を表示し、取り外すと消える', () => {
    const { mount } = createFixture()

    const { element, unmount } = mount()
    // 最初の文書は新しい文書で、打ち始めるための空の段落を 1 つ持つ
    expect(element.querySelectorAll('.ProseMirror p')).toHaveLength(1)
    expect(element.querySelector('p')?.textContent).toBe('')

    unmount()
    expect(element.querySelector('.ProseMirror')).toBeNull()
  })

  it('編集は debounce の後に AppState の未保存の印と Undo に届く', () => {
    const { app, mount } = createFixture()
    const { element } = mount()
    const before = app.state.getSnapshot().document

    getEditor(element).commands.insertContentAt(1, 'あ')
    // エディタの transaction で AppState.editor は替わるが、文書の状態は debounce を待つ
    expect(app.state.getSnapshot().document).toBe(before)
    vi.advanceTimersByTime(150)

    expect(app.state.getSnapshot().document).toMatchObject({ isDirty: true, canUndo: true })
  })

  it('取り付け・取り外しと、エディタの内容・選択範囲の変更で AppState.editor の revision が増える', () => {
    const { app, mount } = createFixture()
    const revision = () => app.state.getSnapshot().editor.revision
    const initial = revision()

    const { element, unmount } = mount()
    const mounted = revision()
    expect(mounted).toBeGreaterThan(initial)

    getEditor(element).commands.insertContentAt(1, 'あ')
    const edited = revision()
    expect(edited).toBeGreaterThan(mounted)

    unmount()
    expect(revision()).toBeGreaterThan(edited)
  })

  it('別の要素に取り付けると前のエディタを取り外し、文書は引き継ぐ', () => {
    const { mount } = createFixture()
    const first = mount()
    getEditor(first.element).commands.insertContentAt(1, 'あ')

    const second = mount()

    expect(first.element.querySelector('.ProseMirror')).toBeNull()
    expect(second.element.querySelector('p')?.textContent).toBe('あ')
    // 前の取り外しの関数は、後から取り付けたエディタを外さない
    first.unmount()
    expect(second.element.querySelector('.ProseMirror')).not.toBeNull()
  })
})
