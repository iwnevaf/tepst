// 初版: Codex / GPT-6.2 Sol / 2026-11-20 (#298)
import { ACTION_IDS, createAppApi, menuActionIds } from '@tepst/app-core'
import { describe, expect, it, vi } from 'vitest'

import { TOOLBAR_GROUPS } from './toolbar-layout'
import { MESSAGES } from '../i18n/i18n'

import type { ActionId } from '@tepst/app-core'

/**
 * ダイアログ・数式や RawTypst・図の編集部品・組版診断・最近のファイルのメニューが扱う操作。
 * `math.openEditor` / `rawTypst.openEditor` / `figure.openEditor` は要素のクリックと Enter で開くのと同じ操作で、
 * `figure.addCaption` は図の編集パネルにもあり、メニュー・コンテキストメニュー・コマンドパレットから使う（04 §5.6）。
 */
const NOT_TOOLBAR_BUTTONS: readonly ActionId[] = [
  'math.edit',
  'math.openEditor',
  'math.commit',
  'math.cancel',
  'rawTypst.edit',
  'rawTypst.openEditor',
  'rawTypst.openDiagnostic',
  'rawTypst.commit',
  'rawTypst.cancel',
  'figure.openEditor',
  'figure.edit',
  'figure.commit',
  'figure.cancel',
  'figure.addCaption',
  'edit.setLink',
  'format.updateDocumentSettings',
  'format.applyAppDocumentSettings',
  'file.openRecent',
  'view.setWindowTitle',
  'view.setSplitRatio',
  'view.updatePreferences',
  'view.closeDialog',
  'view.closeCommandPalette',
  'file.confirmDiscard',
  'file.confirmRemoveUnusedImages',
  'file.overwriteSameNamePdf',
  'file.exportConflictingPdfAs',
  'notification.dismiss',
]

/** メニューとコマンドパレットに置く補助操作（04 §5.1）。 */
const SECONDARY_ACTIONS: readonly ActionId[] = [
  'file.close',
  'file.removeUnusedImages',
  'file.exportSameNamePdf',
  'edit.toggleBlockquote',
  'edit.alignDefault',
  'edit.unsetLink',
  'edit.toggleMathDisplay',
  'edit.setHardBreak',
  'edit.insertHorizontalRule',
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
  'format.openDocumentSettings',
  'view.zoomIn',
  'view.zoomOut',
  'view.zoomReset',
  'help.about',
]

const lookup = (key: string, messages: (typeof MESSAGES)[keyof typeof MESSAGES]): unknown =>
  key
    .split('.')
    .reduce<unknown>(
      (node, part) => (typeof node === 'object' && node !== null ? Reflect.get(node, part) : undefined),
      messages,
    )

describe('TOOLBAR_GROUPS', () => {
  it('主要な操作を異なるアイコンで 1 回ずつ表示する', () => {
    const actions = TOOLBAR_GROUPS.flatMap((group) => group.actions)
    const ids = actions.map((action) => action.id)
    const excluded = new Set([...NOT_TOOLBAR_BUTTONS, ...SECONDARY_ACTIONS])
    expect(ids.sort()).toEqual(ACTION_IDS.filter((id) => !excluded.has(id)).sort())
    expect(new Set(actions.map((action) => action.icon)).size).toBe(actions.length)
  })

  it('設計書の順にグループと操作を並べる', () => {
    expect(TOOLBAR_GROUPS.map(({ actions }) => actions.map(({ id }) => id))).toEqual([
      ['file.new', 'file.open', 'file.save', 'file.saveAs', 'file.exportPdf'],
      ['edit.undo', 'edit.redo'],
      ['edit.toggleBold', 'edit.toggleItalic', 'edit.toggleUnderline', 'edit.toggleStrike', 'edit.toggleCode'],
      [
        'edit.setParagraph',
        'edit.toggleTitle',
        'edit.toggleHeading1',
        'edit.toggleHeading2',
        'edit.toggleHeading3',
        'edit.toggleCodeBlock',
      ],
      ['edit.toggleBulletList', 'edit.toggleOrderedList'],
      ['edit.alignLeft', 'edit.alignCenter', 'edit.alignRight', 'edit.alignJustify'],
      ['edit.openLinkDialog', 'insert.table', 'insert.image', 'edit.insertPageBreak'],
      ['insert.inlineMath', 'insert.displayMath', 'insert.rawTypst'],
      ['view.togglePreview', 'view.toggleEditingMarks', 'view.openCommandPalette', 'view.openSettings'],
    ])
  })

  it('ツールバーに出す操作とメニューに移した補助操作を、同じ Action としてメニューからたどれる', async () => {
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
        engineVersion: vi.fn(),
        checkMath: vi.fn(),
      },
    )
    const menuIds = app.menu.flatMap(({ items }) => menuActionIds(items))
    expect(menuIds).toEqual(
      expect.arrayContaining([
        ...TOOLBAR_GROUPS.flatMap(({ actions }) => actions.map(({ id }) => id)),
        ...SECONDARY_ACTIONS,
      ]),
    )
    await app.dispose()
  })

  it.each(Object.entries(MESSAGES))('%s でグループの読み上げ名がある', (_, messages) => {
    for (const { labelKey } of TOOLBAR_GROUPS) {
      expect(lookup(labelKey, messages), labelKey).toEqual(expect.stringMatching(/\S/u))
    }
  })
})
