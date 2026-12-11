// 初版: Claude Code / Sonnet 5.5 / 2026-11-21 (#318)

/**
 * 開発版だけに出す項目の型（04 §5.5）。未実装の項目と、デバッグの項目（処理を持つ。#322）がある。
 * 型だけなので、どこから import してもよい。値の一覧は `dev-placeholders.ts` にあり、各 `apps/*` の入口だけが import する。
 */

import type { EngineVersion, PlatformKind } from '@tepst/platform'

/**
 * メニューの差し込み口（04 §5.6）。本物の Action のメニューの構成（`menu.ts`）の中に置き、未実装の項目をここへ入れる。
 * 名前は本番ビルドにも入るので、未実装の項目の ID や表示名を含めない。
 */
export type MenuSlotId =
  'file.app' | 'edit.clipboard' | 'edit.find' | 'insert.objects' | 'view.window' | 'help.info' | 'help.links' | 'debug'

/** 未実装の項目を置くメニューの位置 */
export interface PlaceholderMenuPlacement {
  /** 差し込み口。同じ差し込み口の項目は、一覧の順に並ぶ */
  readonly slot: MenuSlotId
  /**
   * サブメニューの名前。同じ差し込み口で同じ名前の項目を 1 つのサブメニューにまとめ、最初の項目の位置に置く。
   * 開発者向けで翻訳しない（`label` と同じ）。差し込み口 `debug` はメニューバーの直下なので、トップレベルのメニューの名前になる
   */
  readonly submenu?: string
}

export interface PlaceholderAction {
  /** 項目の ID。接頭辞 `dev.placeholder.` は本番ビルドの検査（`pnpm check:release-bundle`）が目印にする */
  readonly id: `dev.placeholder.${string}`
  /**
   * 画面に出す名前。開発者向けで翻訳しない。i18n のメッセージには入れない
   * （i18n のメッセージは本番の JS に入るため。04 §5.5）。
   */
  readonly label: string
  /** メニューの位置（#319） */
  readonly menu: PlaceholderMenuPlacement
  /**
   * 処理（デバッグの項目。#322）。省略した項目は未実装で、選ぶと「未実装」の警告を通知する。
   * 投げた値は `TepstError` として、操作の失敗の通知（§5.4）に出す
   */
  readonly run?: (context: DevActionContext) => Promise<void>
}

/** 開発版だけの項目の処理に、app-core が渡すもの（04 §5.5） */
export interface DevActionContext {
  /** 実行中のシェル */
  readonly platformKind: PlatformKind
  /** アプリの版（workspace の版。`version:bump` が crate と同じ値にそろえる） */
  readonly appVersion: string
  /** アプリのビルド識別子（開発版でのみ `__TEPST_BUILD_ID__` を渡す）。取得できないときは `undefined` */
  readonly appBuildId?: string | undefined
  /** 開発者向けの文言（翻訳しない）で通知を出す。同じ重大度の通知は最新の 1 件を出す */
  readonly notify: (severity: 'info' | 'warning' | 'error', text: string) => void
  /** エンジンに 1 回問い合わせ、エンジンの版・ビルド識別子と応答までの時間（ミリ秒）を返す。エンジンの失敗は reject する */
  readonly pingEngine: () => Promise<{ engineVersion: EngineVersion; elapsedMs: number }>
}

/** 開発版だけの項目の ID */
export type PlaceholderActionId = PlaceholderAction['id']
