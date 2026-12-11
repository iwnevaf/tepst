// 初版: Claude Code / claude-opus-5-5 / 2026-10-31 (#25)

import { createTepstUi } from '@tepst/ui'
import { createApp } from 'vue'

import AppRoot from './AppRoot.vue'
import { provideAppApi } from './bindings/app-api'
import { createAppI18n } from './i18n/i18n'

import type { AppApi } from '@tepst/app-core'

/**
 * 画面を起動して `target` に取り付け、取り外す関数を返す。
 *
 * apps/* は自分の Platform・Engine の実装から `createAppApi(platform, engine)` で AppApi を作り、ここへ渡す。
 * packages/app は `@tepst/platform` を import できないので（02 §8 の 3・ADR-0007）、
 * Platform・Engine を受け取らず AppApi だけを受け取る。
 */
export const bootstrap = (app: AppApi, target: string | Element): (() => void) => {
  const vueApp = createApp(AppRoot)
  vueApp.use(createTepstUi())
  vueApp.use(createAppI18n())
  provideAppApi(vueApp, app)
  vueApp.mount(target)
  return () => {
    vueApp.unmount()
    void app.dispose()
  }
}
