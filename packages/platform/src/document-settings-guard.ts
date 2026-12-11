// 初版: Claude Code / Sonnet 5.5 / 2026-11-23 (#353)

import type { DocumentSettings } from './generated/DocumentSettings'

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

const isString = (value: unknown): value is string => typeof value === 'string'

/** 既知のキーだけを持つか。Rust の `DocumentSettings` は `deny_unknown_fields` なので、余分なキーは読み込みに失敗する */
const hasOnlyKeys = (value: Record<string, unknown>, keys: readonly string[]): boolean =>
  Object.keys(value).every((key) => keys.includes(key))

const isStringArray = (value: unknown): value is string[] => Array.isArray(value) && value.every(isString)

/**
 * 値が `DocumentSettings` の構造（キーと型）を持つか。未知のキーも誤りとする。
 * 保存された設定ファイルなど信頼できない入力を、エンジンに渡せる形かだけ確かめる。
 * 値の意味（用紙名・単位など）の検査は app-core の `isValidDocumentSettings` が行う。
 */
export const isDocumentSettingsShape = (value: unknown): value is DocumentSettings => {
  if (!isRecord(value)) return false
  const { page, text, heading, math, template, plugins } = value
  if (!isRecord(page) || !isRecord(text) || !isRecord(heading) || !isRecord(math)) return false
  const { margin } = page
  if (!isRecord(margin)) return false
  if (
    !hasOnlyKeys(value, ['page', 'text', 'heading', 'math', 'template', 'plugins']) ||
    !hasOnlyKeys(page, ['paper', 'orientation', 'margin', 'columns']) ||
    !hasOnlyKeys(margin, ['top', 'bottom', 'left', 'right']) ||
    !hasOnlyKeys(text, ['font', 'size', 'lang', 'leading', 'justify', 'firstLineIndent']) ||
    !hasOnlyKeys(heading, ['numbering']) ||
    !hasOnlyKeys(math, ['trailingPunctuation'])
  ) {
    return false
  }
  return (
    isString(page.paper) &&
    (page.orientation === 'portrait' || page.orientation === 'landscape') &&
    isString(margin.top) &&
    isString(margin.bottom) &&
    isString(margin.left) &&
    isString(margin.right) &&
    typeof page.columns === 'number' &&
    Number.isInteger(page.columns) &&
    page.columns >= 1 &&
    isStringArray(text.font) &&
    isString(text.size) &&
    isString(text.lang) &&
    isString(text.leading) &&
    typeof text.justify === 'boolean' &&
    (text.firstLineIndent === undefined || isString(text.firstLineIndent)) &&
    (heading.numbering === undefined || isString(heading.numbering)) &&
    isStringArray(math.trailingPunctuation) &&
    isString(template) &&
    Array.isArray(plugins) &&
    plugins.every(
      (plugin) =>
        isRecord(plugin) && hasOnlyKeys(plugin, ['id', 'version']) && isString(plugin.id) && isString(plugin.version),
    )
  )
}
