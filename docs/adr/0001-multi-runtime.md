# ADR-0001: Tauri / Electron / Web の 3 ランタイム構成

- 状態: **承認**
- 日付: 2026-10-30

## 背景

旧版 v0.3.2 は Windows を Tauri、Linux を Electron で配布していた。作り直しにあたり、インストール不要な Web 版も追加したい。

## 決定

| 形態 | シェル | Rust エンジンの呼び出し方 |
|---|---|---|
| Windows | Tauri 2 | Rust ライブラリとして直接リンク（Tauri Command） |
| Linux | Electron | napi-rs（`.node`） |
| Web | なし | wasm-bindgen（Web Worker 上で実行） |

エンジンの中心（model / convert / render）は I/O に依存しない WASM 互換の crate にまとめ、3 つのバインディングから共通で使う。

## 理由

- **Windows に Tauri**: OS 標準の WebView2 を使えるので、軽くて起動が速い。
- **Linux に Electron**: WebKit2GTK には日本語 IME と CSS 互換性の問題があり、Chromium を同梱する方が安定する（旧版での経験による）。
- **Web に WASM**: Typst は WASM で動かした実績があり（typst.app など）、エンジンをそのまま使える。

## 結果として生じること

- バインディングが 3 系統あるため、API を追加するたびに 3 か所を直す必要がある → 契約テスト（[08 §2.3](../08_testing.md)）で一致を保証する。
- Linux 版の配布物が大きくなる（Electron のため）。許容する。
- Tauri の Linux 対応（WebKit2GTK）が改善した場合は、Linux 版を Tauri に統一するか再検討する（新しい ADR で置き換える）。

## 再検討の記録

2026-11-02 に Linux の Tauri（WebKitGTK 2.54.2）で試作 S2 の IME を確かめたところ、1 つの環境では問題が無かった（[04 §6.1](../04_frontend.md)）。これを受けて、Linux 版を Tauri に統一するかを再検討した。

**Linux 版は Electron のままとする**（iwnevaf 決定 / 2026-11-02 / 会話、開発リポジトリ#87）。理由は、今後の不具合の可能性を見込むためである。
