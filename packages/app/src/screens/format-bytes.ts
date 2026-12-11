// 初版: Claude Code / Opus 5.5 / 2026-12-04 (#503)

/** 文言を引く関数（vue-i18n の `t`） */
type Translate = (key: string, values: Record<string, unknown>) => string

const KIB = 1024
const MIB = 1024 * 1024

/** 数を小数第 1 位に丸める */
const roundOneDecimal = (value: number): number => Math.round(value * 10) / 10

/** 丸めた数を文字にする（`.0` は省く） */
const formatDecimal = (rounded: number): string => (Number.isInteger(rounded) ? String(rounded) : rounded.toFixed(1))

/**
 * バイト数を、画面に出す大きさ（B・KiB・MiB）にする。単位の文言は `unit.bytes` などを引く。
 * 単位は丸めた後の値で選ぶ（MiB の境目のすぐ下を「1024 KiB」にしない）
 */
export const formatBytes = (bytes: number, t: Translate): string => {
  if (bytes < KIB) return t('unit.bytes', { value: String(bytes) })
  const kib = roundOneDecimal(bytes / KIB)
  if (kib < KIB) return t('unit.kibibytes', { value: formatDecimal(kib) })
  return t('unit.mebibytes', { value: formatDecimal(roundOneDecimal(bytes / MIB)) })
}
