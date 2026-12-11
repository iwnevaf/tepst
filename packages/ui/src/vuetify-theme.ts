// 初版: Claude Code / claude-opus-5-5 / 2026-10-30 (#24)

/**
 * デザイントークンから Vuetify の theme の設定を作る（ADR-0002「テーマ」・ADR-0007）。
 * トークンが正本で、Vuetify の色はここで写すだけにする。
 */

import { COLOR_SCHEMES } from './tokens/color'
import { toKebabCase } from './tokens/css'

import type { ColorMode, ColorRole, ColorScheme } from './tokens/color'
import type { ThemeDefinition } from 'vuetify'

/**
 * MD3 の色の役割を、同じ名前の kebab-case で Vuetify の色にする（`primaryContainer` → `primary-container`）。
 * Vuetify の部品の `color` prop には、この名前を渡す。
 *
 * ただし Vuetify 固有の意味を持つ名前は、Vuetify での使われ方に合う MD3 の役割を割り当てる（下の上書き）。
 * そのため MD3 の `surfaceVariant` / `onSurfaceVariant` は Vuetify の色には無い。自前の部品では
 * CSS 変数（`--tepst-sys-color-surface-variant` など）で使う。Vuetify の `color` に渡す必要が出たら、
 * Vuetify の名前と衝突しない別名を付けて足す。
 *
 * - `info`・`success`・`warning` は MD3 に役割が無いので、Vuetify の既定の値のままにしている。
 * - `primary-darken-1`・`secondary-darken-1` は Vuetify の既定のテーマにある名前で、部品からは使われず、
 *   utility class（`bg-primary-darken-1` など）でしか参照されない。Tepst では使わないので割り当てない
 *   （既定の値のまま残る）。
 */
const toVuetifyColors = (scheme: ColorScheme): Record<string, string> => ({
  ...Object.fromEntries(
    (Object.entries(scheme) as [ColorRole, string][]).map(([role, value]) => [toKebabCase(role), value]),
  ),
  // Vuetify は Tooltip・Snackbar・Badge などの背景に `surface-variant` を使う。MD3 ではこれらは inverse surface
  'surface-variant': scheme.inverseSurface,
  'on-surface-variant': scheme.inverseOnSurface,
  // Vuetify が入力欄の背景などに使う、少し濃い面
  'surface-light': scheme.surfaceContainerHighest,
})

const toThemeDefinition = (mode: ColorMode): ThemeDefinition => ({
  dark: mode === 'dark',
  colors: toVuetifyColors(COLOR_SCHEMES[mode]),
})

/** Vuetify の `theme.themes` に渡す値。テーマの名前は Vuetify の既定と同じ `light` / `dark` */
export const createVuetifyThemes = (): Record<ColorMode, ThemeDefinition> => ({
  light: toThemeDefinition('light'),
  dark: toThemeDefinition('dark'),
})
