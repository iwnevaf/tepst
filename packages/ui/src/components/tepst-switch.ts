// 初版: Antigravity / Gemini 4 Neon / 2026-11-20 (#133)
//
// TepstSwitch の公開する型。素の TypeScript は `.vue` の中の型を読めないので、`.ts` に置く（#25）。

import type { TepstComponent } from './tepst-component'

export interface TepstSwitchProps {
  /** オン / オフ（`v-model`） */
  readonly modelValue: boolean
  /** 切り替え項目の名前 */
  readonly label: string
  /** 操作を無効にするか */
  readonly disabled?: boolean
}

export interface TepstSwitchEmits {
  'update:modelValue': [value: boolean]
}

/** `@tepst/ui` が公開する TepstSwitch の型 */
export type TepstSwitchComponent = TepstComponent<TepstSwitchProps, TepstSwitchEmits>
