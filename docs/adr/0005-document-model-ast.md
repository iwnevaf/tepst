# ADR-0005: 保存形式（内部ドキュメントモデル）とエディタの結合度

- 状態: **承認**（案 B。iwnevaf 決定 / 2026-10-30 / 会話）
- 日付: 2026-10-30

## 背景

旧版では、Tiptap（ProseMirror）の doc ツリー（`type`, `attrs`, `content`, `marks`）をそのままドキュメントの内部モデルにし、それを YAML にして保存していた。当初案もこの構造を JSON で保存する方針だった。
しかし、以下の要件・課題が浮上した：

1. **WYSIWYG モードの追加**: 組版結果（Typst 生成物）の改行・位置に合わせて直接編集するモードを提供するため、Tiptap 以外のエディタ表現（重畳キャンバス）からも同一モデルを高速に操作する必要がある。
2. **Typst とのインピーダンスミスマッチ**: ProseMirror は HTML/DOM 指向の構造であり、Typst 特有の概念（ラベル、参照、show/set ルール、数式ブロック、プラグイン関数呼び出し）を無理やり `attrs` に押し込むと保守性が低下する。
3. **エディタ実装のロックイン**: 将来エディタコアの刷新やモバイル対応、他ライブラリの採用時に保存データ形式が ProseMirror に縛られてしまう。

## 選択肢

| 観点 | 案 A: ProseMirror JSON そのまま（当初案） | 案 B: 独自ドキュメントモデル（Tepst AST JSON） | 案 C: Typst ソース（.typ）を正本にする |
|---|---|---|---|
| **概要** | Tiptap の `editor.getJSON()` を直接保存 | Rust `tepst-model` で定義した独自 AST を JSON 保存 | ドキュメントファイル自体を `.typ` テキストとする |
| **Tiptap との連携** | 変換コストゼロ | `Tepst AST ⇄ ProseMirror` のアダプタが必要 | Typst 構文解析と双方向変換が必要 |
| **WYSIWYG モード** | 常に裏で ProseMirror を同期駆動する必要あり | 独自モデルに対して直接パッチ適用・更新が可能 | ソース位置ベースで編集しやすいが完全なラウンドトリップが困難 |
| **Typst との親和性** | 低（attrs に詰め込み） | 高（Typst のセマンティクスに合わせた型定義） | 最高（Typst そのもの） |
| **エディタ非依存性** | ❌ Tiptap/ProseMirror に強く結合 | ⭕ 完全独立（エディタはただの View） | ⭕ 独立 |
| **スキーマ進化・拡張性** | ProseMirror スキーマと同期が必要 | ⭕ Rust の enum / serde で厳格にバージョン管理・マイグレーション可能 | 構文が自由すぎてノーコード UI で扱えないコードが生じる |

## 比較検討

- **案 C（.typ 正本）の難点**: Typst は完全なプログラミング言語であるため、ユーザーやマクロが書いた任意の Typst コード（計算、ループ、複雑な show ルール）をノーコードの GUI 構造ツリーに可逆復元（ラウンドトリップ）するのは技術的に破綻しやすい。
- **案 A（ProseMirror 直接）の難点**: Tiptap 依存が根深く残り、WYSIWYG モードや数式・Typst 特有機能の表現が歪む。
- **案 B（独自ドキュメントモデル）**:
  - `tepst-model` をドキュメントの真の正本（Single Source of Truth）とする。
  - **Tiptap（構造化エディタ）** は `packages/editor-core` で `TepstDocument ⇄ ProseMirrorDoc` のマッピングを行う。
  - **WYSIWYG エディタ** も `TepstDocument` のブロック / インラインノードを直接ターゲットにして編集イベントを適用する。
  - `tepst-convert` は `TepstDocument` を入力としてピュアに Typst ソースを出力する。

## 決定

**案 B: 独自ドキュメントモデル（Tepst AST JSON）** を採用する。

### 構成

- ドキュメント正本: Rust `tepst-model` で定義された `Document`（強型付け・`schemaVersion` 管理）。
- エディタとの境界: `packages/editor-core` に Tiptap 双方向アダプタ（Serializer / Deserializer）を配置。
- WYSIWYG との境界（Phase 6）: ノード ID（UUIDv7）をキーとしたパッチ・差分更新プロトコルを提供。

## 結果として生じること

- Tiptap アダプタの往復（Tepst AST → ProseMirror → Tepst AST）で内容が変わらないことを、テストで保証し続ける必要がある（[08 §2.2](../08_testing.md)）。
- ProseMirror のスキーマで表せないノード（未知のノード・`RawTypst` など）は、エディタ上では atom ノードとして保持する。未知のノードは編集できない。`RawTypst` は内容を別の入力で編集する（iwnevaf 決定 / 2026-11-02 / 会話、開発リポジトリ#96。[04 §4.1](../04_frontend.md)）。
- TS の型は `tepst-model` から生成するので、スキーマの変更は Rust 側から行う（02 §8 の 6）。
- 詳細なスキーマは [05_document_model.md](../05_document_model.md) に書く。

## 追記

- 数式のノードは、[ADR-0011](0011-display-math-in-paragraph.md)（決定: 開発リポジトリ#330。2026-11-22）で、別行数式も段落の中に置く 1 種類のインラインのノード `math` に改めた。この ADR の決定（独自 AST を正本にすること）は変わらない。
