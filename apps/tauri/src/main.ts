// 初版: Claude Code / claude-opus-5-5 / 2026-10-31 (#28)

import { bootstrap } from '@tepst/app'
import { createAppApi } from '@tepst/app-core'
import { DEV_PLACEHOLDER_ACTIONS } from '@tepst/app-core/dev-placeholders'

import { createTauriEngine } from './platform/engine'
import { createTauriPlatform } from './platform/platform'

// 未実装の項目は開発版だけに出す。本番ビルドでは定数が false になり、一覧ごと取り除かれる（04 §5.5）
const placeholderActions = __TEPST_DEV_BUILD__ ? DEV_PLACEHOLDER_ACTIONS : []
const appBuildId = __TEPST_DEV_BUILD__ ? (__TEPST_BUILD_ID__ ?? undefined) : undefined

const releasesApiUrl = __TEPST_DEV_BUILD__ ? undefined : __TEPST_RELEASES_API_URL__
bootstrap(
  createAppApi(createTauriPlatform(releasesApiUrl), createTauriEngine(), { placeholderActions, appBuildId }),
  '#app',
)
