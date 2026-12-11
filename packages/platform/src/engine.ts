// 初版: Antigravity / Gemini 4 / 2026-10-30 (#23)

import type { CheckOptions } from './generated/CheckOptions'
import type { CheckResult } from './generated/CheckResult'
import type { DocumentFormat } from './generated/DocumentFormat'
import type { EngineVersion } from './generated/EngineVersion'
import type { MathCheckRequest } from './generated/MathCheckRequest'
import type { MathCheckResult } from './generated/MathCheckResult'
import type { MathRenderRequest } from './generated/MathRenderRequest'
import type { MathRenderResult } from './generated/MathRenderResult'
import type { MathSyntax } from './generated/MathSyntax'
import type { OpenedDocument } from './generated/OpenedDocument'
import type { PdfOptions } from './generated/PdfOptions'
import type { PreviewOptions } from './generated/PreviewOptions'
import type { PreviewResult } from './generated/PreviewResult'
import type { TepstDocument } from './generated/TepstDocument'
import type { AssetStoreHandle } from './platform'

/**
 * セッションを開くときの、文書ごとの設定（`docs/04_frontend.md` §3、`docs/03_rust_engine.md` §5。
 * iwnevaf 決定 / 2026-11-18 / #268、2026-12-01 / #486）。
 */
export interface EngineInit {
  /**
   * 文書の置き場。あれば、その画像などのアセットを読む（開いた後に取り込んだ画像も読む）。
   * 無ければアセットの無いセッションになる。Web は Phase 2 まで置き場を持たないので、渡すと `INTERNAL` で reject する。
   */
  readonly assets?: AssetStoreHandle
}

/** 変換・コンパイルエンジンの入口（`docs/04_frontend.md` §3、`docs/03_rust_engine.md` §5）。 */
export interface EngineApi {
  /** 実行中の Tepst エンジンの版とビルド識別子を返す（03 §5）。 */
  engineVersion(): Promise<EngineVersion>

  /**
   * ファイルから読んだ文書を開く。`id` の修復と外部ツールの検知を行い、結果を `signs` に載せる（05 §4.3）。
   * 文書が不正なら `INVALID_DOCUMENT`、版が新しすぎるなら `UNSUPPORTED_SCHEMA` で reject する。
   */
  openDocument(text: string, format: DocumentFormat): Promise<OpenedDocument>

  /**
   * 文書を正規形の JSON（05 §4.2）に書き出す。`folder` では `meta.updatedAt` を落とす。
   * `package` では `meta.updatedAt` をそのまま書くので、保存の時刻は呼び出し側が文書に入れてから渡す。
   */
  writeDocument(doc: TepstDocument, format: DocumentFormat): Promise<string>

  /**
   * コンパイルセッションを開く。`init.assets` があれば、その置き場の画像を読む。
   * 覚えのない置き場は `INTERNAL` で reject する。
   */
  open(init?: EngineInit): Promise<EngineSession>

  /** 本文の数式を描く `MathRenderer` を開く（04 §3.2）。セッションとは別に持ち、文書に依らない。 */
  openMathRenderer(): Promise<MathRenderer>

  /**
   * 数式 1 つの書き方だけを検査する（03 §2.7、04 §4.4。ADR-0011 の決定 7）。コンパイルはしないので、組版のときの
   * 誤り（未定義の名前など）は含まない。式の誤りは reject せず `type: 'invalid'` で返す。
   */
  checkMath(src: string, syntax: MathSyntax): Promise<MathCheckResult>
}

/**
 * 数式を 1 つずつ描く（`docs/04_frontend.md` §3.2、`docs/03_rust_engine.md` §3.6）。
 * 結果は要求だけで決まる。
 */
export interface MathRenderer {
  /**
   * 数式を描いて SVG と大きさ（pt）を返す。
   * 式の誤りは reject せず `type: 'failed'` で返す。reject するのはエンジン自体の失敗（`TepstError`）だけ。
   */
  render(request: MathRenderRequest): Promise<MathRenderResult>

  /** 破棄してリソースを解放する。 */
  close(): Promise<void>
}

/**
 * 文書を開いている間保持するコンパイルセッション（`docs/04_frontend.md` §3）。
 */
export interface EngineSession {
  /**
   * 文書を変換・コンパイルして、前回と変わったページの SVG を返す（03 §3・§3.1）。
   * コンパイルエラーは reject せず `diagnostics` に入り、`pages` は空になる。
   */
  preview(doc: TepstDocument, opts: PreviewOptions): Promise<PreviewResult>

  /** 文書を変換・コンパイルして PDF のバイト列を返す。 */
  exportPdf(doc: TepstDocument, opts?: PdfOptions): Promise<Uint8Array<ArrayBuffer>>

  /**
   * 文書を変換・コンパイルして、ページ数と診断だけを返す。SVG は作らず、ページのハッシュも変えない（03 §3）。
   * コンパイルエラーは reject せず `diagnostics` に入り、`pageCount` は `undefined` になる。
   */
  check(doc: TepstDocument, opts: CheckOptions): Promise<CheckResult>

  /** セッションを破棄してリソースを解放する。 */
  close(): Promise<void>
}

/**
 * 各環境のエンジンへの通路。名前は 3 環境で共通（`docs/03_rust_engine.md` §5）。
 * `apps/*` は Tauri command・Electron の IPC・Web Worker をこの形に合わせ、`createEngine` に渡す。
 * 文書とオプションは JSON の文字列で渡す。
 */
export interface EngineTransport {
  /** `EngineApi.engineVersion` と同じ。 */
  engineVersion(): Promise<EngineVersion>

  /** `EngineApi.openDocument` と同じ。 */
  openDocument(text: string, format: DocumentFormat): Promise<OpenedDocument>

  /** `EngineApi.writeDocument` と同じ。文書は JSON の文字列で受ける。 */
  writeDocument(text: string, format: DocumentFormat): Promise<string>

  /** セッションを開き、その ID を返す。`storeId` は `EngineInit.assets` の `id`（不透明なトークン）。 */
  open(storeId?: string): Promise<number>

  /** 文書の JSON を変換・コンパイルしてプレビューを返す。`optsJson` は `PreviewOptions` の JSON。 */
  preview(sessionId: number, docJson: string, optsJson: string): Promise<PreviewResult>

  /** 文書の JSON を変換・コンパイルして、ページ数と診断を返す。`optsJson` は `CheckOptions` の JSON。 */
  check(sessionId: number, docJson: string, optsJson: string): Promise<CheckResult>

  /** 文書の JSON を変換・コンパイルして PDF のバイト列を返す。`optsJson` は `PdfOptions` の JSON。 */
  exportPdf(sessionId: number, docJson: string, optsJson: string): Promise<Uint8Array<ArrayBuffer>>

  /** セッションを破棄する。 */
  close(sessionId: number): Promise<void>

  /** 数式の描画を開き、その ID を返す。セッションとは別の ID で指す。 */
  openMathRenderer(): Promise<number>

  /** 数式を描く。`requestJson` は `MathRenderRequest` の JSON。`MathRenderer.render` に当たる。 */
  renderMath(rendererId: number, requestJson: string): Promise<MathRenderResult>

  /** 数式の描画を破棄する。 */
  closeMathRenderer(rendererId: number): Promise<void>

  /** 数式の書き方を検査する。`requestJson` は `MathCheckRequest` の JSON。`EngineApi.checkMath` に当たる。 */
  checkMath(requestJson: string): Promise<MathCheckResult>
}

/** `PdfOptions` を省いたときの値（今は項目が無い）。 */
const DEFAULT_PDF_OPTIONS: PdfOptions = {}

/** `EngineTransport` から `EngineApi` を作る。 */
export const createEngine = (transport: EngineTransport): EngineApi => ({
  engineVersion: () => transport.engineVersion(),
  openDocument: (text, format) => transport.openDocument(text, format),
  writeDocument: (doc, format) => transport.writeDocument(JSON.stringify(doc), format),
  open: async (init) => {
    const storeId = init?.assets?.id
    const sessionId = await (storeId === undefined ? transport.open() : transport.open(storeId))
    return {
      preview: (doc, opts) => transport.preview(sessionId, JSON.stringify(doc), JSON.stringify(opts)),
      check: (doc, opts) => transport.check(sessionId, JSON.stringify(doc), JSON.stringify(opts)),
      exportPdf: (doc, opts = DEFAULT_PDF_OPTIONS) =>
        transport.exportPdf(sessionId, JSON.stringify(doc), JSON.stringify(opts)),
      close: () => transport.close(sessionId),
    }
  },
  openMathRenderer: async () => {
    const rendererId = await transport.openMathRenderer()
    return {
      render: (request) => transport.renderMath(rendererId, JSON.stringify(request)),
      close: () => transport.closeMathRenderer(rendererId),
    }
  },
  checkMath: (src, syntax) => {
    const request: MathCheckRequest = { src, syntax }
    return transport.checkMath(JSON.stringify(request))
  },
})
