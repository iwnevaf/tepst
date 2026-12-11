# 設計書 目次

## サンプル文書

「振り子の長さと周期を調べる実験レポート」は，図・表・数式を含む日本語の文書である．測定値には例示データを使っている．

- [編集用文書（.tepst）](../fixtures/packages/pendulum-ja.tepst)
- [組版結果（PDF）](../fixtures/expected/pendulum-ja.pdf)
- [公開スキーマの記述例（JSON）](../fixtures/documents/pendulum-ja.json)

## 設計書一覧

| No | ファイル | 概要 |
|---|---|---|
| 01 | [01_requirements.md](01_requirements.md) | 要件定義・未決事項 |
| 02 | [02_architecture.md](02_architecture.md) | 全体構成・レイヤ・ディレクトリ |
| 03 | [03_rust_engine.md](03_rust_engine.md) | Rust エンジンとバインディング |
| 04 | [04_frontend.md](04_frontend.md) | フロントエンド・エディタ・Platform 層 |
| 05 | [05_document_model.md](05_document_model.md) | ドキュメントモデル・ファイル形式 |
| 06 | [06_extensibility.md](06_extensibility.md) | 数式 GUI・プラグイン・Git・WYSIWYG |
| 07 | [07_build_and_release.md](07_build_and_release.md) | ビルド・CI・配布 |
| 08 | [08_testing.md](08_testing.md) | テスト戦略 |
| 09 | [09_roadmap.md](09_roadmap.md) | フェーズ計画 |
| 10 | [10_conventions.md](10_conventions.md) | コーディング規約・命名規約・静的解析（承認） |
| 11 | [11_prior_art.md](11_prior_art.md) | 既存ソフトの形跡（LyX・TeXmacs・TyX・TeX64・Typst 系の試作）と過去の壁 |
| — | [adr/](adr/) | アーキテクチャ決定記録 |

## ADR 一覧

| No | タイトル | 状態 |
|---|---|---|
| [0001](adr/0001-multi-runtime.md) | Tauri / Electron / Web の 3 ランタイム構成 | 承認 |
| [0002](adr/0002-ui-framework.md) | UI フレームワークの選定 | 承認 |
| [0003](adr/0003-file-format.md) | 保存ファイル形式 | 承認 |
| [0004](adr/0004-math-representation.md) | 数式の内部表現 | **承認** |
| [0005](adr/0005-document-model-ast.md) | 保存形式（内部ドキュメントモデル）とエディタの結合度 | 承認 |
| [0006](adr/0006-wysiwyg-dual-mode.md) | デュアルエディタモードと組版結果重畳型 WYSIWYG | **提案中** |
| [0007](adr/0007-ui-logic-separation.md) | UI とロジックの分離（AppApi と UI 部品層） | 承認 |
| [0008](adr/0008-editor-first-and-math-rendering.md) | エディタ中心の画面と数式の描画の分離 | **承認** |
| [0009](adr/0009-local-verification-instead-of-ci.md) | CI を止め、ローカル検証を正本にする | **承認** |
| [0010](adr/0010-verification-scope-and-resources.md) | 検証の範囲選択・直列化と、リソース・外部エージェントの運用 | **提案中** |
| [0011](adr/0011-display-math-in-paragraph.md) | 別行数式を段落の内部に置く | **提案中** |
| [0012](adr/0012-full-verification-on-main.md) | PR の検証を軽くし、全部の検証は main でまとめて実行する | **提案中** |
| [0013](adr/0013-public-release-repository.md) | 公開リポジトリに bot でスナップショットを出し、証跡を入れたタグから公開する | **提案中** |
| [0014](adr/0014-linux-sandbox-unavailable.md) | サンドボックスを有効にできない環境では、Linux 版は警告して起動する | **提案中** |

## 運用ルール

- 設計書は GitHub Flavored Markdown、図は Mermaid で書く（エディタや AI のエージェントでもテキストとして読めるようにするため）。
- 仕様を変えるときは、コードと同じ変更内で設計書も更新する。
- ADR の状態は `提案中` → `承認` / `却下` / `置換（→ NNNN）` の順で更新する。**`承認` にできるのは iwnevaf だけ**で、エージェントは `提案中` までしか書かない。承認済み ADR の内容は書き換えず、新しい ADR で置き換える。
- 今後は旧版を参照しない（[ADR-0013](adr/0013-public-release-repository.md) の D5）。設計書に決定の記録として旧版に触れている箇所は残すが、新たに旧版との比較を書き足さない。
- 「初期リリース」は Phase 1（デスクトップ版のアルファ）を指す（[09_roadmap.md](09_roadmap.md)）。
