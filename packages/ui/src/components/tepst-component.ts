// 初版: Claude Code / claude-opus-5-5 / 2026-10-31 (#25)

/** `defineEmits` に渡す形を、テンプレートの `@click` が使う `onClick` の形にする */
type EmitsAsProps<Emits> = {
  readonly [Name in keyof Emits & string as `on${Capitalize<Name>}`]?: Emits[Name] extends unknown[]
    ? (...args: Emits[Name]) => void
    : never
}

/**
 * `@tepst/ui` が公開する部品の型。利用側のテンプレートの検査（vue-tsc）に要る props・イベント・slot だけを持つ。
 *
 * 部品ライブラリの型を外に出さないため、また素の TypeScript（`.vue` を shim でしか解決できない）でも
 * 同じ型に見えるように、SFC の型をそのまま公開しない。SFC は同じ props・emits の型を `.ts` から import して使い、
 * 入口（index.ts）の代入で SFC とこの型が合っていることを vue-tsc が検査する（#25）。
 */
export type TepstComponent<Props, Emits = object, Slots = object> = new () => {
  readonly $props: Props & EmitsAsProps<Emits>
  readonly $slots: Slots
}
