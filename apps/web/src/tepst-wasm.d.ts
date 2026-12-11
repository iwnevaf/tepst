// 初版: Claude Code / claude-opus-5-5 / 2026-10-31 (#26)

/**
 * build:wasm の生成物（`src/wasm/`）の型。名前は `crates/tepst-wasm` と 03 §5 の表にそろえる。
 * 生成物は Git に入れないので、WASM を作らなくても型検査と ESLint が通るようにここで宣言する。
 */
declare module 'tepst-wasm' {
  import type {
    CheckResult,
    DocumentFormat,
    EngineVersion,
    MathCheckResult,
    MathRenderResult,
    OpenedDocument,
    PreviewResult,
  } from '@tepst/platform'

  export function openDocument(text: string, format: DocumentFormat): OpenedDocument
  export function writeDocument(text: string, format: DocumentFormat): string
  export function engineVersion(): EngineVersion
  export function checkMath(requestJson: string): MathCheckResult

  export class Fonts {
    static load(files: Uint8Array[]): Fonts
    free(): void
  }

  export class Engine {
    /** `storeId`（`EngineInit.assets` のトークン）を渡すと、Web は置き場を持たないので INTERNAL を投げる */
    static open(fonts: Fonts, storeId?: string): Engine
    /** 画像などのアセットを `assets/<ファイル名>` に置く。Worker の中だけで使う（`EngineApi` には出さない） */
    putAsset(path: string, data: Uint8Array): void
    preview(docJson: string, optsJson: string): PreviewResult
    check(docJson: string, optsJson: string): CheckResult
    exportPdf(docJson: string, optsJson: string): Uint8Array<ArrayBuffer>
    close(): void
  }

  export class MathRenderer {
    static open(fonts: Fonts): MathRenderer
    render(requestJson: string): MathRenderResult
    close(): void
  }

  /** 引数を省くと `tepst_wasm_bg.wasm` を fetch する。Node（契約テスト）ではバイト列を渡す */
  // eslint-disable-next-line @typescript-eslint/naming-convention -- wasm-bindgen の生成物の引数名
  const init: (options?: { module_or_path: BufferSource }) => Promise<unknown>
  // eslint-disable-next-line import-x/no-default-export -- wasm-bindgen の生成物の形に合わせる
  export default init
}
