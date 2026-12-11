<!-- 初版: Claude Code / Opus 5.5 / 2026-12-11 (開発リポジトリ#625) -->

# ADR-0014: サンドボックスを有効にできない環境では、Linux 版は警告して起動する

- 状態: **提案中**（iwnevaf がマージした時点で承認とする）
- 日付: 2026-12-11
- 結論の Issue: （開発リポジトリ#628）（iwnevaf 決定 / 2026-12-11 / 会話）
- 関係: [02 §8](../02_architecture.md) の 7 に例外を足す。[01 §7](../01_requirements.md) の Q-25。きっかけは （開発リポジトリ#625）

## 背景

- 02 §8 の 7 は、Electron の `sandbox: true` を維持することを求める。
- Ubuntu 24.04 以降は、既定で非特権のユーザー名前空間を AppArmor で制限する（`kernel.apparmor_restrict_unprivileged_userns = 1`）。この環境では、Chromium のサンドボックスを有効にできない。
- electron-builder 26.18.0 の AppImage の `AppRun` は、`unshare -Ur true` が失敗すると `--no-sandbox` を足して起動する。これを止める設定は無い。`--no-sandbox` を付けないと、Chromium は画面に何も出さずに終了する。AppImage は `nosuid` でマウントされるので、`chrome-sandbox` の setuid も使えない（[07 §4.1](../07_build_and_release.md)）。
- そのため、Ubuntu の既定の設定では、AppImage はサンドボックスを無効にして起動し、ユーザーはそれに気づけなかった（開発リポジトリ#625）。

検討した案（開発リポジトリ#628）:

| 案 | 内容 | 長所 | 短所 |
|---|---|---|---|
| A | 起動せず、案内を出す | 02 §8 の 7 を例外なく守れる | Ubuntu の既定の設定では、管理者の作業をしないと AppImage を使えない |
| B | 警告して起動する | 使える。無効であることにユーザーが気づける | サンドボックスは無効のまま。02 §8 の 7 に例外が要る |
| C | 今のまま、リリースノートに書くだけ | 作業が無い | アプリの中では気づけない |
| D | Ubuntu 向けに `.deb` を足す（A・B と組み合わせる） | `.deb` のインストールスクリプトが AppArmor のプロファイルを入れるので、サンドボックスを保ったまま動く見込み | 配布物と公開の手順が増える。実機の確認が要る |
| E | `AppRun` を書き換える | — | 画面に何も出ずに落ちる。electron-builder を上げるたびに直す |

## 決定

iwnevaf の決定（iwnevaf 決定 / 2026-12-11 / 会話、開発リポジトリ#628）:

1. **初期リリースは B。** Electron 版は、`--no-sandbox` で起動したことを検出したら、起動を続けたうえで警告を出す。
2. **今後は D。** Ubuntu 向けに `.deb` を足し、サンドボックスを保ったまま動く配布物を用意する。初期リリースはこれを待たない。

実装の詳細（エージェントの提案 / 2026-12-11 / PR 開発リポジトリ#629）:

- main が `app.commandLine.hasSwitch('no-sandbox')` を見て、`PlatformApi.isSandboxDisabled()`（Electron 版だけが提供）で返す。`app-core` が起動時に 1 回だけ問い合わせ、`true` なら警告のトースト（`sandboxDisabled`）を出す。文言は画面の文言の表（`notification.sandboxDisabled`）に置く。検出するのは `--no-sandbox` の有無だけで、付いた理由は分からないので、文言では原因を断定しない（iwnevaf 決定 / 2026-12-11 / 会話、開発リポジトリ#631）。トーストは閉じるまで、文書を切り替えても残す（[04 §5.4](../04_frontend.md)）。
- `webPreferences` の `contextIsolation: true`・`nodeIntegration: false`・`sandbox: true` は変えない。例外は、起動の引数で OS のサンドボックスが無効になる場合だけである。
- AppImage の `.desktop` が既定で付ける `--no-sandbox`（環境によらず無効にする）は外す（`appImage.executableArgs: []`）。
- リリースノートに、ユーザー名前空間が制限された環境ではサンドボックスを無効にして起動し、警告を出すことを書く。

## 結果

- Ubuntu 24.04 以降の既定の設定でも AppImage を使えるが、サンドボックスは無効になる。ユーザーは警告で気づける。
- D（`.deb`）を足したら、警告の文言とリリースノートで `.deb` を案内するかを見直す。
