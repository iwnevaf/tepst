// 初版: Claude Code / claude-opus-5-5 / 2026-10-30 (#17)
import { describe, expect, expectTypeOf, it, vi } from 'vitest'

import {
  createEngine,
  DEFAULT_DOCUMENT_SETTINGS,
  ERROR_CODES,
  isDocumentSettingsShape,
  isErrorCode,
  isTepstError,
  toTepstError,
  type CheckResult,
  type Diagnostic,
  type DocumentFile,
  type EngineApi,
  type EngineInit,
  type EngineTransport,
  type ErrorCode,
  type ErrorDetail,
  type ErrorPayload,
  type ExternalToolSigns,
  type AssetStoreHandle,
  type FileHandle,
  type MathCheckResult,
  type MathRenderer,
  type MathRenderRequest,
  type MathRenderResult,
  type MathSyntax,
  type OpenedDocument,
  type OpenedFile,
  type PdfOptions,
  type PlatformApi,
  type PlatformCapabilities,
  type PreviewResult,
  type SameNamePdfResult,
  type TepstDocument,
  type TepstError,
} from './index'

describe('@tepst/platform', () => {
  it('既知のエラーコード一覧と isErrorCode の判定が一致する', () => {
    const expectedCodes = [
      'INVALID_DOCUMENT',
      'UNSUPPORTED_SCHEMA',
      'COMPILE',
      'ASSET_NOT_FOUND',
      'PACKAGE',
      'IO',
      'FILE_IN_USE',
      'INTERNAL',
    ] as const
    expect(ERROR_CODES).toEqual(expectedCodes)

    for (const code of expectedCodes) {
      expect(isErrorCode(code)).toBe(true)
    }
    expect(isErrorCode('FUTURE_CODE')).toBe(false)
    expect(isErrorCode('UNKNOWN_CODE')).toBe(false)
    expect(isErrorCode('')).toBe(false)
    expect(isErrorCode(123)).toBe(false)
    expect(isErrorCode(null)).toBe(false)
  })

  it('TepstError の構造を isTepstError で判定し、未知のエラーコードも捕捉して INTERNAL へフォールバックできる', () => {
    const validWithoutDetail: TepstError = {
      code: 'INVALID_DOCUMENT',
      message: '文書の形式が正しくありません',
    }
    const validWithDetail: TepstError = {
      code: 'UNSUPPORTED_SCHEMA',
      message: '対応していません',
      detail: { found: 2, max: 1 },
    }
    const futureCodePayload: unknown = {
      code: 'FUTURE_CODE',
      message: '将来のエラー',
    }
    expect(isTepstError(validWithoutDetail)).toBe(true)
    expect(isTepstError(validWithDetail)).toBe(true)
    expect(isTepstError(futureCodePayload)).toBe(true)

    if (isTepstError(futureCodePayload)) {
      const resolvedCode: ErrorCode = isErrorCode(futureCodePayload.code) ? futureCodePayload.code : 'INTERNAL'
      expect(resolvedCode).toBe('INTERNAL')
    }

    expect(isTepstError(null)).toBe(false)
    expect(isTepstError('error')).toBe(false)
    expect(isTepstError({ code: 123, message: 'msg' })).toBe(false)
    expect(isTepstError({ code: 'COMPILE', message: 42 })).toBe(false)
    expect(isTepstError({ code: 'COMPILE' })).toBe(false)
  })

  it('toTepstError は形の合うエラーをそのまま返し、それ以外を INTERNAL にする', () => {
    const error = { code: 'COMPILE', message: '失敗', detail: { diagnostics: [] } }
    expect(toTepstError(error)).toBe(error)
    expect(toTepstError(new Error('boom'))).toEqual({ code: 'INTERNAL', message: 'boom' })
    expect(toTepstError('boom')).toEqual({ code: 'INTERNAL', message: 'boom' })
    expect(toTepstError(Object.assign(new Error('boom'), { code: 'StringExpected' }))).toEqual({
      code: 'INTERNAL',
      message: 'boom',
    })
  })

  it('createEngine は開いたセッションの ID と文書・オプションの JSON を EngineTransport に渡す', async () => {
    const pdf = new Uint8Array([1, 2, 3])
    const previewResult: PreviewResult = {
      generation: 2,
      pages: [{ index: 0, hash: 'ab', svg: '<svg/>' }],
      diagnostics: [],
      elapsedMs: 1,
    }
    const checkResult: CheckResult = {
      generation: 3,
      pageCount: 1,
      diagnostics: [],
      elapsedMs: 1,
      usedAssets: ['assets/a.png'],
    }
    const transport = {
      openDocument: vi.fn<EngineTransport['openDocument']>(),
      writeDocument: vi.fn<EngineTransport['writeDocument']>(),
      open: vi.fn<EngineTransport['open']>().mockResolvedValue(7),
      preview: vi.fn<EngineTransport['preview']>().mockResolvedValue(previewResult),
      check: vi.fn<EngineTransport['check']>().mockResolvedValue(checkResult),
      exportPdf: vi.fn<EngineTransport['exportPdf']>().mockResolvedValue(pdf),
      close: vi.fn<EngineTransport['close']>().mockResolvedValue(),
      openMathRenderer: vi.fn<EngineTransport['openMathRenderer']>(),
      renderMath: vi.fn<EngineTransport['renderMath']>(),
      closeMathRenderer: vi.fn<EngineTransport['closeMathRenderer']>(),
      engineVersion: vi.fn(),
      checkMath: vi.fn<EngineTransport['checkMath']>(),
    }
    const doc: TepstDocument = {
      schemaVersion: 1,
      meta: {
        title: '無題',
        author: '',
        lang: 'ja',
        createdAt: '2026-10-30T02:00:00Z',
        generator: 'tepst/1.0.0-alpha.0',
      },
      settings: {
        page: {
          paper: 'a4',
          orientation: 'portrait',
          margin: { top: '25mm', bottom: '25mm', left: '20mm', right: '20mm' },
          columns: 1,
        },
        text: { font: ['XITS', 'Noto Serif JP'], size: '10.5pt', lang: 'ja', leading: '1.0em', justify: true },
        heading: { numbering: '1.1' },
        math: { trailingPunctuation: [',', '.'] },
        template: 'default',
        plugins: [],
      },
      body: [],
    }

    const api = createEngine(transport)
    await api.openDocument('input', 'folder')
    await api.writeDocument(doc, 'package')
    expect(transport.openDocument).toHaveBeenCalledWith('input', 'folder')
    expect(transport.writeDocument).toHaveBeenCalledWith(JSON.stringify(doc), 'package')
    const session = await api.open()
    await expect(session.preview(doc, { generation: 2, isFullRefresh: true })).resolves.toBe(previewResult)
    await expect(session.check(doc, { generation: 3 })).resolves.toBe(checkResult)
    await expect(session.exportPdf(doc)).resolves.toBe(pdf)
    await expect(session.exportPdf(doc, {})).resolves.toBe(pdf)
    await session.close()

    expect(transport.preview).toHaveBeenCalledWith(7, JSON.stringify(doc), '{"generation":2,"isFullRefresh":true}')
    expect(transport.check).toHaveBeenCalledWith(7, JSON.stringify(doc), '{"generation":3}')
    // PdfOptions を省いても `{}` を渡す
    expect(transport.exportPdf.mock.calls).toEqual([
      [7, JSON.stringify(doc), '{}'],
      [7, JSON.stringify(doc), '{}'],
    ])
    expect(transport.close).toHaveBeenCalledWith(7)
    expect(transport.open.mock.calls).toEqual([[]])

    // EngineInit.assets は、その ID（不透明なトークン）だけを通路に渡す
    await api.open({})
    await api.open({ assets: { id: 'token' } })
    expect(transport.open.mock.calls).toEqual([[], [], ['token']])
  })

  it('createEngine の openMathRenderer は描画の ID と要求の JSON を EngineTransport に渡す', async () => {
    const rendered: MathRenderResult = { type: 'rendered', svg: '<svg/>', widthPt: 1, heightPt: 2, baselinePt: 1.5 }
    const transport = {
      openDocument: vi.fn<EngineTransport['openDocument']>(),
      writeDocument: vi.fn<EngineTransport['writeDocument']>(),
      open: vi.fn<EngineTransport['open']>(),
      preview: vi.fn<EngineTransport['preview']>(),
      check: vi.fn<EngineTransport['check']>(),
      exportPdf: vi.fn<EngineTransport['exportPdf']>(),
      close: vi.fn<EngineTransport['close']>(),
      openMathRenderer: vi.fn<EngineTransport['openMathRenderer']>().mockResolvedValue(4),
      renderMath: vi.fn<EngineTransport['renderMath']>().mockResolvedValue(rendered),
      closeMathRenderer: vi.fn<EngineTransport['closeMathRenderer']>().mockResolvedValue(),
      engineVersion: vi.fn(),
      checkMath: vi.fn<EngineTransport['checkMath']>(),
    }
    const request: MathRenderRequest = {
      src: 'x^2',
      syntax: 'typst',
      mode: 'inline',
      style: { font: ['XITS', 'Noto Serif JP'], size: '10.5pt', lang: 'ja', leading: '1.0em' },
    }

    const renderer = await createEngine(transport).openMathRenderer()
    await expect(renderer.render(request)).resolves.toBe(rendered)
    await renderer.close()

    expect(transport.renderMath).toHaveBeenCalledWith(4, JSON.stringify(request))
    expect(transport.closeMathRenderer).toHaveBeenCalledWith(4)
    expect(transport.open).not.toHaveBeenCalled()
  })

  it('createEngine の checkMath は要求の JSON を EngineTransport に渡す', async () => {
    const invalid: MathCheckResult = {
      type: 'invalid',
      kind: 'notSingleEquation',
      message: 'm',
      range: { start: 1, end: 2 },
    }
    const transport = {
      openDocument: vi.fn<EngineTransport['openDocument']>(),
      writeDocument: vi.fn<EngineTransport['writeDocument']>(),
      open: vi.fn<EngineTransport['open']>(),
      preview: vi.fn<EngineTransport['preview']>(),
      check: vi.fn<EngineTransport['check']>(),
      exportPdf: vi.fn<EngineTransport['exportPdf']>(),
      close: vi.fn<EngineTransport['close']>(),
      openMathRenderer: vi.fn<EngineTransport['openMathRenderer']>(),
      renderMath: vi.fn<EngineTransport['renderMath']>(),
      closeMathRenderer: vi.fn<EngineTransport['closeMathRenderer']>(),
      engineVersion: vi.fn(),
      checkMath: vi.fn<EngineTransport['checkMath']>().mockResolvedValue(invalid),
    }

    await expect(createEngine(transport).checkMath('a$b$c', 'latex-gui')).resolves.toBe(invalid)
    expect(transport.checkMath).toHaveBeenCalledWith('{"src":"a$b$c","syntax":"latex-gui"}')
    expect(transport.openMathRenderer).not.toHaveBeenCalled()
  })

  it('ts-rs で生成された型と EngineApi・PlatformApi のシグネチャが整合している', () => {
    expectTypeOf<(typeof ERROR_CODES)[number]>().toEqualTypeOf<ErrorCode>()
    expectTypeOf<ErrorPayload>().toExtend<TepstError>()
    expectTypeOf<ErrorPayload['code']>().toEqualTypeOf<ErrorCode>()
    expectTypeOf<ErrorDetail>().toEqualTypeOf<
      { found: number; max: number } | { diagnostics: Array<Diagnostic> } | { path: string } | { spec: string }
    >()

    expectTypeOf<EngineApi['open']>().parameter(0).toEqualTypeOf<EngineInit | undefined>()
    expectTypeOf<EngineInit>().toEqualTypeOf<{ readonly assets?: AssetStoreHandle }>()
    expectTypeOf<Awaited<ReturnType<EngineApi['open']>>['exportPdf']>().toEqualTypeOf<
      (doc: TepstDocument, opts?: PdfOptions) => Promise<Uint8Array<ArrayBuffer>>
    >()
    expectTypeOf<Awaited<ReturnType<EngineApi['open']>>['preview']>().returns.toEqualTypeOf<Promise<PreviewResult>>()
    expectTypeOf<Awaited<ReturnType<EngineApi['open']>>['check']>().returns.toEqualTypeOf<Promise<CheckResult>>()
    expectTypeOf<PreviewResult['pages'][number]>().toEqualTypeOf<{ index: number; hash: string; svg?: string }>()
    expectTypeOf<CheckResult['pageCount']>().toEqualTypeOf<number | undefined>()
    expectTypeOf<Diagnostic['blockId']>().toEqualTypeOf<string | undefined>()
    expectTypeOf<Diagnostic['mathId']>().toEqualTypeOf<string | undefined>()
    expectTypeOf<EngineApi['checkMath']>().toEqualTypeOf<
      (src: string, syntax: MathSyntax) => Promise<MathCheckResult>
    >()
    expectTypeOf<MathCheckResult>().toEqualTypeOf<
      | { type: 'valid' }
      | {
          type: 'invalid'
          kind:
            | 'syntax'
            | 'notSingleEquation'
            | 'codeNotAllowed'
            | 'latexNotAllowed'
            | 'tooComplex'
            | 'unsupportedCommand'
            | 'conversionFailed'
          message: string
          range?: { start: number; end: number }
        }
    >()
    expectTypeOf<Diagnostic['range']>().toEqualTypeOf<{ start: number; end: number } | undefined>()
    expectTypeOf<MathRenderer['render']>().toEqualTypeOf<(request: MathRenderRequest) => Promise<MathRenderResult>>()
    expectTypeOf<MathRenderRequest['mode']>().toEqualTypeOf<'inline' | 'display'>()
    expectTypeOf<MathRenderRequest['style']>().toEqualTypeOf<{
      font: Array<string>
      size: string
      lang: string
      leading: string
    }>()
    expectTypeOf<MathRenderResult>().toEqualTypeOf<
      | { type: 'rendered'; svg: string; widthPt: number; heightPt: number; baselinePt: number }
      | { type: 'failed'; diagnostics: Array<Diagnostic> }
    >()

    expectTypeOf<PlatformApi['saveBinary']>().toEqualTypeOf<
      (
        data: Uint8Array<ArrayBuffer>,
        suggestedName: string,
        filters: readonly { readonly name: string; readonly extensions: readonly string[] }[],
      ) => Promise<FileHandle | null>
    >()
    expectTypeOf<PlatformApi['openDocument']>().toEqualTypeOf<() => Promise<OpenedFile | null>>()
    expectTypeOf<OpenedFile>().toExtend<OpenedDocument>()
    expectTypeOf<OpenedFile['signs']>().toEqualTypeOf<ExternalToolSigns>()
    expectTypeOf<OpenedFile['handle']>().toEqualTypeOf<FileHandle>()
    expectTypeOf<OpenedFile['assets']>().toEqualTypeOf<AssetStoreHandle>()
    expectTypeOf<PlatformApi['createAssetStore']>().toEqualTypeOf<() => Promise<AssetStoreHandle>>()
    expectTypeOf<PlatformApi['pickImage']>().toEqualTypeOf<
      (store: AssetStoreHandle) => Promise<{ readonly id: string } | null>
    >()
    expectTypeOf<PlatformApi['importImage']>().toEqualTypeOf<
      (store: AssetStoreHandle, data: Uint8Array<ArrayBuffer>) => Promise<{ readonly id: string }>
    >()
    expectTypeOf<PlatformApi['listAssets']>().toEqualTypeOf<
      (store: AssetStoreHandle) => Promise<{ readonly id: string; readonly size: number; readonly excluded: boolean }[]>
    >()
    expectTypeOf<PlatformApi['setAssetsExcluded']>().toEqualTypeOf<
      (store: AssetStoreHandle, ids: readonly string[], isExcluded: boolean) => Promise<void>
    >()
    expectTypeOf<PlatformApi['saveSameNamePdf']>().toEqualTypeOf<
      (file: FileHandle, data: Uint8Array<ArrayBuffer>, shouldOverwrite: boolean) => Promise<SameNamePdfResult>
    >()
    expectTypeOf<SameNamePdfResult>().toEqualTypeOf<
      { readonly status: 'written'; readonly name: string } | { readonly status: 'conflict'; readonly name: string }
    >()
    expectTypeOf<PlatformApi['saveDocument']>().toEqualTypeOf<
      (file: DocumentFile, target?: FileHandle) => Promise<FileHandle | null>
    >()
    expectTypeOf<DocumentFile>().toEqualTypeOf<{
      readonly document: TepstDocument
      readonly assets: AssetStoreHandle
    }>()
    expectTypeOf<PlatformApi['capabilities']>().toEqualTypeOf<PlatformCapabilities>()
  })
})

describe('isDocumentSettingsShape', () => {
  it('既定の文書の設定は構造として正しい', () => {
    expect(isDocumentSettingsShape(DEFAULT_DOCUMENT_SETTINGS)).toBe(true)
  })

  it('キーや型が違うものは正しくない', () => {
    const base = DEFAULT_DOCUMENT_SETTINGS
    expect(isDocumentSettingsShape(null)).toBe(false)
    expect(isDocumentSettingsShape({})).toBe(false)
    expect(isDocumentSettingsShape({ ...base, text: { ...base.text, font: 'XITS' } })).toBe(false)
    expect(isDocumentSettingsShape({ ...base, math: { trailingPunctuation: [1] } })).toBe(false)
    expect(isDocumentSettingsShape({ ...base, page: { ...base.page, columns: 0 } })).toBe(false)
    expect(isDocumentSettingsShape({ ...base, plugins: [{ id: 'a' }] })).toBe(false)
    expect(isDocumentSettingsShape({ ...base, page: { ...base.page, extra: 1 } })).toBe(false)
    expect(isDocumentSettingsShape({ ...base, extra: 1 })).toBe(false)
    expect(isDocumentSettingsShape({ ...base, plugins: [{ id: 'a', version: '1', extra: 1 }] })).toBe(false)
  })
})
