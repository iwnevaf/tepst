# 11. 既存ソフトの形跡（先行事例）

Tepst と近い目的のソフトが、どこでぶつかり、どう解いたかをまとめる。設計を見直すときの根拠として使う。
各項目は、確かめた先（リポジトリ・告知・フォーラム）を書く。**根拠の無いことは「不明」と書く**。

- 調査日: 2026-11-23（開発リポジトリ#372）。
- 読んだ範囲: GitHub は `gh` で Issue・PR・README を読んだ。それ以外は検索結果の要約と、取得したページの要約に基づく。全文を読んでいないものは、そう書く。
- 版と日付は、各項目に書いたものが前提である。

## 1. LyX（WYSIWYM・LaTeX のフロントエンド）

GitHub に公式のリポジトリは無い。公式は git.lyx.org と bugzilla.lyx.org で、GitHub には非公式ミラー（`cburschka/lyx`）があるだけで、Issue は無効（2026-11-23 に確認）。以下はメーリングリストと告知に基づく。

| 項目 | 何が起きたか | 根拠 | Tepst への含意 |
|---|---|---|---|
| 数式エディタ（LyX の数式部品） | 2.4 系で、深くネストした添字を含むボックス数式のコピーがメモリを使い尽くし、無限ループした（分割処理の `while (true)` が終わらない）。Linux で報告された。 | [lyx-devel 2024-05](https://lists.lyx.org/pipermail/lyx-devel/2024-May/012293.html) | 数式の編集の操作（コピー・分割・ネスト）は、早い段階で深いネストのテストを入れる。 |
| 数式の解析 | 2.4.4 で、DOS 改行を含む文書の数式のパースに失敗していた。数式内のアクセント文字の表示も直した。 | [2.4.4 告知](https://lists.lyx.org/pipermail/lyx-announce/2025/000024.html) | 改行コードの違いは、読み込みの共通の処理で扱う。 |
| Windows の描画 | 2.4.2 で、Windows の積分の上下端の表示とシステム色の ghost image を直した。2.4.3 で、Windows の上付き文字（bug 13100）を直した。 | [2.4.2 告知](https://lists.lyx.org/pipermail/lyx-devel/2024-October/013476.html)、[2.4.3 告知](https://www.lyx.org/announce/2_4_3.txt) | Windows（Tauri）の数式の描画は、早めに実機で見る。 |
| 設定の移行 | 2.4 に上げたら、ユーザーのカスタムのレイアウトが見つからなくなった（Windows 11 の報告）。利用者が手でパスを指定して回避した。 | [LaTeX.org フォーラム](https://latex.org/forum/viewtopic.php?t=35943)（2024 年半ばの投稿。調査日に検索結果が「約 900 日前」と示したものからの推定で、ページの日付は未確認） | 利用者の設定（[04 §2.2](04_frontend.md) の `AppSettings`）の保存先と形式は、版を上げても読めるようにしておく。文書の形式の版（ADR-0005 の `schemaVersion`）とは別の問題である。 |
| 出力から戻れない | 「従来のエディタに切り替えて、また戻すことはできない」という指摘。 | [Softpedia 1.6.4 レビュー](https://www.softpedia.com/reviews/linux/LyX-Review-124401.shtml)（版が古い） | 独自 AST を正本にし、Typst を派生物にする方針は、この逆を避ける。 |
| レイアウトの制約 | 段落の終わりが改行で決まり、空行を入れても効かない。マークアップの上に GUI を載せる設計の限界。 | [OSNews](https://www.osnews.com/?p=17373) | 見た目の入力と意味の構造を分けておく（05 の AST）。 |
| 利用者の評価 | 数式エディタは分かりやすいと評価された。一方、LaTeX の上級者には物足りないという意見もある。 | [Linux.com](https://www.linux.com/?p=514336)、[TUGboat のレビュー](https://tug.org/TUGboat/tb22-1-2/tb70voss.pdf)（TUGboat 22 巻 1/2 号、2001 年） | 最近の利用者の声は見つからなかった（不明）。 |

**WYSIWYM の呼び方について。** LaTeX のコミュニティでは「WYSIWYG」と呼ぶと否定的に受け取られやすい。LWN は、TeXmacs の WYSIWYG は設計上の決定で、LyX の WYSIWYM は「歴史的な経緯」だと論じている（[LWN](https://lwn.net/Articles/1894/)。検索結果の抜粋に基づく）。

## 2. TeXmacs（構造化された WYSIWYG・独自の文書形式）

GitHub の `texmacs/texmacs` と `texmacs/devel` は、Issue が無効（`gh` で確認）。`texmacs/texmacs` は GNU TeXmacs の SVN のミラーで、開発の本流は Savannah。PR（GitHub）は外部からの patch の受け口として使われている。

### 2.1 設計（公式の開発ドキュメント）

| 項目 | 内容 | 根拠 |
|---|---|---|
| 文書は木 | 編集中の文書は C++ の木（active）、編集していない文書は Scheme のリスト（passive）。木は文書中の位置を知っている。 | [Edit model](https://texmacs.org/tmdoc/devel/scheme/edit/edit-model.en.html)、[Content model](https://texmacs.org/tmdoc/devel/scheme/overview/overview-content.en.html) |
| 編集の基本操作 | 操作は 7 つの基本操作（assign, insert, remove, split, join, ins_unary, rem_unary）に分解される。変更の前に、同じ文書を表示する全ビューとタイプセッタに通知する。undo 点はユーザー操作ごとに挟む。 | [General architecture](https://www.texmacs.org/tmdoc/devel/source/architecture.en.html)（1998〜2002 年頃の文書。現行の実装と違う可能性が高い） |
| カーソルの位置 | パス（整数のリスト）で表す。変更に追従させるには `position` を使う。部分木が消えても近い有効な位置を指す。 | [Edit model](https://texmacs.org/tmdoc/devel/scheme/edit/edit-model.en.html) |
| 構造の妥当性 | パスが有効かどうかは DRD（スタイル由来のデータ関係定義）で判定する。 | 同上 |
| 組版と見た目 | 組版の結果は box の木になり、画面上の位置と論理的な位置を相互に変換する。 | [General architecture](https://www.texmacs.org/tmdoc/devel/source/architecture.en.html) |

### 2.2 開発上の課題（PR と開発者ノート）

| 項目 | 何が起きたか | 根拠 |
|---|---|---|
| 長い文書での入力の遅さ | 3,500 段落の文書で、1 打鍵あたり 40〜110 ms かかった。編集した段落だけを再組版する増分キャッシュで改善する。PR は閉じられている（取り込まれたかは不明）。同じ内容が Savannah の patch （開発リポジトリ#10633） にも出されている。 | [PR （開発リポジトリ#112）](https://github.com/texmacs/texmacs/pull/112) |
| カーソル位置 | 文書を開き直すと先頭に戻る。ファイルごとに位置を保存する（開いている）。 | [PR （開発リポジトリ#113）](https://github.com/texmacs/texmacs/pull/113) |
| HiDPI（Qt5） | 画面のスケールが決まる前にテーマを適用すると、表示が崩れる（開いている）。 | [PR （開発リポジトリ#115）](https://github.com/texmacs/texmacs/pull/115) |
| 数学フォント | OpenType の数学フォントに対応していない。TeX 系フォントに限られる。実験版「TeXmacs Upsilon」で作業中。 | [dev-notes](https://texmacs.github.io/notes/docs/dev-notes.html)（ページの日付が一貫しない） |
| 数式の入力 | 絶対値の記号で左半分しか開かない、`$` でカーソルが隣の数式に移る。 | [users 2021-06](https://lists.texmacs.org/wws/arc/texmacs-users/2021-06/msg00081.html)、[users 2021-07](https://lists.texmacs.org/wws/arc/texmacs-users/2021-07/msg00000.html) |
| 設定の案内 | ドキュメントの手順と、環境設定画面の項目が食い違っていた。 | [users 2022-02](https://lists.texmacs.org/wws/arc/texmacs-users/2022-02/msg00029.html) |

**Tepst への含意（検討事項。決定ではない）:** Tepst は打鍵ごとに組版しない（エディタ中心で、組版は裏で行う。[ADR-0008](adr/0008-editor-first-and-math-rendering.md)、[04 §5.2](04_frontend.md)）ので、TeXmacs の打鍵の遅さがそのまま当てはまるとは限らない。長い文書で裏の組版にかかる時間を測り、必要なら段落・章の単位で再組版する方式を検討する。カーソルの位置を変更に追従させる仕組み（`position` 相当）が要るかも、あわせて検討する。

## 3. TyX（Typst のための LyX 風エディタ）

GitHub に公式のリポジトリがあり、Issue と PR を読める。`tyx-editor/TyX`。初期開発の段階で、破壊的変更が頻繁に入る（README）。メンテナは実質 1 名（`gh api repos/tyx-editor/TyX/contributors` で、noamzaks が 251 コミット、次が Myriad-Dreamin の 13 コミット。2026-11-23 に確認）。

### 3.1 構成の変化

| 項目 | 内容 | 根拠 |
|---|---|---|
| エディタの差し替え | 当初は TipTap を使っていた。2025 年 7 月 9 日に Lexical に移行し、マージされた（PR 開発リポジトリ#57）。移行の理由は、PR にも Issue にも書かれていない（不明）。CHANGELOG には「TipTap から Lexical に変更」とだけある。 | [PR （開発リポジトリ#57）](https://github.com/tyx-editor/TyX/pull/57)、[CHANGELOG](https://github.com/tyx-editor/TyX/blob/main/CHANGELOG.md) |
| スキーマの生成 | Lexical にはスキーマの概念が無く、TipTap の JSON から生成していた Rust 側のスキーマ crate が自動生成できなくなった。手で書いたものに置き換えた。 | [PR （開発リポジトリ#58）](https://github.com/tyx-editor/TyX/pull/58) |
| 変換の経路 | Typst → エディタの変換は Markdown を経由していた。テキストの揃えなどの情報が落ちるため、Typst の AST から直接変換する案が出ている。 | 同上 |
| 強調の意味 | TipTap のマークは太字と斜体だけなので、Typst の `strong` と `emph` を区別できない。カスタムのフォントを設定すると、見た目と意味がずれる。CJK では斜体が無いため、ブラウザが斜体を擬似的に作る。 | [Issue （開発リポジトリ#31）](https://github.com/tyx-editor/TyX/issues/31) |
| 入れ子の装飾 | TipTap の「マーク」では、リンクの中の装飾などを 1 つのノードとして扱えない。Lexical にしてリンクは通常のノードになった。 | [Issue （開発リポジトリ#30）](https://github.com/tyx-editor/TyX/issues/30)（移行後の 2025 年 7 月 13 日に閉じた） |

### 3.2 数式

| 項目 | 内容 | 根拠 |
|---|---|---|
| 数式の編集部品 | mathlive を使うが、LaTeX ベース。Typst ベースへの移行は未完了（README）。 | [README](https://github.com/tyx-editor/TyX) |
| 数式の取得 | mathlive が完全な MathJSON を返さないことがある。別の方法が要る。 | [Issue （開発リポジトリ#44）](https://github.com/tyx-editor/TyX/issues/44) |
| 数式の表示の仕方 | メンテナは、TipTap の数式の拡張のような見た目ではなく、見ながら編集できる WYSIWYG の数式にしたい。MathML の WYSIWYG 編集を例に挙げている。 | [PR （開発リポジトリ#42） のコメント](https://github.com/tyx-editor/TyX/pull/42) |
| 数式とページ設定 | 数式を書いてページ設定を変えると、コンパイルに失敗した。 | [Issue （開発リポジトリ#43）](https://github.com/tyx-editor/TyX/issues/43)（閉じた。原因は記載なし） |

### 3.3 設計の方針（未決の提案）

| 項目 | 内容 | 根拠 |
|---|---|---|
| 解析できない部分の保持 | Typst の文書を編集可能な部分（Markup）と、生のソースのまま保持する部分（Decl・FnCall・Variable）に分ける。生のソースは、ポップアップで編集する案。 | [PR （開発リポジトリ#42）](https://github.com/tyx-editor/TyX/pull/42)（開いたまま） |
| 差分での書き戻し | 編集結果から Typst に戻すとき、元の文書との差分（パッチ）を作る案。 | 同上 |
| 変数を持つか | メンテナは LyX に倣い、変数は持たない方針。 | 同上 |
| 共同編集 | loro と ProseMirror の組み合わせが提案されている。 | [Issue （開発リポジトリ#47）](https://github.com/tyx-editor/TyX/issues/47) |

### 3.4 Windows と配布の不具合

| 項目 | 何が起きたか | 根拠 |
|---|---|---|
| 起動しない | Windows 10 で起動しない（tyx 0.2.4）。 | [Issue （開発リポジトリ#69）](https://github.com/tyx-editor/TyX/issues/69) |
| PDF プレビュー | Windows のパスの扱い（`PathBuf` の verbatim prefix と `&str` の不一致）で panic する。 | [Issue （開発リポジトリ#70）](https://github.com/tyx-editor/TyX/issues/70) |
| Rust のバージョン | TyX は Rust 1.91 を使い、依存の tinymist は 1.88 でテストしていた。CI が失敗した。 | [Issue （開発リポジトリ#74）](https://github.com/tyx-editor/TyX/issues/74) |
| 拡張子 | 独自の `.tyx` が、通常の Typst のコンパイラで扱えない。 | [Issue （開発リポジトリ#17）](https://github.com/tyx-editor/TyX/issues/17) |
| 保存 | 「名前を付けて保存」が何もしない。 | [Issue （開発リポジトリ#19）](https://github.com/tyx-editor/TyX/issues/19) |

**Tepst への含意:** 見た目の強調と意味の強調を分ける（Typst の `strong`・`emph`）。エディタの差し替えでは、スキーマの生成と変換の経路が壊れる。Windows のパスは、`PathBuf` と文字列を混ぜない。

## 4. TeX64（LaTeX のエディタ）

対応 OS は未確認（PR 開発リポジトリ#120 は「利用者の Mac」に触れるだけで、Windows については書いていない）。

| 項目 | 内容 | 根拠 |
|---|---|---|
| リアルタイムプレビュー | 公式には、単一の LuaLaTeX 文書で PDF を編集と同期させるベータ機能。 | [TeX64 docs](https://tex64.com/docs) |
| 長い文書 | 200 ページを超える文書は、編集中の章だけを再組版し、ほかのページは直前の Build の PDF を並べて見せる（v0.1.31）。 | [PR （開発リポジトリ#120）](https://github.com/Fermion-company/tex64-internal/pull/120)（公開リポジトリは `tex64-internal`） |
| 数式パレット | 記号を選ぶと、その場で数式のプレビューが出る（ブログ記事の紹介。原文は未確認）。 | [TeX64 の記事（note）](https://note.com/tex64/n/n9d1dd94c614e) |

**注意:** tex64.com/ja のページ本体は開いて確認していない。「TeX の遊び場」（juken7）など、名前の似た別サービスと混同しないこと。

**Tepst への含意（検討事項。決定ではない）:** 大きい文書のプレビューでは、編集中の部分だけ再組版し、残りは直前の結果を使う段階的な方式が候補になる。

## 5. Typst をバックエンドにする WYSIWYM の試作

完全な双方向の変換は難しい、という見解が複数ある。試作は、対応外の構文の扱い方が違う。

| 試作 | 方式 | 制約（README などの記述） | 根拠 |
|---|---|---|---|
| ortic/typst-wysiwyg | ブロック単位。編集用の状態を `.typ` の末尾のコメントに持たせる。 | 引用・水平線・用語リスト・表は、編集不能な生のブロックとして取り込む。`#underline` は取り込まれない。 | [GitHub](https://github.com/ortic/typst-wysiwyg/) |
| flatflax/typst-editor | 正本のモデルを持ち、対応外の構文は編集不能なノードとして、文字列のまま保持する。 | — | [GitHub](https://github.com/flatflax/typst-editor) |
| OpenCloud （開発リポジトリ#3749） | TipTap と Typst の双方向の変換は、損失があり不安定と判断。初版では Typst の出力を読み取り専用にする。 | — | [Issue （開発リポジトリ#3749）](https://github.com/opencloud-eu/opencloud/issues/3749) |
| TeXlyre codemirror-visual-markup | CodeMirror 6 で、LaTeX と Typst の視覚編集を行う実験的パッケージ。 | API は変わる可能性がある。 | [Codeberg](https://codeberg.org/TeXlyre/codemirror-visual-markup) |

Typst フォーラムの議論（[WYSIWYG word processor](https://forum.typst.app/t/typst-wysiwyg-word-processor/9109)）では、Typst の動的な機能（スクリプト）を完全に WYSIWYG で見せるのは難しいとされ、`.typ` を手で変えると WYSIWYG 側が壊れることがあると指摘された。

**Tepst への含意（検討事項。決定ではない）:** flatflax は、Typst のソースを取り込むときの対応外の構文を、不透明なノードとして保つ。Tepst の未知のノード（[05 §2.1](05_document_model.md) の `Unknown`）は、未知の `type` の AST ノード（将来の版など）を保つもので、Typst の構文の取り込みではない。近いのは `RawTypst` のほうである。Typst のソースを取り込む機能を作るときは、対応外の構文を `RawTypst` として保つ方式を候補にする。

## 6. 共通の教訓

| 教訓 | 根拠 |
|---|---|
| 見た目と意味を分ける（TeXmacs の木、TyX の `strong`・`emph`） | §2、§3.1 |
| 変更の影響範囲を限定する（増分組版、段落単位の再組版） | §2.2、§4 |
| クリップボードの形式を先に決める（Tepst では 開発リポジトリ#371 で専用形式・HTML・プレーンテキストの順と、Tepst 外への数式ソースの出し方を決めた） | （開発リポジトリ#371）、[04 §4.6](04_frontend.md) |
| エディタの差し替えで、スキーマの生成と変換の経路が壊れる | §3.1 |
| Windows のパスの扱い、フォントの描画（HiDPI・上付き文字） | §1、§2.2、§3.4 |
| 利用者の設定の読み込み（バージョンアップで壊れる） | §1 |
| 数式を見ながら編集できることは、古いレビュー（2001 年頃〜）で評価された。TyX のメンテナも目指している | §1（利用者の評価）、§3.2（メンテナの希望） |

## 7. 出典

- LyX: [lyx-devel 2024-05](https://lists.lyx.org/pipermail/lyx-devel/2024-May/012293.html)、[2.4.2 告知](https://lists.lyx.org/pipermail/lyx-devel/2024-October/013476.html)、[2.4.3 告知](https://www.lyx.org/announce/2_4_3.txt)、[2.4.4 告知](https://lists.lyx.org/pipermail/lyx-announce/2025/000024.html)、[LaTeX.org](https://latex.org/forum/viewtopic.php?t=35943)、[OSNews](https://www.osnews.com/?p=17373)、[Softpedia](https://www.softpedia.com/reviews/linux/LyX-Review-124401.shtml)、[Linux.com](https://www.linux.com/?p=514336)、[TUGboat](https://tug.org/TUGboat/tb22-1-2/tb70voss.pdf)、[LWN](https://lwn.net/Articles/1894/)、[cburschka/lyx](https://github.com/cburschka/lyx)
- TeXmacs: [texmacs/texmacs](https://github.com/texmacs/texmacs)、[PR （開発リポジトリ#112）](https://github.com/texmacs/texmacs/pull/112)、[PR （開発リポジトリ#113）](https://github.com/texmacs/texmacs/pull/113)、[PR （開発リポジトリ#115）](https://github.com/texmacs/texmacs/pull/115)、[Edit model](https://texmacs.org/tmdoc/devel/scheme/edit/edit-model.en.html)、[Content model](https://texmacs.org/tmdoc/devel/scheme/overview/overview-content.en.html)、[General architecture](https://www.texmacs.org/tmdoc/devel/source/architecture.en.html)、[dev-notes](https://texmacs.github.io/notes/docs/dev-notes.html)、[users 2021-06](https://lists.texmacs.org/wws/arc/texmacs-users/2021-06/msg00081.html)、[users 2021-07](https://lists.texmacs.org/wws/arc/texmacs-users/2021-07/msg00000.html)、[users 2022-02](https://lists.texmacs.org/wws/arc/texmacs-users/2022-02/msg00029.html)
- TyX: [tyx-editor/TyX](https://github.com/tyx-editor/TyX)、[PR （開発リポジトリ#42）](https://github.com/tyx-editor/TyX/pull/42)、[PR （開発リポジトリ#57）](https://github.com/tyx-editor/TyX/pull/57)、[PR （開発リポジトリ#58）](https://github.com/tyx-editor/TyX/pull/58)、[Issue （開発リポジトリ#17）](https://github.com/tyx-editor/TyX/issues/17)、[（開発リポジトリ#19）](https://github.com/tyx-editor/TyX/issues/19)、[（開発リポジトリ#30）](https://github.com/tyx-editor/TyX/issues/30)、[（開発リポジトリ#31）](https://github.com/tyx-editor/TyX/issues/31)、[（開発リポジトリ#43）](https://github.com/tyx-editor/TyX/issues/43)、[（開発リポジトリ#44）](https://github.com/tyx-editor/TyX/issues/44)、[（開発リポジトリ#47）](https://github.com/tyx-editor/TyX/issues/47)、[（開発リポジトリ#69）](https://github.com/tyx-editor/TyX/issues/69)、[（開発リポジトリ#70）](https://github.com/tyx-editor/TyX/issues/70)、[（開発リポジトリ#74）](https://github.com/tyx-editor/TyX/issues/74)、[CHANGELOG](https://github.com/tyx-editor/TyX/blob/main/CHANGELOG.md)、[Typst Forum の紹介](https://forum.typst.app/t/announcing-tyx-a-lyx-like-experience-rewritten-for-typst-and-the-modern-era/3976)
- TeX64: [tex64.com/docs](https://tex64.com/docs)、[tex64-internal PR （開発リポジトリ#120）](https://github.com/Fermion-company/tex64-internal/pull/120)、[note](https://note.com/tex64/n/n9d1dd94c614e)
- Typst 試作: [ortic/typst-wysiwyg](https://github.com/ortic/typst-wysiwyg/)、[flatflax/typst-editor](https://github.com/flatflax/typst-editor)、[OpenCloud （開発リポジトリ#3749）](https://github.com/opencloud-eu/opencloud/issues/3749)、[TeXlyre codemirror-visual-markup](https://codeberg.org/TeXlyre/codemirror-visual-markup)、[Typst Forum](https://forum.typst.app/t/typst-wysiwyg-word-processor/9109)
