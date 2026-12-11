// 初版: Claude Code / Opus 5.5 / 2026-11-24 (#319)
//
// TepstMenuBar の公開する型。素の TypeScript は `.vue` の中の型を読めないので、`.ts` に置く（#25）。

import type { TepstComponent } from './tepst-component'

/** メニューの項目 */
export type TepstMenuEntry =
  | {
      readonly type: 'item'
      /** 選んだときに `select` で返す ID */
      readonly id: string
      readonly label: string
      /** 表示するショートカット（表示用の文字列。OS に合わせた表記は呼ぶ側が作る） */
      readonly shortcut?: string | undefined
      readonly disabled?: boolean
      /** チェック付きの項目の状態。チェックの無い項目では省略する */
      readonly checked?: boolean | undefined
    }
  | { readonly type: 'separator' }
  | {
      readonly type: 'submenu'
      readonly label: string
      readonly disabled?: boolean
      readonly items: readonly TepstMenuEntry[]
    }

/** トップレベルのメニュー */
export interface TepstMenu {
  readonly label: string
  readonly items: readonly TepstMenuEntry[]
}

export interface TepstMenuBarProps {
  /** メニューバーの読み上げ名 */
  readonly label: string
  readonly menus: readonly TepstMenu[]
}

export interface TepstMenuBarEmits {
  /** 押せる項目を選んだとき */
  select: [id: string]
  /** 開いているトップレベルのメニューを画面が把握するため、番号ごとに開閉を伝える */
  openChange: [index: number, open: boolean]
}

/** `@tepst/ui` が公開する TepstMenuBar の型 */
export type TepstMenuBarComponent = TepstComponent<TepstMenuBarProps, TepstMenuBarEmits>
