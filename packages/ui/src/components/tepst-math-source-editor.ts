// 初版: Codex / GPT-6.2 Sol / 2026-11-19 (#283)

import type { MathEditorEmits, MathValue } from './math-editor'
import type { TepstComponent } from './tepst-component'

export type MathSourcePreview =
  | { readonly type: 'pending' }
  | { readonly type: 'rendered'; readonly svg: string }
  | { readonly type: 'failed'; readonly messages: readonly string[] }

export interface MathSourceEditorLabels {
  readonly source: string
  readonly submit: string
  readonly preview: string
  readonly previewPending: string
  readonly previewFailed: string
}

export interface TepstMathSourceEditorProps extends MathValue {
  readonly labels: MathSourceEditorLabels
  readonly submitTooltip?: string
  /** 未取得の結果は渡さない。入力の直後に直前の結果を残すかは親が決める（04 §4.4） */
  readonly preview?: MathSourcePreview
}

export type TepstMathSourceEditorEmits = MathEditorEmits
export type TepstMathSourceEditorComponent = TepstComponent<TepstMathSourceEditorProps, TepstMathSourceEditorEmits>
