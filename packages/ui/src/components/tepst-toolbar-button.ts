// 初版: Claude Code / Opus 5.5 / 2026-11-16 (#114)
//
// TepstToolbarButton の公開する型。素の TypeScript は `.vue` の中の型を読めないので、`.ts` に置く（#25）。

import type { TepstButtonIcon } from './tepst-button'
import type { TepstComponent } from './tepst-component'

export interface TepstToolbarButtonProps {
  /** 読み上げとツールチップに使うボタンの名前 */
  readonly label: string
  readonly icon: TepstButtonIcon
  /** 乗せたときに出す補足（ショートカットなど）。省略すると名前を出す */
  readonly tooltip?: string
  /** 押せなくする */
  readonly disabled?: boolean
  /** トグルの現在の状態 */
  readonly pressed?: boolean | undefined
}

export interface TepstToolbarButtonEmits {
  /** 押されたとき（disabled のときは発生しない） */
  click: []
}

/** `@tepst/ui` が公開する TepstToolbarButton の型 */
export type TepstToolbarButtonComponent = TepstComponent<TepstToolbarButtonProps, TepstToolbarButtonEmits>
