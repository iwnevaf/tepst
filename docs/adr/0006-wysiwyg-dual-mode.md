# ADR-0006: デュアルエディタモードと組版結果重畳型 WYSIWYG

- 状態: **提案中**（エンジンの実行方式は、Phase 6 の前に行う試作 S5 の結果を見て決める）
- 日付: 2026-10-30

## 背景

Typst は `comemo` による増分コンパイルを備えており、小さな変更なら短時間で再組版できる見込みがある。これを使えば、LaTeX などでは難しかった「本物の組版結果の上で直接入力する体験（WYSIWYG）」を実現できる可能性がある。

一方で、長文の執筆や構造の推敲には、ページ分けを気にせずに入力できる LyX / Word のようなリッチテキストエディタ（Tiptap）が向いており、実績もある。

## 提案

2 つのエディタモードを切り替えられるようにする。

1. **構造化エディタモード（Structured / LyX 風。初期リリースから）**
   - Tiptap（ProseMirror）による流し込み型のリッチテキスト編集。
   - 既定の画面はエディタだけで、編集中でない数式は本文の中に組版した形で表示する。
   - Typst のプレビューは任意で開き、エディタの横に 2 ペインで表示する。プレビューと WYSIWYG は将来統合する方針である（[ADR-0008](0008-editor-first-and-math-rendering.md)）。
   - 長文の執筆、アウトライン編集、構造に集中したい作業向け。
2. **WYSIWYG エディタモード（Page Canvas。Phase 6）**
   - Typst の組版結果（SVG）のページそのものを編集面にする。
   - 組版結果の改行位置・フォントサイズ・行間に重なる、透明または半透明の入力・キャレットレイヤーを置く。
   - 入力のたびに増分コンパイルを呼び、結果に合わせてレイアウトとキャレットを補正（スナップ）する。

どちらのモードも同じ `TepstDocument`（[ADR-0005](0005-document-model-ast.md)）を操作するので、モードを切り替えてもデータは失われない。

## WYSIWYG モードの構成

```mermaid
graph TD
    subgraph ViewLayer["表示・操作レイヤー（フロントエンド）"]
        Canvas["Typst ページキャンバス (SVG)"]
        Overlay["入力・キャレット重畳レイヤー"]
        Canvas --- Overlay
    end

    subgraph Sync["同期・予測"]
        Predictor["ローカル予測（キー入力の即時表示）"]
        DocPatch["Tepst AST パッチ生成"]
    end

    subgraph Engine["Typst 増分コンパイル（実行場所は未決）"]
        Compiler["Typst Compiler + comemo"]
        LayoutMap["レイアウト情報抽出<br/>(行・グリフの BBox ↔ NodeId と位置)"]
    end

    Overlay -->|"キー入力 / IME"| Predictor
    Predictor -->|"即時表示"| Overlay
    Predictor -->|"パッチ"| DocPatch
    DocPatch -->|"更新した文書"| Compiler
    Compiler -->|"増分コンパイル"| LayoutMap
    LayoutMap -->|"最新 SVG とキャレット座標"| Canvas & Overlay
```

### 技術的な要件

1. **レイアウトマップの抽出**: `tepst-render` は SVG と同時に、各行・各グリフの座標（Bounding Box）と `(node_id, text_offset)` の対応表を出力する。位置は UTF-16 のコード単位で渡す（[03 §2.3](../03_rust_engine.md)）。
2. **ローカル予測とスナップ**: キー入力のときはブラウザ側でキャレットを仮の位置に動かし、組版結果が届いたら正しい座標に補正する。
3. **共通ドキュメントモデル**: モードの切り替えは同じ `TepstDocument` を介して行う。

## 未決の点：エンジンをどこで動かすか（Q-10）

| 方式 | 内容 | 長所 | 短所 |
|---|---|---|---|
| B. ネイティブを都度呼ぶ | デスクトップは構造化モードと同じく、IPC でネイティブの Session を呼ぶ | エンジンが 1 つで済む。フォントやアセットの扱いが同じ | IPC の往復の分だけ遅い可能性がある |
| C. WASM を常駐させる | デスクトップでも WebView 内の Web Worker で WASM エンジンを動かす | Web 版と同じ経路になる | エンジンが 2 つになり、状態を同期する必要がある。同梱フォントを WASM 側にも渡す必要がある。Worker との通信にも往復はある |

Web 版はもともと Worker 内の WASM で動く（方式 A）。試作 S5（[09_roadmap.md](../09_roadmap.md)）で A・B・C の遅延を同じ文書で計測し、B で実用上問題が無ければ B を採る。結果をこの ADR に追記したうえで、iwnevaf が状態を決める。

本文の数式の描画（`MathRenderer`。[04 §3.2](../04_frontend.md)）の実行場所も、同じ Q-10 で決める（iwnevaf 決定 / 2026-11-02 / 会話、開発リポジトリ#80）。それまではデスクトップ版もネイティブを呼ぶ実装で作り、決まった方式に実装だけを差し替える。

## 結果として生じること（提案どおりになった場合）

- `PageOut` にレイアウトマップを追加する（Phase 6。Rust と TS と 3 バインディングを同時に更新する）。
- 遅延の目標値は S5 の計測結果を見て決める。
