// 初版: Codex / Sol 6.1 / 2026-11-17 (#136)
import type { TepstComponent } from './tepst-component'

export interface PaletteItem {
  readonly id: string
  readonly label: string
  /** 検索結果に小さく表示する ASCII の名前（Action の ID。#309） */
  readonly name: string
  readonly disabled: boolean
  readonly shortcut?: string
}
export interface TepstCommandPaletteProps {
  readonly open: boolean
  readonly title: string
  readonly searchLabel: string
  readonly emptyLabel: string
  readonly unavailableLabel: string
  readonly closeLabel: string
  readonly items: readonly PaletteItem[]
}
export interface TepstCommandPaletteEmits {
  search: [query: string]
  select: [id: string]
  close: []
}
export type TepstCommandPaletteComponent = TepstComponent<TepstCommandPaletteProps, TepstCommandPaletteEmits>
