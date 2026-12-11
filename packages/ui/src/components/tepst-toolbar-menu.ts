// 初版: Codex / GPT-6.2 Sol / 2026-11-20 (#298)

import type { TepstButtonIcon } from './tepst-button'
import type { TepstComponent } from './tepst-component'

export interface TepstToolbarMenuProps {
  readonly label: string
  readonly icon: TepstButtonIcon
  readonly items: readonly { readonly id: string; readonly label: string }[]
  readonly disabled?: boolean
}

export interface TepstToolbarMenuEmits {
  select: [id: string]
  openChange: [open: boolean]
}

export type TepstToolbarMenuComponent = TepstComponent<TepstToolbarMenuProps, TepstToolbarMenuEmits>
