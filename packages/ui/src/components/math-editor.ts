// 初版: Codex / GPT-6.2 Sol / 2026-11-19 (#283)

import type { TepstComponent } from './tepst-component'

/** 数式の入力値。syntax の検証は app-core で行う（04 §4.4） */
export interface MathValue {
  readonly src: string
  readonly syntax: string
}

export interface MathEdit extends MathValue {
  readonly isComposing: boolean
}

export interface MathEditorEmits {
  /** ユーザーによる編集と、その IME 変換の確定を知らせる */
  edit: [value: MathEdit]
  submit: []
  cancel: []
}

export interface MathEditor<Props extends MathValue = MathValue> {
  readonly canOpen: (value: MathValue) => boolean
  readonly component: TepstComponent<Props, MathEditorEmits>
}
