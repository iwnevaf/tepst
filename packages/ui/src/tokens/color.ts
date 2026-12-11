// 初版: Claude Code / claude-opus-5-5 / 2026-10-30 (#24)

/**
 * 色のデザイントークン（Material Design 3 の色の役割）。
 *
 * 値は @material/material-color-utilities 0.4.0 の `SchemeTonalSpot`（MD3 の既定の方式。contrast 0）で、
 * 基調色 {@link SEED_COLOR} から作ったものを書き写している（ライブラリは依存に入れていない）。
 * 基調色を変えるときは、同じ方式で作り直して light・dark の両方を置き換える。
 */

/** 色を作るときに使った基調色（MD3 の baseline と同じ。Tepst の色は未決なので仮の値） */
export const SEED_COLOR = '#6750A4'

/** MD3 の色の役割（Fixed 系は使う場面が来るまで入れない） */
export type ColorRole =
  | 'primary'
  | 'onPrimary'
  | 'primaryContainer'
  | 'onPrimaryContainer'
  | 'inversePrimary'
  | 'secondary'
  | 'onSecondary'
  | 'secondaryContainer'
  | 'onSecondaryContainer'
  | 'tertiary'
  | 'onTertiary'
  | 'tertiaryContainer'
  | 'onTertiaryContainer'
  | 'error'
  | 'onError'
  | 'errorContainer'
  | 'onErrorContainer'
  | 'background'
  | 'onBackground'
  | 'surface'
  | 'onSurface'
  | 'surfaceVariant'
  | 'onSurfaceVariant'
  | 'surfaceDim'
  | 'surfaceBright'
  | 'surfaceContainerLowest'
  | 'surfaceContainerLow'
  | 'surfaceContainer'
  | 'surfaceContainerHigh'
  | 'surfaceContainerHighest'
  | 'inverseSurface'
  | 'inverseOnSurface'
  | 'surfaceTint'
  | 'outline'
  | 'outlineVariant'
  | 'shadow'
  | 'scrim'

/** 1 つの配色（ライトまたはダーク）。値は `#RRGGBB` */
export type ColorScheme = Readonly<Record<ColorRole, string>>

/** ライト / ダーク */
export type ColorMode = 'light' | 'dark'

const LIGHT: ColorScheme = {
  primary: '#65558F',
  onPrimary: '#FFFFFF',
  primaryContainer: '#E9DDFF',
  onPrimaryContainer: '#4D3D75',
  inversePrimary: '#CFBDFE',
  secondary: '#625B71',
  onSecondary: '#FFFFFF',
  secondaryContainer: '#E8DEF8',
  onSecondaryContainer: '#4A4458',
  tertiary: '#7E5260',
  onTertiary: '#FFFFFF',
  tertiaryContainer: '#FFD9E3',
  onTertiaryContainer: '#633B48',
  error: '#BA1A1A',
  onError: '#FFFFFF',
  errorContainer: '#FFDAD6',
  onErrorContainer: '#93000A',
  background: '#FDF7FF',
  onBackground: '#1D1B20',
  surface: '#FDF7FF',
  onSurface: '#1D1B20',
  surfaceVariant: '#E7E0EB',
  onSurfaceVariant: '#49454E',
  surfaceDim: '#DED8E0',
  surfaceBright: '#FDF7FF',
  surfaceContainerLowest: '#FFFFFF',
  surfaceContainerLow: '#F8F2FA',
  surfaceContainer: '#F2ECF4',
  surfaceContainerHigh: '#ECE6EE',
  surfaceContainerHighest: '#E6E0E9',
  inverseSurface: '#322F35',
  inverseOnSurface: '#F5EFF7',
  surfaceTint: '#65558F',
  outline: '#7A757F',
  outlineVariant: '#CAC4CF',
  shadow: '#000000',
  scrim: '#000000',
}

const DARK: ColorScheme = {
  primary: '#CFBDFE',
  onPrimary: '#36275D',
  primaryContainer: '#4D3D75',
  onPrimaryContainer: '#E9DDFF',
  inversePrimary: '#65558F',
  secondary: '#CBC2DB',
  onSecondary: '#332D41',
  secondaryContainer: '#4A4458',
  onSecondaryContainer: '#E8DEF8',
  tertiary: '#EFB8C8',
  onTertiary: '#4A2532',
  tertiaryContainer: '#633B48',
  onTertiaryContainer: '#FFD9E3',
  error: '#FFB4AB',
  onError: '#690005',
  errorContainer: '#93000A',
  onErrorContainer: '#FFDAD6',
  background: '#141218',
  onBackground: '#E6E0E9',
  surface: '#141218',
  onSurface: '#E6E0E9',
  surfaceVariant: '#49454E',
  onSurfaceVariant: '#CAC4CF',
  surfaceDim: '#141218',
  surfaceBright: '#3B383E',
  surfaceContainerLowest: '#0F0D13',
  surfaceContainerLow: '#1D1B20',
  surfaceContainer: '#211F24',
  surfaceContainerHigh: '#2B292F',
  surfaceContainerHighest: '#36343A',
  inverseSurface: '#E6E0E9',
  inverseOnSurface: '#322F35',
  surfaceTint: '#CFBDFE',
  outline: '#948F99',
  outlineVariant: '#49454E',
  shadow: '#000000',
  scrim: '#000000',
}

/** ライト / ダークの配色 */
export const COLOR_SCHEMES: Readonly<Record<ColorMode, ColorScheme>> = { light: LIGHT, dark: DARK }
