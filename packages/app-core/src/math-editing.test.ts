// 初版: Claude Code / Opus 5.5 / 2026-11-20 (#284)
// @vitest-environment happy-dom
import { DEFAULT_APP_SETTINGS } from '@tepst/platform'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { PALETTE_ACTION_IDS } from './action'
import { createAppApi } from './app-api'
import { MATH_CHECK_TIMEOUT_MS } from './math-check'
import { MATH_PREVIEW_SETTLE_MS } from './math-preview'
import { SAMPLE_DOCUMENT } from './test-document'

import type { Unsubscribe } from './store'
import type {
  DefaultMathSyntax,
  EngineApi,
  EngineSession,
  MathCheckResult,
  MathRenderRequest,
  MathRenderResult,
  OpenedFile,
  PlatformApi,
  TepstDocument,
} from '@tepst/platform'

/** テストから使う Tiptap のエディタの一部。app-core は Tiptap を import しないので、形だけを確かめる */
interface TestEditor {
  readonly commands: {
    readonly setNodeSelection: (position: number) => boolean
    readonly setTextSelection: (position: number | { readonly from: number; readonly to: number }) => boolean
    readonly deleteSelection: () => boolean
    readonly insertContentAt: (position: number, value: string) => boolean
  }
  readonly state: { readonly selection: { readonly from: number; readonly to: number } }
  readonly view: {
    readonly dom: HTMLElement
    readonly posAtCoords: (coords: {
      readonly left: number
      readonly top: number
    }) => { readonly pos: number; readonly inside: number } | null
  }
}

const isTestEditor = (value: unknown): value is TestEditor =>
  typeof value === 'object' && value !== null && 'commands' in value && 'view' in value

const PARAGRAPH_ID = '019a3000-0000-7000-8000-000000000001'
const MATH_1_ID = '019a3000-0000-7000-8000-000000000002'
const MATH_2_ID = '019a3000-0000-7000-8000-000000000003'

/** `a`・インラインの数式（`latex-gui`）・`b`・インラインの数式（`typst`）。数式の位置は 2 と 4 */
const ORIGINAL_CHILDREN = [
  { type: 'text', text: 'a' },
  { type: 'math', id: MATH_1_ID, src: 'x', syntax: 'latex-gui' },
  { type: 'text', text: 'b' },
  { type: 'math', id: MATH_2_ID, src: 'y', syntax: 'typst' },
] as const

const MATH_DOCUMENT: TepstDocument = {
  ...SAMPLE_DOCUMENT,
  body: [{ type: 'paragraph', id: PARAGRAPH_ID, children: [...ORIGINAL_CHILDREN] }],
}

const OPENED: OpenedFile = {
  document: MATH_DOCUMENT,
  handle: { id: 'opaque', name: 'math.tepst' },
  assets: { id: 'assets' },
  signs: { hasBom: false, unmarkedIds: 0, invalidIds: 0, duplicateIds: 0, canonical: 'matched', detected: false },
}

const rendered = (src: string): MathRenderResult => ({
  type: 'rendered',
  svg: `<svg>${src}</svg>`,
  widthPt: 1,
  heightPt: 2,
  baselinePt: 1.5,
})

const unmounts: Unsubscribe[] = []

const createFixture = async (defaultMathSyntax: DefaultMathSyntax = 'typst') => {
  // 本文の NodeView も同じ描画器を呼ぶので、要求は src で見分ける。`hold` した src だけ、`resolveRender` まで返さない
  // （描画器は 1 式ずつ処理するので、返さない間は後の要求もエンジンに届かない）
  const held = new Set<string>()
  const resolvers = new Map<string, () => void>()
  const render = vi.fn(
    (request: MathRenderRequest) =>
      new Promise<MathRenderResult>((resolve) => {
        if (held.has(request.src)) {
          resolvers.set(request.src, () => {
            resolve(rendered(request.src))
          })
        } else {
          resolve(rendered(request.src))
        }
      }),
  )
  const hold = (src: string): void => {
    held.add(src)
  }
  const resolveRender = (src: string): void => {
    held.delete(src)
    resolvers.get(src)?.()
    resolvers.delete(src)
  }
  const session: EngineSession = {
    preview: vi.fn(),
    check: vi.fn<EngineSession['check']>((_document, { generation }) =>
      Promise.resolve({ generation, pageCount: 1, diagnostics: [], elapsedMs: 1 }),
    ),
    exportPdf: vi.fn(),
    close: vi.fn<EngineSession['close']>().mockResolvedValue(),
  }
  const checkMath = vi.fn<EngineApi['checkMath']>()
  const engine: EngineApi = {
    openDocument: vi.fn(),
    writeDocument: vi.fn(),
    open: vi.fn<EngineApi['open']>().mockResolvedValue(session),
    openMathRenderer: vi.fn<EngineApi['openMathRenderer']>().mockResolvedValue({
      render,
      close: vi.fn().mockResolvedValue(undefined),
    }),
    engineVersion: vi.fn(),
    checkMath,
  }
  const openDocument = vi.fn<PlatformApi['openDocument']>().mockResolvedValue(OPENED)
  let beforeClose: Parameters<PlatformApi['onBeforeClose']>[0] = () => true
  const saveDocument = vi.fn<PlatformApi['saveDocument']>().mockResolvedValue({ id: 'saved', name: 'saved.tepst' })
  const platform: PlatformApi = {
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
    openDocument,
    saveDocument,
    createAssetStore: vi.fn().mockResolvedValue({ id: 'assets' }),
    pickImage: vi.fn(),
    importImage: vi.fn(),
    readAsset: vi.fn(),
    listAssets: vi.fn(),
    setAssetsExcluded: vi.fn(),
    saveSameNamePdf: vi.fn(),
    saveBinary: vi.fn(),
    recentFiles: vi.fn<PlatformApi['recentFiles']>().mockResolvedValue([]),
    openRecentFile: vi.fn(),
    getSettings: vi.fn<PlatformApi['getSettings']>().mockResolvedValue({
      locale: 'ja',
      theme: 'light',
      defaultMathSyntax,
      viewMode: 'editor',
      splitRatio: 0.5,
      editorZoom: 100,
      defaultDocumentSettings: DEFAULT_APP_SETTINGS.defaultDocumentSettings,
      documentSettingsDialogItems: DEFAULT_APP_SETTINGS.documentSettingsDialogItems,
    }),
    setSettings: vi.fn<PlatformApi['setSettings']>().mockResolvedValue(),
    setWindowTitle: vi.fn<PlatformApi['setWindowTitle']>().mockResolvedValue(),
    requestClose: vi.fn<PlatformApi['requestClose']>().mockResolvedValue(),
    onBeforeClose: vi.fn<PlatformApi['onBeforeClose']>((handler) => {
      beforeClose = handler
      return () => {}
    }),
  }
  const app = createAppApi(platform, engine)
  const element = document.createElement('div')
  document.body.append(element)
  unmounts.push(app.mountEditor(element))
  await app.run('file.open')
  const editor: unknown = Reflect.get(element.querySelector('.ProseMirror') ?? {}, 'editor')
  if (!isTestEditor(editor)) throw new TypeError('エディタが取り付けられていない')

  /** 式を選んで Enter を押し、編集を開く（editor-core の `onMathOpen`） */
  const openMathAt = (position: number): void => {
    editor.commands.setNodeSelection(position)
    const event = new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })
    Object.defineProperty(event, 'keyCode', { value: 13 })
    editor.view.dom.dispatchEvent(event)
  }

  /** 保存して、書き出した文書の本文を返す */
  const savedBody = async (): Promise<readonly unknown[]> => {
    await app.run('file.save')
    return saveDocument.mock.lastCall?.[0].document.body ?? []
  }

  /** 保存して、書き出した文書の最初の段落の中身を返す */
  const savedChildren = async (): Promise<unknown> => {
    const [first] = await savedBody()
    return typeof first === 'object' && first !== null && 'children' in first ? first.children : undefined
  }

  return {
    app,
    editor,
    checkMath,
    render,
    hold,
    resolveRender,
    openMathAt,
    savedBody,
    savedChildren,
    openDocument,
    requestBeforeClose: () => beforeClose(),
  }
}

/** Promise の解決を進める（偽のタイマーでは microtask は自動で進まない） */
const settle = async (): Promise<void> => {
  for (let index = 0; index < 10; index += 1) await Promise.resolve()
}

beforeEach(() => {
  vi.useFakeTimers()
})

afterEach(() => {
  for (const unmount of unmounts.splice(0)) unmount()
  document.body.innerHTML = ''
  vi.useRealTimers()
})

describe('数式の編集（04 §4.4）', () => {
  it('式を選んで Enter で開き、開いた値を組版した結果を状態に入れる', async () => {
    const { app, openMathAt } = await createFixture()

    openMathAt(2)
    const opened = app.state.getSnapshot().mathEditing
    expect(opened).toMatchObject({
      mode: 'inline',
      initial: { src: 'x', syntax: 'latex-gui' },
      value: { src: 'x', syntax: 'latex-gui' },
      isEdited: false,
      isComposing: false,
      preview: { status: 'pending' },
    })
    expect(app.describe('math.commit').canRun).toBe(true)

    await settle()
    expect(app.state.getSnapshot().mathEditing?.preview).toMatchObject({ status: 'rendered', svg: '<svg>x</svg>' })
    expect(app.state.getSnapshot().mathEditing?.target).toBe(opened?.target)
  })

  it('メニューの「数式を編集…」（math.openEditor）は式を選んでいるときだけ実行でき、選んだ式を開く（#319）', async () => {
    const { app, editor } = await createFixture()

    editor.commands.setTextSelection(1)
    expect(app.describe('math.openEditor').canRun).toBe(false)
    await app.run('math.openEditor')
    expect(app.state.getSnapshot().mathEditing).toBeNull()

    editor.commands.setNodeSelection(2)
    expect(app.describe('math.openEditor').canRun).toBe(true)
    await app.run('math.openEditor')
    expect(app.state.getSnapshot().mathEditing).toMatchObject({ mode: 'inline', initial: { src: 'x' } })
    // 編集中は別の式へ移らない
    expect(app.describe('math.openEditor').canRun).toBe(false)
  })

  it.each(['math.commit', 'math.cancel'] as const)(
    '開いて閉じただけ（%s）では文書を変えず、エディタにフォーカスを戻す',
    async (id) => {
      const { app, openMathAt, savedChildren } = await createFixture()
      const before = app.state.getSnapshot().document

      openMathAt(2)
      if (document.activeElement instanceof HTMLElement) document.activeElement.blur()
      await app.run(id)
      vi.advanceTimersByTime(1000)

      expect(app.state.getSnapshot().mathEditing).toBeNull()
      expect(app.state.getSnapshot().document).toEqual(before)
      expect(app.state.getSnapshot().document).toMatchObject({ isDirty: false, canUndo: false })
      expect(document.activeElement?.classList.contains('ProseMirror')).toBe(true)
      // 編集しなければ `latex-gui` のまま
      expect(await savedChildren()).toEqual(ORIGINAL_CHILDREN)
    },
  )

  it('編集して確定すると、文書に 1 回だけ入り（latex-gui は latex になる）、Undo 1 段で戻る', async () => {
    const { app, openMathAt, savedChildren } = await createFixture()

    openMathAt(2)
    await app.run('math.edit', { src: 'x^', syntax: 'latex-gui' }, false)
    await app.run('math.edit', { src: 'x^2', syntax: 'latex-gui' }, false)
    expect(app.state.getSnapshot().mathEditing).toMatchObject({ isEdited: true, value: { src: 'x^2' } })
    expect(app.state.getSnapshot().document.canUndo).toBe(false)
    await app.run('math.commit')

    expect(app.state.getSnapshot().mathEditing).toBeNull()
    expect(app.state.getSnapshot().document).toMatchObject({ isDirty: true, canUndo: true })
    expect(await savedChildren()).toEqual([
      { type: 'text', text: 'a' },
      { type: 'math', id: MATH_1_ID, src: 'x^2', syntax: 'latex' },
      { type: 'text', text: 'b' },
      { type: 'math', id: MATH_2_ID, src: 'y', syntax: 'typst' },
    ])

    await app.run('edit.undo')
    expect(app.state.getSnapshot().document.canUndo).toBe(false)
    expect(await savedChildren()).toEqual(ORIGINAL_CHILDREN)
  })

  it('同じ値に戻しても、編集したなら確定で latex にする（値の比較ではなく編集のイベントで決める。06 §2.1）', async () => {
    const { app, openMathAt, savedChildren } = await createFixture()

    openMathAt(2)
    await app.run('math.edit', { src: 'x', syntax: 'latex-gui' }, false)
    await app.run('math.commit')

    expect((await savedChildren()) as unknown[]).toContainEqual({
      type: 'math',
      id: MATH_1_ID,
      src: 'x',
      syntax: 'latex',
    })
  })

  it('知らない syntax の入力は受け付けない', async () => {
    const { app, openMathAt } = await createFixture()

    openMathAt(4)
    await app.run('math.edit', { src: 'z', syntax: 'latex-expanded' }, false)

    expect(app.state.getSnapshot().mathEditing).toMatchObject({ isEdited: false, value: { src: 'y', syntax: 'typst' } })
  })

  it('入力のたびに組版を呼び、IME の変換中は呼ばない。古い結果と閉じた後の結果は捨てる', async () => {
    const { app, openMathAt, render, hold, resolveRender } = await createFixture()
    const requested = (): string[] =>
      render.mock.calls.map(([request]) => request.src).filter((src) => src.startsWith('y+'))
    const preview = () => app.state.getSnapshot().mathEditing?.preview

    openMathAt(4)
    await settle()
    await app.run('math.edit', { src: 'y+', syntax: 'typst' }, false)
    await settle()
    expect(requested()).toEqual(['y+'])
    expect(preview()).toMatchObject({ status: 'rendered', svg: '<svg>y+</svg>' })
    await app.run('math.edit', { src: 'y+あ', syntax: 'typst' }, true)
    expect(app.state.getSnapshot().mathEditing).toMatchObject({ isComposing: true, preview: { status: 'pending' } })
    vi.advanceTimersByTime(MATH_PREVIEW_SETTLE_MS * 3)
    await settle()
    expect(requested()).toEqual(['y+'])

    // 変換の確定で呼ぶ
    await app.run('math.edit', { src: 'y+亜', syntax: 'typst' }, false)
    await settle()
    expect(requested()).toEqual(['y+', 'y+亜'])

    // 組版中に続けて入力したら、終わってから最後の入力だけを組版する。先の結果は届いても捨て、直前の結果を残す
    hold('y+1')
    await app.run('math.edit', { src: 'y+1', syntax: 'typst' }, false)
    await settle()
    hold('y+123')
    await app.run('math.edit', { src: 'y+12', syntax: 'typst' }, false)
    await app.run('math.edit', { src: 'y+123', syntax: 'typst' }, false)
    await settle()
    expect(requested()).toEqual(['y+', 'y+亜', 'y+1'])
    resolveRender('y+1')
    await settle()
    expect(requested()).toEqual(['y+', 'y+亜', 'y+1', 'y+123'])
    expect(preview()).toMatchObject({ status: 'rendered', svg: '<svg>y+亜</svg>' })

    // 入力が止まっても結果が無ければ、古い結果を消す
    vi.advanceTimersByTime(MATH_PREVIEW_SETTLE_MS)
    expect(preview()).toEqual({ status: 'pending' })

    // 閉じた後に届いた結果は、続けて開いた別の式の結果を上書きしない
    await app.run('math.cancel')
    openMathAt(2)
    expect(preview()).toEqual({ status: 'pending' })
    resolveRender('y+123')
    await settle()
    expect(app.state.getSnapshot().mathEditing).toMatchObject({ initial: { src: 'x' } })
    expect(preview()).toMatchObject({ status: 'rendered', svg: '<svg>x</svg>' })
  })

  it('既定の syntax で空の式を挿入して開く。取り消しても挿入した式は残り、Undo で消える', async () => {
    const { app, savedBody, savedChildren } = await createFixture('latex')
    await settle()

    await app.run('insert.displayMath')
    expect(app.state.getSnapshot().mathEditing).toMatchObject({
      mode: 'display',
      initial: { src: '', syntax: 'latex' },
      preview: { status: 'none' },
    })
    await app.run('math.cancel')
    vi.advanceTimersByTime(1000)

    expect(app.state.getSnapshot().mathEditing).toBeNull()
    expect(await savedChildren()).toContainEqual(
      expect.objectContaining({ type: 'math', display: true, src: '', syntax: 'latex' }),
    )

    await app.run('edit.undo')
    expect(await savedBody()).toEqual(MATH_DOCUMENT.body)
  })

  it.each([0, 200])('本文入力の %i ms 後に挿入した空の式は、取り消し後も Undo の独立した段に残る', async (delay) => {
    const { app, editor, savedChildren } = await createFixture()
    const childrenWithInput = [{ type: 'text', text: '追a' }, ...ORIGINAL_CHILDREN.slice(1)]

    editor.commands.insertContentAt(1, '追')
    vi.advanceTimersByTime(delay)
    expect(app.state.getSnapshot().document.canUndo).toBe(delay !== 0)

    await app.run('insert.inlineMath')
    await app.run('math.cancel')
    expect(await savedChildren()).toContainEqual(expect.objectContaining({ type: 'math', src: '' }))

    await app.run('edit.undo')
    expect(await savedChildren()).toEqual(childrenWithInput)

    await app.run('edit.redo')
    expect(await savedChildren()).toContainEqual(expect.objectContaining({ type: 'math', src: '' }))

    await app.run('edit.undo')
    await app.run('edit.undo')
    expect(await savedChildren()).toEqual(ORIGINAL_CHILDREN)
  })

  it('挿入した式を空のまま確定しても、文書に残る', async () => {
    const { app, editor, savedChildren } = await createFixture()

    await app.run('insert.displayMath')
    await app.run('math.commit')

    expect(app.state.getSnapshot().mathEditing).toBeNull()
    expect(editor.view.dom.querySelector('.tepst-math--display.tepst-math--empty')).not.toBeNull()
    expect(await savedChildren()).toContainEqual(expect.objectContaining({ type: 'math', display: true, src: '' }))
  })

  it('ソースを消して確定すると、本文の数式を空の枠に替えて組版を要求しない', async () => {
    const { app, editor, openMathAt, render, savedChildren } = await createFixture()
    await settle()
    expect(editor.view.dom.querySelector('.tepst-math--empty')).toBeNull()

    openMathAt(4)
    await app.run('math.edit', { src: '', syntax: 'typst' }, false)
    await app.run('math.commit')
    await settle()

    expect(app.state.getSnapshot().mathEditing).toBeNull()
    expect(editor.view.dom.querySelectorAll('.tepst-math--inline.tepst-math--empty')).toHaveLength(1)
    expect(render.mock.calls.map(([request]) => request.src)).not.toContain('')
    expect(await savedChildren()).toEqual([...ORIGINAL_CHILDREN.slice(0, 3), { ...ORIGINAL_CHILDREN[3], src: '' }])
  })

  it('挿入した式を編集して確定すると、その値で文書に入る', async () => {
    const { app, savedChildren } = await createFixture()
    await settle()

    await app.run('insert.inlineMath')
    await app.run('math.edit', { src: 'n', syntax: 'typst' }, false)
    await app.run('math.commit')

    expect((await savedChildren()) as unknown[]).toContainEqual(
      expect.objectContaining({ type: 'math', src: 'n', syntax: 'typst' }),
    )
  })

  it('編集中はダイアログ・コマンドパレット・編集の command を実行できず、ダイアログ中は式を開かない', async () => {
    const { app, openMathAt } = await createFixture()

    openMathAt(2)
    for (const id of [
      'edit.openLinkDialog',
      'view.openCommandPalette',
      'edit.toggleBold',
      'edit.insertHorizontalRule',
      'insert.inlineMath',
      'insert.displayMath',
    ] as const) {
      expect(app.describe(id).canRun, id).toBe(false)
    }
    await app.run('math.cancel')
    expect(app.describe('insert.inlineMath').canRun).toBe(true)

    // コマンドパレットから開くときは、パレットを閉じる
    await app.run('view.openCommandPalette')
    openMathAt(2)
    expect(app.state.getSnapshot()).toMatchObject({ commandPaletteOpen: false, mathEditing: { mode: 'inline' } })
    await app.run('math.edit', { src: 'x_0', syntax: 'latex-gui' }, false)
    await app.run('math.commit')

    // 未保存の確認のダイアログを開いている間は、式を開かない
    await app.run('file.new')
    expect(app.state.getSnapshot().dialog).toBe('discard')
    openMathAt(4)
    expect(app.state.getSnapshot().mathEditing).toBeNull()
  })

  it('編集中の Undo は先に確定してから、確定の段だけを戻す。Redo で入力を取り戻せる', async () => {
    const { app, openMathAt, savedChildren } = await createFixture()
    const mathAt2 = async (): Promise<unknown> => ((await savedChildren()) as readonly unknown[])[1]

    openMathAt(2)
    await app.run('math.edit', { src: 'first', syntax: 'latex-gui' }, false)
    await app.run('math.commit')
    openMathAt(2)
    await app.run('math.edit', { src: 'second', syntax: 'latex' }, false)
    await app.run('edit.undo')

    expect(app.state.getSnapshot().mathEditing).toBeNull()
    expect(await mathAt2()).toEqual({ type: 'math', id: MATH_1_ID, src: 'first', syntax: 'latex' })
    await app.run('edit.redo')
    expect(await mathAt2()).toEqual({ type: 'math', id: MATH_1_ID, src: 'second', syntax: 'latex' })
  })

  it('履歴が無くても、式を編集していれば Undo で確定を戻せる。編集していなければ閉じてから前の段に戻る', async () => {
    const { app, openMathAt, savedChildren } = await createFixture()

    openMathAt(2)
    expect(app.describe('edit.undo').canRun).toBe(false)
    await app.run('math.edit', { src: 'z', syntax: 'latex-gui' }, false)
    expect(app.describe('edit.undo').canRun).toBe(true)
    await app.run('edit.undo')
    expect(app.state.getSnapshot()).toMatchObject({ mathEditing: null, document: { canUndo: false, canRedo: true } })
    expect(await savedChildren()).toEqual(ORIGINAL_CHILDREN)

    await app.run('edit.redo')
    openMathAt(4)
    await app.run('edit.undo')
    expect(app.state.getSnapshot().mathEditing).toBeNull()
    expect(await savedChildren()).toEqual(ORIGINAL_CHILDREN)
  })

  it('編集して元の値に戻したあとの Undo は前の段を戻さず編集を閉じる（#295）', async () => {
    const { app, editor, openMathAt, savedChildren } = await createFixture()

    // 前の編集履歴を作る（段落の先頭文字 'a' に太字を当てる）
    editor.commands.setTextSelection({ from: 1, to: 2 })
    await app.run('edit.toggleBold')
    vi.advanceTimersByTime(1000)
    expect(app.state.getSnapshot().document.canUndo).toBe(true)

    openMathAt(4)
    if (document.activeElement instanceof HTMLElement) document.activeElement.blur()
    await app.run('math.edit', { src: 'y+1', syntax: 'typst' }, false)
    await app.run('math.edit', { src: 'y', syntax: 'typst' }, false)

    await app.run('edit.undo')
    expect(app.state.getSnapshot().mathEditing).toBeNull()
    expect(app.state.getSnapshot().document.canUndo).toBe(true)
    expect(document.activeElement?.classList.contains('ProseMirror')).toBe(true)
    expect(await savedChildren()).toEqual([{ type: 'text', text: 'a', marks: ['bold'] }, ...ORIGINAL_CHILDREN.slice(1)])

    // 続く Undo で前の段が戻る
    await app.run('edit.undo')
    expect(app.state.getSnapshot().document.canUndo).toBe(false)
    expect(await savedChildren()).toEqual(ORIGINAL_CHILDREN)
  })

  it('履歴が無くても、元の値に戻した式では edit.undo は実行できず edit.redo は実行できる（#295）', async () => {
    const { app, openMathAt, savedChildren } = await createFixture()

    // Redo 履歴を作る（typst の式を変更して Undo）
    openMathAt(4)
    await app.run('math.edit', { src: 'y_1', syntax: 'typst' }, false)
    await app.run('math.commit')
    await app.run('edit.undo')
    expect(app.state.getSnapshot().document).toMatchObject({ canUndo: false, canRedo: true })

    openMathAt(4)
    expect(app.describe('edit.undo').canRun).toBe(false)
    expect(app.describe('edit.redo').canRun).toBe(true)

    await app.run('math.edit', { src: 'y_2', syntax: 'typst' }, false)
    expect(app.describe('edit.undo').canRun).toBe(true)
    expect(app.describe('edit.redo').canRun).toBe(false)

    await app.run('math.edit', { src: 'y', syntax: 'typst' }, false)
    expect(app.describe('edit.undo').canRun).toBe(false)
    expect(app.describe('edit.redo').canRun).toBe(true)

    // Redo は元の値に戻した編集を閉じて進む
    await app.run('edit.redo')
    expect(app.state.getSnapshot().mathEditing).toBeNull()
    expect((await savedChildren()) as unknown[]).toContainEqual({
      type: 'math',
      id: MATH_2_ID,
      src: 'y_1',
      syntax: 'typst',
    })
  })

  it('latex-gui を編集して同じ src に戻した場合は latex になるため Undo で元に戻せる（#295）', async () => {
    const { app, openMathAt, savedChildren } = await createFixture()

    openMathAt(2)
    await app.run('math.edit', { src: 'x^2', syntax: 'latex-gui' }, false)
    await app.run('math.edit', { src: 'x', syntax: 'latex-gui' }, false)

    expect(app.describe('edit.undo').canRun).toBe(true)
    expect(app.describe('edit.redo').canRun).toBe(false)

    await app.run('edit.undo')
    expect(app.state.getSnapshot()).toMatchObject({ mathEditing: null, document: { canUndo: false, canRedo: true } })
    expect(await savedChildren()).toEqual(ORIGINAL_CHILDREN)

    await app.run('edit.redo')
    expect((await savedChildren()) as unknown[]).toContainEqual({
      type: 'math',
      id: MATH_1_ID,
      src: 'x',
      syntax: 'latex',
    })
  })

  it('通知待ちの本文変更があっても、数式を元の値に戻したあとの Undo で本文変更を戻さない（#295）', async () => {
    const { app, editor, openMathAt, savedChildren } = await createFixture()

    // debounce 待ちの本文変更を入れてすぐ数式を開く
    editor.commands.insertContentAt(1, '追')
    expect(app.state.getSnapshot().document.canUndo).toBe(false)

    openMathAt(5)
    await app.run('math.edit', { src: 'y+1', syntax: 'typst' }, false)
    await app.run('math.edit', { src: 'y', syntax: 'typst' }, false)

    await app.run('edit.undo')
    expect(app.state.getSnapshot().mathEditing).toBeNull()
    expect(app.state.getSnapshot().document).toMatchObject({ isDirty: true, canUndo: true })
    expect(await savedChildren()).toEqual([{ type: 'text', text: '追a' }, ...ORIGINAL_CHILDREN.slice(1)])
  })

  it('編集した式があると Redo できない。編集していなければ閉じてから進む', async () => {
    const { app, openMathAt, savedChildren } = await createFixture()

    openMathAt(2)
    await app.run('math.edit', { src: 'z', syntax: 'latex-gui' }, false)
    await app.run('math.commit')
    await app.run('edit.undo')
    openMathAt(2)
    expect(app.describe('edit.redo').canRun).toBe(true)
    await app.run('math.edit', { src: 'w', syntax: 'latex-gui' }, false)
    expect(app.describe('edit.redo').canRun).toBe(false)
    await app.run('math.cancel')

    openMathAt(2)
    await app.run('edit.redo')
    expect(app.state.getSnapshot().mathEditing).toBeNull()
    expect((await savedChildren()) as unknown[]).toContainEqual({
      type: 'math',
      id: MATH_1_ID,
      src: 'z',
      syntax: 'latex',
    })
  })

  it('エディタの中で式を消すと、対象が無くなったので編集を閉じる', async () => {
    const { app, editor, openMathAt, savedChildren } = await createFixture()

    openMathAt(2)
    await app.run('math.edit', { src: 'lost', syntax: 'latex-gui' }, false)
    // 選択した式に当たる操作（Backspace など）をエディタの中で行う。Action を通らないので、hasMath による失効で閉じる
    editor.commands.setNodeSelection(2)
    editor.commands.deleteSelection()

    expect(app.state.getSnapshot().mathEditing).toBeNull()
    expect(await savedChildren()).toEqual([{ type: 'text', text: 'ab' }, ORIGINAL_CHILDREN[3]])
  })

  it('閉じる要求を拒否するとき（ファイルの操作中）は、編集中の式を確定せずに残す', async () => {
    const { app, openMathAt, openDocument, requestBeforeClose } = await createFixture()
    let finishOpen: (opened: OpenedFile | null) => void = () => {}
    openDocument.mockReturnValueOnce(
      new Promise((resolve) => {
        finishOpen = resolve
      }),
    )

    const opening = app.run('file.open')
    openMathAt(2)
    await app.run('math.edit', { src: 'kept', syntax: 'latex-gui' }, false)
    expect(requestBeforeClose()).toBe(false)
    expect(app.state.getSnapshot().mathEditing).toMatchObject({ value: { src: 'kept' } })

    finishOpen(null)
    await opening
  })

  it('エディタの IME の変換中は、先に確定できないので閉じる要求も新規も進めない', async () => {
    const { app, editor, openMathAt, requestBeforeClose } = await createFixture()

    openMathAt(2)
    await app.run('math.edit', { src: 'kept', syntax: 'latex-gui' }, false)
    editor.view.dom.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true }))
    expect(requestBeforeClose()).toBe(false)
    await app.run('file.new')

    expect(app.state.getSnapshot()).toMatchObject({ dialog: null, mathEditing: { value: { src: 'kept' } } })
  })

  it('別の式を開くと、編集中の式を確定してから開く', async () => {
    const { app, openMathAt, savedChildren } = await createFixture()

    openMathAt(2)
    await app.run('math.edit', { src: 'x_1', syntax: 'latex-gui' }, false)
    openMathAt(4)

    expect(app.state.getSnapshot().mathEditing).toMatchObject({ initial: { src: 'y', syntax: 'typst' } })
    await app.run('math.cancel')
    expect((await savedChildren()) as unknown[]).toContainEqual({
      type: 'math',
      id: MATH_1_ID,
      src: 'x_1',
      syntax: 'latex',
    })
  })

  it('文書全体を扱う Action（新規）は、編集中の式を先に確定する', async () => {
    const { app, openMathAt } = await createFixture()

    openMathAt(2)
    await app.run('math.edit', { src: 'x_2', syntax: 'latex-gui' }, false)
    await app.run('file.new')

    expect(app.state.getSnapshot()).toMatchObject({ mathEditing: null, dialog: 'discard', document: { isDirty: true } })
  })

  it('edit.toggleMathDisplay で選んだ式のインラインと別行を切り替え、Undo で戻せる', async () => {
    const { app, editor, openMathAt, savedChildren } = await createFixture()

    // 式を選んでいないときは実行できない
    expect(app.describe('edit.toggleMathDisplay').canRun).toBe(false)
    expect(PALETTE_ACTION_IDS).toContain('edit.toggleMathDisplay')

    // 段落内のインライン数式を選んで別行へ切り替える
    editor.commands.setNodeSelection(2)
    expect(app.describe('edit.toggleMathDisplay').canRun).toBe(true)
    expect(app.describe('edit.toggleMathDisplay').pressed).toBe(false)
    await app.run('edit.toggleMathDisplay')
    expect(app.describe('edit.toggleMathDisplay').pressed).toBe(true)
    expect(await savedChildren()).toEqual([
      { type: 'text', text: 'a' },
      { type: 'math', id: MATH_1_ID, display: true, src: 'x', syntax: 'latex-gui' },
      { type: 'text', text: 'b' },
      { type: 'math', id: MATH_2_ID, src: 'y', syntax: 'typst' },
    ])

    // 編集中は実行できない
    openMathAt(2)
    expect(app.describe('edit.toggleMathDisplay').canRun).toBe(false)
    await app.run('math.cancel')

    // 再度実行するとインラインに戻る
    editor.commands.setNodeSelection(2)
    await app.run('edit.toggleMathDisplay')
    expect(app.describe('edit.toggleMathDisplay').pressed).toBe(false)
    expect(await savedChildren()).toEqual(ORIGINAL_CHILDREN)

    // Undo で別行に戻る
    await app.run('edit.undo')
    expect(await savedChildren()).toEqual([
      { type: 'text', text: 'a' },
      { type: 'math', id: MATH_1_ID, display: true, src: 'x', syntax: 'latex-gui' },
      { type: 'text', text: 'b' },
      { type: 'math', id: MATH_2_ID, src: 'y', syntax: 'typst' },
    ])
  })

  it('見出し内・リンク内・IME 変換中では edit.toggleMathDisplay を実行できない', async () => {
    const { app, editor, openDocument } = await createFixture()
    openDocument.mockResolvedValueOnce({
      ...OPENED,
      document: {
        ...MATH_DOCUMENT,
        body: [
          {
            type: 'heading',
            id: PARAGRAPH_ID,
            level: 1,
            children: [{ type: 'math', id: MATH_1_ID, src: 'x', syntax: 'typst' }],
          },
        ],
      },
    })
    await app.run('file.open')

    editor.commands.setNodeSelection(1)
    expect(app.describe('edit.toggleMathDisplay').canRun).toBe(false)

    // リンク内のインライン数式は別行にできない
    openDocument.mockResolvedValueOnce({
      ...OPENED,
      document: {
        ...MATH_DOCUMENT,
        body: [
          {
            type: 'paragraph',
            id: PARAGRAPH_ID,
            children: [
              {
                type: 'link',
                url: 'https://example.com',
                children: [{ type: 'math', id: MATH_1_ID, src: 'x', syntax: 'typst' }],
              },
            ],
          },
        ],
      },
    })
    await app.run('file.open')

    editor.commands.setNodeSelection(1)
    expect(app.describe('edit.toggleMathDisplay').canRun).toBe(false)

    // 段落内の数式でも、エディタの IME 変換中は実行できない
    openDocument.mockResolvedValueOnce(OPENED)
    await app.run('file.open')
    editor.commands.setNodeSelection(2)
    expect(app.describe('edit.toggleMathDisplay').canRun).toBe(true)
    editor.view.dom.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true }))
    expect(app.describe('edit.toggleMathDisplay').canRun).toBe(false)
  })
})

const VALID: MathCheckResult = { type: 'valid' }
const INVALID: MathCheckResult = { type: 'invalid', kind: 'syntax', message: 'unclosed' }

/** 句読点を数式の外へ移した最初の段落 */
const MOVED_CHILDREN = [
  { type: 'text', text: 'a' },
  { type: 'math', id: MATH_1_ID, src: 'x^2', syntax: 'latex' },
  { type: 'text', text: ',b' },
  ORIGINAL_CHILDREN[3],
]
const KEPT_CHILDREN = [
  { type: 'text', text: 'a' },
  { type: 'math', id: MATH_1_ID, src: 'x^2,', syntax: 'latex' },
  { type: 'text', text: 'b' },
  ORIGINAL_CHILDREN[3],
]

describe('確定での句読点の移動（04 §4.4・ADR-0011 の決定 7）', () => {
  /** 検査の応答を呼び出し側が返す */
  const deferred = () => {
    let resolve: (result: MathCheckResult) => void = () => {}
    let reject: (error: unknown) => void = () => {}
    const promise = new Promise<MathCheckResult>((resolvePromise, rejectPromise) => {
      resolve = resolvePromise
      reject = rejectPromise
    })
    return { promise, resolve, reject }
  }

  it('入力のたびに末尾の句読点を除いた式を検査し、結果がすでにあればすぐに句読点を外へ移す。Undo 1 回で戻る', async () => {
    const { app, checkMath, openMathAt, savedChildren } = await createFixture()
    checkMath.mockResolvedValue(VALID)

    openMathAt(2)
    await app.run('math.edit', { src: 'x^2', syntax: 'latex-gui' }, false)
    expect(checkMath).not.toHaveBeenCalled()
    await app.run('math.edit', { src: 'x^2,', syntax: 'latex-gui' }, true)
    expect(checkMath).not.toHaveBeenCalled()
    await app.run('math.edit', { src: 'x^2,', syntax: 'latex-gui' }, false)
    // 確定で入る構文（latex）で検査する
    expect(checkMath.mock.calls).toEqual([['x^2', 'latex']])
    await settle()

    await app.run('math.commit')
    expect(app.state.getSnapshot().mathEditing).toBeNull()
    expect(checkMath).toHaveBeenCalledTimes(1)
    expect(await savedChildren()).toEqual(MOVED_CHILDREN)

    await app.run('edit.undo')
    expect(app.state.getSnapshot().document.canUndo).toBe(false)
    expect(await savedChildren()).toEqual(ORIGINAL_CHILDREN)
  })

  it('検査の応答が遅くても、待ってから正しい式の句読点を外へ移す。待つ間は入力・確定・取消を受け付けない', async () => {
    const { app, editor, checkMath, openMathAt, savedChildren } = await createFixture()
    const response = deferred()
    checkMath.mockReturnValue(response.promise)

    openMathAt(2)
    await app.run('math.edit', { src: 'x^2,', syntax: 'latex-gui' }, false)
    const committing = app.run('math.commit')
    await settle()

    expect(app.state.getSnapshot().mathEditing).toMatchObject({ isCommitting: true, value: { src: 'x^2,' } })
    expect(app.state.getSnapshot().document.isDirty).toBe(false)
    expect(app.describe('math.edit').canRun).toBe(false)
    expect(app.describe('math.commit').canRun).toBe(false)
    expect(app.describe('math.cancel').canRun).toBe(false)
    expect(app.describe('edit.undo').canRun).toBe(false)
    await app.run('math.edit', { src: 'changed', syntax: 'latex-gui' }, false)
    expect(app.state.getSnapshot().mathEditing?.value.src).toBe('x^2,')

    response.resolve(VALID)
    await committing
    expect(app.state.getSnapshot().mathEditing).toBeNull()
    expect(document.activeElement?.classList.contains('ProseMirror')).toBe(true)
    expect(editor.state.selection).toMatchObject({ from: 4, to: 4 })
    expect(await savedChildren()).toEqual(MOVED_CHILDREN)

    await app.run('edit.undo')
    expect(await savedChildren()).toEqual(ORIGINAL_CHILDREN)
  })

  it.each([
    {
      name: '式に誤りがある',
      respond: (check: ReturnType<typeof deferred>) => {
        check.resolve(INVALID)
      },
    },
    {
      name: '検査が失敗した',
      respond: (check: ReturnType<typeof deferred>) => {
        check.reject(new Error('INTERNAL'))
      },
    },
  ])('$name なら、句読点を式に残して確定する', async ({ respond }) => {
    const { app, checkMath, openMathAt, savedChildren } = await createFixture()
    const response = deferred()
    checkMath.mockReturnValue(response.promise)

    openMathAt(2)
    await app.run('math.edit', { src: 'x^2,', syntax: 'latex-gui' }, false)
    const committing = app.run('math.commit')
    respond(response)
    await committing

    expect(app.state.getSnapshot().mathEditing).toBeNull()
    expect(await savedChildren()).toEqual(KEPT_CHILDREN)
  })

  it('1 秒以内に検査が返らなければ、句読点を式に残して確定する', async () => {
    const { app, checkMath, openMathAt, savedChildren } = await createFixture()
    checkMath.mockReturnValue(new Promise(() => {}))

    openMathAt(2)
    await app.run('math.edit', { src: 'x^2,', syntax: 'latex-gui' }, false)
    const committing = app.run('math.commit')
    await settle()
    vi.advanceTimersByTime(MATH_CHECK_TIMEOUT_MS - 1)
    await settle()
    expect(app.state.getSnapshot().mathEditing?.isCommitting).toBe(true)
    vi.advanceTimersByTime(1)
    await committing

    expect(app.state.getSnapshot().mathEditing).toBeNull()
    expect(await savedChildren()).toEqual(KEPT_CHILDREN)
  })

  it('誤りが直った式を確定したときに移す', async () => {
    const { app, checkMath, openMathAt, savedChildren } = await createFixture()
    checkMath.mockImplementation((src) => Promise.resolve(src === 'x^2' ? VALID : INVALID))

    openMathAt(2)
    await app.run('math.edit', { src: 'x^{2,', syntax: 'latex-gui' }, false)
    await app.run('math.commit')
    expect((await savedChildren()) as unknown[]).toContainEqual({
      type: 'math',
      id: MATH_1_ID,
      src: 'x^{2,',
      syntax: 'latex',
    })

    openMathAt(2)
    await app.run('math.edit', { src: 'x^2,', syntax: 'latex' }, false)
    await app.run('math.commit')
    expect(await savedChildren()).toEqual(MOVED_CHILDREN)
  })

  it('待つ間に本文で式を消すと、文書を変えずに閉じる', async () => {
    const { app, checkMath, editor, openMathAt, savedChildren } = await createFixture()
    const response = deferred()
    checkMath.mockReturnValue(response.promise)

    openMathAt(2)
    await app.run('math.edit', { src: 'x^2,', syntax: 'latex-gui' }, false)
    const committing = app.run('math.commit')
    await settle()
    editor.commands.setNodeSelection(2)
    editor.commands.deleteSelection()
    expect(app.state.getSnapshot().mathEditing).toBeNull()

    response.resolve(VALID)
    await committing
    expect(await savedChildren()).toEqual([{ type: 'text', text: 'ab' }, ORIGINAL_CHILDREN[3]])
  })

  it('math.commit 以外の確定（別の式を開く）は待たず、分かっている結果だけを使う', async () => {
    const { app, editor, checkMath, openMathAt, savedChildren } = await createFixture()
    const response = deferred()
    checkMath.mockReturnValueOnce(response.promise).mockResolvedValue(VALID)

    openMathAt(2)
    await app.run('math.edit', { src: 'x^2,', syntax: 'latex-gui' }, false)
    openMathAt(4)
    await app.run('math.cancel')
    expect(await savedChildren()).toEqual(KEPT_CHILDREN)

    openMathAt(2)
    await app.run('math.edit', { src: 'x^3,', syntax: 'latex' }, false)
    await settle()
    openMathAt(4)
    expect(editor.state.selection).toMatchObject({ from: 5, to: 6 })
    await app.run('math.cancel')
    expect((await savedChildren()) as unknown[]).toContainEqual({ type: 'text', text: ',b' })
    response.resolve(VALID)
  })

  it('句読点の設定が空なら検査せず、移さない', async () => {
    const { app, checkMath, openMathAt, savedChildren } = await createFixture()
    await app.run('format.updateDocumentSettings', {
      ...app.state.getSnapshot().documentSettings,
      math: { trailingPunctuation: [] },
    })

    openMathAt(2)
    await app.run('math.edit', { src: 'x^2,', syntax: 'latex-gui' }, false)
    await app.run('math.commit')
    expect(checkMath).not.toHaveBeenCalled()
    expect(await savedChildren()).toEqual(KEPT_CHILDREN)
  })

  it('末尾に句読点を持つ typst の式を編集して同じ値に戻したとき、検査結果に応じて Undo/Redo 可否と動作を切り替える（#295）', async () => {
    const { app, checkMath, openDocument, openMathAt, savedChildren } = await createFixture()
    const punctuatedDocument: TepstDocument = {
      ...MATH_DOCUMENT,
      body: [
        {
          type: 'paragraph',
          id: PARAGRAPH_ID,
          children: [
            { type: 'text', text: 'a' },
            { type: 'math', id: MATH_2_ID, src: 'x,', syntax: 'typst' },
          ],
        },
      ],
    }
    openDocument.mockResolvedValueOnce({ ...OPENED, document: punctuatedDocument })
    await app.run('file.open')

    // (1) valid が返った後は履歴なしでも Undo でき、句読点移動の段だけが戻る
    const validResponse = deferred()
    checkMath.mockImplementation((src) => (src === 'x' ? validResponse.promise : Promise.resolve(VALID)))
    openMathAt(2)
    await app.run('math.edit', { src: 'y,', syntax: 'typst' }, false)
    // IME 変換中に元の値へ戻した状態で describe を呼んでも checkMath が追加発火しないことも確認
    await app.run('math.edit', { src: 'x,', syntax: 'typst' }, true)
    expect(app.describe('edit.undo').canRun).toBe(false)
    expect(app.describe('edit.redo').canRun).toBe(false)
    expect(checkMath).toHaveBeenCalledTimes(1)

    await app.run('math.edit', { src: 'x,', syntax: 'typst' }, false)
    expect(checkMath).toHaveBeenCalledTimes(2)
    const beforeRevision = app.state.getSnapshot().editor.revision
    validResponse.resolve(VALID)
    await settle()
    expect(app.state.getSnapshot().editor.revision).toBeGreaterThan(beforeRevision)
    expect(app.describe('edit.undo').canRun).toBe(true)
    expect(app.describe('edit.redo').canRun).toBe(false)

    await app.run('edit.undo')
    expect(app.state.getSnapshot()).toMatchObject({ mathEditing: null, document: { canUndo: false, canRedo: true } })
    expect(await savedChildren()).toEqual([
      { type: 'text', text: 'a' },
      { type: 'math', id: MATH_2_ID, src: 'x,', syntax: 'typst' },
    ])
    await app.run('edit.redo')
    expect(await savedChildren()).toEqual([
      { type: 'text', text: 'a' },
      { type: 'math', id: MATH_2_ID, src: 'x', syntax: 'typst' },
      { type: 'text', text: ',' },
    ])

    // (2) invalid のときは確定で変わらないため、前の段を戻さず編集を閉じるだけ
    openDocument.mockResolvedValueOnce({ ...OPENED, document: punctuatedDocument })
    await app.run('file.open')
    checkMath.mockResolvedValue(INVALID)
    // 前の段を作る
    await app.run('insert.inlineMath')
    await app.run('math.cancel')
    vi.advanceTimersByTime(1000)
    expect(app.state.getSnapshot().document.canUndo).toBe(true)

    openMathAt(3)
    await app.run('math.edit', { src: 'y,', syntax: 'typst' }, false)
    await app.run('math.edit', { src: 'x,', syntax: 'typst' }, false)
    await settle()
    await app.run('edit.undo')
    expect(app.state.getSnapshot().mathEditing).toBeNull()
    expect(app.state.getSnapshot().document.canUndo).toBe(true)
    expect((await savedChildren()) as unknown[]).toHaveLength(3)
  })

  it('末尾句読点付きの式を元の値に戻し、checkMath 応答待ち中に Undo しても前の段を戻さず閉じる（#295）', async () => {
    const { app, checkMath, openDocument, openMathAt, savedChildren } = await createFixture()
    const punctuatedDocument: TepstDocument = {
      ...MATH_DOCUMENT,
      body: [
        {
          type: 'paragraph',
          id: PARAGRAPH_ID,
          children: [
            { type: 'text', text: 'a' },
            { type: 'math', id: MATH_2_ID, src: 'x,', syntax: 'typst' },
          ],
        },
      ],
    }
    openDocument.mockResolvedValueOnce({ ...OPENED, document: punctuatedDocument })
    await app.run('file.open')

    // 前の段を作る
    await app.run('insert.inlineMath')
    await app.run('math.cancel')
    vi.advanceTimersByTime(1000)
    expect(app.state.getSnapshot().document.canUndo).toBe(true)

    const pendingCheck = deferred()
    checkMath.mockImplementation((src) => (src === 'x' ? pendingCheck.promise : Promise.resolve(VALID)))
    openMathAt(3)
    if (document.activeElement instanceof HTMLElement) document.activeElement.blur()
    await app.run('math.edit', { src: 'y,', syntax: 'typst' }, false)
    await app.run('math.edit', { src: 'x,', syntax: 'typst' }, false)
    await settle()

    // checkMath 未解決の間は待たずに「変更なし」として閉じ、前の段を戻さない
    await app.run('edit.undo')
    expect(app.state.getSnapshot().mathEditing).toBeNull()
    expect(app.state.getSnapshot().document.canUndo).toBe(true)
    expect(document.activeElement?.classList.contains('ProseMirror')).toBe(true)
    expect((await savedChildren()) as unknown[]).toHaveLength(3)

    // clear() 後に遅れて解決しても editor.revision は動かない
    const revisionAfterClose = app.state.getSnapshot().editor.revision
    pendingCheck.resolve(VALID)
    await settle()
    expect(app.state.getSnapshot().editor.revision).toBe(revisionAfterClose)
  })

  it('checkMath の INVALID 解決・入力差し替え・dispose 後は editor.revision を増やさない（#295）', async () => {
    const { app, checkMath, openDocument, openMathAt } = await createFixture()
    const punctuatedDocument: TepstDocument = {
      ...MATH_DOCUMENT,
      body: [
        {
          type: 'paragraph',
          id: PARAGRAPH_ID,
          children: [
            { type: 'text', text: 'a' },
            { type: 'math', id: MATH_2_ID, src: 'x,', syntax: 'typst' },
          ],
        },
      ],
    }
    openDocument.mockResolvedValueOnce({ ...OPENED, document: punctuatedDocument })
    await app.run('file.open')

    // (1) INVALID 解決では増えない
    const invalidCheck = deferred()
    checkMath.mockReturnValueOnce(invalidCheck.promise)
    openMathAt(2)
    await app.run('math.edit', { src: 'x,', syntax: 'typst' }, false)
    const revBeforeInvalid = app.state.getSnapshot().editor.revision
    invalidCheck.resolve(INVALID)
    await settle()
    expect(app.state.getSnapshot().editor.revision).toBe(revBeforeInvalid)

    // (2) 別の入力で差し替わった古い検査が後から VALID で解決しても増えない
    const staleCheck = deferred()
    checkMath.mockReturnValueOnce(staleCheck.promise).mockResolvedValueOnce(VALID)
    await app.run('math.edit', { src: 'y,', syntax: 'typst' }, false)
    await app.run('math.edit', { src: 'z,', syntax: 'typst' }, false)
    await settle()
    const revAfterNewer = app.state.getSnapshot().editor.revision
    staleCheck.resolve(VALID)
    await settle()
    expect(app.state.getSnapshot().editor.revision).toBe(revAfterNewer)

    // (3) dispose 後に遅れて VALID で解決しても増えない
    const disposeCheck = deferred()
    checkMath.mockReturnValueOnce(disposeCheck.promise)
    await app.run('math.edit', { src: 'w,', syntax: 'typst' }, false)
    const revBeforeDispose = app.state.getSnapshot().editor.revision
    await app.dispose()
    disposeCheck.resolve(VALID)
    await settle()
    expect(app.state.getSnapshot().editor.revision).toBe(revBeforeDispose)
  })

  it('数式欄の IME 変換中は元の値と同値でも edit.redo できず、確定後に同値なら閉じてから Redo する（#295）', async () => {
    const { app, openMathAt, savedChildren } = await createFixture()

    openMathAt(4)
    await app.run('math.edit', { src: 'y_1', syntax: 'typst' }, false)
    await app.run('math.commit')
    await app.run('edit.undo')
    expect(app.state.getSnapshot().document).toMatchObject({ canUndo: false, canRedo: true })

    openMathAt(4)
    await app.run('math.edit', { src: 'y', syntax: 'typst' }, true)
    expect(app.describe('edit.redo').canRun).toBe(false)

    // IME 変換中に edit.redo が届いても閉じずに残し、Redo しない
    await app.run('edit.redo')
    expect(app.state.getSnapshot().mathEditing).toMatchObject({
      isComposing: true,
      value: { src: 'y', syntax: 'typst' },
    })
    expect(await savedChildren()).toEqual(ORIGINAL_CHILDREN)

    // 変換確定後は同値なので閉じてから Redo が進む
    await app.run('math.edit', { src: 'y', syntax: 'typst' }, false)
    expect(app.describe('edit.redo').canRun).toBe(true)
    await app.run('edit.redo')
    expect(app.state.getSnapshot().mathEditing).toBeNull()
    expect((await savedChildren()) as unknown[]).toContainEqual({
      type: 'math',
      id: MATH_2_ID,
      src: 'y_1',
      syntax: 'typst',
    })
  })
})

// 確定・取り消しの後のキャレット（04 §4.4。iwnevaf 決定 / 2026-12-11 / 会話、#639）。
// 文書は `a`・式（位置 2）・`b`・式（位置 4。段落の末尾）
describe('確定後のキャレット（#639）', () => {
  const deferred = () => {
    let resolve: (result: MathCheckResult) => void = () => {}
    const promise = new Promise<MathCheckResult>((resolvePromise) => {
      resolve = resolvePromise
    })
    return { promise, resolve }
  }

  it.each([
    { name: '編集して確定', id: 'math.commit', isEdited: true },
    { name: '編集せずに確定', id: 'math.commit', isEdited: false },
    { name: '取り消し', id: 'math.cancel', isEdited: true },
  ] as const)('キーボードの $name で、キャレットを式の後ろへ移してフォーカスを戻す', async ({ id, isEdited }) => {
    const { app, editor, checkMath, openMathAt } = await createFixture()
    checkMath.mockResolvedValue(VALID)

    openMathAt(2)
    if (isEdited) await app.run('math.edit', { src: 'x^2', syntax: 'latex-gui' }, false)
    await app.run(id)
    expect(app.state.getSnapshot().mathEditing).toBeNull()
    expect(document.activeElement?.classList.contains('ProseMirror')).toBe(true)
    expect(editor.state.selection).toMatchObject({ from: 3, to: 3 })
  })

  it('段落の末尾の式では、段落の末尾へ移す', async () => {
    const { app, editor, checkMath, openMathAt } = await createFixture()
    checkMath.mockResolvedValue(VALID)

    openMathAt(4)
    await app.run('math.edit', { src: 'y^2', syntax: 'typst' }, false)
    await app.run('math.commit')
    expect(editor.state.selection).toMatchObject({ from: 5, to: 5 })
  })

  it('本文のクリックでの確定（editor-focus）は、クリックした場所を保つ', async () => {
    const { app, editor, checkMath, openMathAt } = await createFixture()
    checkMath.mockResolvedValue(VALID)

    openMathAt(2)
    await app.run('math.edit', { src: 'x^2', syntax: 'latex-gui' }, false)
    await settle()
    editor.commands.setTextSelection(1)
    await app.run('math.commit', 'editor-focus')
    expect(app.state.getSnapshot().mathEditing).toBeNull()
    expect(editor.state.selection).toMatchObject({ from: 1, to: 1 })
  })

  it('本文のクリックの mousedown の中の確定（editor-focus）は、式が選ばれたままでもクリックした場所へ置く', async () => {
    const { app, editor, checkMath, openMathAt, savedChildren } = await createFixture()
    checkMath.mockResolvedValue(VALID)

    openMathAt(2)
    await app.run('math.edit', { src: 'x^2', syntax: 'latex-gui' }, false)
    await settle()
    // happy-dom には配置が無いので、クリックの座標が指す位置（`a` の前）を差し替える
    vi.spyOn(editor.view, 'posAtCoords').mockReturnValue({ pos: 1, inside: -1 })
    editor.view.dom.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, button: 0, detail: 1 }))
    await app.run('math.commit', 'editor-focus')
    window.document.dispatchEvent(new MouseEvent('mouseup', { bubbles: true }))
    expect(app.state.getSnapshot().mathEditing).toBeNull()
    expect(await savedChildren()).toMatchObject([{ text: 'a' }, { src: 'x^2' }, { text: 'b' }, { src: 'y' }])
    expect(editor.state.selection).toMatchObject({ from: 1, to: 1 })
  })

  it.each([
    { name: '編集して', isEdited: true },
    { name: '編集せずに', isEdited: false },
  ])('Shift+Tab などキーボードで本文へ戻った確定（editor-focus）は、$name も式の後ろへ移す', async ({ isEdited }) => {
    const { app, editor, checkMath, openMathAt } = await createFixture()
    checkMath.mockResolvedValue(VALID)

    openMathAt(2)
    if (isEdited) await app.run('math.edit', { src: 'x^2', syntax: 'latex-gui' }, false)
    await settle()
    // 押下の記録が残っていても、キー入力で消える（HTML5 のドラッグなど mouseup が来ない経路。#639 のレビュー）
    editor.view.dom.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, button: 0, detail: 1 }))
    window.document.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, key: 'Tab', shiftKey: true }))
    await app.run('math.commit', 'editor-focus')
    expect(app.state.getSnapshot().mathEditing).toBeNull()
    expect(editor.state.selection).toMatchObject({ from: 3, to: 3 })
  })

  it('検査を待つ間にユーザーがカーソルを動かしたら、確定の後もその位置を保つ', async () => {
    const { app, editor, checkMath, openMathAt, savedChildren } = await createFixture()
    const response = deferred()
    checkMath.mockReturnValue(response.promise)

    openMathAt(2)
    await app.run('math.edit', { src: 'x^2,', syntax: 'latex-gui' }, false)
    const committing = app.run('math.commit')
    await settle()
    editor.commands.setTextSelection(1)

    response.resolve(VALID)
    await committing
    expect(await savedChildren()).toEqual(MOVED_CHILDREN)
    expect(editor.state.selection).toMatchObject({ from: 1, to: 1 })
  })
})
