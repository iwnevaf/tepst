// 初版: Antigravity / Gemini 4 Neon / 2026-11-26 (#307)
//
// キーボードショートカットの正本（#195・#235・#258・#307。04 §1.1・§5.7）。
// すべての Action の既定の割り当て・変更可能性・反応する範囲（scope）をこの 1 か所で定義する。
// 文字入力に近いキー（Enter・Backspace・Delete・矢印・Tab・Shift+Tab・Shift+Enter）は ProseMirror に残す。

import { ACTION_IDS } from './action'

import type { ActionId } from './action'
import type { PlatformApi } from '@tepst/platform'

/**
 * ショートカットが反応する範囲。
 * - `global`: ダイアログ・入力欄の中でも反応を試み、実行できるかは `canRun` に従う（`view.openCommandPalette`）
 * - `app`: ダイアログ・コマンドパレット・本文以外の入力欄の中では実行しない
 * - `editor`: エディタ本文（`.ProseMirror`）内にフォーカスがあり、ダイアログ・コマンドパレットが開いていないときだけ実行する
 * - `editor-native`: ProseMirror が文字入力に近いキーとして処理する。アプリ全体のリスナーは処理しない
 */
export type ShortcutScope = 'global' | 'app' | 'editor' | 'editor-native'

/** 既定のキーのほかに受け付けるキー割り当て（表示には使わない。例: Windows/Linux のやり直し `Mod-y`） */
export interface ShortcutAlias {
  readonly shortcut: string
  /** 指定した環境の表記体系だけで有効にする場合に指定する */
  readonly style?: 'pc' | 'mac'
}

/** Action 1 件分のショートカット定義 */
export interface ShortcutDefinition {
  /** 既定のショートカット（04 §1.1 の `Mod`・`Alt`・`Shift` 順、文字は小文字） */
  readonly defaultShortcut: string | undefined
  /** Web 版で既定と異なるキーを使う場合（`undefined` を明示すると Web では割り当て無しになる） */
  readonly webShortcut?: string | undefined
  /** 表示には使わず入力だけ受け付ける別キー */
  readonly aliases?: readonly ShortcutAlias[]
  /** 将来の設定画面（#135）でユーザーが変更できるか */
  readonly customizable: boolean
  /** アプリ全体のリスナーが処理する範囲 */
  readonly scope: ShortcutScope
  /** Web 版で `canRun` や入力欄の外でブラウザの既定動作を抑止するか */
  readonly suppressDefaultOnWeb?: true
  /** キー長押し（`event.repeat`）で繰り返し実行を許すか */
  readonly allowRepeat?: true
}

/** 実行環境（`tauri`・`electron`・`web`）向けに解決済みのショートカット定義 */
export interface ResolvedShortcut {
  readonly actionId: ActionId
  readonly shortcut: string | undefined
  readonly aliases: readonly ShortcutAlias[]
  readonly customizable: boolean
  readonly scope: ShortcutScope
  readonly shouldSuppressDefault: boolean
  readonly allowRepeat: boolean
}

const internalAction: ShortcutDefinition = {
  defaultShortcut: undefined,
  customizable: false,
  scope: 'app',
}

/** 表の Action。ユーザーが割り当てを変えられ、本文にフォーカスがあるときだけ反応する。既定のキーは割り当てない */
const tableAction: ShortcutDefinition = {
  defaultShortcut: undefined,
  customizable: true,
  scope: 'editor',
}

/**
 * 全 Action のショートカット定義の正本。
 * Action を `ActionArgsById` に足したらここにも必ず 1 件足す（型検査で漏れを防ぐ）。
 */
export const SHORTCUT_DEFINITIONS: Readonly<Record<ActionId, ShortcutDefinition>> = {
  // ファイル
  'file.new': {
    defaultShortcut: 'Mod-n',
    webShortcut: 'Mod-Shift-F2',
    customizable: true,
    scope: 'app',
  },
  'file.open': {
    defaultShortcut: 'Mod-o',
    customizable: true,
    scope: 'app',
    suppressDefaultOnWeb: true,
  },
  'file.openRecent': internalAction,
  'file.save': {
    defaultShortcut: 'Mod-s',
    customizable: true,
    scope: 'app',
    suppressDefaultOnWeb: true,
  },
  'file.saveAs': {
    defaultShortcut: 'Mod-Shift-s',
    customizable: true,
    scope: 'app',
  },
  'file.close': {
    defaultShortcut: 'Mod-w',
    webShortcut: undefined,
    customizable: true,
    scope: 'app',
  },
  'file.confirmDiscard': internalAction,
  'file.removeUnusedImages': {
    defaultShortcut: undefined,
    customizable: true,
    scope: 'app',
  },
  'file.confirmRemoveUnusedImages': internalAction,
  'notification.dismiss': internalAction,
  'file.exportPdf': {
    defaultShortcut: 'Mod-Alt-e',
    customizable: true,
    scope: 'app',
  },
  // Web は Phase 1 では実行できない（capabilities.sameNamePdf が false）ので割り当てない（#556）
  'file.exportSameNamePdf': {
    defaultShortcut: 'Mod-Alt-Shift-e',
    webShortcut: undefined,
    customizable: true,
    scope: 'app',
  },
  'file.overwriteSameNamePdf': internalAction,
  'file.exportConflictingPdfAs': internalAction,

  // 編集（履歴）
  'edit.undo': {
    defaultShortcut: 'Mod-z',
    customizable: true,
    scope: 'editor',
    allowRepeat: true,
  },
  'edit.redo': {
    defaultShortcut: 'Mod-Shift-z',
    aliases: [{ shortcut: 'Mod-y', style: 'pc' }],
    customizable: true,
    scope: 'editor',
    allowRepeat: true,
  },

  // 編集（インライン書式・リンク）
  'edit.toggleBold': {
    defaultShortcut: 'Mod-b',
    customizable: true,
    scope: 'editor',
  },
  'edit.toggleItalic': {
    defaultShortcut: 'Mod-i',
    customizable: true,
    scope: 'editor',
  },
  'edit.toggleUnderline': {
    defaultShortcut: 'Mod-u',
    customizable: true,
    scope: 'editor',
  },
  'edit.toggleStrike': {
    defaultShortcut: 'Mod-Shift-x',
    customizable: true,
    scope: 'editor',
  },
  'edit.toggleCode': {
    defaultShortcut: 'Mod-e',
    customizable: true,
    scope: 'editor',
  },
  'edit.openLinkDialog': {
    defaultShortcut: 'Mod-k',
    customizable: true,
    scope: 'editor',
  },
  'edit.setLink': internalAction,
  'edit.unsetLink': {
    defaultShortcut: undefined,
    customizable: true,
    scope: 'editor',
  },

  // 編集（ブロック・挿入・揃え）
  'edit.setParagraph': {
    defaultShortcut: 'Mod-Alt-0',
    customizable: true,
    scope: 'editor',
  },
  'edit.toggleTitle': {
    defaultShortcut: 'Mod-Alt-t',
    customizable: true,
    scope: 'editor',
  },
  'edit.toggleHeading1': {
    defaultShortcut: 'Mod-Alt-1',
    customizable: true,
    scope: 'editor',
  },
  'edit.toggleHeading2': {
    defaultShortcut: 'Mod-Alt-2',
    customizable: true,
    scope: 'editor',
  },
  'edit.toggleHeading3': {
    defaultShortcut: 'Mod-Alt-3',
    customizable: true,
    scope: 'editor',
  },
  'edit.toggleOrderedList': {
    defaultShortcut: 'Mod-Shift-7',
    customizable: true,
    scope: 'editor',
  },
  'edit.toggleBulletList': {
    defaultShortcut: 'Mod-Shift-8',
    customizable: true,
    scope: 'editor',
  },
  'edit.toggleBlockquote': {
    defaultShortcut: 'Mod-Shift-b',
    customizable: true,
    scope: 'editor',
  },
  'edit.toggleCodeBlock': {
    defaultShortcut: 'Mod-Alt-c',
    customizable: true,
    scope: 'editor',
  },
  'edit.setHardBreak': {
    defaultShortcut: 'Shift-Enter',
    customizable: false,
    scope: 'editor-native',
  },
  'edit.insertHorizontalRule': {
    defaultShortcut: undefined,
    customizable: true,
    scope: 'editor',
  },
  'edit.insertPageBreak': {
    defaultShortcut: undefined,
    customizable: true,
    scope: 'editor',
  },
  'edit.alignLeft': {
    defaultShortcut: undefined,
    customizable: true,
    scope: 'editor',
  },
  'edit.alignCenter': {
    defaultShortcut: undefined,
    customizable: true,
    scope: 'editor',
  },
  'edit.alignRight': {
    defaultShortcut: undefined,
    customizable: true,
    scope: 'editor',
  },
  'edit.alignJustify': {
    defaultShortcut: undefined,
    customizable: true,
    scope: 'editor',
  },
  'edit.alignDefault': {
    defaultShortcut: undefined,
    customizable: true,
    scope: 'editor',
  },

  // 書式（文書設定）
  'format.openDocumentSettings': {
    defaultShortcut: undefined,
    customizable: true,
    scope: 'app',
  },
  'format.updateDocumentSettings': internalAction,
  'format.applyAppDocumentSettings': internalAction,

  // 挿入（数式）・数式操作
  'insert.inlineMath': {
    defaultShortcut: 'Mod-Alt-m',
    customizable: true,
    scope: 'editor',
  },
  'insert.displayMath': {
    defaultShortcut: 'Mod-Alt-Shift-m',
    customizable: true,
    scope: 'editor',
  },
  'insert.rawTypst': {
    defaultShortcut: undefined,
    customizable: true,
    scope: 'editor',
  },
  'insert.image': {
    defaultShortcut: undefined,
    customizable: true,
    scope: 'editor',
  },
  // 表の Action（04 §4.7.8）。既定のキーは table.addRowAfter の Mod-Enter だけ（#384。ほかは衝突や頻度から割り当てない）
  'insert.table': tableAction,
  'table.delete': tableAction,
  'table.addRowBefore': tableAction,
  // Mod-Enter は表の中だけで効く。セルの中のコードブロックでは、先にコードブロックを抜ける規則（Tiptap の Keymap）が当たり、
  // キーが処理済みになるので、画面全体のリスナーには届かない。表の外では実行できない（canRun が false）
  'table.addRowAfter': { ...tableAction, defaultShortcut: 'Mod-Enter' },
  'table.addColumnBefore': tableAction,
  'table.addColumnAfter': tableAction,
  'table.deleteRow': tableAction,
  'table.deleteColumn': tableAction,
  'table.mergeCells': tableAction,
  'table.splitCell': tableAction,
  'table.toggleHeaderRow': tableAction,
  'table.toggleHeaderColumn': tableAction,
  'edit.toggleMathDisplay': {
    defaultShortcut: undefined,
    customizable: true,
    scope: 'editor',
  },
  'math.openEditor': {
    defaultShortcut: undefined,
    customizable: true,
    scope: 'editor',
  },
  'math.edit': internalAction,
  'math.commit': internalAction,
  'math.cancel': internalAction,
  'rawTypst.openEditor': {
    defaultShortcut: undefined,
    customizable: true,
    scope: 'editor',
  },
  'rawTypst.edit': internalAction,
  'rawTypst.openDiagnostic': internalAction,
  'rawTypst.commit': internalAction,
  'rawTypst.cancel': internalAction,
  'figure.openEditor': {
    defaultShortcut: undefined,
    customizable: true,
    scope: 'editor',
  },
  'figure.addCaption': {
    defaultShortcut: undefined,
    customizable: true,
    scope: 'editor',
  },
  'figure.edit': internalAction,
  'figure.commit': internalAction,
  'figure.cancel': internalAction,

  // 表示・設定・ヘルプ
  'view.togglePreview': {
    defaultShortcut: 'Mod-Alt-p',
    customizable: true,
    scope: 'app',
  },
  'view.toggleEditingMarks': {
    defaultShortcut: undefined,
    customizable: true,
    scope: 'app',
  },
  'view.zoomIn': {
    defaultShortcut: 'Mod-+',
    aliases: [{ shortcut: 'Mod-=' }, { shortcut: 'Mod-Shift-+' }],
    customizable: true,
    scope: 'app',
    suppressDefaultOnWeb: true,
    allowRepeat: true,
  },
  'view.zoomOut': {
    defaultShortcut: 'Mod--',
    customizable: true,
    scope: 'app',
    suppressDefaultOnWeb: true,
    allowRepeat: true,
  },
  'view.zoomReset': {
    defaultShortcut: 'Mod-0',
    customizable: true,
    scope: 'app',
    suppressDefaultOnWeb: true,
  },
  'view.openSettings': {
    defaultShortcut: 'Mod-,',
    customizable: true,
    scope: 'app',
  },
  'view.updatePreferences': internalAction,
  'view.setSplitRatio': internalAction,
  'view.openCommandPalette': {
    defaultShortcut: 'Mod-Shift-p',
    customizable: true,
    scope: 'global',
  },
  'view.closeCommandPalette': internalAction,
  'view.closeDialog': internalAction,
  'view.setWindowTitle': internalAction,
  'help.about': {
    defaultShortcut: undefined,
    customizable: true,
    scope: 'app',
  },
}

/** 実行環境に応じたショートカット割り当ての一覧を作る */
export const resolveShortcutBindings = (platformKind: PlatformApi['kind']): readonly ResolvedShortcut[] =>
  ACTION_IDS.map((actionId) => {
    const definition = SHORTCUT_DEFINITIONS[actionId]
    const shortcut =
      platformKind === 'web' && 'webShortcut' in definition ? definition.webShortcut : definition.defaultShortcut
    return {
      actionId,
      shortcut,
      aliases: definition.aliases ?? [],
      customizable: definition.customizable,
      scope: definition.scope,
      shouldSuppressDefault: platformKind === 'web' && definition.suppressDefaultOnWeb === true,
      allowRepeat: definition.allowRepeat === true,
    }
  })
