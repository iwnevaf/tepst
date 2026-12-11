// 初版: Claude Code / Opus 5.5 / 2026-11-16 (#114)
//
// TepstTextField の公開する型。素の TypeScript は `.vue` の中の型を読めないので、`.ts` に置く（#25）。

import type { TepstComponent } from './tepst-component'

/** 入力の種類。`url`・`number` はモバイルのキーボードを入力に合わせる（値の検査はしない） */
export type TepstTextFieldType = 'text' | 'url' | 'number'

export interface TepstTextFieldProps {
  /** 入力された文字列（`v-model`） */
  readonly modelValue: string
  /** 入力欄の名前 */
  readonly label: string
  /** 省略すると `text` */
  readonly type?: TepstTextFieldType
  /** 入力欄の下に出す補足 */
  readonly hint?: string
  /** 入力の誤りを示す文言。指定するとエラー表示になる */
  readonly error?: string | undefined
  /** 表示したときにフォーカスを当てる */
  readonly autofocus?: boolean
}

export interface TepstTextFieldEmits {
  'update:modelValue': [value: string]
  /** Enter を押したとき（IME の変換の確定の Enter では発生しない） */
  submit: []
}

/** `@tepst/ui` が公開する TepstTextField の型 */
export type TepstTextFieldComponent = TepstComponent<TepstTextFieldProps, TepstTextFieldEmits>
