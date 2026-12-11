// 初版: Codex / GPT-6.2 Sol / 2026-11-21 (#317)

import type { TepstComponent } from './tepst-component'

interface ToastMessage {
  readonly id: number
  readonly severity: 'info' | 'warning' | 'error'
  readonly text: string
}

export interface TepstToastProps {
  readonly messages: readonly ToastMessage[]
  readonly dismissLabel: (text: string) => string
}

export interface TepstToastEmits {
  dismiss: [id: number]
  restoreFocus: []
}

export type TepstToastComponent = TepstComponent<TepstToastProps, TepstToastEmits>
