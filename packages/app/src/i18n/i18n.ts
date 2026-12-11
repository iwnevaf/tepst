// 初版: Claude Code / claude-opus-5-5 / 2026-10-31 (#25)

import { createI18n } from 'vue-i18n'

import en from './en.json'
import ja from './ja.json'

import type { Plugin } from 'vue'

/** 文言の表（10 §4 の `<分類>.<名前>` のキー）。キーの抜けは i18n.test.ts で検査する */
export const MESSAGES = { ja, en }

/**
 * i18n の Vue の Plugin を作る。`legacy: false` は Composition API（`useI18n()`）だけを使うため。
 * 設定の読み込み後は AppRoot が選択された言語を反映する。
 */
export const createAppI18n = (): Plugin =>
  createI18n({ legacy: false, locale: 'ja', fallbackLocale: 'en', messages: MESSAGES })
