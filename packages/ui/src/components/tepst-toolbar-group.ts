// 初版: Claude Code / Opus 5.5 / 2026-11-16 (#114)
//
// TepstToolbarGroup の公開する型。素の TypeScript は `.vue` の中の型を読めないので、`.ts` に置く（#25）。

import type { TepstComponent } from './tepst-component'

export interface TepstToolbarGroupProps {
  /** グループの名前。ボタンの下に表示し、読み上げの名前にもなる */
  readonly label: string
}

export interface TepstToolbarGroupSlots {
  /** グループのボタン（TepstToolbarButton） */
  default?: () => unknown
}

/** `@tepst/ui` が公開する TepstToolbarGroup の型 */
export type TepstToolbarGroupComponent = TepstComponent<TepstToolbarGroupProps, object, TepstToolbarGroupSlots>
