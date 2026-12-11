// 初版: Claude Code / Sonnet 5.5 / 2026-12-11 (#567)
//
// gifenc には型定義が無いので、使う範囲だけを宣言する。

declare module 'gifenc' {
  type Palette = number[][]

  interface Encoder {
    writeFrame(
      index: Uint8Array,
      width: number,
      height: number,
      options?: {
        palette?: Palette
        delay?: number
        transparent?: boolean
        transparentIndex?: number
        dispose?: number
      },
    ): void
    finish(): void
    bytes(): Uint8Array
  }

  const gifenc: {
    // eslint-disable-next-line @typescript-eslint/naming-convention -- gifenc の公開する関数の名前
    GIFEncoder(): Encoder
    quantize(rgba: Uint8Array, maxColors: number): Palette
    applyPalette(rgba: Uint8Array, palette: Palette): Uint8Array
  }
  // eslint-disable-next-line import-x/no-default-export -- gifenc は CommonJS として既定の export を持つ
  export default gifenc
}
