// 初版: Claude Code / Opus 5.5 / 2026-12-01 (#485)
import { watch } from 'vue'

export interface OpeningClickGuard {
  readonly handleMousedown: (event: MouseEvent) => void
  readonly handleClick: (event: MouseEvent) => void
}

/**
 * 編集パネルを開いたクリックの続き（ダブルクリックの 2 回目など）を、パネルで受け止める（04 §4.4）。
 * 本文の下端の式をダブルクリックすると、1 回目で開いたパネルがマウスの位置に重なり、2 回目がパネルの余白やボタンに当たる。
 * 既定の動作（フォーカスの移動）を止めて入力欄のフォーカスを保ち、ボタンも動かさない。
 *
 * 続きかどうかは、パネルの中で 1 回目を押していないのに、続けてのクリック（`detail` が 2 以上）が届いたかで見分ける。
 * パネルの中で始めたダブルクリック（入力欄の単語の選択など）と、1 回のクリックは妨げない。
 * `editingTarget` は編集の対象で、替わると（開く・閉じる・別の対象に移る）はじめから見分け直す
 */
export const useOpeningClickGuard = (editingTarget: () => unknown): OpeningClickGuard => {
  let hasPressedInside = false
  let shouldSuppressClick = false

  watch(
    editingTarget,
    () => {
      hasPressedInside = false
      shouldSuppressClick = false
    },
    { flush: 'sync' },
  )

  return {
    handleMousedown: (event) => {
      shouldSuppressClick = false
      if (event.button !== 0) return
      if (event.detail <= 1) hasPressedInside = true
      if (hasPressedInside) return
      shouldSuppressClick = true
      event.preventDefault()
      event.stopPropagation()
    },
    handleClick: (event) => {
      // キーボードで押したボタンの click（`detail` が 0）は妨げない
      if (!shouldSuppressClick || event.detail === 0) return
      event.preventDefault()
      event.stopPropagation()
    },
  }
}
