// 初版: Claude Code / claude-opus-5-5 / 2026-10-31 (#25)
//
// AppApi と Vue のつなぎ（ADR-0002 の状態管理の方針）。Vue に依存する処理はここに小さく置く。

import { inject, onScopeDispose, provide, shallowRef, watch } from 'vue'

import type { ActionId, ActionInfo, AppApi, AppState } from '@tepst/app-core'
import type { App, InjectionKey, ShallowRef } from 'vue'

type AppStateRef = Readonly<ShallowRef<AppState>>

const APP_API_KEY: InjectionKey<AppApi> = Symbol('AppApi')
const APP_STATE_KEY: InjectionKey<AppStateRef> = Symbol('AppState')

export const provideAppApi = (vueApp: App, app: AppApi): void => {
  vueApp.provide(APP_API_KEY, app)
}

export const useAppApi = (): AppApi => {
  const app = inject(APP_API_KEY)
  if (app === undefined) {
    throw new Error('AppApi がありません。bootstrap() の下でだけ使える')
  }
  return app
}

/**
 * `AppApi.state` を購読して `shallowRef` に写し、子孫の部品に渡す。
 * 購読が画面の数だけ増えないように、ルートの部品で 1 回だけ呼ぶ。
 */
export const provideAppState = (): AppStateRef => {
  const app = useAppApi()
  const state = shallowRef(app.state.getSnapshot())
  const unsubscribe = app.state.subscribe(() => {
    state.value = app.state.getSnapshot()
  })
  onScopeDispose(unsubscribe)
  provide(APP_STATE_KEY, state)
  return state
}

/** アプリ全体の状態。読むだけで、変更は `AppApi.run()` で依頼する */
export const useAppState = (): AppStateRef => {
  const state = inject(APP_STATE_KEY)
  if (state === undefined) {
    throw new Error('AppState がありません。ルートの部品で provideAppState() を呼ぶ')
  }
  return state
}

/** Action の表示の情報。実行できるかは状態で変わるので、状態が替わるたびに取り直す */
export const useActionInfo = (id: ActionId): Readonly<ShallowRef<ActionInfo>> => {
  const app = useAppApi()
  const info = shallowRef(app.describe(id))
  watch(useAppState(), () => {
    info.value = app.describe(id)
  })
  return info
}
