// 初版: Codex / 不明 / 2026-11-27 (#305)

import type { TepstComponent } from './tepst-component'
import type { TepstMenuEntry } from './tepst-menu-bar'

export interface TepstContextMenuProps {
  readonly label: string
  readonly position: readonly [number, number] | null
  readonly items: readonly Extract<TepstMenuEntry, { type: 'item' | 'separator' }>[]
}

export interface TepstContextMenuEmits {
  select: [id: string]
  close: []
}

export type TepstContextMenuComponent = TepstComponent<TepstContextMenuProps, TepstContextMenuEmits>
