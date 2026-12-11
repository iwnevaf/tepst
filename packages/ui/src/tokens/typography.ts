// 初版: Claude Code / claude-opus-5-5 / 2026-10-30 (#24)

/**
 * タイポグラフィのデザイントークン（Material Design 3 の type scale）。
 * 大きさ・行の高さ・太さ・字間は MD3 の既定値。書体は UI 用で、文書（Typst）のフォントとは別。
 */

/**
 * UI の書体。フォントは同梱せず、OS の書体を使う（同梱フォントは文書用。02 §5 の resources/fonts/）。
 * 和文は各 OS の UI 書体（Windows: Yu Gothic UI・Meiryo、macOS: Hiragino Sans、Linux: Noto Sans CJK JP）に任せる。
 */
export const UI_FONT_FAMILY =
  "system-ui, -apple-system, 'Segoe UI', 'Yu Gothic UI', 'Hiragino Sans', 'Noto Sans CJK JP', 'Noto Sans JP', Meiryo, sans-serif"

/** type scale の名前（MD3 の Display / Headline / Title / Body / Label × Large / Medium / Small） */
export type TypescaleName =
  | 'displayLarge'
  | 'displayMedium'
  | 'displaySmall'
  | 'headlineLarge'
  | 'headlineMedium'
  | 'headlineSmall'
  | 'titleLarge'
  | 'titleMedium'
  | 'titleSmall'
  | 'bodyLarge'
  | 'bodyMedium'
  | 'bodySmall'
  | 'labelLarge'
  | 'labelMedium'
  | 'labelSmall'

/** 1 つの文字スタイル。大きさ・行の高さ・字間は px */
export interface Typescale {
  readonly size: number
  readonly lineHeight: number
  readonly weight: number
  readonly tracking: number
}

const scale = (size: number, lineHeight: number, weight: number, tracking: number): Typescale => ({
  size,
  lineHeight,
  weight,
  tracking,
})

/** MD3 の type scale */
export const TYPESCALE: Readonly<Record<TypescaleName, Typescale>> = {
  displayLarge: scale(57, 64, 400, -0.25),
  displayMedium: scale(45, 52, 400, 0),
  displaySmall: scale(36, 44, 400, 0),
  headlineLarge: scale(32, 40, 400, 0),
  headlineMedium: scale(28, 36, 400, 0),
  headlineSmall: scale(24, 32, 400, 0),
  titleLarge: scale(22, 28, 400, 0),
  titleMedium: scale(16, 24, 500, 0.15),
  titleSmall: scale(14, 20, 500, 0.1),
  bodyLarge: scale(16, 24, 400, 0.5),
  bodyMedium: scale(14, 20, 400, 0.25),
  bodySmall: scale(12, 16, 400, 0.4),
  labelLarge: scale(14, 20, 500, 0.1),
  labelMedium: scale(12, 16, 500, 0.5),
  labelSmall: scale(11, 16, 500, 0.5),
}
