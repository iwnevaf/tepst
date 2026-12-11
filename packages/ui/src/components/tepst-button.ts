// 初版: Claude Code / claude-opus-5-5 / 2026-10-31 (#25)
//
// TepstButton の公開する型。素の TypeScript は `.vue` の中の型を読めないので、`.ts` に置く（#25）。

import type { BUTTON_ICONS } from './button-icons'
import type { TepstComponent } from './tepst-component'

/** MD3 のボタンの種類（Elevated は使う場面が来るまで入れない） */
export type TepstButtonVariant = 'filled' | 'tonal' | 'outlined' | 'text'

export type TepstButtonIcon = keyof typeof BUTTON_ICONS

export interface TepstButtonProps {
  /** ボタンの種類。省略すると `filled` */
  readonly variant?: TepstButtonVariant
  /** 押せなくする */
  readonly disabled?: boolean
  /** アイコンのみを表示するときの種類と読み上げ名 */
  readonly icon?: { readonly name: TepstButtonIcon; readonly label: string } | undefined
  /** ホバーとキーボードフォーカスで表示する文言。省略するとアイコンの読み上げ名を使う */
  readonly tooltip?: string | undefined
  /** ツールバー内に並べるボタン */
  readonly toolbar?: boolean
  /** トグルの現在の状態。通常のボタンでは省略する */
  readonly pressed?: boolean | undefined
  /** メニューの起点として参照する場合に付ける ID */
  readonly id?: string
  /** 読み上げに使う補足説明の ID */
  readonly describedBy?: string
  /** 本文や診断など、テキストと同じ行に表示する */
  readonly inline?: boolean
}

export interface TepstButtonEmits {
  /** 押されたとき（disabled のときは発生しない） */
  click: []
}

export interface TepstButtonSlots {
  /** ボタンの文言 */
  default?: () => unknown
}

/** `@tepst/ui` が公開する TepstButton の型 */
export type TepstButtonComponent = TepstComponent<TepstButtonProps, TepstButtonEmits, TepstButtonSlots>
