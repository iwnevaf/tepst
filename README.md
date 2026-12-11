<!-- 初版: Claude Code / Sonnet 5.5 / 2026-12-07 (開発リポジトリ#566) -->

# Tepst

Tepst（Tepst Enhances Publishing System Typst）は、[Typst](https://typst.app/) を組版エンジンとするノーコードのワープロソフトである。Typst のコードを書かずに、リッチテキストの編集画面で文書を作り、組版した PDF を出力できる。

> **アルファ版である。** 保存した文書が、後の版で読めなくなることがある。大切な文書は、PDF などでも残すこと。

![数式のソースを打つと、組版した式が本文の中に入る様子](media/demo.gif)

編集画面では、数式・表・画像が本文の中に表示される。

![Tepst の編集画面。表題・見出し・数式・図・表を含む文書を編集している](media/editor.png)

必要なときは、組版した結果のプレビューを横に開ける。

![編集画面の右にプレビューを開いた 2 ペインの画面](media/preview.png)

画像の文書は [`media/sample.tepst`](media/sample.tepst) で、ダウンロードして Tepst で開ける。

## 主な機能

- リッチテキストの編集: 表題・見出し・段落・太字・斜体・下線・取り消し線・インラインコード・箇条書き・番号付きリスト・引用・コードブロック・リンク・水平線・改ページ。
- 書式設定: 同梱フォントから選ぶフォント・サイズ・揃え・行間・字下げ・ページ設定（用紙サイズ・余白・向き）。
- 数式: インライン数式とディスプレイ数式を、Typst または LaTeX のソースで入力する。編集中でない式は、本文の中に組版した形で表示する。ディスプレイ数式の直後の句読点も扱える。
- 表: 行と列の追加・削除、見出し行・見出し列、セルの結合。
- 画像の挿入、日本語組版（和文フォント・禁則・和欧間スペース）、本文に直接書ける Typst ソースのブロック。
- PDF 出力と、任意で開く 2 ペインのプレビュー（Typst で組版した結果をページ単位で表示する）。
- コマンドパレット、設定画面、ズーム、新しい版の通知、`.tepst` ファイルの関連付け。

## ダウンロード

[Releases](https://github.com/iwnevaf/tepst/releases) から、使っている環境に合うファイルをダウンロードする。アルファ版の Release はプレリリースとして公開する。ダウンロードしたファイルは、同じ Release の `SHA256SUMS.txt` と照らして確かめられる。

| 環境 | ファイル |
|---|---|
| Windows | `Tepst_<版>_x64_ja-JP.msi` |
| Linux（x64。ディストリビューションを問わない。glibc 2.35 以上） | `tepst-<版>-….AppImage` |
| Linux（Arch 系） | `tepst-<版>-….pkg.tar.zst` |

## インストール

### Windows

1. `.msi` を実行する。
2. 配布物にコード署名をしていないので、Windows の SmartScreen が「Windows によって PC が保護されました」という警告を出す。**「詳細情報」を選び、出てきた「実行」を選ぶ。**
3. 画面の案内に従ってインストールする。

Tepst は WebView2 で画面を表示する。WebView2 が無い環境では、インストーラーが導入する（その間インターネットへの接続が要る）。古い版が入っているときは、新しい `.msi` を実行すると古い版と入れ替わる想定だが、実機での確認はまだ済んでいない。逆に、古い `.msi` を実行すると、確認なしに古い版へ置き換わる（ダウングレード）ので、実行するファイルの版を確かめること。

### Linux

#### AppImage

1. ダウンロードしたファイルに実行権限を付けて実行する。FUSE 2 が要る。無いと「AppImages require FUSE to run」と出て起動しない。Arch 系では `fuse2`、Ubuntu 24.04 以降では `libfuse2t64` を入れる（Arch 系で `fuse3` だけが入っているときも起動しない）。AppArmor が有効な Ubuntu 24.04 での起動は、まだ確かめていない。

   ```bash
   chmod +x tepst-<版>-*.AppImage
   ./tepst-<版>-*.AppImage
   ```

2. AppImage は、起動しただけでは `.tepst` ファイルの関連付けを登録しない。関連付けたいときは、次のように手で登録する。

   ```bash
   ./tepst-<版>-*.AppImage --appimage-extract
   mkdir -p ~/.local/share/mime/packages ~/.local/share/applications
   cp squashfs-root/usr/share/mime/packages/tepst.xml ~/.local/share/mime/packages/
   cp squashfs-root/*.desktop ~/.local/share/applications/
   ```

   コピーした `.desktop` ファイルの `Exec` を、AppImage の絶対パスと `%U` に書き換える（例: `Exec="/home/you/Apps/tepst.AppImage" %U`。空白を含むパスは引用符で囲む）。その後、データベースを更新する。

   ```bash
   update-mime-database ~/.local/share/mime
   update-desktop-database ~/.local/share/applications
   ```

   ファイルマネージャーで、`.tepst` の既定のアプリに Tepst を選ぶ。

#### pkg.tar.zst（Arch 系）

```bash
sudo pacman -U ./tepst-*.pkg.tar.zst
```

インストールのときに、`.tepst` の関連付けも登録される。

## プライバシー

- テレメトリ（利用状況の収集）は無い。
- 通信するのは次の 2 つのときだけである。どちらも、文書の本文は送らない。
  - 新しい版があるかを確かめるとき。このリポジトリの Releases の情報を GitHub から読む。オフラインのときや確認に失敗したときも、編集の邪魔はしない。
  - Typst ソースのブロックで `@preview` のパッケージを import した文書を組版するとき。キャッシュに無いパッケージを `packages.typst.org` から取得する（取得するパッケージの名前と版は、文書の内容で決まる）。取得したものはキャッシュに残り、キャッシュにあるパッケージはオフラインでも使える。キャッシュに無くオフラインのときは、組版がエラーになる。
- 文書はユーザーのコンピューターに保存され、外部へは送られない。

## ライセンス

[MIT ライセンス](LICENSE)である（著作権者は `iwnevaf`）。

同梱しているフォント（XITS・Noto Serif JP・Noto Sans JP・DejaVu Sans Mono）と、依存するソフトウェアのライセンスは、[`resources/licenses/THIRD-PARTY-LICENSES.txt`](resources/licenses/THIRD-PARTY-LICENSES.txt) にまとめている。同じ内容を、アプリの「バージョン情報」から見られる。フォントのライセンスのファイルは [`resources/fonts/`](resources/fonts/) にある。

## フィードバック

不具合の報告と要望は、[Issues](https://github.com/iwnevaf/tepst/issues) で受け付ける。ただし、**返事・修正・修正の時期は保証しない。** 文書を添付するときは、個人情報が含まれていないことを確かめること。

このリポジトリは自動で更新されるので、Pull Request は受け付けない。

## ソースからビルドする

ビルドに要るものは、このリポジトリに入っている。要るのは、Rust（版は `rust-toolchain.toml` で固定している）・Node.js 24 以上・pnpm（版は `package.json` の `packageManager`）である。ツールの詳細な一覧は[ビルド・配布の設計書](docs/07_build_and_release.md)にある。

```bash
pnpm install
pnpm build:tauri        # Windows 版（.msi。Windows で実行する）
pnpm package:electron   # Linux 版（AppImage と .pkg.tar.zst。Linux で実行する）
pnpm dev:web            # Web 版の開発サーバー（wasm-pack が要る）
```

設計書は [docs/](docs/README.md) にある。
