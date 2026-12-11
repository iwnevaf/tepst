// 初版: Claude Code / Opus 5.5 / 2026-11-16 (#114)
//
// TepstDialog の公開する型。素の TypeScript は `.vue` の中の型を読めないので、`.ts` に置く（#25）。

import type { TepstComponent } from './tepst-component'

export interface TepstDialogProps {
  /** 開いているか。開閉は呼ぶ側が持つ（AppState。ADR-0007） */
  readonly open: boolean
  /** ダイアログの見出し */
  readonly title: string
  /** 入力項目が多いダイアログ向けに幅を広げる */
  readonly wide?: boolean
}

export interface TepstDialogEmits {
  /** ユーザーが閉じようとしたとき（Esc・外側のクリック）。閉じるのは呼ぶ側（`open` を替える） */
  close: []
}

export interface TepstDialogSlots {
  /** 本文 */
  default?: () => unknown
  /** 下に並べるボタン */
  actions?: () => unknown
}

/** `@tepst/ui` が公開する TepstDialog の型 */
export type TepstDialogComponent = TepstComponent<TepstDialogProps, TepstDialogEmits, TepstDialogSlots>
