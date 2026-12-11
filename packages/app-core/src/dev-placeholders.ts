// 初版: Claude Code / Sonnet 5.5 / 2026-11-21 (#318)

import type { DevActionContext, PlaceholderAction } from './placeholder-action'
import type { TepstError } from '@tepst/platform'

/**
 * 開発版だけに出す「未実装の項目」の値の一覧（04 §5.5）。UI の調整のため、実装の前に画面へ置く。
 * このモジュールは `apps/*` の入口（`main.ts`）だけが取り込む（他の import は lint が止める。型は `placeholder-action.ts`）。
 * 入口は、ビルド時の定数が開発版のときだけこの一覧を渡す
 * （`__TEPST_DEV_BUILD__ ? DEV_PLACEHOLDER_ACTIONS : []`）ので、本番ビルドには、この一覧も ID も表示名も入らない。
 * 副作用を持たないこと。
 */

/** 未実装の項目の ID の接頭辞。`pnpm check:release-bundle` が、本番ビルドにこの文字列が無いことを確かめる */
export const DEV_PLACEHOLDER_PREFIX = 'dev.placeholder.'

/** `TepstError` の形を持つ Error（reject には Error を使う。`isTepstError` は `code` と `message` で見分ける） */
class DevError extends Error implements TepstError {
  readonly code: string

  constructor({ code, message }: TepstError) {
    super(message)
    this.code = code
  }
}

const debugAction = (
  name: string,
  label: string,
  run: (context: DevActionContext) => Promise<void>,
): PlaceholderAction => ({
  id: `dev.placeholder.debug.${name}`,
  label,
  menu: { slot: 'debug', submenu: 'デバッグ' },
  run,
})

/** デバッグの項目（#322）。ID は未実装の項目と同じ接頭辞にし、本番ビルドの検査の対象にする */
const DEBUG_ACTIONS: readonly PlaceholderAction[] = [
  // トーストの見本。重大度ごとに 1 件ずつ出るので、3 つを並べて見られる（04 §5.4）
  ...(
    [
      ['toastInfo', 'トーストの見本（情報）', 'info', '情報のトーストの見本です。'],
      ['toastWarning', 'トーストの見本（警告）', 'warning', '警告のトーストの見本です。'],
      [
        'toastError',
        'トーストの見本（エラー）',
        'error',
        'エラーのトーストの見本です。長い文言のときの折り返しも確かめるため、少し長めの文にしています。',
      ],
    ] as const
  ).map(([name, label, severity, text]) =>
    debugAction(name, label, (context) => {
      context.notify(severity, text)
      return Promise.resolve()
    }),
  ),
  // 実行中のエンジンに版とビルド識別子を問い合わせ、アプリと比べる（04 §5.6・#397）
  debugAction('ping', '疎通の確認（ping）', async (context) => {
    const { engineVersion, elapsedMs } = await context.pingEngine()
    const status = (() => {
      if (engineVersion.version !== context.appVersion) return '（アプリの版と不一致）'
      if (context.appBuildId === undefined || engineVersion.buildId === undefined) return '（ビルド未比較）'
      return engineVersion.buildId === context.appBuildId ? '' : '（ビルドが不一致）'
    })()
    const appBuild = context.appBuildId ?? '不明'
    const engineBuild = engineVersion.buildId ?? '不明'
    context.notify(
      'info',
      `ping: シェル ${context.platformKind} / アプリ ${context.appVersion} (${appBuild}) / エンジン ${engineVersion.version} (${engineBuild})${status} / 応答 ${String(Math.round(elapsedMs))} ms`,
    )
  }),
  // 意図的なエラー。TepstError を投げ、app-core の失敗の通知からトーストまでの経路を確かめる。
  // 既定の INTERNAL に落ちていないこと（コードの対応）が分かるよう、IO を使う
  debugAction('throwError', '意図的なエラー', () =>
    Promise.reject(new DevError({ code: 'IO', message: '意図的なエラー（デバッグ）' })),
  ),
]

/**
 * 未実装の項目の一覧。メニューの内容は #319 の iwnevaf 決定（2026-11-21 / 会話）に従う（04 §5.6）。
 * 表示名（`label`）は日本語の文字列をそのまま書く。ID の接頭辞の後ろは、実装したときの Action の ID の案である。
 * 実装したら、この一覧から外して `ActionArgsById` に移し（ID の接頭辞 `dev.placeholder.` は外す）、`menu.ts` の差し込み口の位置に置く。
 */
export const DEV_PLACEHOLDER_ACTIONS: readonly PlaceholderAction[] = [
  // ファイル
  { id: 'dev.placeholder.app.quit', label: '終了', menu: { slot: 'file.app' } },
  // 編集
  { id: 'dev.placeholder.edit.cut', label: '切り取り', menu: { slot: 'edit.clipboard' } },
  { id: 'dev.placeholder.edit.copy', label: 'コピー', menu: { slot: 'edit.clipboard' } },
  { id: 'dev.placeholder.edit.paste', label: '貼り付け', menu: { slot: 'edit.clipboard' } },
  { id: 'dev.placeholder.edit.selectAll', label: 'すべて選択', menu: { slot: 'edit.clipboard' } },
  { id: 'dev.placeholder.edit.find', label: '検索…', menu: { slot: 'edit.find' } },
  { id: 'dev.placeholder.edit.findNext', label: '次を検索', menu: { slot: 'edit.find' } },
  { id: 'dev.placeholder.edit.findPrevious', label: '前を検索', menu: { slot: 'edit.find' } },
  { id: 'dev.placeholder.edit.replace', label: '置換…', menu: { slot: 'edit.find' } },
  // 挿入
  { id: 'dev.placeholder.insert.footnote', label: '脚注', menu: { slot: 'insert.objects' } },
  // 表示
  { id: 'dev.placeholder.view.toggleFullscreen', label: '全画面表示', menu: { slot: 'view.window' } },
  // ヘルプ
  { id: 'dev.placeholder.help.checkUpdate', label: '更新を確認', menu: { slot: 'help.info' } },
  { id: 'dev.placeholder.help.openDocs', label: 'ドキュメント', menu: { slot: 'help.links' } },
  { id: 'dev.placeholder.help.reportIssue', label: '不具合の報告', menu: { slot: 'help.links' } },
  // デバッグ（開発版だけのトップレベルのメニュー。UI の調整と、層をまたぐ配線の確認に使う。04 §5.5・#322）
  ...DEBUG_ACTIONS,
]
