# 07. ビルド・CI・配布

## 1. ツールチェーン

| ツール | バージョン方針 |
|---|---|
| Rust | `rust-toolchain.toml` で stable の具体的な版（例: `1.99.1`）をピン留めする。target に `wasm32-unknown-unknown` を追加。版の更新は PR で行う |
| Node.js | 開発は Node 24（LTS）で行い、`.nvmrc` は `24`。`package.json#engines` は `>=24` とし、上限を付けない。Node 26 で動かすことを妨げる選択（26 で動かない依存・API の採用など）は避ける（ユーザー決定 / 2026-10-30 / 会話） |
| pnpm | `packageManager` フィールドで固定（corepack）。コミット前のフックが `pnpm` を呼ぶので、`corepack enable pnpm` で PATH に置く（ユーザー決定 / 2026-11-01 / 会話）。権限が足りないときは `--install-directory` で PATH の通った場所に入れる |
| wasm-pack / wasm-opt | 版は 0.15.1 に固定する（`cargo binstall wasm-pack@0.15.1`）。wasm-opt は wasm-pack が実行時に取得する |
| 静的解析のツール（npm に無いもの） | 手元で、次の版を入れる（この表が版の正本。2026-11-10 に CI を止めたので、`ci.yml` には無い）。`cargo binstall typos-cli@1.51.1 lychee@0.24.2 cargo-deny@0.20.2 cargo-machete@0.9.2`（または `cargo install --locked`）と、gitleaks v8.30.1（`go install github.com/zricethezav/gitleaks/v8@v8.30.1`・`winget install Gitleaks.Gitleaks` など）。版を上げたら、この表と `scripts/verify-local.ts` の案内を直す。npm で入るもの（knip・markdownlint-cli2・commitlint・lefthook）は devDependency（10 §5） |
| ライセンス一覧の生成ツール | `cargo binstall cargo-about@0.9.3`（または `cargo install --locked cargo-about@0.9.3`）と `license-checker`（devDependency）。`pnpm gen:licenses` で使う（§4） |
| Tauri CLI | `@tauri-apps/cli` 2.x を devDependency に入れる |
| GTK（Linux で Tauri 層を動かすとき） | 下の §1.1 |
| cargo-xwin（任意） | Linux など Windows 以外で、Tauri 層を Windows 向けにクロスで検査するとき（`verify:local` の `tauri` の工程。§3.1）に使う。`cargo binstall cargo-xwin`（または `cargo install --locked cargo-xwin`）と `rustup target add x86_64-pc-windows-msvc`。依存のビルドスクリプトのために clang（`clang-cl`）が要り、初回に Windows の SDK と CRT を Microsoft から取得する（ライセンスへの同意が要る）。入れていなければ、その工程はスキップになり、終了コードに影響しない |
| 開発マシンの設定（任意） | 検証と並行作業を軽くするための設定である（ユーザー決定 / 2026-11-11 / 開発リポジトリ#204、[ADR-0010](adr/0010-verification-scope-and-resources.md)）。**Windows Defender の除外:** `target/`・`node_modules/`・pnpm ストアのディレクトリ（`pnpm store path` で調べる）を、設定の「ウイルスと脅威の防止」の「除外」に追加する（管理者の権限が要る。除外したディレクトリは検査されないので、信頼できるものだけにする）。**WSL を使うとき:** `%UserProfile%\.wslconfig` の `[wsl2]` に `memory=` の上限を書き（値は手元の RAM から決める。並行する worktree の最大 3 つでピーク RAM が 80% 未満になる値を目安にする）、`wsl --shutdown` で反映する。`CARGO_BUILD_JOBS`・worker 数の既定値は （開発リポジトリ#205） で決める |
| electron-builder | devDependency に入れる |

### 1.1 Linux で Tauri 層を動かすとき（GTK）

Tauri 層（`apps/tauri/src-tauri`、crate `tepst-tauri`）は、Linux では WebKitGTK と GTK 3 の開発ライブラリ（`gdk-sys`・`gtk-sys`・`webkit2gtk-sys` が `pkg-config` で探す）を要する。無いと `cargo check -p tepst-tauri` は `The system library gdk-3.0 required by crate gdk-sys was not found` で落ちる。

- **入れる理由:** Windows 版のシェルだが、Linux で開発しているときも、Tauri の GUI（`pnpm dev:tauri`）を実機で起動して確かめたい場合があるため、Linux でも起動できる状態にしておく（ユーザー決定 / 2026-11-12 / 開発リポジトリ#222 のコメント）。
- **検証の範囲には入れない:** GTK を入れても、Linux で Tauri 層のビルドが通ることは**必須にしない**（§3.1）。
- **入れ方:** Tauri の前提パッケージ（Tauri の公式の Prerequisites の Linux の節）と同じものを入れる。Ubuntu 24.04 では、次で `cargo clippy -p tepst-tauri --all-targets --all-features` が通ることを確かめた（2026-11-12、クラウドのコンテナ、開発リポジトリ#222）。ほかのディストリビューションは確かめていない（公式の手順に従う）。停止前の CI（削除済みの `.github/actions/setup-tauri-linux`）は、このうち `libwebkit2gtk-4.1-dev libxdo-dev libssl-dev librsvg2-dev` だけを入れていた。

  ```bash
  # Debian / Ubuntu
  sudo apt-get install -y libwebkit2gtk-4.1-dev build-essential curl wget file libxdo-dev libssl-dev libayatana-appindicator3-dev librsvg2-dev
  # Arch 系（未確認）
  sudo pacman -S --needed webkit2gtk-4.1 base-devel curl wget file openssl appmenu-gtk-module libappindicator-gtk3 librsvg xdotool
  ```

- **クラウドの環境（クラウドで動くエージェントのコンテナなど）:** 環境の setup script に上の `apt-get install` を足すと、クラウドのエージェントも Tauri 層をビルドできる。ただし setup script の変更はユーザーの承認が要るので、ここでは**提案にとどめる**（足すかはユーザーが決める）。足さなくても、クラウドの検証（Tauri 層を除いた `clippy`・`test-rust`）は通る。

## 2. ビルドの流れ

```mermaid
graph LR
    M["tepst-model"] --> TS["ts-rs で TS 型を生成<br/>packages/platform/src/generated"]
    E["crates/*"] --> W["wasm-pack<br/>→ apps/web/src/wasm"]
    E --> N["napi build<br/>→ apps/electron/native"]
    E --> T["tauri build<br/>→ .msi"]
    TS & W --> WEB["vite build (web)"]
    TS & N --> EL["electron-builder --linux<br/>→ AppImage / pkg.tar.zst"]
    TS --> T
```

| スクリプト | 内容 |
|---|---|
| `pnpm dev:web` / `dev:tauri` / `dev:electron` | 各形態の開発モード。開発サーバーのポートは環境変数 `TEPST_DEV_PORT` で変える（複数の作業ツリーで同時に開発サーバーを動かすため）。既定は web 5173・electron 5174・tauri 5175。`dev:tauri` は `scripts/dev-tauri.ts` が `devUrl` を上書きする。使用中のポートなら別のポートへ移らずに失敗する。Electron の開発モードでは、環境変数 `TEPST_DEVTOOLS=1` で開発者ツールを開く（既定のメニューを出さないため。開発リポジトリ#299。製品版では無効）。`dev:web` は最初に `build:wasm`、`dev:electron` は最初に `build:napi` を実行する |
| `pnpm gen:types` | Rust の型から TS の型を生成する（`cargo test -p tepst-model --features ts-export --lib -- ts_export --ignored`。生成のテストは `#[ignore]` にしてあり、普通の `cargo test`（`--all-features` を含む）では生成物を書き換えない。出力先のディレクトリは毎回作り直す。生成物は Git に入れず、ESLint・Prettier の対象から外し、tsc の型検査だけを通す） |
| `pnpm gen:schema` | `document.json` の JSON Schema（`schemas/document.schema.json`）を `tepst-model` の型から生成し、Prettier で整形する（`cargo test -p tepst-model --features json-schema --lib -- schema_export::export_json_schema --ignored`）。生成物は公開するので Git に入れる。型と食い違うと `tepst-model` のテスト（`--all-features`）が失敗する（05 §4.2） |
| `pnpm gen:licenses` | `cargo about`（設定は `about.toml`）・`license-checker`・`resources/fonts/` のライセンスから、第三者ライセンス一覧の JSON（`packages/app-core/src/licenses/third-party-licenses.json`）と配布用のテキスト（`resources/licenses/THIRD-PARTY-LICENSES.txt`）を生成し、Git に入れる（§4）。依存や同梱フォントを更新したとき・リリース前に再実行し、ずれは `pnpm test:scripts`（`scripts/gen-licenses.test.ts`）で検出する |
| `pnpm build:wasm` | wasm-pack の `--target web --profile wasm-release` でビルドし、最適化した成果物を `apps/web/src/wasm/` に出す。wasm-pack は事前に入れておく（§1） |
| `pnpm check:wasm-size` | `pnpm build:wasm` の成果物の無圧縮・gzip -9 のサイズを表示し、gzip 後 10 MB を超えたら警告する（03 §6.1） |
| `pnpm build:napi` | `apps/electron` で `napi build --manifest-path ../../crates/tepst-napi/Cargo.toml --release --output-dir native`。ファイル名を環境によらず `tepst_napi.node` にするため `--platform` は付けない（配布物は環境ごとに別に作るので、1 つの出力先に複数の環境の `.node` を置かない） |
| `pnpm check:release-bundle` | 本番ビルドの成果物に、開発版だけの項目（`dev.placeholder.`）が含まれないことを確かめる。Tauri 版と Electron 版（renderer）の Vite のビルドを本番と開発（`TEPST_DEV_BUILD=1`）で行い、開発版に含まれることも確かめる（04 §5.5。開発リポジトリ#318）。`verify:local` の工程 `release-bundle` で、開発版の仕組みに触れた変更（`dev-placeholders.ts`・`apps/*` の Vite の設定と入口・`scripts/dev-build.ts` など。08 §5.3）と、全部を実行するとき（`pnpm verify:full`。リリース前を含む）に実行する（開発リポジトリ#327） |
| `pnpm build:web` | gen:types → build:wasm → vite build |
| `pnpm build:tauri` | gen:types → `tauri build`。`target/release/bundle/msi/` に `.msi` を作る（開発リポジトリ#141。版の扱いは §4.3） |
| `pnpm build:electron` | gen:types → build:napi → `electron-vite build` |
| `pnpm package:electron` | build:electron → `electron-builder --linux`（AppImage と pkg.tar.zst。§4.1）。Linux で実行する |
| `pnpm test:contract` | 3 ランタイムの契約テスト（08 §2.3）。`cargo test -p tepst-render --test contract` → build:napi → build:wasm → `apps/electron`・`apps/web` の `test:contract`（`vitest.contract.config.ts`）。生成物が要るので `pnpm test` には含めない |
| `pnpm verify:local` | PR の前のローカル検証。CI の必須チェックと同じ一式を実行して、PR 本文に貼る要約を出す（`scripts/verify-local.ts`。08 §5） |
| `pnpm version:bump <版>` | アプリの版を、版を書いているすべての場所（ルートの `Cargo.toml` と `Cargo.lock` の workspace のメンバー、ルートと各パッケージの `package.json`、`tauri.conf.json` の `version` と `bundle.windows.wix.version`）でまとめて変える（`scripts/version-bump.ts`。§5）。`--check` は変えずに、すべての場所がそろっていることを確かめる |
| `pnpm release:notes` | リリースノートの定型の部分（配布物・インストールの注意・アルファ版の注意）を出す（`scripts/release-notes.ts`。§4.5） |

## 3. 検証（CI は停止中）

**PR の検証は、ローカルで `pnpm verify:local` を実行して結果を PR 本文に貼ることを正本とする**（ユーザー決定 / 2026-11-10 / 会話、開発リポジトリ#199。手順は [08 §5](08_testing.md)、判断の記録は [ADR-0009](adr/0009-local-verification-instead-of-ci.md)）。2026-11-10 に GitHub Actions の CI を停止し、ワークフローとアクションを削除した。**12 月以降も CI の停止と現行のローカル検証の運用を継続する**（ユーザー決定 / 2026-11-21 / 会話、開発リポジトリ#144）。ただし、公開用のワークフロー（§4。タグの証跡を照合し、配布物をビルドして公開リポジトリへ出すもの）に限って GitHub Actions を使う（ユーザー決定 / 2026-12-05 / 会話、開発リポジトリ#560、[ADR-0013](adr/0013-public-release-repository.md) の D9）。Actions で動くのは、開発リポジトリの `.github/workflows/publish.yml`（手動で実行する。§4.6）と、そこから呼ぶ `build-release.yml`（§4.5）だけである。どちらも `push`・`pull_request` では起動しない。ほかのワークフローを足して、CI を部分的に戻すことはしない（戻すときは下の手順と ADR-0009 による）。

### 3.1 必須チェックの定義

Electron E2E はローカル検証の `e2e-electron` 工程で実行する（[08 §5.3](08_testing.md#53-pr-に貼る結果)）。Tauri E2E は、フェーズの区切り・リリース前や、必要に応じて Windows のデスクトップセッションで `pnpm test:e2e:tauri` を実行する（[08 §2.4](08_testing.md#24-e2e-シナリオ最低限)）。

CI を止める前の必須チェックは次のとおりで、`pnpm verify:local` はこれと同じ内容を実行する（対応は 08 §5.2）。ただし 2026-11-11 の決裁（開発リポジトリ#204、[ADR-0010](adr/0010-verification-scope-and-resources.md)。提案中）で、PR の前の検証は、変更範囲に応じて工程を選ぶ（`--changed`）ことにした（08 §5.3）。`--changed` と範囲ごとのスクリプト（`pnpm verify:docs` など）は実装済み（開発リポジトリ#220。工程ごとの条件と範囲は 08 §5.3）。範囲選択では、`clippy`・`test-rust` を変更した crate（と依存する crate）の `-p` に、`typecheck`・`test-ts` を変更したパッケージ（と依存するパッケージ）の `--filter` に絞る。`contract`・`e2e-electron` は、条件に当たらなければ PR では実行せず、`main` の全部の検証に回す（開発リポジトリ#435、[ADR-0012](adr/0012-full-verification-on-main.md)。提案中）。全部を実行するとき（`--full`）は、下の表のとおりのコマンドである。必須チェックの定義そのものは変えない。

**Tauri 層の扱い（ユーザー決定 / 2026-11-12 / 開発リポジトリ#222 のコメント）。** CI を止める前の `lint`・`test-rust` は、`--workspace` で Tauri 層（crate `tepst-tauri`）も含め、ubuntu では GTK を入れて検査していた。ローカル検証では、次のとおり変える。

- **`clippy`・`test-rust` から Tauri 層を外す**（`--workspace --exclude tepst-tauri`）。GTK の無い Linux（クラウドのコンテナなど）でも、この 2 工程が通るようにするためである（ADR-0010 D7）。GTK・Tauri 層は、検証の範囲に入れない。
- **Linux で Tauri 層のビルドが通ることは、必須にしない。** Tauri 層は Windows 版のシェルで、Windows でビルドできればよい。GTK が要因で Linux の Tauri のビルドが落ちるようになっても、実害は小さい。
- **Tauri 層は別の工程 `tauri` で、Windows 向けに検証する**（ADR-0010 D5）。
  - Windows: `cargo clippy --locked -p tepst-tauri --all-targets --all-features -- -D warnings && cargo test --locked -p tepst-tauri --all-features`。必須（失敗は終了コード 1）。workspace の工程から外した分を、ここで補う。
  - それ以外（Linux・macOS）: `cargo xwin clippy --locked -p tepst-tauri --target x86_64-pc-windows-msvc --all-targets --all-features -- -D warnings`。cargo-xwin（§1）を入れていなければスキップ（任意。終了コードに影響しない）。入れていて落ちたら失敗にする（Windows 向けのビルドの問題なので）。
  - Windows 実機での確認の目安は、従来どおり 08 §5.4。
- 範囲選択では、Tauri 層か、それが依存する crate（`tepst-model`・`tepst-native`・`tepst-render` と、その依存元）を変えたときに `tauri` を実行する（08 §5.3）。

| ジョブ | 内容 |
|---|---|
| `lint` | `cargo fmt --check`, `cargo clippy --locked --workspace --all-targets --all-features -- -D warnings`（ローカル検証では `--exclude tepst-tauri`。上記）, `pnpm gen:types` → `pnpm lint`、`typos`、`cargo deny --locked check`、`cargo machete`、lychee、commitlint（PR のコミット）、gitleaks。10 §5 |
| `test-rust` | `cargo test --locked --workspace --all-features`（ubuntu・windows。ローカル検証では `--exclude tepst-tauri` にし、Tauri 層は `tauri` の工程で検証する。上記） |
| `wasm-check` | `cargo build --locked -p tepst-model -p tepst-convert -p tepst-render --target wasm32-unknown-unknown` → `pnpm check:wasm-size`（`tepst-wasm` のビルドとサイズ確認） |
| `test-ts` | `pnpm gen:types` → `pnpm typecheck` → `pnpm test` |
| `contract` | `pnpm test:contract`（3 ランタイムで同じ PDF が出ることの確認。08 §2.3） |

### 3.2 リポジトリの設定

- **ルールセットの必須チェック**: ルールセット（開発リポジトリ#13）は `lint`・`test-rust (ubuntu-latest)`・`wasm-check`・`test-ts (node nvmrc)`・`contract` を必須にしている。CI を止めたので、**ユーザーがルールセットの必須チェックを外す必要がある**（リポジトリ設定なのでエージェントは変更できない）。外すまでは、チェックが出ない PR をマージできない。
- **auto-merge**: リポジトリでは有効にしている（ユーザー決定 / 2026-11-01 / 会話）。エージェントは設定しない。**必須チェックを外すと、auto-merge は待つものが無くなり、設定した時点でマージされる**。ユーザーは、ローカル検証の結果とレビューを確かめてから設定する。設定の後に同じアカウントで push すると、そのコミットもマージされる。
- **「ブランチを最新にする」**: 無効にする（ユーザー決定 / 2026-11-02 / 会話、開発リポジトリ#67）。有効だと、並行する PR がマージされるたびに、ほかの PR で `main` の取り込みが要り、auto-merge も止まるためである。2 つの PR の組み合わせで起きる問題は、マージ後の `main` で `pnpm verify:local` を全部実行して見つける。**フェーズの区切りとリリース前は必須**、それ以外は、ユーザーが不安なときに任意で実行する（定期実行は設けない。ユーザー決定 / 2026-11-11 / 開発リポジトリ#204。CI を止めている間は、`main` への push の検証が無い）。
- **cargo-deny の脆弱性の検査**: 新しい脆弱性が公開されると、無関係な PR でも `deny` が落ちる。そのときは依存を上げるか、影響しない理由を書いて `deny.toml` の `ignore` に足す PR を先に出す。
- **Renovate**: 設定は `renovate.json5`。動かすにはリポジトリに Renovate の GitHub App を入れる（リポジトリの設定なので、ユーザーが行う）。GitHub Actions の外で動くので、CI を止めても影響しない。Renovate の PR のコミットは Conventional Commits の形（`chore(deps): ...`）になる。Renovate の PR にも、ユーザーかエージェントが `pnpm verify:local` の結果（`Cargo.lock`・`pnpm-lock.yaml` を変えるので、範囲選択では全部を実行する扱い。08 §5.3）を貼る。製品版の依存（`Cargo.lock`・`pnpm-lock.yaml`・Electron）を更新したときは、`pnpm test:scripts` がライセンス一覧とのずれを検出するので、`pnpm gen:licenses` を実行して生成物も更新する。

## 4. 配布

| 形態 | 成果物 | 備考 |
|---|---|---|
| Windows | `.msi`（Tauri bundler / WiX） | WebView2 は bootstrapper で導入。コード署名はしない（Q-08。ユーザー決定 / 2026-11-19 / 開発リポジトリ#8）。SmartScreen の警告が出るので、Release に「詳細情報」→「実行」の手順を書く |
| Linux | AppImage, `.pkg.tar.zst` | electron-builder の `AppImage` / `pacman` ターゲット（旧版と同じ）。`.deb` / `.rpm` は要望があれば追加 |
| Web | 静的ファイル | ホスティング先は未決（Q-06）。`.wasm` は `application/wasm` で配信し、圧縮（br / gzip）を有効にする |

- **配布先**: GitHub Releases に出す（ユーザー決定 / 2026-11-02 / 会話、開発リポジトリ#97）。公開リポジトリ `iwnevaf/tepst`（Public）を別に作り、そこにソースのスナップショットと Releases を置く。開発リポジトリ（本リポジトリ）は Private のままにする（ユーザー決定 / 2026-12-05 / 会話、開発リポジトリ#560、[ADR-0013](adr/0013-public-release-repository.md)）。
  - 公開リポジトリを更新するのは、本リポジトリの GitHub Actions の bot だけである。`verified/*` のタグを選んで公開用のワークフローを実行し、タグの証跡（`verify:full` の要約の全文）を照合してから、スナップショットと Release の下書きを出す。下書きを公開するのはユーザーである（ADR-0013 の D12。エージェントの提案で、マージで承認）。
  - 公開に出す形は、許可リスト（`private/`）で選び、秘匿情報の検査を通す。公開リポジトリだけで使うファイルは `publish/` に置く（§4.4）。
  - 手順の詳細は §4.4（公開ツリーと検査）・§4.5（配布物のビルド）・§4.6（公開用のワークフロー）に書く。
  - Release の URL を書く箇所は、配布物とアプリの中で 1 か所にまとめる。
- **フォント**: 既定のフォントはアプリに同梱する（`resources/fonts/`）。数式と本文の欧文は XITS、和文は Noto Serif JP・Noto Sans JP の静的版（Regular と Bold）、等幅は DejaVu Sans Mono である（Q-05）。ファイルの一覧・出所・ライセンスは §4.2。XITS の `XITS-OFL.txt`（配布物の `OFL.txt`）は OFL 1.1 で、フォント内部の name テーブルのライセンス文言は古い STIX の文言のままのため、第三者ライセンス一覧では `XITS-OFL.txt` を正本とする（開発リポジトリ#147）。デスクトップは （開発リポジトリ#122） で同梱した（[03 §3.3](03_rust_engine.md)）。Tauri は `tauri.conf.json` の `bundle.resources`、electron-builder は `extraResources` で、`resources/fonts/` をライセンスのファイルごと配布物の `fonts/` に入れる。Web 版は Vite がフォントを別ファイルとして出力し、Worker が起動時に取得する（開発リポジトリ#123）。遅延ロードは Phase 2 で扱う。
- **ライセンス表記**: `pnpm gen:licenses` が `cargo about`（設定は `about.toml`。3 ターゲットを対象にし、`MPL-2.0` を含むライセンス群を一覧へ含める。クレートごとの厳格な許可検査は `deny.toml` で行う）と `license-checker`（全ワークスペースの製品版依存と Electron 本体）で一覧を作り、同梱フォント（§4.2）のライセンスと合わせて `packages/app-core/src/licenses/third-party-licenses.json` と `resources/licenses/THIRD-PARTY-LICENSES.txt` に書き出す（開発リポジトリ#147）。アプリ内では「バージョン情報」ダイアログ（`help.about`）から表示し、配布物には Tauri の `bundle.resources`（`licenses/`）・electron-builder の `extraResources`（`licenses/`）・Web 版ビルドの `THIRD-PARTY-LICENSES.txt` として同梱する。依存（`Cargo.lock`・`pnpm-lock.yaml`・Electron）や同梱フォントを更新したとき、およびリリース前には必ず `pnpm gen:licenses` を再実行する。`pnpm test:scripts`（`scripts/gen-licenses.test.ts`）が `Cargo.lock`・workspace の直接依存・npm 本番依存とのずれを検出する。
- **アップデート**: 新しい版の通知は初期リリースで必須とする（F-14。ユーザー決定 / 2026-11-02 / 会話、開発リポジトリ#97）。アプリ内で更新を完結させることは必須にしない。旧版は Tauri updater と electron-updater を使っていた。自動アップデートを持たせるかは、難易度を見て決める（ユーザー決定 / 2026-11-02 / 会話、開発リポジトリ#9・開発リポジトリ#97）。
- **ファイル関連付け**: `.tepst` のパッケージ形式を関連付ける（F-15）。フォルダ形式はディレクトリなので対象にしない。Windows の MSI は `bundle.fileAssociations` で拡張子を登録する。Linux の pkg.tar.zst は `application/vnd.tepst+zip` の MIME 定義と `MimeType` を宣言したデスクトップエントリをインストールする。起動中の動きは [04 §5](04_frontend.md#5-画面構成) を参照。
- **AppImage の関連付け**: AppImage に MIME 定義と `.desktop` ファイルを同梱する。electron-builder 26.18.0 の AppImage は起動するだけでは関連付けを登録しない。手動で登録する場合は、`--appimage-extract` で展開し、`usr/share/mime/packages/tepst.xml` を `~/.local/share/mime/packages/` に配置する。展開された `.desktop` ファイルは `~/.local/share/applications/` に配置し、`Exec` を AppImage の絶対パスと `%U` に変更する（空白を含むパスの例は `Exec="/home/user/My Apps/Tepst.AppImage" %U`）。`update-mime-database ~/.local/share/mime` と `update-desktop-database ~/.local/share/applications` でデータベースを更新し、ファイルマネージャーで `.tepst` の既定のアプリを必要に応じて選ぶ。仕様は [electron-builder の AppImage ドキュメント](https://www.electron.build/docs/appimage/) を参照。
- （開発リポジトリ#142） では WSL 2 の Ubuntu 24.04 で両方の配布物を作った。pkg.tar.zst のインストールスクリプトが両データベースを更新することを確認した。両配布物の MIME 定義とデスクトップエントリを一時プロファイルに登録し、`gio open` で空白と日本語を含む `.tepst` を開けることを確認した。起動済みのウィンドウへの転送と、破棄確認でキャンセルしたときに編集が残ることも確認した。AppImage の起動には `APPIMAGE_EXTRACT_AND_RUN=1` を使った。

### 4.1 Linux の配布物の作り方（試作 S3、開発リポジトリ#32）

`pnpm package:electron` が `apps/electron/dist/` に AppImage と pkg.tar.zst を作る。設定は `apps/electron/electron-builder.yml`、確かめ方と結果は、開発リポジトリの試作のコード（`prototypes/s3-packaging/`）にある。ビルドは Linux で行う。

- **Linux の依存**: `pacman` のターゲットは `bsdtar`（Ubuntu では `libarchive-tools`）を使う。fpm は electron-builder が取得する。fpm に同梱の Ruby は `libcrypt.so.1` を要求するので、Arch 系のビルド環境には `libxcrypt-compat` が要る。無いと `error while loading shared libraries: libcrypt.so.1` で失敗する。
- **AppImage の実行**: FUSE 2 が要る。Arch 系で `fuse3` しか無いときは `AppImages require FUSE to run` で起動しないので、`fuse2` を入れる。利用者にも関わるので、配布のときに案内する。
- **`.node` の置き場所**: asar の中からは読み込めないので `asarUnpack` で外に出す。Electron が `app.asar.unpacked` へ読み替えるので、[`native.ts`](../apps/electron/src/main/native.ts) のパスは開発時と同じでよい。
- **依存の分類**: `apps/electron` の `@tepst/*` は `devDependencies` に置く。どれも electron-vite がバンドルするので、配布物に `node_modules` は要らない。`dependencies` に置くと、electron-builder が Vuetify などを配布物へ入れる。
- **pacman の依存**: electron-builder の既定の一覧には Arch の公式リポジトリから消えた `http-parser` が含まれ、`pacman -U` が失敗する（2026-11-02 に確認）。そこで `pacman.depends` を明示する。一覧は、実行ファイルの `ldd` の結果から提供元のパッケージを並べたものである。Electron を上げてリンクするライブラリが変わったら見直す。
- **pacman の名前と版**: `packageName` を指定しないと、パッケージ名が `Tepst` になる。版の `-` は `_` に置き換わる（`1.0.0_alpha.0-1`）。
- **`maintainer`**: 指定しないと `author` のメールアドレスを要求される。配布物に個人のメールアドレスを載せないように、名前だけを書く（エージェント決定 / 2026-11-02 / PR 開発リポジトリ#85）。
- **glibc**: Ubuntu 24.04 のコンテナで作った `.node` が要求する glibc は 2.35 以上だった（`objdump -T` で確認）。GitHub Actions の `ubuntu-latest` は版が変わる（PR 開発リポジトリ#85 の時点で 26.04）ので、配布物のビルド（§4.5）では Ubuntu の版を `ubuntu-24.04` に固定した（開発リポジトリ#149）。利用者の環境の glibc は、ビルドした Ubuntu 24.04 の glibc 以上が要る。
- **`productName`**: `electron-builder.yml` ではなく `package.json` に書く。yml だけだと asar の中の `package.json` に入らず、`app.name` と `userData` のパスに npm のパッケージ名が使われる。配布後に変えると `userData` の場所が変わる。
- **実機での確認**: CachyOS / KDE / Wayland で、AppImage と pkg.tar.zst の両方が起動し、本物の保存ダイアログから PDF を保存できた。起動フラグは要らなかった（ユーザーが確認 / 2026-11-02 / 開発リポジトリ#32）。
- **未確認のこと**: AppArmor が有効な Ubuntu 24.04 での AppImage の起動。Ubuntu 24.04 は既定で非特権のユーザー名前空間を AppArmor で制限するので、Electron のサンドボックスが起動を妨げるおそれがある。配布物のビルド（§4.5）では起動を確かめられないので、まっさらな環境での確認（開発リポジトリ#569）で確かめ、起動しなければリリースノート（§5）に回避の手順を書く。

### 4.2 同梱フォント（開発リポジトリ#122）

`resources/fonts/` が正本で、各アプリのビルドで写す（02 §5）。直下のフォントファイルをすべて読むので、フォントでないファイル（ライセンス）も同じ場所に置いてよい（拡張子 `.otf`・`.ttf`・`.otc`・`.ttc` だけを読む。03 §3.3）。第三者ライセンスの一覧（開発リポジトリ#147）は、この表を素材にする。取得日は 2026-11-18。

| ファイル | ファミリ・スタイル | 版（name テーブル） | サイズ（バイト） | SHA-256 |
|---|---|---|---|---|
| `XITS-Regular.otf` | XITS / Regular | 1.302 | 270,632 | `9cd5e6b9bac7647cc714c17d7c9e2e5087f8551cf1bec48a8e753172dbc641b8` |
| `XITS-Bold.otf` | XITS / Bold | 1.302 | 154,292 | `6076d16614af00f81163b6a5886811bbb2db6dee8ee81827212c8029042693de` |
| `XITS-Italic.otf` | XITS / Italic | 1.302 | 116,744 | `c917a8c25a1ee196fff88e6e95fa82f1a18a758563b04dd68bc13acbbe98dc17` |
| `XITS-BoldItalic.otf` | XITS / Bold Italic | 1.302 | 112,820 | `fde9c2628b3cd960fc3b068d4ee491801b64b54f4cdb31921e8b380ccea36018` |
| `XITSMath-Regular.otf` | XITS Math / Regular（MATH テーブルあり） | 1.302 | 548,096 | `3025792adb0b7072ace08bf5726d341de32f2254612ddec6dd98271a8dd29689` |
| `NotoSerifJP-Regular.otf` | Noto Serif JP / Regular | 2.003 | 6,210,492 | `2c9a12dbd4f2408c4610c7ee84a108b62d7236c3775baed618c64d9cb44b2f04` |
| `NotoSerifJP-Bold.otf` | Noto Serif JP / Bold | 2.003 | 6,479,172 | `1e03488a0d5e819f07fcd74f54703a7961ba466d3ae900f8a2a730541e6d4543` |
| `NotoSansJP-Regular.otf` | Noto Sans JP / Regular | 2.004 | 4,533,028 | `dff723ba59d57d136764a04b9b2d03205544f7cd785a711442d6d2d085ac5073` |
| `NotoSansJP-Bold.otf` | Noto Sans JP / Bold | 2.004 | 4,656,448 | `1b0edfb500b73a4fa8a4fcaae1bbbd403994e08e73e3e0da37e70d3853f42c5f` |
| `DejaVuSansMono.ttf` | DejaVu Sans Mono / Book | 2.37 | 340,712 | `b4a6c3e4faab8773f4ff761d56451646409f29abedd68f05d38c2df667d3c582` |
| `DejaVuSansMono-Bold.ttf` | DejaVu Sans Mono / Bold | 2.37 | 331,992 | `bce60f1b4421acd9ea51ba6623d7024ecbe6817a953e3654df62a5e6bdf8f769` |
| `DejaVuSansMono-Oblique.ttf` | DejaVu Sans Mono / Oblique | 2.37 | 251,932 | `742097840c541870e8d6dc5c9b37bb1ceeea6c0dedd1d475faf903ef9df734b0` |
| `DejaVuSansMono-BoldOblique.ttf` | DejaVu Sans Mono / Bold Oblique | 2.37 | 253,580 | `91713a71d550bba22c2a6b2bb2a9ad8f9a159e12e4e9f0a5b2677998ba21213e` |

合計 13 ファイル、24,259,940 バイト（23.14 MiB）。

| ファミリ | 出所（取得したアーカイブ） | アーカイブの SHA-256 | ライセンス（同梱するファイル） | 著作権の表示（name テーブルの著作権の欄。開発リポジトリ#147 で使う） |
|---|---|---|---|---|
| XITS・XITS Math | [aliftype/xits の Release v1.302](https://github.com/aliftype/xits/releases/tag/v1.302) の `XITS-1.302.zip`（`XITS-1.302/` の 5 ファイルと `OFL.txt`） | `96a436b668bbf638f599e7888fe4cd367d3a0cc3b4693c7ca8ab2ed10d18daf8` | SIL OFL 1.1（`XITS-OFL.txt` = 配布物の `OFL.txt`）。RFN は `STIX Fonts`・`TM Math` | `OFL.txt` の先頭の Copyright の行（STI Pub Companies、MicroPress、Elsevier、(URW)++、Khaled Hosny、Daniel Benjamin Miller）。**name テーブルのライセンスの欄（ID 13）は古い STIX の文言（`As a condition for receiving these fonts ...`）のままで、`OFL.txt` と食い違う**（開発リポジトリ#5 の調査のとおり）。`XITSMath-Regular.otf` の著作権の欄（ID 0）は `Alternate Arabic math symbols` で、著作権の表示になっていない。表示は `OFL.txt` を根拠にする |
| Noto Serif JP | [notofonts/noto-cjk の Release Serif2.003](https://github.com/notofonts/noto-cjk/releases/tag/Serif2.003) の `12_NotoSerifJP.zip`（`SubsetOTF/JP/` の静的版） | `53bdd2a6e4eb63bf24f7890e018dddb94366e3555d0814c72b74fbb128f328f0` | SIL OFL 1.1（`Noto-OFL.txt` = アーカイブの `LICENSE`）。RFN なし | `© 2017-2024 Adobe (http://www.adobe.com/).` |
| Noto Sans JP | [notofonts/noto-cjk の Release Sans2.004](https://github.com/notofonts/noto-cjk/releases/tag/Sans2.004) の `16_NotoSansJP.zip`（静的版） | `2bbdd2c20f30670b39ca735c96d75f1fdabdb348103e43b820cf17701fd22b18` | SIL OFL 1.1（`Noto-OFL.txt`。Noto Serif JP の `LICENSE` とバイト単位で同じ）。RFN なし | `© 2014-2021 Adobe (http://www.adobe.com/).` |
| DejaVu Sans Mono | [dejavu-fonts/dejavu-fonts の Release version_2_37](https://github.com/dejavu-fonts/dejavu-fonts/releases/tag/version_2_37) の `dejavu-fonts-ttf-2.37.zip`（`ttf/` の 4 ファイル）。`typst-assets` 0.15.1 の同じ名前のファイルとバイト単位で同じ | `7576310b219e04159d35ff61dd4a4ec4cdba4f35c00e002a136f00e96a908b0a` | Bitstream Vera のライセンスと Arev のライセンス（DejaVu の変更はパブリックドメイン。`DejaVu-LICENSE.txt` = アーカイブの `LICENSE`） | `Copyright (c) 2003 by Bitstream, Inc. All Rights Reserved.`、`DejaVu changes are in public domain`（`DejaVu-LICENSE.txt` に Arev の表示もある） |

- ライセンスのファイルは、アーカイブの中のものをそのまま写した（3 つとも改行は LF）。
- フォントを足す・替えるときは、この表とファイル数を確かめるテスト（`tepst-render` の `bundled_fonts_have_decided_families`、`tepst-native` の `loads_bundled_fonts_in_name_order`）、および `scripts/gen-licenses.ts`（`buildFontEntries`）を直し、`pnpm gen:licenses` を再実行する。フォントを消すと既存の文書の見た目が変わる（開発リポジトリ#5）ので、消すのは避ける。

### 4.3 Windows の .msi の作り方（開発リポジトリ#141）

- `apps/tauri/src-tauri/tauri.conf.json` で `bundle.active` を `true`、`bundle.targets` を `["msi"]` にした。`pnpm build:tauri` が `target/release/bundle/msi/Tepst_<アプリの版>_x64_ja-JP.msi` を作る（ファイル名の版はアプリの版（例: `1.0.0-alpha.0`）で、MSI の版ではない）。WiX（candle・light）は Tauri が自動で取得する。
- **版番号**: MSI の ProductVersion は数値だけの `major.minor.patch.build` で、`1.0.0-alpha.0` のようなプレリリースの識別子が数値だけでないと、Tauri は `optional pre-release identifier in app version must be numeric-only and cannot be greater than 65535 for msi target` で失敗する。そこで MSI の版だけを `bundle.windows.wix.version` で固定する（エージェント決定 / 2026-11-21 / PR 開発リポジトリ#321）。アプリの版（`version`・アプリ内の表示・Release のタグ・`.msi` のファイル名）は SemVer のまま `1.0.0-alpha.0` とし、MSI の版は `X.Y.Z-alpha.N` なら `X.Y.Z.N`、正式版 `X.Y.Z` なら `X.Y.Z.0` とする。現在は `1.0.0.0`。Windows の「プログラムと機能」に出る版は MSI の版（`1.0.0.0`）で、アプリ内の表示とは違う。**`pnpm version:bump` はこの値も同時に更新する**（開発リポジトリ#149）。手で版を変えて食い違ったときは、`pnpm version:bump --check` と `pnpm test:scripts`（`scripts/version-bump.test.ts` が、このリポジトリの版がそろっていることを確かめる）で分かる。
- **入れ替えの挙動**: Tauri が生成する WiX の定義（`target/release/wix/x64/main.wxs`）は、`Product Id="*"`（ProductCode はビルドごとに新しくなる）、固定の `UpgradeCode`（`identifier` から決まる）、`<MajorUpgrade Schedule="afterInstallInitialize" AllowDowngrades="yes" />` である。`AllowDowngrades="yes"` は Tauri の `bundle.windows.allowDowngrades` の既定で、版の上限・下限を付けずに、同じ UpgradeCode の製品を検出して先に削除する。このため、MSI の版が同じ（`1.0.0.0`）でも 4 つ目だけ違っても、アルファ版から正式版でも、新しい MSI を実行すれば古い版と入れ替わるはずである（定義と Windows Installer の仕様からの推論。**実機での入れ替えは未確認**）。実機の観察（ユーザー報告 / 2026-11-21 / 会話）では、**インストール済みの状態で同じ `.msi` をもう一度起動すると、「変更 / 修復 / 削除」の画面になり、削除だけが押せる**。これは同じビルドの `.msi`（同じ ProductCode）を再実行した場合の保守モードの挙動と考えられ、版（ビルド）が違うアルファ版を重ねて入れたときに MajorUpgrade で置き換わるかどうかは**未確認**である。4 つ目の値は版の比較に使われないが、入れ替えには影響しない。逆に、**古い MSI を実行しても確認なしに古い版へ置き換わる（ダウングレード）**ので、Release のノートに書く（開発リポジトリ#149）。
- **言語**: インストーラーの言語は `ja-JP` にした（エージェント決定 / 2026-11-21 / PR 開発リポジトリ#321。利用者向けの文言を日本語にそろえるため）。ファイル名にも `ja-JP` が入る。
- **同梱フォント・ライセンス**: `bundle.resources` の `resources/fonts/` はインストール先の `fonts\`（フォント 13 個とフォント用のライセンス 3 ファイル。§4.2）に、`resources/licenses/` は `licenses\`（`THIRD-PARTY-LICENSES.txt`）に入る。
- **署名**: しない（Q-08。署名なしで進める）。
- **確認の手順**: `msiexec /a <msi> /qn TARGETDIR=<空のディレクトリ>` で、インストールせずに展開し、`PFiles\Tepst\tepst-tauri.exe` と `fonts\` を確かめる。実際のインストールとアンインストールは、実機で手動で確認する。

### 4.4 公開ツリーと秘匿情報の検査（開発リポジトリ#562）

公開リポジトリに出す形（公開ツリー）は、`scripts/publish-tree.ts` が開発リポジトリから作る（ADR-0013 の D3・D13）。`pnpm publish:tree [--out <ディレクトリ>]` で書き出す（既定は `target/publish-tree`）。

- **選ぶファイル:** Git が追跡しているファイルのうち、`private/publish-allow.txt`（許可リスト）に当たるもの。生成物・ビルドの出力は入らない。許可リストは 1 行に 1 つのパスで、末尾の `/` はディレクトリの下全部、`*`・`**` の glob、`!` の除外が書ける。後の行を優先する（`.gitignore` と同じ）。どの行にも当たらないファイルは出さない（新しく足したファイルは、許可リストに足すまで公開されない）。
- **`private/`:** 公開の設定（許可リスト・NG ワードの一覧・開発リポジトリの URL）を置く。許可リストに書いても公開ツリーには出さない。開発リポジトリは Private なので、ここに置いたものは開発リポジトリの中だけにある（D7）。
- **`publish/`:** 公開リポジトリだけで使うファイル（README・Issue のテンプレートなど。開発リポジトリ#566・開発リポジトリ#568）を置く。許可リストによらず、公開ツリーの直下に写す（`publish/README.md` → `README.md`。同じパスは `publish/` を優先する）。
- **開発専用の設定行（開発リポジトリ#579）**: 共有の設定ファイルから、開発専用のツールやファイルを参照する行だけを公開時に取り除く。指定は `private/` の一覧に置き、公開先のパス、元の行、置き換え後の行をタブで区切る。置き換え後の行を省くと元の行を取り除く。一覧が無いか空のときや、指定が公開ツリーの 1 行と一致しないときは、作成を止める。
- **リンクの変換（D6・D13）:** 開発リポジトリの Issue・PR の URL（`<開発リポジトリ>/issues/N`・`/pull/N`。開発リポジトリの URL は `private/dev-repo.txt` に置く）を「（開発リポジトリ#N）」に変える。Markdown（`fixtures/` を除く）では、リンクの文字が `#N` か URL のものはまるごと置き換え、それ以外の文字はそのまま残して後ろに付ける。地の文の素の `#N` も変える（コードブロック・インラインコード・文字参照・リンクの中のアンカー・同じ文書のアンカー（`[節](#53-…)`・`href="#N"`）は変えない）。行き先が開発リポジトリの参照の形のリンクの定義（`[#5]: URL`）の行は消す。番号の後に続きのある URL（`/pull/N/files` など）は変えず、検査で見つかるようにする。閉じていない括弧の中では括弧を重ねず「開発リポジトリ#N」とする。Markdown 以外のファイル（ソースのコメントなど）は URL だけを変え、素の `#N` は変えない（Rust の属性や CSS の色と区別できないため。エージェント決定 / 2026-12-05 / PR 開発リポジトリ#571）。
- **出力先の扱い:** 出力先には目印のファイル（`.tepst-publish-tree`）を置き、作り直すときは中身を消す。目印の無い、空でないディレクトリは消さずに失敗にする（別のディレクトリを誤って消さないため）。
- **秘匿情報の検査:** `pnpm check:privacy`（`scripts/verify-privacy.ts`）が、公開ツリーを `private/ng-words.txt` の NG ワードで検査する。`--dir <ディレクトリ>` で作り済みのディレクトリを検査するときは、`.git/` を見ない。終了コードは 0 = 見つからない（またはスキップ）、1 = 見つかった、2 = 使い方・設定の誤り（`private/` が要るのに無い、一覧が無い・空、正規表現の誤り、許可リストなどが無い）。`pnpm verify:full` の工程 `privacy` でもある（[08 §5.2](08_testing.md)）。NG ワードの一覧は、1 行に 1 つの語（大文字と小文字を区別しない）、`re:` で始まる正規表現、`allow:` で始まる数えない文字列を書ける。本名など、一覧にも書きたくない語は、ユーザーが判断して足す。一般的なメールアドレスの正規表現は使わない（第三者ライセンスの一覧に、作者のアドレスが数百か所あるため）。

### 4.5 配布物のビルド（開発リポジトリ#149）

配布物（`.msi`・AppImage・`.pkg.tar.zst`）は、公開用のワークフローの中で GitHub Actions がビルドする（ユーザー決定 / 2026-12-05 / 会話、開発リポジトリ#560、ADR-0013 の D9・D12 の 4）。ビルドの部分は、開発リポジトリの `.github/workflows/build-release.yml`（`workflow_call` だけで起動する部品）にあり、公開用のワークフロー（開発リポジトリ#564）が、照合したタグかコミットを入力 `ref` に渡して呼ぶ。単独では起動しない（CI は停止中。§3）。

| ジョブ | ランナー | 内容 |
|---|---|---|
| `prepare` | `ubuntu-24.04` | `ref` を取得し、`pnpm version:bump --check` と同じ確認（版がすべての場所でそろっていること）をする。版とコミットを出力にし、`RELEASE_NOTES.md`（`pnpm release:notes`）を artifact `release-notes` に出す |
| `windows` | `windows-2025` | `prepare` のコミットを取得し、`pnpm build:tauri` で `.msi` を作る（§4.3） |
| `linux` | `ubuntu-24.04` | `libarchive-tools`（bsdtar）を入れ、`pnpm build:electron` と、`apps/electron` の `package` の script（`electron-builder --linux`）に `--publish never` を渡して、 AppImage と `.pkg.tar.zst` を作る（§4.1） |
| `assets` | `ubuntu-24.04` | 配布物を集め、`SHA256SUMS.txt`（`sha256sum` の形式）を作って、artifact `release-assets` に出す |

- **ランナーの版を固定する:** `-latest` は版が変わり、配布物の中身（Linux では要求する glibc）が予告なく変わるため、`ubuntu-24.04`・`windows-2025` に固定する。版を上げるときは、まっさらな環境での確認（開発リポジトリ#569）をやり直す。
- **同じコミットからビルドする:** `windows`・`linux` は、`ref`（タグ）ではなく、`prepare` が取得したコミットを取得する。途中でタグが動いても、配布物が別のコミットから作られないようにするためである。
- **キャッシュを使わない:** Rust・pnpm のキャッシュは使わない。配布物を、他の実行が保存したキャッシュを混ぜずに、まっさらな環境で作るためである（ADR-0013 の選択肢と比較の「ビルドの場所」）。そのぶん時間はかかる（ADR-0013 の見積もりは 1 回あたり約 100 分）。
- **ファイル名の確認:** 配布物がそれぞれ 1 つだけで、ファイル名にアプリの版（`.pkg.tar.zst` は `-` を `_` にした形も可）が入っていることを確かめる。別の版の配布物を出さないためである。
- **electron-builder の公開:** electron-builder は、CI でタグを見つけると Release に出そうとするので、`--publish never` を付ける。Release の下書きを作るのは公開用のワークフローである。
- **artifact の名前:** 中間の artifact は `build-release-dist-windows`・`build-release-dist-linux` とし、`assets` は名前を明示して取得する（artifact の名前は呼び出し側の実行と共有するので、パターンで集めると呼び出し側の artifact が混ざるおそれがある）。
- **artifact の保存期間:** 7 日。公開用のワークフローは、同じ実行の中で `release-assets` と `release-notes` を取得して Release の下書きに使う。
- **確かめたこと:** ワークフローは （開発リポジトリ#564） で初めて実行する。`pnpm build:tauri` で `.msi` ができることは、Windows のローカルで確かめた。Linux の配布物のビルドの手順は §4.1（開発リポジトリ#32・開発リポジトリ#142 の確認）と同じで、Actions での実行は （開発リポジトリ#564） で確かめる。

### 4.6 公開用のワークフロー（開発リポジトリ#564）

公開リポジトリ `iwnevaf/tepst` へは、開発リポジトリの `.github/workflows/publish.yml` だけが書き込む（ADR-0013 の D2・D9・D12）。`verified/*` のタグ（08 §5.3 の `pnpm verify:tag`）を入力にして、手動（`workflow_dispatch`）で実行する。判断の処理は、開発リポジトリの `scripts/publish-release.ts`（公開ツリーには出さない）にあり、`pnpm test:scripts` で確かめる。

| ジョブ | 内容 | 権限 |
|---|---|---|
| `verify` | 入力がタグの名前の形か確かめ、タグのコミットを取得する。タグと `main` を明示して取得し直し（actions/checkout は注釈付きタグのメッセージを落とすことがある）、注釈付きタグであること・タグのコミットが `origin/main` の祖先であること（`git merge-base --is-ancestor`）・メッセージの証跡が `verify:check --require-full --head <タグのコミット>` に通ること（08 §5.6 の 9）を確かめる。版が `.msi` の版にできる形かも確かめる。公開ツリーを作り（§4.4）、`check:privacy --require-private --dir` で検査する（`private/` が無ければ失敗。D14）。公開ツリーを tar にまとめ、SHA-256 を出力にする | 開発リポジトリの読み取りだけ |
| `build` | `build-release.yml`（§4.5）を、照合したコミットで呼ぶ（タグではなくコミットを渡す） | 開発リポジトリの読み取りだけ |
| `publish` | ビルドのコミットと版が照合したものと同じこと、公開ツリーの SHA-256、`SHA256SUMS.txt`、リリースノートに Issue・PR へのリンクになる形（`#N`・`GH-N`）が無いことを確かめる。ここまで通ったら、GitHub App のトークンを作る。push の前に、同じ版の Release が公開済みでないこと・公開リポジトリの `main` の版（`package.json`）より古い版でないことを確かめ、公開リポジトリの `main` にスナップショットを push し、Release の下書きを作る | 開発リポジトリの読み取りと、App のトークン（公開リポジトリの contents だけを書ける） |

- **スナップショット:** 公開リポジトリの `main` の上に、公開ツリーの中身をまるごと置いた 1 コミットを作る（消えたファイルは消す）。作者とコミッターは App の bot（`<App の名前>[bot]` と、GitHub の noreply のメールアドレス）で、メッセージは `Tepst <版> (<タグ>)` だけである（D2）。開発の履歴は持ち込まない。`main` が無い（空のリポジトリ）ときは、最初のコミットにする。force push はしない。
- **Release の下書き:** タグの名前は `v<版>`（例 `v1.0.0-alpha.1`）、題は `Tepst <版>`、本文は `release-notes`（§5）、添付は `release-assets`（配布物 3 つと `SHA256SUMS.txt`）で、対象のコミットはスナップショットのコミットである。正式版でない版（`-alpha.N`）は、プレリリースにする。アップデートの通知（開発リポジトリ#139）は、`releases/latest`（プレリリースを返さない）ではなく、Release の一覧から探す（ユーザー決定 / 2026-12-07 / 会話）。公開リポジトリのタグは、ユーザーが下書きを公開したときに GitHub が作る。
- **実行し直し:** どこかで失敗したら、同じタグで実行し直す。公開リポジトリの `main` がすでに同じ中身なら push しない。同じ版の下書きがあれば、消して作り直す。
- **出してはいけない版:** push の前に、次のときは何もせずに失敗にする（push は取り消せないので、下書きを作る前ではなく push の前に確かめる）。
  - 同じ版の Release が公開済み（公開済みの Release と中身の違う `main` を作らない。版を上げて出し直す）。
  - 公開リポジトリの `main` の版より古い（古い `verified/*` のタグを誤って選んだとき。古いタグのコミットも `origin/main` の祖先なので、`verify` では止まらない）。`main` に `package.json` か版が無いときは比べない。版の形が公開する版の形（§5）でないときは、比べられないので止まる（push しない）。同じ版は、下書きのうちなら出し直してよい。そのため、版を上げずに同じ版の古いタグを選ぶと止まらず、`main` と下書きが古い中身に戻る（下書きのうちなら、新しいタグで実行し直せば元に戻る）。`push` より前に失敗したときは、公開リポジトリには何も出ていない（D12 の 4）。
- **安全のための決まり:**
  - 既定の権限は無し（`permissions: {}`）で、ジョブごとに要るものだけを付ける。
  - サードパーティの Action は、コミットの SHA で固定する（タグは付け替えられるため。注釈付きタグのオブジェクトではなく、指すコミットの SHA を書く）。
  - 入力（タグの名前）などの `${{ }}` は、`run:` のスクリプトに直接埋めず、環境変数で渡す。
  - 公開リポジトリに書けるトークンは、`publish` のジョブの中で、照合と検査が全部通った後に作り、書き込む 2 つのステップにだけ環境変数で渡す。git には設定ファイルにも URL にも書かずに渡す。トークンはジョブの終わりに失効させる（actions/create-github-app-token の後処理）。
  - App の秘密鍵は、開発リポジトリの環境 `public-release` の Secret に置き、環境は `main` からの実行だけに限る。ブランチで書き換えたワークフローからは、秘密鍵を読めない。`verify` のジョブも、`main` 以外の定義からの実行では動かない。
  - キャッシュは使わない（§4.5）。実行は 1 つずつ行う（`concurrency`）。
- **Issue のリンクの確認（2026-12-06、GitHub の Markdown の API で確認）:** 会話の文脈（Release の本文・コミットメッセージ・Issue）では、和文の直後の `#N`（「（開発リポジトリ#5）」の `#5`）も、そのリポジトリの Issue へのリンクになる。リポジトリの中のファイルの表示（README・設計書）では、リンクにならない。そこで、公開ツリーのファイルの「（開発リポジトリ#N）」はそのままにし、リリースノートとコミットメッセージには `#N` の形を入れない（`publish` のジョブで確かめる。ADR-0013 の D13）。リリースノートの検査は、この形と見出しの版だけである。今のリリースノートは定型（§5）で、それを作るスクリプトは公開ツリーとして秘匿情報の検査を通っている。変更点の一覧などを自動で足すようにするときは、リリースノートにも NG ワードの検査をかける。公開リポジトリの Issue に返事を書くとき（開発リポジトリ#568）も同じである。

**ユーザーが GitHub で行う設定（最初の 1 回）。** エージェントは行わない（リポジトリ設定・Secrets にあたる）。認証は、公開リポジトリの contents だけを書ける fine-grained PAT ではなく GitHub App にし、名前は下のとおり（環境 `public-release`・Secret `PUBLISH_APP_PRIVATE_KEY`・変数 `PUBLISH_APP_CLIENT_ID`）とする。この手順は、この節（公開する設計書）に置く（ユーザー決定 / 2026-12-07 / 会話）。名前（App・環境・Secret・変数）は、ワークフローが読むものなので、変えるときはワークフローも直す。

1. **GitHub App を作る:** アカウントの Settings → Developer settings → GitHub Apps → New GitHub App。
   - 名前は、公開リポジトリのコミットの作者として出る（例 `tepst-publisher`）。Homepage URL は `https://github.com/iwnevaf/tepst`。Webhook の Active は外す。
   - Repository permissions は **Contents: Read and write** だけ（Metadata: Read-only は自動で付く）。ほかは No access。Where can this GitHub App be installed? は Only on this account。
   - 作った後の画面で **Client ID** を控え、Private keys の Generate a private key で秘密鍵（`.pem`）を取得する。
2. **App を入れる:** App の画面の Install App → `iwnevaf` → Only select repositories で **`iwnevaf/tepst` だけ**を選ぶ。
3. **開発リポジトリの環境を作る:** 開発リポジトリの Settings → Environments → New environment で `public-release` を作る。
   - Deployment branches and tags を Selected branches and tags にし、Ref type を **Branch** にして `main` だけを足す（Tag にすると、`main` という名前のタグからの実行を許すことになる）。
   - Environment secrets に **`PUBLISH_APP_PRIVATE_KEY`**（`.pem` の中身をまるごと）、Environment variables に **`PUBLISH_APP_CLIENT_ID`**（1 の Client ID）を足す。登録したら、手元の `.pem` は消す。
4. **公開リポジトリのルールセット:** `iwnevaf/tepst` の Settings → Rules → Rulesets。
   - ブランチ: New branch ruleset、Enforcement status を Active、Target branches に Include default branch。Restrict updates・Restrict deletions・Block force pushes を有効にし、Bypass list に 1 の App を足す（`main` を更新できるのは App だけになる）。個人のアカウントのリポジトリでも、Bypass list に App を足せる（2026-12-10 に確認。開発リポジトリ#559。API で `bypass_actors` に App が常に回避できる設定で入っていることを見た）。
   - タグ: New tag ruleset、Target tags に Include all tags。Restrict deletions・Block force pushes・Restrict updates を有効にする（タグの作成は、ユーザーが下書きを公開するときに要るので、Restrict creations は付けない）。
5. **（任意）開発リポジトリの Actions の設定:** Settings → Actions → General で、Require actions to be pinned to a full-length commit SHA を有効にすると、SHA で固定していない Action を使えなくなる。

**実行の手順（ユーザーが行う）。** 開発リポジトリの Actions → publish → Run workflow で、Use workflow from を `main` にし、`tag` に `verified/<YYYY-MM-DD>` を入れて実行する（`gh workflow run publish.yml --ref main -f tag=verified/<YYYY-MM-DD>` でもよい）。終わったら、公開リポジトリの `main` と Release の下書きを確かめ、まっさらな環境での確認（開発リポジトリ#569）をしてから、下書きを公開する。

- **確かめること（最初の実行。開発リポジトリ#564 の完了条件）:** Private のままの公開リポジトリを相手に、(1) 照合に通らないタグ（例: `verify:tag` より前の `verified/2026-12-06`。証跡が無い）では `verify` で止まり、公開リポジトリに何も出ないこと、(2) 通るタグでは、スナップショットと Release の下書きができること、(3) 公開リポジトリに開発の履歴・`private/`・NG ワードが無いこと（`git log` が 1 コミットで、作者が bot であること。クローンして `pnpm check:privacy --require-private --dir <クローン>` を開発リポジトリから実行する）。1 回の実行にかかった Actions の分数（Windows は 2 倍に数える）を記録する。
- **未確認のこと:** ワークフローは、まだ Actions で実行していない（エージェントは実行しない）。照合・スナップショットの push（ローカルの空のリポジトリを相手に）・リリースノートの検査は、`scripts/publish-release.test.ts` とローカルの実行で確かめた。App のトークンでの push（ルールセットの bypass で Restrict updates を回避できるかを含む）・Release の下書きの作成は、最初の実行で確かめる。

## 5. バージョン管理

- アプリ全体で SemVer を 1 つだけ使う（`pnpm version:bump` で揃える）。Windows の `.msi` の版（`tauri.conf.json` の `bundle.windows.wix.version`）は SemVer のままでは作れないので、`X.Y.Z-alpha.N` → `X.Y.Z.N`、`X.Y.Z` → `X.Y.Z.0` に変換した値を、`version:bump` が同時に更新する（§4.3。開発リポジトリ#149）。
- **版の上げ方（開発リポジトリ#149）:** `pnpm version:bump 1.0.0-alpha.1` のように新しい版を指定し、変わったファイルを 1 つのコミットにして PR に出す。受け付ける版は、正式版 `X.Y.Z` と、アルファ版 `X.Y.Z-alpha.N` だけである（`.msi` の版に変換できる形。major・minor は 255 以下、patch と N は 65535 以下）。`beta`・`rc` などは、`.msi` の版への変換を決めるまで受け付けない（エージェント決定 / 2026-12-06 / PR 開発リポジトリ#580）。変える前にすべての場所の版がそろっていることを確かめ、1 か所でも読めなければ何も書き換えない。書き込みはファイルごとに順に行うので、途中で失敗したとき（ほかのプログラムがファイルを開いているなど）は、`git checkout` で戻してからやり直す。`pnpm-lock.yaml` は workspace のパッケージの版を持たないので、変えなくてよい。
- **リリースノート（開発リポジトリ#149）:** 定型の部分は `pnpm release:notes` が作る（§4.5）。アルファ版では、冒頭に「このアルファ版で保存した文書が、後の版で読めなくなることがある」と書く。ほかに、配布物とチェックサムの確かめ方、`.msi` のコード署名が無いことと SmartScreen の「詳細情報」→「実行」、古い `.msi` を実行すると確認なしに古い版へ置き換わること（§4.3）、AppImage に FUSE 2 が要ること（§4.1）を書く。公開する文章なので、開発リポジトリの Issue 番号（`#N`）を書かない（公開リポジトリの Issue へのリンクになる。ADR-0013 の D13）。変更点の一覧は、下書きを公開する前に書き足す。
- 新版は旧版 v0.3.2 と区別するため **v1.0.0** から始める（ユーザー決定 / 2026-10-30 / 会話）。初期リリースまでのアルファ版は `1.0.0-alpha.x` とする。
- アルファ版の期間は文書のスキーマの版を 1 のまま変えるので（05 §3）、アルファ版のリリースノートには「保存した文書が後の版で読めなくなることがある」と書く。正式版 v1.0.0 をリリースする PR で、スキーマの版 1 を固定する（以降の変更は版を上げてマイグレーションを追加する）。
- ライセンスは **MIT**（ユーザー決定 / 2026-10-30 / 会話）。`package.json` と `Cargo.toml` の `license` に `MIT` と書く。`LICENSE` と第三者ライセンス一覧（§4）に記載する著作権者は `iwnevaf` とする（ユーザー決定 / 2026-12-05 / 会話、開発リポジトリ#560、[ADR-0013](adr/0013-public-release-repository.md) の D4）。
