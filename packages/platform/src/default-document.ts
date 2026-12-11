// 初版: Codex / Sol 6 / 2026-11-17 (#117)
// Rust の Document::new が出す既定値を同期で読む（#161）。
import defaults from './generated/defaults.json'

import type { DocumentSettings } from './generated/DocumentSettings'
import type { TepstDocument } from './generated/TepstDocument'

// JSON の読み込みでは列挙値が string に広がる。生成元の Rust の型で検査された文書として扱う。
const template = defaults as TepstDocument

/** 既定の文書の設定（Rust の `DocumentSettings::default()` と同じ）。読み取り専用として使う */
export const DEFAULT_DOCUMENT_SETTINGS: DocumentSettings = template.settings

/** 新しい文書を作る。時刻とアプリの版は呼び出し元から受け取る。 */
export const createDefaultDocument = (createdAt: string, generator: string): TepstDocument => ({
  ...structuredClone(template),
  meta: { ...template.meta, createdAt, generator },
  body: [],
})
