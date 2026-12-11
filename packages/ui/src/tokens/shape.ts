// 初版: Claude Code / claude-opus-5-5 / 2026-10-30 (#24)

/** 形のデザイントークン（Material Design 3 の corner。値は MD3 の既定値） */

/** 角の丸みの段階 */
export type CornerName = 'none' | 'extraSmall' | 'small' | 'medium' | 'large' | 'extraLarge' | 'full'

/** 角の丸み（CSS の長さ） */
export const CORNERS: Readonly<Record<CornerName, string>> = {
  none: '0',
  extraSmall: '4px',
  small: '8px',
  medium: '12px',
  large: '16px',
  extraLarge: '28px',
  full: '9999px',
}
