// 初版: Antigravity / Gemini 4 Neon / 2026-11-27 (#431)
// @vitest-environment happy-dom
import { DEFAULT_APP_SETTINGS } from '@tepst/platform'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { createAppApi } from './app-api'
import { SAMPLE_DOCUMENT } from './test-document'

import type { Unsubscribe } from './store'
import type { EngineApi, EngineSession, OpenedFile, PlatformApi, TepstDocument } from '@tepst/platform'

interface TestEditor {
  readonly commands: {
    readonly setNodeSelection: (position: number) => boolean
    readonly setTextSelection: (position: number) => boolean
    readonly deleteSelection: () => boolean
  }
  readonly view: { readonly dom: HTMLElement }
}

const isTestEditor = (value: unknown): value is TestEditor =>
  typeof value === 'object' && value !== null && 'commands' in value && 'view' in value

const PARAGRAPH_ID = '019a3000-0000-7000-8000-000000000021'
const RAW_TYPST_ID = '019a3000-0000-7000-8000-000000000022'
const EXISTING_SRC = '  #let initial = 1\n#initial  '

const DOCUMENT_WITH_RAW_TYPST: TepstDocument = {
  ...SAMPLE_DOCUMENT,
  body: [
    { type: 'paragraph', id: PARAGRAPH_ID, children: [{ type: 'text', text: 'abc' }] },
    { type: 'rawTypst', id: RAW_TYPST_ID, src: EXISTING_SRC },
  ],
}

const OPENED: OpenedFile = {
  document: DOCUMENT_WITH_RAW_TYPST,
  handle: { id: 'opaque', name: 'raw.tepst' },
  assets: { id: 'assets' },
  signs: { hasBom: false, unmarkedIds: 0, invalidIds: 0, duplicateIds: 0, canonical: 'matched', detected: false },
}

const unmounts: Unsubscribe[] = []

const createFixture = async () => {
  const savedDocuments: TepstDocument[] = []
  const session: EngineSession = {
    preview: vi.fn(),
    check: vi.fn<EngineSession['check']>((_document, { generation }) =>
      Promise.resolve({ generation, pageCount: 1, diagnostics: [], elapsedMs: 1 }),
    ),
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
  const saveDocument = vi.fn<PlatformApi['saveDocument']>((request) => {
    savedDocuments.push(request.document)
    return Promise.resolve({ id: 'saved', name: 'saved.tepst' })
  })
  let beforeClose: Parameters<PlatformApi['onBeforeClose']>[0] = () => true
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
    openDocument: vi.fn<PlatformApi['openDocument']>().mockResolvedValue(OPENED),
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
    getSettings: vi.fn<PlatformApi['getSettings']>().mockResolvedValue({ ...DEFAULT_APP_SETTINGS }),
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
  return { app, editor, element, savedDocuments, triggerBeforeClose: () => beforeClose() }
}

afterEach(async () => {
  while (unmounts.length > 0) unmounts.pop()?.()
  document.body.innerHTML = ''
  await Promise.resolve()
})

describe('RawTypst の編集（app-core）', () => {
  it('挿入して編集・確定でき、元の前後空白・#・改行とブロック id を保つ', async () => {
    const { app, savedDocuments } = await createFixture()

    await app.run('insert.rawTypst')
    expect(app.state.getSnapshot().rawTypstEditing).toMatchObject({ initialSrc: '', src: '', isEdited: false })
    expect(app.describe('edit.toggleBold').canRun).toBe(false)

    const multiLine = '  #let value = 42\n#value  '
    await app.run('rawTypst.edit', multiLine, false)
    expect(app.state.getSnapshot().rawTypstEditing?.src).toBe(multiLine)

    await app.run('rawTypst.commit')
    expect(app.state.getSnapshot().rawTypstEditing).toBeNull()
    expect(app.state.getSnapshot().document.isDirty).toBe(true)

    await app.run('file.save')
    expect(savedDocuments.at(-1)?.body.at(0)).toEqual({
      type: 'rawTypst',
      id: expect.any(String) as string,
      src: multiLine,
    })
  })

  it('既存ブロックを開いて無変更で閉じると AST・isDirty・Undo 履歴を変えない', async () => {
    const { app, editor, savedDocuments } = await createFixture()
    // 段落 `abc` の nodeSize は 5
    expect(editor.commands.setNodeSelection(5)).toBe(true)
    expect(app.describe('rawTypst.openEditor').canRun).toBe(true)

    await app.run('rawTypst.openEditor')
    expect(app.state.getSnapshot().rawTypstEditing).toMatchObject({
      initialSrc: EXISTING_SRC,
      src: EXISTING_SRC,
      isEdited: false,
    })

    // commit でも cancel でも無変更なら Undo 履歴も isDirty も増えない
    await app.run('rawTypst.commit')
    expect(app.state.getSnapshot().rawTypstEditing).toBeNull()
    expect(app.state.getSnapshot().document.isDirty).toBe(false)
    expect(app.state.getSnapshot().document.canUndo).toBe(false)

    await app.run('rawTypst.openEditor')
    await app.run('rawTypst.edit', '#let changed = 1', false)
    await app.run('rawTypst.edit', EXISTING_SRC, false)
    await app.run('rawTypst.commit')
    expect(app.state.getSnapshot().document.isDirty).toBe(false)
    expect(app.state.getSnapshot().document.canUndo).toBe(false)

    // 変更して保存すると既存の id を保ったまま保存される
    await app.run('rawTypst.openEditor')
    const updated = '#let value = 42\n#value'
    await app.run('rawTypst.edit', updated, false)
    await app.run('rawTypst.commit')
    await app.run('file.save')
    expect(savedDocuments.at(-1)?.body).toEqual([
      { type: 'paragraph', id: PARAGRAPH_ID, children: [{ type: 'text', text: 'abc' }] },
      { type: 'rawTypst', id: RAW_TYPST_ID, src: updated },
    ])
  })

  it('取り消し・Undo・対象削除・数式編集との切り替え・保存前自動確定が正しく動く', async () => {
    const { app, editor, savedDocuments, triggerBeforeClose } = await createFixture()
    expect(editor.commands.setNodeSelection(5)).toBe(true)

    await app.run('rawTypst.openEditor')
    await app.run('rawTypst.edit', '#temp', false)
    await app.run('rawTypst.cancel')
    expect(app.state.getSnapshot().rawTypstEditing).toBeNull()
    expect(app.state.getSnapshot().document.isDirty).toBe(false)

    // 未確定のまま Undo を押すと確定してから 1 段戻す
    await app.run('rawTypst.openEditor')
    await app.run('rawTypst.edit', '#updated', false)
    expect(app.describe('edit.undo').canRun).toBe(true)
    expect(app.describe('edit.redo').canRun).toBe(false)
    await app.run('edit.undo')
    expect(app.state.getSnapshot().rawTypstEditing).toBeNull()
    await app.run('edit.redo')
    expect(app.describe('edit.redo').canRun).toBe(false)

    // 保存前に未確定の編集があれば自動で確定する
    expect(editor.commands.setNodeSelection(5)).toBe(true)
    await app.run('rawTypst.openEditor')
    expect(app.state.getSnapshot().rawTypstEditing).not.toBeNull()
    await app.run('rawTypst.edit', '#let value = 42\n#value', false)
    await app.run('file.save')
    expect(app.state.getSnapshot().rawTypstEditing).toBeNull()
    expect(savedDocuments.at(-1)?.body[1]).toEqual({
      type: 'rawTypst',
      id: RAW_TYPST_ID,
      src: '#let value = 42\n#value',
    })

    // 対象ブロックが削除されると編集欄が閉じ、未保存確認をキャンセルすると閉じずに残る
    expect(editor.commands.setNodeSelection(5)).toBe(true)
    await app.run('rawTypst.openEditor')
    expect(app.state.getSnapshot().rawTypstEditing).not.toBeNull()
    editor.commands.deleteSelection()
    expect(app.state.getSnapshot().rawTypstEditing).toBeNull()
    const closing = triggerBeforeClose()
    expect(app.state.getSnapshot().dialog).toBe('discard')
    await app.run('view.closeDialog')
    expect(await closing).toBe(false)

    // 数式編集中は別のインライン編集（insert.rawTypst）を排他し、数式を確定すると開ける
    expect(editor.commands.setTextSelection(1)).toBe(true)
    await app.run('insert.inlineMath')
    await app.run('math.edit', { src: 'x^2', syntax: 'typst' }, false)
    expect(app.state.getSnapshot().mathEditing).not.toBeNull()
    expect(app.describe('insert.rawTypst').canRun).toBe(false)
    await app.run('math.commit')
    await app.run('insert.rawTypst')
    expect(app.state.getSnapshot().mathEditing).toBeNull()
    expect(app.state.getSnapshot().rawTypstEditing).not.toBeNull()
  })

  it('RawTypst 入力欄の IME 変換中は確定・保存・PDF 出力・Undo・クローズを完了まで抑止する', async () => {
    const { app, savedDocuments, triggerBeforeClose } = await createFixture()

    await app.run('insert.rawTypst')
    await app.run('rawTypst.edit', 'へんかんちゅう', true)

    expect(app.describe('rawTypst.commit').canRun).toBe(false)
    expect(app.describe('edit.undo').canRun).toBe(false)

    await app.run('rawTypst.commit')
    await app.run('file.save')
    await app.run('file.exportPdf')
    await app.run('edit.undo')
    expect(await triggerBeforeClose()).toBe(false)

    expect(app.state.getSnapshot().dialog).toBeNull()
    expect(app.state.getSnapshot().rawTypstEditing).toMatchObject({ src: 'へんかんちゅう', isComposing: true })
    expect(savedDocuments).toHaveLength(0)

    await app.run('rawTypst.edit', '#let x = 42\n#x', false)
    expect(app.describe('rawTypst.commit').canRun).toBe(true)

    await app.run('file.save')
    expect(app.state.getSnapshot().rawTypstEditing).toBeNull()
    expect(savedDocuments.at(-1)?.body.at(0)).toMatchObject({
      type: 'rawTypst',
      src: '#let x = 42\n#x',
    })
  })
})
