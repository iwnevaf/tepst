// 初版: Antigravity / Gemini 4 Neon / 2026-11-20 (#133)
//
// TepstSelect の公開する型。素の TypeScript は `.vue` の中の型を読めないので、`.ts` に置く（#25）。

import type { TepstComponent } from './tepst-component'

export interface TepstSelectOption {
  readonly value: string
  readonly label: string
}

export interface TepstSelectProps {
  /** 選択中の値（`v-model`） */
  readonly modelValue: string
  /** 入力欄の名前 */
  readonly label: string
  /** 選択肢の一覧 */
  readonly options: readonly TepstSelectOption[]
  /** 入力欄の下に出す補足 */
  readonly hint?: string
  /** 入力の誤りを示す文言。指定するとエラー表示になる */
  readonly error?: string | undefined
  /** 操作を無効にするか */
  readonly disabled?: boolean
  /** 表示したときにフォーカスを当てる（図の編集パネルの最初の入力。#494） */
  readonly autofocus?: boolean
}

export interface TepstSelectEmits {
  'update:modelValue': [value: string]
}

/** `@tepst/ui` が公開する TepstSelect の型 */
export type TepstSelectComponent = TepstComponent<TepstSelectProps, TepstSelectEmits>
