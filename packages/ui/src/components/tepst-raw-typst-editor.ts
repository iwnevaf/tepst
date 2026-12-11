// 初版: Antigravity / Gemini 4 Neon / 2026-11-28 (#431)

import type { TepstComponent } from './tepst-component'

export interface RawTypstEdit {
  readonly src: string
  readonly isComposing: boolean
}

export interface RawTypstEditorLabels {
  readonly source: string
  readonly submit: string
}

export interface TepstRawTypstEditorProps {
  readonly src: string
  /** 指定が替わるたびにフォーカスし、範囲があれば元の src の UTF-16 位置で選択する */
  readonly diagnosticSelection?:
    { readonly range: { readonly start: number; readonly end: number } | undefined } | undefined
  readonly labels: RawTypstEditorLabels
  readonly submitTooltip?: string
}

export interface TepstRawTypstEditorEmits {
  edit: [value: RawTypstEdit]
  submit: []
  cancel: []
}

export type TepstRawTypstEditorComponent = TepstComponent<TepstRawTypstEditorProps, TepstRawTypstEditorEmits>
