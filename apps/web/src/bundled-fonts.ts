// 初版: Codex / GPT-6.2 Sol / 2026-12-02 (#123)

import type { TepstError } from '@tepst/platform'

// Vite に別ファイルとして出力させ、デスクトップと同じ名前の順で Rust に渡す。
const fontUrls = import.meta.glob<string>('../../../resources/fonts/*.{otf,ttf,otc,ttc}', {
  eager: true,
  caseSensitive: false,
  import: 'default',
  query: '?url&no-inline',
})

const fetchBundledFonts = (): Promise<Uint8Array[]> =>
  Promise.all(
    Object.entries(fontUrls)
      .sort(([left], [right]) => {
        if (left === right) {
          return 0
        }
        return left < right ? -1 : 1
      })
      .map(async ([path, url]) => {
        try {
          const response = await fetch(url)
          if (!response.ok) {
            throw new Error(`HTTP ${String(response.status)}`)
          }
          return new Uint8Array(await response.arrayBuffer())
        } catch (error: unknown) {
          const fontError: TepstError = {
            code: 'IO',
            message: `同梱フォントを読めません: ${path.split('/').at(-1) ?? path}: ${String(error)}`,
          }
          // eslint-disable-next-line @typescript-eslint/only-throw-error -- Worker の境界で { code, message } を返す
          throw fontError
        }
      }),
  )

/** 取得中と取得済みのフォントを共有し、失敗したら次の要求で読み直す。 */
export const createBundledFontLoader = <T>(
  wasmReady: Promise<unknown>,
  load: (files: Uint8Array[]) => T,
): (() => Promise<T>) => {
  let cached: Promise<T> | undefined
  const read = async (): Promise<T> => {
    const [, files] = await Promise.all([wasmReady, fetchBundledFonts()])
    return load(files)
  }
  return () => {
    if (cached !== undefined) {
      return cached
    }
    const attempt = read()
    cached = attempt
    // 先読みの失敗を処理し、待機中の呼び出し元には元の失敗を返す。
    // eslint-disable-next-line promise/prefer-await-to-then -- 元の Promise を待たずに共有し、失敗だけを監視する
    void attempt.catch(() => {
      cached = undefined
    })
    return attempt
  }
}
