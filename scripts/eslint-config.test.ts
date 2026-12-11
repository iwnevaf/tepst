// 初版: Claude Code / Opus 5.5 / 2026-12-04 (#368)
// eslint.config.js の Vue のテンプレートの検査（生の入力要素の禁止と、テンプレートの disable のコメント）のテスト。
// `pnpm test:scripts`（node:test）で実行する。プロセッサーを含めて確かめるため、実際の設定で lint する。

import assert from 'node:assert/strict'
import { describe, test } from 'node:test'

import { ESLint } from 'eslint'

const eslint = new ESLint({ cwd: import.meta.dirname + '/..' })

/** 型情報つきの検査が通るよう、実在するファイルのパスで中身だけを差し替えて lint する */
const FILE_PATHS = {
  app: 'packages/app/src/screens/AboutDialog.vue',
  ui: 'packages/ui/src/components/TepstSwitch.vue',
} as const

const lint = async (
  template: string,
  {
    area = 'app',
    before = '',
    script = '',
  }: { readonly area?: keyof typeof FILE_PATHS; readonly before?: string; readonly script?: string } = {},
): Promise<readonly string[]> => {
  const code = `<script setup lang="ts">${script}</script>\n${before}<template>\n${template}\n</template>\n`
  const [result] = await eslint.lintText(code, { filePath: FILE_PATHS[area] })
  assert.ok(result)
  return result.messages.map((message) => `${String(message.line)}:${message.ruleId ?? 'fatal'}`)
}

const RAW = 'vue/no-restricted-html-elements'
const VARIANT = 'tepst/vue-no-raw-control-variants'
const DESCRIPTION = 'tepst/vue-template-disable-description'
const UNUSED = 'vue/comment-directive'

void describe('生の入力要素', () => {
  void test('小文字の 5 種類を、packages/app と packages/ui の両方で止める', async () => {
    const template = '  <div><button /><input /><textarea /><select /><dialog /></div>'
    for (const area of ['app', 'ui'] as const) {
      assert.deepEqual(await lint(template, { area }), [`3:${RAW}`, `3:${RAW}`, `3:${RAW}`, `3:${RAW}`, `3:${RAW}`])
    }
  })

  void test('大文字を混ぜたタグを止める', async () => {
    assert.deepEqual(await lint('  <div><bUtToN /><INPUT /></div>'), [`3:${VARIANT}`, `3:${VARIANT}`])
  })

  void test('is が文字列の定数の component を止める（型の注釈を付けても）', async () => {
    const template = [
      `  <component :is="'button'" />`,
      '  <component :is="`dialog`" />',
      `  <component :is="('input' as string)" />`,
      `  <component :is="'select' satisfies string" />`,
    ].join('\n')
    assert.deepEqual(await lint(template), [`3:${VARIANT}`, `4:${VARIANT}`, `5:${VARIANT}`, `6:${VARIANT}`])
  })

  void test('部品と、is が変数の component は通す', async () => {
    assert.deepEqual(await lint('  <div><TepstButton /><component :is="target" /><span /></div>'), [])
  })

  void test('import した部品は、生の要素と同じ名前でも通す', async () => {
    const script = "\nimport { TepstButton as Button, TepstDialog as Dialog } from '@tepst/ui'\n"
    // import した名前・camelCase・PascalCase で当たれば部品として描画される（Vue の解決と同じ）
    assert.deepEqual(await lint('  <div><Button /><Dialog /></div>', { script }), [])
    // 当たらない大文字のタグは、生の要素になるので止める（<script setup> の 3 行の後なので 5 行目）
    assert.deepEqual(await lint('  <div><Button /><Dialog /><INPUT /></div>', { script }), [`5:${VARIANT}`])
  })

  void test('Options API の components に登録した部品は、生の要素と同じ名前でも通す', async () => {
    const code = [
      '<script lang="ts">',
      "import { defineComponent } from 'vue'",
      "import { TepstButton } from '@tepst/ui'",
      'export default defineComponent({ components: { Button: TepstButton } })',
      '</script>',
      '<template><Button /><INPUT /></template>',
      '',
    ].join('\n')
    const [result] = await eslint.lintText(code, { filePath: FILE_PATHS.app })
    const variants = result?.messages.filter((message) => message.ruleId === VARIANT) ?? []
    assert.deepEqual(
      variants.map((message) => message.message),
      ['生の <input> を書かない。部品ライブラリの部品で作る（ADR-0007・10 §5.2）。'],
    )
  })
})

void describe('テンプレートの disable のコメント', () => {
  void test('理由つきの disable は通す', async () => {
    const template = [`  <!-- eslint-disable-next-line ${RAW} -- 検査用 -->`, '  <button />'].join('\n')
    assert.deepEqual(await lint(template), [])
  })

  void test('理由の無い eslint-disable-next-line を止める', async () => {
    const template = [`  <!-- eslint-disable-next-line ${RAW} -->`, '  <button />'].join('\n')
    assert.deepEqual(await lint(template), [`3:${DESCRIPTION}`])
  })

  void test('理由の無い一括の disable を、どこに置いても止める', async () => {
    // <template> の中・<template> の前・<script> と <template> の間・1 行のテンプレート
    assert.deepEqual(await lint('  <!-- eslint-disable -->\n  <input />'), [`3:${DESCRIPTION}`])
    assert.deepEqual(await lint('  <input />', { before: '<!-- eslint-disable -->\n' }), [`2:${DESCRIPTION}`])
    const [result] = await eslint.lintText(
      '<!-- eslint-disable -->\n<script setup lang="ts"></script>\n<template><button /></template>\n',
      { filePath: FILE_PATHS.app },
    )
    // ファイルの先頭の一括の disable は、eslint-plugin-vue では抑止として効かず、使われていないとも報告される
    assert.ok(result?.messages.some((message) => message.line === 1 && message.ruleId === DESCRIPTION))
    const [oneLine] = await eslint.lintText(
      '<script setup lang="ts"></script>\n<template><!-- eslint-disable-line --><button /></template>\n',
      { filePath: FILE_PATHS.app },
    )
    assert.deepEqual(
      oneLine?.messages.map((message) => `${String(message.line)}:${message.ruleId ?? 'fatal'}`),
      [`2:${DESCRIPTION}`],
    )
  })

  void test('区切りのハイフンだけで理由が空の disable を止める', async () => {
    const template = [`  <!-- eslint-disable-next-line ${RAW} --- -->`, '  <button />'].join('\n')
    assert.deepEqual(await lint(template), [`3:${DESCRIPTION}`])
  })

  void test('ルール名つきで理由の無い disable と disable-line を止める', async () => {
    assert.deepEqual(await lint(`  <!-- eslint-disable ${RAW} -->\n  <input />`), [`3:${DESCRIPTION}`])
    assert.deepEqual(await lint(`  <input /><!-- eslint-disable-line ${RAW} -->`), [`3:${DESCRIPTION}`])
  })

  void test('使われていない disable を報告する', async () => {
    const template = [`  <!-- eslint-disable-next-line ${RAW} -- 検査用 -->`, '  <span />'].join('\n')
    assert.deepEqual(await lint(template), [`3:${UNUSED}`])
  })
})
