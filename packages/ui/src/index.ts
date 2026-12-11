// 初版: Claude Code / claude-opus-5-5 / 2026-10-30 (#17)

// eslint-disable-next-line @typescript-eslint/triple-slash-reference -- `*.vue` の shim は import できないので、利用側の素の TypeScript（typescript-eslint）にも効くようにここで参照する
/// <reference path="./vue-shim.d.ts" />

/**
 * @tepst/ui の入口。
 * UI 部品（Material Design 準拠）とデザイントークン。部品ライブラリを使うのはここだけ（ADR-0007）
 *
 * 部品は `.vue` をそのまま再公開せず、型を付けた定数として公開する。素の TypeScript（typescript-eslint）は
 * `.vue` を shim でしか解決できないので、公開する型は `.ts` に書いたものにする。その型が実際の SFC と合っているかは、
 * `.vue` を実際のファイルとして解決する vue-tsc（packages/ui の typecheck）が下の代入で検査する（#25）。
 */

import TepstButtonSfc from './components/TepstButton.vue'
import TepstCommandPaletteSfc from './components/TepstCommandPalette.vue'
import TepstContextMenuSfc from './components/TepstContextMenu.vue'
import TepstDialogSfc from './components/TepstDialog.vue'
import TepstMathSourceEditorSfc from './components/TepstMathSourceEditor.vue'
import TepstMenuBarSfc from './components/TepstMenuBar.vue'
import TepstRawTypstEditorSfc from './components/TepstRawTypstEditor.vue'
import TepstSelectSfc from './components/TepstSelect.vue'
import TepstSwitchSfc from './components/TepstSwitch.vue'
import TepstTextFieldSfc from './components/TepstTextField.vue'
import TepstToastSfc from './components/TepstToast.vue'
import TepstToolbarButtonSfc from './components/TepstToolbarButton.vue'
import TepstToolbarGroupSfc from './components/TepstToolbarGroup.vue'
import TepstToolbarMenuSfc from './components/TepstToolbarMenu.vue'

import type { MathEditor } from './components/math-editor'
import type { TepstButtonComponent } from './components/tepst-button'
import type { TepstCommandPaletteComponent } from './components/tepst-command-palette'
import type { TepstContextMenuComponent } from './components/tepst-context-menu'
import type { TepstDialogComponent } from './components/tepst-dialog'
import type { TepstMathSourceEditorComponent, TepstMathSourceEditorProps } from './components/tepst-math-source-editor'
import type { TepstMenuBarComponent } from './components/tepst-menu-bar'
import type { TepstRawTypstEditorComponent } from './components/tepst-raw-typst-editor'
import type { TepstSelectComponent } from './components/tepst-select'
import type { TepstSwitchComponent } from './components/tepst-switch'
import type { TepstTextFieldComponent } from './components/tepst-text-field'
import type { TepstToastComponent } from './components/tepst-toast'
import type { TepstToolbarButtonComponent } from './components/tepst-toolbar-button'
import type { TepstToolbarGroupComponent } from './components/tepst-toolbar-group'
import type { TepstToolbarMenuComponent } from './components/tepst-toolbar-menu'

/* eslint-disable @typescript-eslint/naming-convention -- Vue の部品は PascalCase で書く（10 §3.2 のコンポーネントの命名） */
export const TepstCommandPalette: TepstCommandPaletteComponent = TepstCommandPaletteSfc
export const TepstButton: TepstButtonComponent = TepstButtonSfc
export const TepstDialog: TepstDialogComponent = TepstDialogSfc
export const TepstMathSourceEditor: TepstMathSourceEditorComponent = TepstMathSourceEditorSfc
export const TepstContextMenu: TepstContextMenuComponent = TepstContextMenuSfc
export type { TepstContextMenuProps } from './components/tepst-context-menu'
export const TepstMenuBar: TepstMenuBarComponent = TepstMenuBarSfc
export const TepstRawTypstEditor: TepstRawTypstEditorComponent = TepstRawTypstEditorSfc
export const TepstSelect: TepstSelectComponent = TepstSelectSfc
export const TepstSwitch: TepstSwitchComponent = TepstSwitchSfc
export const TepstTextField: TepstTextFieldComponent = TepstTextFieldSfc
export const TepstToast: TepstToastComponent = TepstToastSfc
export const TepstToolbarButton: TepstToolbarButtonComponent = TepstToolbarButtonSfc
export const TepstToolbarGroup: TepstToolbarGroupComponent = TepstToolbarGroupSfc
export const TepstToolbarMenu: TepstToolbarMenuComponent = TepstToolbarMenuSfc
/* eslint-enable @typescript-eslint/naming-convention -- 部品の定数はここまで */
export const mathSourceEditor: MathEditor<TepstMathSourceEditorProps> = {
  canOpen: () => true,
  component: TepstMathSourceEditor,
}
export type { MathEdit, MathEditor, MathEditorEmits, MathValue } from './components/math-editor'
export type {
  TepstButtonComponent,
  TepstButtonEmits,
  TepstButtonIcon,
  TepstButtonProps,
  TepstButtonSlots,
  TepstButtonVariant,
} from './components/tepst-button'
export type {
  TepstDialogComponent,
  TepstDialogEmits,
  TepstDialogProps,
  TepstDialogSlots,
} from './components/tepst-dialog'
export type {
  MathSourceEditorLabels,
  MathSourcePreview,
  TepstMathSourceEditorComponent,
  TepstMathSourceEditorEmits,
  TepstMathSourceEditorProps,
} from './components/tepst-math-source-editor'
export type {
  RawTypstEdit,
  RawTypstEditorLabels,
  TepstRawTypstEditorComponent,
  TepstRawTypstEditorEmits,
  TepstRawTypstEditorProps,
} from './components/tepst-raw-typst-editor'
export type {
  TepstSelectComponent,
  TepstSelectEmits,
  TepstSelectOption,
  TepstSelectProps,
} from './components/tepst-select'
export type {
  TepstMenu,
  TepstMenuBarComponent,
  TepstMenuBarEmits,
  TepstMenuBarProps,
  TepstMenuEntry,
} from './components/tepst-menu-bar'
export type { TepstSwitchComponent, TepstSwitchEmits, TepstSwitchProps } from './components/tepst-switch'
export type {
  TepstTextFieldComponent,
  TepstTextFieldEmits,
  TepstTextFieldProps,
  TepstTextFieldType,
} from './components/tepst-text-field'
export type {
  TepstToolbarButtonComponent,
  TepstToolbarButtonEmits,
  TepstToolbarButtonProps,
} from './components/tepst-toolbar-button'
export type {
  TepstToolbarGroupComponent,
  TepstToolbarGroupProps,
  TepstToolbarGroupSlots,
} from './components/tepst-toolbar-group'
export type {
  TepstToolbarMenuComponent,
  TepstToolbarMenuEmits,
  TepstToolbarMenuProps,
} from './components/tepst-toolbar-menu'
export { createTepstUi, TOKEN_STYLE_ID, useTepstThemeClasses } from './plugin'
export type { TepstUiOptions, ThemePreference } from './plugin'
export { COLOR_SCHEMES, SEED_COLOR } from './tokens/color'
export type { ColorMode, ColorRole, ColorScheme } from './tokens/color'
export { colorVarName, cornerVarName, renderTokenCss, SELECTABLE_CLASS, typescaleVarPrefix } from './tokens/css'
export { CORNERS } from './tokens/shape'
export type { CornerName } from './tokens/shape'
export { TYPESCALE, UI_FONT_FAMILY } from './tokens/typography'
export type { Typescale, TypescaleName } from './tokens/typography'

export type {
  PaletteItem,
  TepstCommandPaletteComponent,
  TepstCommandPaletteEmits,
  TepstCommandPaletteProps,
} from './components/tepst-command-palette'
