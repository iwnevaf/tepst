// 初版: Claude Code / claude-opus-5-5 / 2026-10-31 (#25)
//
// 素の TypeScript（typescript-eslint の project service）が `.vue` の import を解決するための宣言。
// `.vue` はここでは「何かの部品」としてだけ見える。実際の型は vue-tsc が `.vue` のファイルから読む
// （vue-tsc では実際のファイルが優先され、この宣言は使われない）。
// packages/ui の入口（index.ts）から参照するので、@tepst/ui を使うパッケージにも効く。

declare module '*.vue' {
  import type { DefineComponent } from 'vue'

  // 後ろの構築シグネチャは、入口（index.ts）が型を付けて公開する代入を素の TypeScript でも通すためのもの
  const component: DefineComponent & (new () => { $props: Record<string, unknown>; $slots: Record<string, unknown> })
  // eslint-disable-next-line import-x/no-default-export -- `.vue` の import の形（SFC の default export）に合わせる宣言なので
  export default component
}
