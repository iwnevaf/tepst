// 初版: Claude Code / claude-opus-5-5 / 2026-10-30 (#17)
//
// ESLint の設定（flat config）。リポジトリ全体でこの 1 ファイルだけを使う。
// 規約は docs/10_conventions.md（§3・§5）、パッケージ間の import 制限は
// 02 §8 の 3・4 と ADR-0007 に従う。

import js from '@eslint/js'
import eslintComments from '@eslint-community/eslint-plugin-eslint-comments/configs'
import { defineConfig } from 'eslint/config'
import { createNodeResolver, importX } from 'eslint-plugin-import-x'
import promise from 'eslint-plugin-promise'
import unicorn from 'eslint-plugin-unicorn'
import pluginVue from 'eslint-plugin-vue'
import globals from 'globals'
import tseslint from 'typescript-eslint'

// ---------------------------------------------------------------------------
// コメントの TODO の形（10 §1.3）: 行頭の TODO は `TODO(#<Issue 番号>): 内容` だけを許す
// ---------------------------------------------------------------------------

// コメントの各行の先頭（`*` の後も含む）にある TODO だけを対象にする。文中で TODO という語に触れるのは許す
const TODO_PATTERN = /^\s*(?:\*\s*)?TODO\b/
const VALID_TODO_PATTERN = /^\s*(?:\*\s*)?TODO\(#\d+\): \S/

const todoFormatRule = {
  meta: {
    type: 'suggestion',
    docs: { description: 'TODO コメントに Issue 番号を付ける（TODO(#<Issue 番号>): 内容）' },
    schema: [],
    messages: {
      invalid: 'TODO には Issue 番号を付ける（例: `TODO(#12): 内容`）。10_conventions §1.3',
    },
  },
  create: (context) => ({
    Program: () => {
      for (const comment of context.sourceCode.getAllComments()) {
        const lines = comment.value.split('\n')
        if (lines.some((line) => TODO_PATTERN.test(line) && !VALID_TODO_PATTERN.test(line))) {
          context.report({ loc: comment.loc, messageId: 'invalid' })
        }
      }
    },
  }),
}

// ---------------------------------------------------------------------------
// Vue のテンプレートの検査（ADR-0007・10 §5.2・#368）
// ---------------------------------------------------------------------------

/** 生で書かない操作できる要素（ADR-0007 の 1）。部品ライブラリの部品で作る */
const RAW_CONTROL_ELEMENTS = ['input', 'textarea', 'select', 'button', 'dialog']

/** Vue のテンプレートを持つファイルだけで、テンプレートの訪問者を登録する */
const templateBodyVisitor = (context, visitor) =>
  context.sourceCode.parserServices?.defineTemplateBodyVisitor?.(visitor) ?? {}

// テンプレートの `<!-- eslint-disable... -->` は vue/comment-directive が処理し、
// @eslint-community/eslint-comments/require-description の対象にならない。JS のコメントと同じく、
// 抑止には ` -- <理由>` を必須にする（10 §5.3）。<template> の外の SFC の最上位のコメントも、
// vue/comment-directive は抑止として扱うので対象にする
const TEMPLATE_DISABLE_PATTERN = /^\s*eslint-disable(?:-line|-next-line)?(?:\s|$)/
// vue/comment-directive と同じく、最初の `\s-{2,}\s` で区切り、その後ろを理由とする（`---` だけで理由が空のものは通さない）
const DIRECTIVE_DESCRIPTION_SEPARATOR = /\s-{2,}\s/u

/** disable のコメントに、空でない理由があるか */
const hasDirectiveDescription = (value) => {
  const separator = DIRECTIVE_DESCRIPTION_SEPARATOR.exec(value)
  return separator !== null && value.slice(separator.index + separator[0].length).trim() !== ''
}
const TEMPLATE_DISABLE_DESCRIPTION_RULE = 'tepst/vue-template-disable-description'

const templateDisableDescriptionRule = {
  meta: {
    type: 'suggestion',
    docs: { description: 'テンプレートの eslint-disable のコメントに理由を書く' },
    schema: [],
    messages: {
      missing:
        'テンプレートの eslint-disable には理由を書く（例: `<!-- eslint-disable-next-line <ルール> -- 理由 -->`）。10 §5.3',
    },
  },
  create: (context) => ({
    Program: () => {
      const parserServices = context.sourceCode.parserServices
      const comments =
        parserServices?.getDocumentFragment?.()?.comments ?? context.sourceCode.ast.templateBody?.comments ?? []
      for (const comment of comments) {
        if (TEMPLATE_DISABLE_PATTERN.test(comment.value) && !hasDirectiveDescription(comment.value)) {
          context.report({ loc: comment.loc, messageId: 'missing' })
        }
      }
    },
  }),
}

/**
 * eslint-plugin-vue のプロセッサーを包む。元のプロセッサーは、テンプレートの disable のコメントで
 * メッセージを抑止する。理由の無い一括の `<!-- eslint-disable -->` が、それ自体の報告まで抑止しないよう、
 * tepst/vue-template-disable-description のメッセージは抑止にかけずに残す
 */
const createVueProcessor = (baseProcessor) => ({
  ...baseProcessor,
  meta: { name: 'tepst/vue' },
  postprocess: (messages, filename) => {
    const [first = [], ...rest] = messages
    const kept = first.filter((message) => message.ruleId === TEMPLATE_DISABLE_DESCRIPTION_RULE)
    const others = first.filter((message) => message.ruleId !== TEMPLATE_DISABLE_DESCRIPTION_RULE)
    const result = baseProcessor.postprocess([others, ...rest], filename)
    return [...result, ...kept].sort((a, b) => (a.line ?? 0) - (b.line ?? 0) || (a.column ?? 0) - (b.column ?? 0))
  },
})

/** `is` に渡す式から、型の注釈など（`as`・`satisfies`・`!`・`<T>`）を外す */
const unwrapTypeExpression = (expression) => {
  let current = expression
  while (
    current?.type === 'TSAsExpression' ||
    current?.type === 'TSSatisfiesExpression' ||
    current?.type === 'TSNonNullExpression' ||
    current?.type === 'TSTypeAssertion'
  ) {
    current = current.expression
  }
  return current
}

/** `<component :is="'button'">` の `is` が文字列の定数なら、その値を返す */
const staticComponentIs = (element) => {
  for (const attribute of element.startTag.attributes) {
    if (!attribute.directive || attribute.key.name.name !== 'bind') continue
    if (attribute.key.argument?.type !== 'VIdentifier' || attribute.key.argument.name !== 'is') {
      continue
    }
    const expression = unwrapTypeExpression(attribute.value?.expression)
    if (expression?.type === 'Literal' && typeof expression.value === 'string') {
      return expression.value
    }
    if (expression?.type === 'TemplateLiteral' && expression.expressions.length === 0) {
      return expression.quasis[0]?.value.cooked ?? undefined
    }
  }
  return undefined
}

const camelize = (name) => name.replaceAll(/-(\w)/gu, (_, letter) => letter.toUpperCase())
const capitalize = (name) => name.charAt(0).toUpperCase() + name.slice(1)

/** `components: { ... }` に登録した名前を集める（Options API・defineComponent の引数） */
const collectRegisteredComponents = (node, names) => {
  if (node === null || typeof node !== 'object') return
  if (Array.isArray(node)) {
    for (const child of node) collectRegisteredComponents(child, names)
    return
  }
  if (
    node.type === 'Property' &&
    !node.computed &&
    (node.key.type === 'Identifier' ? node.key.name : node.key.value) === 'components' &&
    node.value.type === 'ObjectExpression'
  ) {
    for (const property of node.value.properties) {
      if (property.type !== 'Property' || property.computed) continue
      const name = property.key.type === 'Identifier' ? property.key.name : property.key.value
      if (typeof name === 'string') names.add(name)
    }
  }
  for (const [key, value] of Object.entries(node)) {
    if (key !== 'parent' && key !== 'loc' && key !== 'range') collectRegisteredComponents(value, names)
  }
}

/** テンプレートから部品として使える名前（`<script setup>` の最上位の宣言・import と、`components` の登録） */
const collectComponentBindings = (program) => {
  const names = new Set()
  for (const statement of program.body) {
    const declaration = statement.type.startsWith('Export') ? (statement.declaration ?? statement) : statement
    if (declaration.type === 'ImportDeclaration') {
      for (const specifier of declaration.specifiers) names.add(specifier.local.name)
    } else if (declaration.type === 'VariableDeclaration') {
      for (const declarator of declaration.declarations) {
        if (declarator.id.type === 'Identifier') names.add(declarator.id.name)
      }
    } else if (
      (declaration.type === 'FunctionDeclaration' || declaration.type === 'ClassDeclaration') &&
      declaration.id
    ) {
      names.add(declaration.id.name)
    }
  }
  collectRegisteredComponents(program.body, names)
  return names
}

/** Vue と同じ規則（そのまま・camelCase・PascalCase）で、タグ名が部品の名前に当たるか */
const resolvesToComponent = (rawName, bindings) =>
  [rawName, camelize(rawName), capitalize(camelize(rawName))].some((name) => bindings.has(name))

// vue/no-restricted-html-elements は、小文字で書いた HTML の要素だけを見る。大文字を混ぜたタグ（`<bUtToN>`）と、
// `<component :is="'button'">` も、同じ名前の部品が無ければ生の要素になるので、ここで止める。
// import した部品（`import { TepstButton as Button }` の `<Button />`）は、部品として描画されるので止めない
const rawControlVariantsRule = {
  meta: {
    type: 'problem',
    docs: { description: '大文字を混ぜたタグや動的な部品で、生の入力要素を書かない' },
    schema: [],
    messages: {
      raw: '生の <{{element}}> を書かない。部品ライブラリの部品で作る（ADR-0007・10 §5.2）。',
    },
  },
  create: (context) => {
    let bindings
    const componentBindings = () => (bindings ??= collectComponentBindings(context.sourceCode.ast))
    return templateBodyVisitor(context, {
      VElement: (element) => {
        const lowerName = element.rawName.toLowerCase()
        if (
          element.rawName !== lowerName &&
          RAW_CONTROL_ELEMENTS.includes(lowerName) &&
          !resolvesToComponent(element.rawName, componentBindings())
        ) {
          context.report({ node: element.startTag, messageId: 'raw', data: { element: lowerName } })
          return
        }
        if (lowerName !== 'component') return
        const target = staticComponentIs(element)?.trim().toLowerCase()
        if (target !== undefined && RAW_CONTROL_ELEMENTS.includes(target)) {
          context.report({ node: element.startTag, messageId: 'raw', data: { element: target } })
        }
      },
    })
  },
}

const tepstPlugin = {
  meta: { name: 'tepst' },
  rules: {
    'todo-format': todoFormatRule,
    'vue-template-disable-description': templateDisableDescriptionRule,
    'vue-no-raw-control-variants': rawControlVariantsRule,
  },
}

// ---------------------------------------------------------------------------
// パッケージ間の import 制限（02 §8 の 3・4、ADR-0007、10 §5）
//
// 将来入る依存（vue・vuetify・Tiptap など）の名前も先に書いておく。
// pnpm の厳格な依存解決（package.json に書いていないものは import できない）と二重に止める。
// ---------------------------------------------------------------------------

/** UI フレームワーク（02 §8 の 4） */
const UI_FRAMEWORKS = {
  group: [
    'vue',
    'vue/*',
    '@vue/*',
    // Vue に依存するライブラリ（vue-i18n・vue-router・VueUse など）
    'vue-*',
    '@vueuse/*',
    '@intlify/*',
    'react',
    'react/*',
    'react-dom',
    'react-dom/*',
    'preact',
    'preact/*',
  ],
  message: 'UI フレームワークとそれに依存するライブラリを使わない（02 §8 の 4・ADR-0002）。',
}

/** 状態管理ライブラリ（全パッケージで使わない。状態は AppApi.state だけが持つ。ADR-0002） */
const STATE_LIBRARIES = {
  group: ['pinia', 'pinia/*'],
  message: 'Pinia などの状態管理ライブラリは使わない。状態は AppApi.state だけが持つ（ADR-0002）。',
}

/** UI 部品ライブラリ（packages/ui の中だけで使う。ADR-0007） */
const UI_KITS = {
  group: ['vuetify', 'vuetify/*', 'primevue', 'primevue/*', '@mui/*'],
  message: '部品ライブラリは packages/ui の中だけで使う（02 §8 の 3・ADR-0007）。',
}

/** 実行環境固有の API（apps/* の Platform 実装の中だけで使う） */
const RUNTIME_APIS = {
  group: [
    '@tauri-apps/*',
    'electron',
    'electron/*',
    '*.wasm',
    '**/wasm',
    '**/wasm/**',
    '@tepst/app-tauri',
    '@tepst/app-electron',
    '@tepst/app-web',
  ],
  message: '実行環境固有の API は apps/* の Platform 実装の中だけで使う（02 §8 の 3）。',
}

/** Tiptap（packages/editor-core の中だけで使う） */
const TIPTAP = {
  group: ['@tiptap/*', 'prosemirror-*'],
  message: 'Tiptap は packages/editor-core の中だけで使う（AppApi を通す。ADR-0007）。',
}

/** Tiptap の UI フレームワーク向けのつなぎ（editor-core は UI フレームワークに依存しない） */
const TIPTAP_UI_BINDINGS = {
  group: ['@tiptap/vue-3', '@tiptap/vue-3/*', '@tiptap/react', '@tiptap/react/*'],
  message: 'Tiptap の UI フレームワーク向けのつなぎは使わない（02 §8 の 4）。',
}

/** @tepst の各パッケージ（その層から import してはいけないもの） */
const tepstPackages = (names, message) => ({
  group: names.flatMap((name) => [`@tepst/${name}`, `@tepst/${name}/*`]),
  message,
})

/**
 * 開発版だけの未実装の項目の一覧（04 §5.5）。各 apps/* の入口（main.ts）だけが import する。
 * 他から import すると、本番ビルドに入る（型は placeholder-action.ts から import する）。
 */
const DEV_PLACEHOLDERS = {
  group: ['@tepst/app-core/dev-placeholders', '**/dev-placeholders', '**/dev-placeholders.ts'],
  message:
    '開発版だけの項目の一覧は apps/* の入口（main.ts）だけが import する。画面は AppApi.placeholderActions を使う（04 §5.5）。',
}

/** パッケージごとの制限。キーは packages/ のディレクトリ名 */
const RESTRICTED_IMPORTS = {
  platform: [
    UI_FRAMEWORKS,
    UI_KITS,
    RUNTIME_APIS,
    TIPTAP,
    tepstPackages(
      ['editor-core', 'app-core', 'ui', 'app'],
      'platform は最下層なので他の @tepst パッケージに依存しない（04 §1）。',
    ),
  ],
  'editor-core': [
    UI_FRAMEWORKS,
    UI_KITS,
    RUNTIME_APIS,
    TIPTAP_UI_BINDINGS,
    tepstPackages(['app-core', 'ui', 'app'], 'editor-core から上の層を import しない（ADR-0007）。'),
  ],
  'app-core': [
    UI_FRAMEWORKS,
    UI_KITS,
    RUNTIME_APIS,
    TIPTAP,
    tepstPackages(['ui', 'app'], 'app-core から UI の層を import しない（ADR-0007）。'),
  ],
  ui: [
    RUNTIME_APIS,
    TIPTAP,
    tepstPackages(
      ['platform', 'editor-core', 'app-core', 'app'],
      'UI 部品はロジックを知らない。props で受け取る（04 §1・ADR-0007）。',
    ),
  ],
  app: [
    UI_KITS,
    RUNTIME_APIS,
    TIPTAP,
    tepstPackages(
      ['platform', 'editor-core'],
      'packages/app は AppApi（@tepst/app-core）を通してだけロジックとやり取りする（02 §8 の 3・ADR-0007）。',
    ),
  ],
}

/** app-core のテストは、一覧の中身を検査するために import してよい */
const APP_CORE_TESTS = 'packages/app-core/src/**/*.test.ts'

const restrictedImportConfigs = [
  ...Object.entries(RESTRICTED_IMPORTS).map(([name, patterns]) => ({
    name: `tepst/restricted-imports/${name}`,
    files: [`packages/${name}/**/*.{ts,vue}`],
    ignores: name === 'app-core' ? [APP_CORE_TESTS] : [],
    rules: {
      'no-restricted-imports': ['error', { patterns: [...patterns, STATE_LIBRARIES, DEV_PLACEHOLDERS] }],
    },
  })),
  {
    name: 'tepst/restricted-imports/app-core-tests',
    files: [APP_CORE_TESTS],
    rules: {
      'no-restricted-imports': ['error', { patterns: [...RESTRICTED_IMPORTS['app-core'], STATE_LIBRARIES] }],
    },
  },
  {
    name: 'tepst/restricted-imports/apps',
    files: ['apps/**/*.{ts,vue}'],
    // 入口だけが、開発版の一覧を取り込む
    ignores: ['apps/*/src/main.ts', 'apps/electron/src/renderer/main.ts'],
    rules: {
      'no-restricted-imports': ['error', { patterns: [DEV_PLACEHOLDERS] }],
    },
  },
]

// ---------------------------------------------------------------------------
// 命名（10 §3.2）
// ---------------------------------------------------------------------------

const namingConventionOptions = [
  { selector: 'default', format: ['strictCamelCase'], leadingUnderscore: 'forbid', trailingUnderscore: 'forbid' },
  // import した名前は相手のパッケージの名前に従う
  { selector: 'import', format: null },
  // 使わない引数は _ で始める（noUnusedParameters。Promise の resolve・IPC の event など、位置で決まる引数）
  { selector: 'parameter', modifiers: ['unused'], format: ['strictCamelCase'], leadingUnderscore: 'require' },
  // モジュールの最上位で変わらない値だけ UPPER_CASE を許す
  { selector: 'variable', modifiers: ['const', 'global'], format: ['strictCamelCase', 'UPPER_CASE'] },
  // 真偽値の変数・引数は is / has / can / should で始める。プロパティは対象外（04 §2 の PlatformCapabilities など）
  {
    selector: ['variable', 'parameter'],
    types: ['boolean'],
    format: ['StrictPascalCase'],
    prefix: ['is', 'has', 'can', 'should'],
  },
  { selector: 'typeLike', format: ['StrictPascalCase'] },
  // interface に I 接頭辞を付けない
  { selector: 'interface', format: ['StrictPascalCase'], custom: { regex: '^I[A-Z]', match: false } },
  // エラーコード（10 §4）を表のキーにできるように、プロパティには UPPER_CASE も許す
  { selector: ['objectLiteralProperty', 'typeProperty'], format: ['strictCamelCase', 'UPPER_CASE'] },
  // 引用符が必要なプロパティ（i18n のキー `error.INVALID_DOCUMENT`・HTTP ヘッダーなど）は対象外
  {
    selector: ['objectLiteralProperty', 'typeProperty'],
    modifiers: ['requiresQuotes'],
    format: null,
  },
]

// 生成物（02 §5）とビルドの出力は検査しない
const IGNORES = [
  '.worktrees/',
  '**/node_modules/',
  '**/dist/',
  '**/out/',
  '**/target/',
  '**/generated/',
  'apps/web/src/wasm/',
  'apps/electron/native/',
  // 試作は製品のコードと混ぜない使い捨てのコードなので、製品の規約を当てない（02 §5、#44）
  'prototypes/',
]

export default defineConfig(
  { name: 'tepst/ignores', ignores: IGNORES },
  {
    name: 'tepst/linter-options',
    linterOptions: { reportUnusedDisableDirectives: 'error' },
  },
  js.configs.recommended,
  tseslint.configs.strictTypeChecked,
  eslintComments.recommended,
  {
    name: 'tepst/base',
    languageOptions: {
      ecmaVersion: 'latest',
      sourceType: 'module',
      parserOptions: {
        projectService: true,
        tsconfigRootDir: import.meta.dirname,
        // .ts と .vue の両方に同じ値を渡す。typescript-eslint の project service は 1 つで、値が変わるたびに
        // 設定を更新してプロジェクトを読み直す。Vuetify の型を含むプログラムを作り直すことになり、
        // ファイルの種類が切り替わるとヒープが足りなくなる（#25）
        extraFileExtensions: ['.vue'],
      },
    },
    plugins: {
      'import-x': importX,
      promise,
      unicorn,
      tepst: tepstPlugin,
    },
    settings: {
      'import-x/extensions': ['.ts', '.js', '.vue'],
      // no-relative-packages が import 先のパスを解決するために使う
      'import-x/resolver-next': [createNodeResolver({ extensions: ['.ts', '.js', '.vue'] })],
    },
    rules: {
      // 10 §1.3・§5.3
      'tepst/todo-format': 'error',
      '@eslint-community/eslint-comments/require-description': 'error',
      '@eslint-community/eslint-comments/no-unused-disable': 'error',

      // 10 §3.1: default export を使わない
      'import-x/no-default-export': 'error',
      // 10 §3.1.2: import の並び
      'import-x/first': 'error',
      'import-x/newline-after-import': 'error',
      'import-x/no-duplicates': 'error',
      'import-x/order': [
        'error',
        {
          groups: ['builtin', 'external', 'internal', ['parent', 'sibling', 'index'], 'type'],
          'newlines-between': 'always',
          alphabetize: { order: 'asc', caseInsensitive: true },
        },
      ],
      // 他のパッケージの中を相対パスで import して制限をすり抜けない
      'import-x/no-relative-packages': 'error',

      // 10 §3.1.1: 関数はアロー関数で書く
      'func-style': ['error', 'expression'],
      'prefer-arrow-callback': 'error',
      '@typescript-eslint/explicit-module-boundary-types': 'error',

      // 10 §3.1.2
      'promise/prefer-await-to-then': 'error',
      'unicorn/no-for-each': 'error',
      'prefer-const': 'error',
      eqeqeq: ['error', 'smart'],
      'no-nested-ternary': 'error',

      // 10 §3.3: enum を使わない。オブジェクトの形は interface で書く
      'no-restricted-syntax': [
        'error',
        { selector: 'TSEnumDeclaration', message: 'enum は使わず、文字列リテラルの union にする（10 §3.3）。' },
      ],
      '@typescript-eslint/consistent-type-definitions': ['error', 'interface'],

      // 10 §3.2
      '@typescript-eslint/naming-convention': ['error', ...namingConventionOptions],
    },
  },
  // Vue の単一ファイルコンポーネント（.vue）。<script> は typescript-eslint で型情報つきで検査する
  ...pluginVue.configs['flat/recommended'],
  {
    name: 'tepst/vue',
    files: ['**/*.vue'],
    languageOptions: {
      parserOptions: {
        parser: tseslint.parser,
      },
    },
    rules: {
      // 型検査（vue-tsc）と typescript-eslint が効くように、<script> は TypeScript で書く
      'vue/block-lang': ['error', { script: { lang: 'ts' } }],
      // 書式は Prettier に任せる（10 §3.1）。eslint-plugin-vue の書式のルールは Prettier とぶつかるので止める
      ...Object.fromEntries(
        Object.entries(pluginVue.rules)
          .filter(([, rule]) => rule.meta?.type === 'layout')
          .map(([ruleName]) => [`vue/${ruleName}`, 'off']),
      ),
    },
  },
  {
    // テンプレートの disable のコメントも、JS のコメントと同じく理由を必須にし、使われていないものを報告する（10 §5.3）
    name: 'tepst/vue-template-directives',
    files: ['**/*.vue'],
    processor: createVueProcessor(pluginVue.processors.vue),
    rules: {
      'vue/comment-directive': ['error', { reportUnusedDisableDirectives: true }],
      'tepst/vue-template-disable-description': 'error',
    },
  },
  {
    // 操作できる要素は部品ライブラリの部品で作る（ADR-0007・#363）。テンプレートに生の入力要素を書かない。
    // 例外は、理由つきの disable コメントにする（tepst/vue-template-disable-description で理由を必須にしている）
    name: 'tepst/vue-no-raw-controls',
    files: ['packages/ui/**/*.vue', 'packages/app/**/*.vue'],
    rules: {
      'vue/no-restricted-html-elements': [
        'error',
        ...RAW_CONTROL_ELEMENTS.map((element) => ({
          element: [element],
          message: `生の <${element}> を書かない。部品ライブラリの部品で作る（ADR-0007・10 §5.2）。`,
        })),
      ],
      'tepst/vue-no-raw-control-variants': 'error',
    },
  },
  ...restrictedImportConfigs,
  {
    // ツールの設定ファイル（JS）は型情報を使わずに検査する
    name: 'tepst/config-files',
    files: ['**/*.js'],
    extends: [tseslint.configs.disableTypeChecked],
    languageOptions: { globals: globals.node },
    rules: {
      '@typescript-eslint/naming-convention': 'off',
      '@typescript-eslint/explicit-module-boundary-types': 'off',
    },
  },
  {
    // ESLint の flat config・Vite / Vitest の設定は default export を要求する（10 §3.1 の例外）
    name: 'tepst/config-default-export',
    files: [
      'eslint.config.js',
      '**/vite.config.ts',
      '**/electron.vite.config.ts',
      '**/vitest.config.ts',
      '**/vitest.contract.config.ts',
    ],
    rules: { 'import-x/no-default-export': 'off' },
  },
)
