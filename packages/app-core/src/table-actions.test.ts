// 初版: Claude Code / Opus 5.5 / 2026-11-28 (#382)
// @vitest-environment happy-dom
//
// 表の Action（04 §4.7.8）。どの Action も editor-core の command を呼び、`canRun`・`pressed` もその結果である。
// command の動作そのものは editor-core のテスト（tiptap-table-structure.test.ts など）で確かめる。

import { DEFAULT_APP_SETTINGS } from '@tepst/platform'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { ACTION_IDS, PALETTE_ACTION_IDS } from './action'
import { createAppApi } from './app-api'
import { DEV_PLACEHOLDER_ACTIONS } from './dev-placeholders'
import { buildEditorContextMenu } from './editor-context-menu'
import { buildMenu, menuActionIds } from './menu'
import { SHORTCUT_DEFINITIONS } from './shortcuts'
import { SAMPLE_DOCUMENT } from './test-document'

import type { ActionId } from './action'
import type { Unsubscribe } from './store'
import type {
  BlockNode,
  EngineApi,
  EngineSession,
  OpenedFile,
  PlatformApi,
  TableBlock,
  TepstDocument,
} from '@tepst/platform'

interface TestEditor {
  readonly commands: { readonly setTextSelection: (position: number) => boolean }
}

const isTestEditor = (value: unknown): value is TestEditor =>
  typeof value === 'object' && value !== null && 'commands' in value

/** 04 §4.7.8 の表の Action と、呼ぶ command の対応 */
const TABLE_ACTIONS = [
  ['table.delete', 'deleteTable'],
  ['table.addRowBefore', 'addRowBefore'],
  ['table.addRowAfter', 'addRowAfter'],
  ['table.addColumnBefore', 'addColumnBefore'],
  ['table.addColumnAfter', 'addColumnAfter'],
  ['table.deleteRow', 'deleteRow'],
  ['table.deleteColumn', 'deleteColumn'],
  ['table.mergeCells', 'mergeCells'],
  ['table.splitCell', 'splitCell'],
  ['table.toggleHeaderRow', 'toggleHeaderRow'],
  ['table.toggleHeaderColumn', 'toggleHeaderColumn'],
] as const satisfies readonly (readonly [ActionId, string])[]

const TABLE_ACTION_IDS: readonly ActionId[] = TABLE_ACTIONS.map(([id]) => id)
const ALL_TABLE_ACTION_IDS: readonly ActionId[] = ['insert.table', ...TABLE_ACTION_IDS]

const PARAGRAPH_ID = '019a3000-0000-7000-8000-000000000031'

const cell = (id: string, text: string): TableBlock['rows'][number]['cells'][number] => ({
  id,
  children: [{ type: 'paragraph', id: `p-${id}`, children: [{ type: 'text', text }] }],
})

/** 段落「本文」の後ろに 2 行 2 列の表 */
const DOCUMENT_WITH_TABLE: TepstDocument = {
  ...SAMPLE_DOCUMENT,
  body: [
    { type: 'paragraph', id: PARAGRAPH_ID, children: [{ type: 'text', text: '本文' }] },
    {
      type: 'table',
      id: 'table',
      rows: [
        { id: 'r1', cells: [cell('c11', 'a'), cell('c12', 'b')] },
        { id: 'r2', cells: [cell('c21', 'c'), cell('c22', 'd')] },
      ],
    },
  ],
}

// 段落「本文」は位置 0〜4。表は 4 から始まり、表・行・セル・段落の開始で 1 つずつ進むので、セル a の文字は 8 から
const PARAGRAPH_POSITION = 2
const FIRST_CELL_POSITION = 8

const unmounts: Unsubscribe[] = []

afterEach(() => {
  while (unmounts.length > 0) unmounts.pop()?.()
  document.body.innerHTML = ''
})

const createFixture = async (opened: TepstDocument = DOCUMENT_WITH_TABLE) => {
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
  const saveDocument = vi.fn<PlatformApi['saveDocument']>().mockResolvedValue({ id: 'saved', name: 'saved.tepst' })
  const file: OpenedFile = {
    document: opened,
    handle: { id: 'opaque', name: 'table.tepst' },
    assets: { id: 'assets' },
    signs: { hasBom: false, unmarkedIds: 0, invalidIds: 0, duplicateIds: 0, canonical: 'matched', detected: false },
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
    openDocument: vi.fn<PlatformApi['openDocument']>().mockResolvedValue(file),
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
    onBeforeClose: vi.fn<PlatformApi['onBeforeClose']>().mockReturnValue(() => {}),
  }
  const app = createAppApi(platform, engine)
  const element = document.createElement('div')
  document.body.append(element)
  unmounts.push(app.mountEditor(element))
  await app.run('file.open')
  const editor: unknown = Reflect.get(element.querySelector('.ProseMirror') ?? {}, 'editor')
  if (!isTestEditor(editor)) throw new TypeError('エディタが取り付けられていない')
  /** 保存して、保存した本文を返す */
  const savedBody = async (): Promise<readonly BlockNode[]> => {
    await app.run('file.save')
    return saveDocument.mock.lastCall?.[0].document.body ?? []
  }
  return { app, editor, savedBody }
}

const isTable = (block: BlockNode): block is BlockNode & TableBlock => block.type === 'table'

const tableShape = (body: readonly BlockNode[]): { headerRows: number; rows: number[] } | undefined => {
  const table = body.find(isTable)
  if (table === undefined) return undefined
  return { headerRows: table.headerRows ?? 0, rows: table.rows.map((row) => row.cells.length) }
}

describe('表の Action の登録（04 §4.7.8）', () => {
  it('表の Action を全部登録し、表示名は menu.insert.table・menu.table.* で、既定のショートカットは table.addRowAfter の Mod-Enter だけ（04 §4.7.8）', async () => {
    const { app } = await createFixture()
    for (const id of ALL_TABLE_ACTION_IDS) {
      expect(ACTION_IDS, id).toContain(id)
      expect(PALETTE_ACTION_IDS, id).toContain(id)
      expect(app.describe(id).shortcut, id).toBe(id === 'table.addRowAfter' ? 'Mod-Enter' : undefined)
      expect(SHORTCUT_DEFINITIONS[id], id).toMatchObject({ customizable: true, scope: 'editor' })
    }
    expect(app.describe('insert.table').labelKey).toBe('menu.insert.table')
    for (const id of TABLE_ACTION_IDS) {
      expect(app.describe(id).labelKey, id).toBe(`menu.${id}`)
    }
  })

  it('開発版の未実装の項目から、表の項目を外した', () => {
    expect(DEV_PLACEHOLDER_ACTIONS.filter(({ id }) => id.includes('.table.'))).toEqual([])
  })

  it('メニューの「挿入」に、表のサブメニューとして全部の表の Action を並べる', () => {
    const insert = buildMenu([]).find((menu) => 'labelKey' in menu.label && menu.label.labelKey === 'menu.bar.insert')
    const table = insert?.items.find(
      (item) => item.type === 'submenu' && 'labelKey' in item.label && item.label.labelKey === 'menu.bar.table',
    )
    expect(table?.type).toBe('submenu')
    expect(table !== undefined && table.type === 'submenu' ? menuActionIds(table.items) : []).toEqual([
      'insert.table',
      'table.addRowBefore',
      'table.addRowAfter',
      'table.addColumnBefore',
      'table.addColumnAfter',
      'table.deleteRow',
      'table.deleteColumn',
      'table.toggleHeaderRow',
      'table.toggleHeaderColumn',
      'table.mergeCells',
      'table.splitCell',
      'table.delete',
    ])
  })

  it('本文のコンテキストメニューは、表の中では表の編集の項目を、表の外では表の挿入を出す（04 §5.8）', () => {
    const context = {
      point: { left: 0, top: 0 },
      hasTextSelection: false,
      isMathSelected: false,
      isRawTypstSelected: false,
      isFigureSelected: false,
      isInTable: true,
    }
    expect(buildEditorContextMenu(context, false, () => false).groups[0]).toEqual([
      'table.addRowBefore',
      'table.addRowAfter',
      'table.deleteRow',
      'table.addColumnBefore',
      'table.addColumnAfter',
      'table.deleteColumn',
      'table.toggleHeaderRow',
      'table.toggleHeaderColumn',
      'table.mergeCells',
      'table.splitCell',
      'table.delete',
    ])
    expect(buildEditorContextMenu({ ...context, isInTable: false }, false, () => true).groups).toEqual([
      ['insert.table'],
      ['edit.undo', 'edit.redo'],
    ])
  })
})

describe('表の Action の canRun・pressed', () => {
  it('表の外では、insert.table のほかは実行できない', async () => {
    const { app, editor } = await createFixture()
    editor.commands.setTextSelection(PARAGRAPH_POSITION)
    expect(app.describe('insert.table').canRun).toBe(true)
    for (const id of TABLE_ACTION_IDS) expect(app.describe(id).canRun, id).toBe(false)
  })

  it('表のセルの中では、表の Action が command の結果どおりに実行でき、insert.table は実行できない', async () => {
    const { app, editor } = await createFixture()
    editor.commands.setTextSelection(FIRST_CELL_POSITION)
    expect(app.describe('insert.table').canRun).toBe(false)
    const expected: Record<(typeof TABLE_ACTIONS)[number][0], boolean> = {
      'table.delete': true,
      'table.addRowBefore': true,
      'table.addRowAfter': true,
      'table.addColumnBefore': true,
      'table.addColumnAfter': true,
      'table.deleteRow': true,
      'table.deleteColumn': true,
      // 結合はセルの範囲の選択だけ、分割は結合したセルだけ（04 §4.7.6）
      'table.mergeCells': false,
      'table.splitCell': false,
      'table.toggleHeaderRow': true,
      'table.toggleHeaderColumn': true,
    }
    for (const [id] of TABLE_ACTIONS) expect(app.describe(id).canRun, id).toBe(expected[id])
  })

  it('pressed は見出し行・見出し列の切り替えだけが持ち、ほかの表の Action は持たない', async () => {
    const { app, editor } = await createFixture()
    editor.commands.setTextSelection(FIRST_CELL_POSITION)
    expect(app.describe('table.toggleHeaderRow').pressed).toBe(false)
    expect(app.describe('table.toggleHeaderColumn').pressed).toBe(false)
    for (const id of ALL_TABLE_ACTION_IDS.filter((id) => !id.startsWith('table.toggleHeader'))) {
      expect(app.describe(id).pressed, id).toBeUndefined()
    }

    await app.run('table.toggleHeaderRow')
    expect(app.describe('table.toggleHeaderRow').pressed).toBe(true)
    expect(app.describe('table.toggleHeaderColumn').pressed).toBe(false)
  })

  it('エディタを取り付ける前は、どれも実行できない', () => {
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
        getSettings: vi.fn<PlatformApi['getSettings']>().mockResolvedValue({ ...DEFAULT_APP_SETTINGS }),
        setSettings: vi.fn(),
        setWindowTitle: vi.fn(),
        requestClose: vi.fn(),
        onBeforeClose: vi.fn<PlatformApi['onBeforeClose']>().mockReturnValue(() => {}),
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
        recentFiles: vi.fn<PlatformApi['recentFiles']>().mockResolvedValue([]),
        openRecentFile: vi.fn(),
      },
      {
        openDocument: vi.fn(),
        writeDocument: vi.fn(),
        open: vi.fn(),
        openMathRenderer: vi.fn(),
        checkMath: vi.fn(),
        engineVersion: vi.fn(),
      },
    )
    for (const id of ALL_TABLE_ACTION_IDS) expect(app.describe(id).canRun, id).toBe(false)
  })
})

describe('表の Action の実行', () => {
  it('insert.table は、大きさを省略すると見出し行 1 行の 3 行 3 列の表を入れる', async () => {
    const { app, editor, savedBody } = await createFixture()
    editor.commands.setTextSelection(PARAGRAPH_POSITION)
    await app.run('insert.table')
    // 文の途中なので段落を分ける。挿入した表は 2 つ目のブロック
    const body = await savedBody()
    expect(body.map((block) => block.type)).toEqual(['paragraph', 'table', 'paragraph', 'table'])
    expect(tableShape(body)).toEqual({ headerRows: 1, rows: [3, 3, 3] })
  })

  it('insert.table は、指定した大きさの表を入れる', async () => {
    const { app, editor, savedBody } = await createFixture()
    editor.commands.setTextSelection(PARAGRAPH_POSITION)
    await app.run('insert.table', { rows: 2, columns: 4 })
    expect(tableShape(await savedBody())).toEqual({ headerRows: 1, rows: [4, 4] })
  })

  it('insert.table は、行か列が 1 未満か整数でなければ何もしない（エラーにもしない）', async () => {
    const { app, editor } = await createFixture()
    editor.commands.setTextSelection(PARAGRAPH_POSITION)
    await app.run('insert.table', { rows: 0, columns: 3 })
    await app.run('insert.table', { rows: 2, columns: 1.5 })
    expect(app.state.getSnapshot().document).toMatchObject({ isDirty: false, canUndo: false })
    expect(app.state.getSnapshot().notifications).toEqual([])
  })

  it.each([
    ['table.addRowAfter', { headerRows: 0, rows: [2, 2, 2] }],
    ['table.addColumnAfter', { headerRows: 0, rows: [3, 3] }],
    ['table.deleteRow', { headerRows: 0, rows: [2] }],
    ['table.deleteColumn', { headerRows: 0, rows: [1, 1] }],
    ['table.toggleHeaderRow', { headerRows: 1, rows: [2, 2] }],
  ] as const)('%s は、対応する command で表を変える', async (id, shape) => {
    const { app, editor, savedBody } = await createFixture()
    editor.commands.setTextSelection(FIRST_CELL_POSITION)
    await app.run(id)
    expect(tableShape(await savedBody())).toEqual(shape)
    expect(app.state.getSnapshot().document.canUndo).toBe(true)
  })

  it('table.delete は表を消す', async () => {
    const { app, editor, savedBody } = await createFixture()
    editor.commands.setTextSelection(FIRST_CELL_POSITION)
    await app.run('table.delete')
    expect(tableShape(await savedBody())).toBeUndefined()
  })

  it('表の外で表の Action を実行しても、何もしない', async () => {
    const { app, editor } = await createFixture()
    editor.commands.setTextSelection(PARAGRAPH_POSITION)
    for (const id of TABLE_ACTION_IDS) await app.run(id)
    expect(app.state.getSnapshot().document).toMatchObject({ isDirty: false, canUndo: false })
  })

  it('本番版のメニューと開発版のメニューで、表の Action の並びが同じ', () => {
    const production = buildMenu([]).flatMap((menu) => menuActionIds(menu.items))
    const development = buildMenu(DEV_PLACEHOLDER_ACTIONS).flatMap((menu) => menuActionIds(menu.items))
    expect(production.filter((id) => ALL_TABLE_ACTION_IDS.includes(id))).toEqual(
      development.filter((id) => ALL_TABLE_ACTION_IDS.includes(id)),
    )
  })
})
