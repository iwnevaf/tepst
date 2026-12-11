// 初版: Claude Code / Opus 5.5 / 2026-12-02 (#494)
// @vitest-environment happy-dom
// 図の編集パネル（04 §4.3.1）: 値の読み取りと幅の検査、開く・編集・確定・取り消し、Undo・Redo、無変更、編集中の削除、
// ほかの編集・ダイアログとの排他、IME の変換中、キャプションの追加
import { DEFAULT_APP_SETTINGS } from '@tepst/platform'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { createAppApi } from './app-api'
import { figureWidthError, parseFigurePercent, readFigureEditingValue, toFigureUpdate } from './figure-editing'
import { SAMPLE_DOCUMENT } from './test-document'

import type { Unsubscribe } from './store'
import type { EngineApi, EngineSession, OpenedFile, PlatformApi, TepstDocument } from '@tepst/platform'

interface TestEditor {
  readonly commands: {
    readonly setNodeSelection: (position: number) => boolean
    readonly setTextSelection: (position: number) => boolean
    readonly deleteSelection: () => boolean
    readonly insertContent: (value: string) => boolean
  }
  readonly state: { readonly selection: { readonly $from: { readonly parent: { readonly type: { name: string } } } } }
  readonly view: {
    readonly dom: HTMLElement
    // eslint-disable-next-line @typescript-eslint/naming-convention -- ProseMirror の EditorView の名前
    readonly nodeDOM: (position: number) => Node | null
    posAtCoords: (coords: { left: number; top: number }) => { pos: number; inside: number } | null
  }
}

const isTestEditor = (value: unknown): value is TestEditor =>
  typeof value === 'object' && value !== null && 'commands' in value && 'state' in value

const PARAGRAPH_ID = '019a3000-0000-7000-8000-000000000041'
const FIGURE_ID = '019a3000-0000-7000-8000-000000000042'
const KEPT_FIGURE_ID = '019a3000-0000-7000-8000-000000000043'

/** 段落 `abc`（大きさ 5）・キャプションの無い 30% 左寄せの図（位置 5、大きさ 2）・80mm でキャプションのある図（位置 7） */
const DOCUMENT_WITH_FIGURES: TepstDocument = {
  ...SAMPLE_DOCUMENT,
  body: [
    { type: 'paragraph', id: PARAGRAPH_ID, children: [{ type: 'text', text: 'abc' }] },
    { type: 'figure', id: FIGURE_ID, asset: 'assets/a.png', width: '30%', align: 'left', caption: [] },
    {
      type: 'figure',
      id: KEPT_FIGURE_ID,
      asset: 'assets/b.png',
      width: '80mm',
      caption: [{ type: 'text', text: 'cap' }],
    },
  ],
}
const FIGURE_POSITION = 5
const KEPT_FIGURE_POSITION = 7

const OPENED: OpenedFile = {
  document: DOCUMENT_WITH_FIGURES,
  handle: { id: 'opaque', name: 'figure.tepst' },
  assets: { id: 'assets' },
  signs: { hasBom: false, unmarkedIds: 0, invalidIds: 0, duplicateIds: 0, canonical: 'matched', detected: false },
}

/** 図の NodeView は画面に入った図だけが画像を借りる。happy-dom には無いので、何もしない観測者を置く */
class SilentObserver {
  observe(): void {}
  unobserve(): void {}
  disconnect(): void {}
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
    saveDocument: vi.fn<PlatformApi['saveDocument']>((request) => {
      savedDocuments.push(request.document)
      return Promise.resolve({ id: 'saved', name: 'saved.tepst' })
    }),
    createAssetStore: vi.fn().mockResolvedValue({ id: 'assets' }),
    pickImage: vi.fn(),
    importImage: vi.fn(),
    readAsset: vi.fn<PlatformApi['readAsset']>().mockRejectedValue({ code: 'IO', message: 'x' }),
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
    onBeforeClose: vi.fn<PlatformApi['onBeforeClose']>(() => () => {}),
  }
  const app = createAppApi(platform, engine)
  const element = document.createElement('div')
  document.body.append(element)
  unmounts.push(app.mountEditor(element))
  await app.run('file.open')
  const editor: unknown = Reflect.get(element.querySelector('.ProseMirror') ?? {}, 'editor')
  if (!isTestEditor(editor)) throw new TypeError('エディタが取り付けられていない')
  /** 保存して、保存した文書の図を返す */
  const saveFigures = async () => {
    await app.run('file.save')
    return savedDocuments.at(-1)?.body.filter((block) => block.type === 'figure')
  }
  /** 図を選んで編集パネルを開く */
  const openFigure = async (position = FIGURE_POSITION) => {
    editor.commands.setNodeSelection(position)
    await app.run('figure.openEditor')
  }
  return { app, editor, element, savedDocuments, saveFigures, openFigure }
}

beforeEach(() => {
  vi.stubGlobal('IntersectionObserver', SilentObserver)
})

afterEach(async () => {
  while (unmounts.length > 0) unmounts.pop()?.()
  document.body.innerHTML = ''
  vi.unstubAllGlobals()
  await Promise.resolve()
})

describe('図の編集の値（figure-editing.ts）', () => {
  it('% は 0 より大きく 100 以下の 10 進数を受け、全角・末尾の % を許し、書き方をそろえる', () => {
    expect(parseFigurePercent('40')).toEqual({ width: '40%' })
    expect(parseFigurePercent(' 12.50 ')).toEqual({ width: '12.5%' })
    expect(parseFigurePercent('050%')).toEqual({ width: '50%' })
    expect(parseFigurePercent('１００％')).toEqual({ width: '100%' })
    expect(parseFigurePercent('0.5')).toEqual({ width: '0.5%' })
    expect(parseFigurePercent('')).toEqual({ error: 'empty' })
    expect(parseFigurePercent(' % ')).toEqual({ error: 'empty' })
    for (const input of ['abc', '-5', '1e2', '.5', '5.', '50mm', '5 0']) {
      expect(parseFigurePercent(input), input).toEqual({ error: 'notNumber' })
    }
    for (const input of ['0', '0.0', '100.01', '150']) {
      expect(parseFigurePercent(input), input).toEqual({ error: 'outOfRange' })
    }
  })

  it('開いたときの値: 無しは元の大きさ、範囲の中の % は %、ほかの値はそのまま保つ指定にする。配置の既定は中央', () => {
    expect(readFigureEditingValue({ width: null, align: null })).toEqual({
      widthMode: 'natural',
      percent: '50',
      align: 'center',
    })
    expect(readFigureEditingValue({ width: '30%', align: 'left' })).toEqual({
      widthMode: 'relative',
      percent: '30',
      align: 'left',
    })
    for (const width of ['80mm', '150%', '0%', '1em', 'calc']) {
      expect(readFigureEditingValue({ width, align: 'right' }), width).toMatchObject({ widthMode: 'kept' })
    }
  })

  it('確定の変更: 幅の指定を変えなければ width を省き、誤りがあれば作らない', () => {
    const initial = readFigureEditingValue({ width: '050%', align: null })
    expect(toFigureUpdate(initial, { ...initial, align: 'right' })).toEqual({ align: 'right' })
    expect(toFigureUpdate(initial, { ...initial, percent: '60' })).toEqual({ width: '60%', align: 'center' })
    expect(toFigureUpdate(initial, { ...initial, widthMode: 'natural' })).toEqual({ width: null, align: 'center' })
    expect(toFigureUpdate(initial, { ...initial, percent: 'x' })).toBeUndefined()
    expect(figureWidthError({ ...initial, percent: 'x' })).toBe('notNumber')
    // % 以外の指定では、% の入力欄の中身を見ない
    expect(figureWidthError({ ...initial, widthMode: 'natural', percent: 'x' })).toBeNull()
    const kept = readFigureEditingValue({ width: '80mm', align: null })
    expect(toFigureUpdate(kept, { ...kept, align: 'left' })).toEqual({ align: 'left' })
  })
})

describe('図の編集パネル（app-core。#494）', () => {
  it('選んだ図を開き、幅と配置を変えて確定すると、保存した文書に入り、Undo・Redo の 1 段になる', async () => {
    const f = await createFixture()
    expect(f.app.describe('figure.openEditor').canRun).toBe(false)
    await f.openFigure()
    expect(f.app.state.getSnapshot().figureEditing).toMatchObject({
      initialWidth: '30%',
      value: { widthMode: 'relative', percent: '30', align: 'left' },
      isEdited: false,
      widthError: null,
    })

    await f.app.run('figure.edit', { percent: '40' }, false)
    await f.app.run('figure.edit', { align: 'center' }, false)
    await f.app.run('figure.commit')
    expect(f.app.state.getSnapshot().figureEditing).toBeNull()
    const edited = { type: 'figure', id: FIGURE_ID, asset: 'assets/a.png', width: '40%', caption: [] }
    expect((await f.saveFigures())?.[0]).toEqual(edited)

    await f.app.run('edit.undo')
    expect((await f.saveFigures())?.[0]).toEqual(DOCUMENT_WITH_FIGURES.body[1])
    await f.app.run('edit.redo')
    expect((await f.saveFigures())?.[0]).toEqual(edited)
  })

  it('開いて無変更で確定・取り消しすると、文書と Undo の履歴を変えない（変えて戻した値も無変更）', async () => {
    const f = await createFixture()
    await f.openFigure()
    await f.app.run('figure.commit')
    await f.openFigure()
    await f.app.run('figure.edit', { align: 'right' }, false)
    await f.app.run('figure.edit', { align: 'left' }, false)
    await f.app.run('figure.commit')
    await f.openFigure()
    await f.app.run('figure.edit', { widthMode: 'natural' }, false)
    await f.app.run('figure.cancel')
    expect(f.app.state.getSnapshot().document).toMatchObject({ isDirty: false, canUndo: false })
  })

  it('元の大きさにすると width を消す。80mm の図は、幅を変えずに配置だけ変えれば 80mm を保つ', async () => {
    const f = await createFixture()
    await f.openFigure(KEPT_FIGURE_POSITION)
    expect(f.app.state.getSnapshot().figureEditing).toMatchObject({
      initialWidth: '80mm',
      value: { widthMode: 'kept', align: 'center' },
    })
    await f.app.run('figure.edit', { align: 'right' }, false)
    await f.app.run('figure.commit')
    expect((await f.saveFigures())?.[1]).toMatchObject({ width: '80mm', align: 'right' })

    await f.openFigure(FIGURE_POSITION)
    // 開いたときに % だった図では、そのまま保つ指定は選べない
    await f.app.run('figure.edit', { widthMode: 'kept' }, false)
    expect(f.app.state.getSnapshot().figureEditing?.isEdited).toBe(false)
    await f.app.run('figure.edit', { widthMode: 'natural' }, false)
    await f.app.run('figure.commit')
    expect((await f.saveFigures())?.[0]).not.toHaveProperty('width')
  })

  it('幅の誤った入力は理由を示して確定させず、保存・閉じるも止める。直せば確定できる', async () => {
    const f = await createFixture()
    await f.openFigure()
    for (const [percent, error] of [
      ['', 'empty'],
      ['abc', 'notNumber'],
      ['0', 'outOfRange'],
      ['150', 'outOfRange'],
    ] as const) {
      await f.app.run('figure.edit', { percent }, false)
      expect(f.app.state.getSnapshot().figureEditing?.widthError, percent).toBe(error)
      expect(f.app.describe('figure.commit').canRun).toBe(false)
      expect(f.app.describe('figure.addCaption').canRun).toBe(false)
      expect(f.app.describe('edit.undo').canRun).toBe(false)
    }
    await f.app.run('figure.commit')
    expect(f.app.state.getSnapshot().figureEditing).not.toBeNull()
    await f.app.run('file.save')
    expect(f.savedDocuments).toEqual([])
    expect(f.app.state.getSnapshot().figureEditing).not.toBeNull()

    await f.app.run('figure.edit', { percent: '２５' }, false)
    expect(f.app.state.getSnapshot().figureEditing?.widthError).toBeNull()
    await f.app.run('figure.commit')
    expect((await f.saveFigures())?.[0]).toMatchObject({ width: '25%' })
  })

  it('知らない値の入力は受け付けない', async () => {
    const f = await createFixture()
    await f.openFigure()
    await f.app.run('figure.edit', { align: 'justify' }, false)
    await f.app.run('figure.edit', { widthMode: 'auto' }, false)
    expect(f.app.state.getSnapshot().figureEditing).toMatchObject({
      isEdited: false,
      value: { widthMode: 'relative', align: 'left' },
    })
  })

  it('% の入力欄の IME の変換中は、確定・保存・Undo で確定せず、変換が終わると確定できる', async () => {
    const f = await createFixture()
    await f.openFigure()
    await f.app.run('figure.edit', { percent: 'ｇ' }, true)
    expect(f.app.describe('figure.commit').canRun).toBe(false)
    expect(f.app.describe('edit.undo').canRun).toBe(false)
    await f.app.run('file.save')
    expect(f.savedDocuments).toEqual([])
    expect(f.app.state.getSnapshot().figureEditing?.isComposing).toBe(true)

    await f.app.run('figure.edit', { percent: '70' }, false)
    expect(f.app.describe('figure.commit').canRun).toBe(true)
    await f.app.run('file.save')
    expect(f.app.state.getSnapshot().figureEditing).toBeNull()
    expect(f.savedDocuments.at(-1)?.body[1]).toMatchObject({ width: '70%' })
  })

  it('編集中の Undo は確定してから戻し（Redo で入力を取り戻せる）、編集中の変更があると Redo できない', async () => {
    const f = await createFixture()
    await f.openFigure()
    await f.app.run('figure.edit', { percent: '90' }, false)
    expect(f.app.describe('edit.redo').canRun).toBe(false)
    expect(f.app.describe('edit.undo').canRun).toBe(true)
    await f.app.run('edit.undo')
    expect(f.app.state.getSnapshot().figureEditing).toBeNull()
    expect((await f.saveFigures())?.[0]).toMatchObject({ width: '30%' })
    await f.app.run('edit.redo')
    expect((await f.saveFigures())?.[0]).toMatchObject({ width: '90%' })
  })

  it('編集中に図が消えたら（削除）、編集を閉じる。開き直しの前には確定して閉じる', async () => {
    const f = await createFixture()
    await f.openFigure()
    await f.app.run('figure.edit', { percent: '90' }, false)
    f.editor.commands.setNodeSelection(FIGURE_POSITION)
    f.editor.commands.deleteSelection()
    expect(f.app.state.getSnapshot().figureEditing).toBeNull()

    await f.openFigure(KEPT_FIGURE_POSITION - 2)
    expect(f.app.state.getSnapshot().figureEditing).not.toBeNull()
    // 編集していなければ、開き直しは確定（無変更）してから読み込む
    await f.app.run('file.new')
    expect(f.app.state.getSnapshot().figureEditing).toBeNull()
  })

  it('本文のキー・OS のメニューの Undo・Redo（Action を通らない）で図が消えたら、対象の失効で編集を閉じる', async () => {
    const f = await createFixture()
    const history = (inputType: 'historyUndo' | 'historyRedo'): void => {
      f.editor.view.dom.dispatchEvent(new InputEvent('beforeinput', { inputType, bubbles: true, cancelable: true }))
    }
    f.editor.commands.setNodeSelection(FIGURE_POSITION)
    f.editor.commands.deleteSelection()
    history('historyUndo')
    await f.openFigure()
    expect(f.app.state.getSnapshot().figureEditing).not.toBeNull()
    // Redo で図がまた消える。編集の Action（確定）を通らないので、bumpEditorRevision の対象の失効で閉じる
    history('historyRedo')
    expect(f.app.state.getSnapshot().figureEditing).toBeNull()
    expect((await f.saveFigures())?.map((figure) => figure.id)).toEqual([KEPT_FIGURE_ID])
  })

  it('キャプションの中の選択から開くと、図そのものを選ぶ（編集中の図に選択の枠を付ける）', async () => {
    const f = await createFixture()
    // 80mm の図のキャプション `cap` の中（図の位置 + 2 が先頭）
    f.editor.commands.setTextSelection(KEPT_FIGURE_POSITION + 3)
    expect(f.editor.state.selection.$from.parent.type.name).toBe('figureCaption')
    await f.app.run('figure.openEditor')
    expect(f.app.state.getSnapshot().figureEditing?.initialWidth).toBe('80mm')
    expect(f.editor.state.selection.$from.parent.type.name).toBe('doc')
  })

  it('ほかの編集・ダイアログ・コマンドパレットと同時に開かない', async () => {
    const f = await createFixture()
    await f.openFigure()
    for (const id of [
      'insert.rawTypst',
      'insert.inlineMath',
      'insert.image',
      'view.openCommandPalette',
      'format.openDocumentSettings',
      'edit.toggleBold',
      'figure.openEditor',
    ] as const) {
      expect(f.app.describe(id).canRun, id).toBe(false)
    }
    expect(f.app.editorContextMenu()).toBeUndefined()
    await f.app.run('figure.cancel')

    await f.app.run('insert.rawTypst')
    f.editor.commands.setNodeSelection(FIGURE_POSITION + 3)
    expect(f.app.describe('figure.openEditor').canRun).toBe(false)
    expect(f.app.describe('figure.addCaption').canRun).toBe(false)
  })

  it('コンテキストメニューに図の項目を出し、キャプションの有無で「キャプションを追加」を切り替える', async () => {
    const f = await createFixture()
    f.editor.commands.setNodeSelection(FIGURE_POSITION)
    expect(f.app.editorContextMenu()?.groups[0]).toEqual(['figure.openEditor', 'figure.addCaption'])
    expect(f.app.describe('figure.addCaption').canRun).toBe(true)
    f.editor.commands.setNodeSelection(KEPT_FIGURE_POSITION)
    expect(f.app.describe('figure.openEditor').canRun).toBe(true)
    expect(f.app.describe('figure.addCaption').canRun).toBe(false)
  })

  it('パネルからキャプションを足すと、確定して閉じ、キャプションの中で続けて入力できる', async () => {
    const f = await createFixture()
    await f.openFigure()
    await f.app.run('figure.edit', { percent: '45' }, false)
    expect(f.app.describe('figure.addCaption').canRun).toBe(true)
    await f.app.run('figure.addCaption')
    expect(f.app.state.getSnapshot().figureEditing).toBeNull()
    expect(f.editor.state.selection.$from.parent.type.name).toBe('figureCaption')
    f.editor.commands.insertContent('図の説明')
    expect((await f.saveFigures())?.[0]).toMatchObject({
      width: '45%',
      caption: [{ type: 'text', text: '図の説明' }],
    })
  })

  it('パネルを開かずに、選んだ図へキャプションを足せる', async () => {
    const f = await createFixture()
    f.editor.commands.setNodeSelection(FIGURE_POSITION)
    await f.app.run('figure.addCaption')
    expect(f.editor.state.selection.$from.parent.type.name).toBe('figureCaption')
    expect(f.app.describe('figure.addCaption').canRun).toBe(false)
  })

  it('本文の図の画像のクリックで開き、編集中に別の図の画像をクリックすると、前の編集を確定してから開く', async () => {
    const f = await createFixture()
    const clickImage = (position: number): void => {
      const image = f.editor.view.nodeDOM(position)
      const target = image instanceof HTMLElement ? image.querySelector('.tepst-figure__image') : null
      if (!(target instanceof HTMLElement)) throw new TypeError('図の画像の要素が無い')
      // ProseMirror の位置の判定は happy-dom で動かないので、図の位置に当たったことにする
      const locate = vi.spyOn(f.editor.view, 'posAtCoords').mockReturnValue({ pos: position, inside: position })
      target.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, button: 0 }))
      target.dispatchEvent(new MouseEvent('mouseup', { bubbles: true, button: 0 }))
      locate.mockRestore()
    }
    clickImage(FIGURE_POSITION)
    expect(f.app.state.getSnapshot().figureEditing?.initialWidth).toBe('30%')
    await f.app.run('figure.edit', { percent: '20' }, false)
    clickImage(KEPT_FIGURE_POSITION)
    expect(f.app.state.getSnapshot().figureEditing?.initialWidth).toBe('80mm')
    expect((await f.saveFigures())?.[0]).toMatchObject({ width: '20%' })
  })
})
