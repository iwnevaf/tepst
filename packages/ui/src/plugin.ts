// 初版: Claude Code / claude-opus-5-5 / 2026-10-30 (#24)

/**
 * `@tepst/ui` を Vue のアプリに組み込む。
 *
 * packages/app は Vuetify を import できない（ADR-0007）ので、Vuetify の初期化はここで行い、
 * Vue の Plugin として返す。Vuetify のインスタンスや設定の型は外に出さない。
 *
 * ```ts
 * // packages/app
 * createApp(Root).use(createTepstUi({ theme: 'system' })).mount(element)
 * ```
 */

import 'vuetify/styles'
import { watch } from 'vue'
import { createVuetify, useTheme } from 'vuetify'
import { md3 } from 'vuetify/blueprints'
import { aliases as svgIconAliases } from 'vuetify/iconsets/mdi-svg'

import { renderTokenCss } from './tokens/css'
import { createVuetifyThemes } from './vuetify-theme'

import type { Plugin, Ref } from 'vue'

/** テーマの選び方。`system` は OS の設定（`prefers-color-scheme`）に従う */
export type ThemePreference = 'light' | 'dark' | 'system'

export interface TepstUiOptions {
  /** 最初のテーマ。省略すると `system` */
  readonly theme?: ThemePreference
  /** CSP の nonce。Vuetify のテーマとデザイントークンの `<style>` に付ける */
  readonly cspNonce?: string
}

/** デザイントークンを入れる `<style>` の id */
export const TOKEN_STYLE_ID = 'tepst-tokens'

/** デザイントークンの `<style>` を `<head>` に 1 つだけ入れる */
const injectTokenStyle = (cspNonce: string | undefined): void => {
  if (typeof document === 'undefined' || document.getElementById(TOKEN_STYLE_ID) !== null) {
    return
  }
  const style = document.createElement('style')
  style.id = TOKEN_STYLE_ID
  if (cspNonce !== undefined) {
    style.setAttribute('nonce', cspNonce)
  }
  style.textContent = renderTokenCss()
  document.head.append(style)
}

/** UI 部品を使うための Vue の Plugin を作る。アプリごとに 1 回だけ `app.use()` する */
export const createTepstUi = (options: TepstUiOptions = {}): Plugin => {
  const vuetify = createVuetify({
    // Vuetify の MD3 向けの既定値（部品ごとの variant・rounded など）
    blueprint: md3,
    // 同梱のアイコンを描画し、アイコンフォントの読み込みを不要にする。
    icons: { aliases: svgIconAliases },
    theme: {
      defaultTheme: options.theme ?? 'system',
      themes: createVuetifyThemes(),
      ...(options.cspNonce === undefined ? {} : { cspNonce: options.cspNonce }),
    },
  })
  return {
    install: (app) => {
      app.use(vuetify)
      injectTokenStyle(options.cspNonce)
    },
  }
}

/** アプリのルートに付けるテーマのクラス。HTML の要素からも同じ色のトークンを使えるようにする。 */
export const useTepstThemeClasses = (preference?: () => ThemePreference): Readonly<Ref<string | undefined>> => {
  const theme = useTheme()
  if (preference !== undefined) {
    watch(preference, (name) => void theme.change(name, false), { immediate: true })
  }
  return theme.themeClasses
}
