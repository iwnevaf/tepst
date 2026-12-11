// 初版: Antigravity / Gemini 4 Neon / 2026-11-26 (#147)
// scripts/gen-licenses.ts の単体テストと生成物の整合性確認。`pnpm test:scripts`（node:test）で実行する。

import assert from 'node:assert/strict'
import { readdirSync, readFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'

import {
  buildFontEntries,
  collectDirectWorkspaceRustDeps,
  collectProdPackages,
  createLicenseTextStore,
  extractProdPackages,
  normalizeLicenseText,
  normalizeNpmPackages,
  parseCargoAboutJson,
  parseCargoLockPackages,
  parseDirectWorkspaceRustDeps,
  renderPlainTextNotice,
  type ThirdPartyLicenses,
} from './gen-licenses.ts'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const USED_BY = 'used_by'
const WORKSPACE_MEMBERS = 'workspace_members'

void test('normalizeLicenseText: CRLF を LF に統一し前後の空白を除く', () => {
  assert.equal(normalizeLicenseText('\r\n  MIT License\r\nline 2\r  \n'), 'MIT License\nline 2\n'.trim())
})

void test('createLicenseTextStore: 同じ本文を重複排除しキーを辞書順で返す', () => {
  const store = createLicenseTextStore()
  const idA1 = store.add('MIT License\r\nCopyright 2026\r\n')
  const idA2 = store.add('MIT License\nCopyright 2026')
  const idB = store.add('Apache License 2.0')
  assert.equal(idA1, idA2)
  assert.notEqual(idA1, idB)
  const entries = store.entries()
  assert.deepEqual(Object.keys(entries), [idA1, idB].toSorted())
  assert.equal(entries[idA1], 'MIT License\nCopyright 2026')
})

void test('parseCargoAboutJson: 複数ライセンスに紐づく同一クレートを 1 件にまとめてソートする', () => {
  const store = createLicenseTextStore()
  const json = JSON.stringify({
    licenses: [
      {
        id: 'MIT',
        name: 'MIT License',
        text: 'MIT text',
        [USED_BY]: [
          {
            crate: {
              name: 'zeta',
              version: '0.2.0',
              authors: ['Alice'],
              license: 'MIT OR Apache-2.0',
              repository: 'https://example.com/zeta',
            },
          },
          {
            crate: {
              name: 'alpha',
              version: '1.0.0',
              authors: [],
              license: 'MIT',
              repository: null,
            },
          },
        ],
      },
      {
        id: 'Apache-2.0',
        name: 'Apache License 2.0',
        text: 'Apache text',
        [USED_BY]: [
          {
            crate: {
              name: 'zeta',
              version: '0.2.0',
              authors: ['Alice'],
              license: 'MIT OR Apache-2.0',
              repository: 'https://example.com/zeta',
            },
          },
        ],
      },
    ],
  })

  const entries = parseCargoAboutJson(json, store)
  const [first, second] = entries
  assert.ok(first !== undefined && second !== undefined)
  assert.equal(entries.length, 2)
  assert.equal(first.name, 'alpha')
  assert.equal(first.copyright, undefined)
  assert.equal(first.authors, undefined)
  assert.equal(first.repository, undefined)
  assert.equal(second.name, 'zeta')
  assert.equal(second.license, 'MIT OR Apache-2.0')
  assert.equal(second.copyright, undefined)
  assert.equal(second.authors, 'Alice')
  assert.equal(second.licenseTextIds.length, 2)
})

void test('normalizeNpmPackages: スコープ付きパッケージ名を分割し licenseFile が無い MIT は標準本文で補う', () => {
  const store = createLicenseTextStore()
  const entries = normalizeNpmPackages(
    [
      {
        key: 'vue@3.5.44',
        licenses: 'MIT',
        publisher: 'Evan You',
        repository: 'https://github.com/vuejs/core',
        licenseFile: '/tmp/vue/LICENSE',
      },
      {
        key: '@vue/devtools-api@6.6.4',
        licenses: ['MIT'],
        publisher: 'Guillaume Chau',
        repository: 'https://github.com/vuejs/vue-devtools',
      },
      {
        key: 'custom-pkg@1.0.0',
        licenses: 'Custom',
      },
    ],
    () => 'MIT License Vue',
    store,
  )

  const [first, second, third] = entries
  assert.ok(first !== undefined && second !== undefined && third !== undefined)
  assert.equal(entries.length, 3)
  assert.equal(first.name, '@vue/devtools-api')
  assert.equal(first.version, '6.6.4')
  assert.equal(first.license, 'MIT')
  assert.equal(first.copyright, undefined)
  assert.equal(first.authors, 'Guillaume Chau')
  assert.equal(first.repository, 'https://github.com/vuejs/vue-devtools')
  assert.equal(first.licenseTextIds.length, 1)
  const fallbackId = first.licenseTextIds[0]
  assert.ok(fallbackId !== undefined)
  assert.match(store.entries()[fallbackId] ?? '', /Permission is hereby granted/)
  assert.equal(second.name, 'custom-pkg')
  assert.deepEqual(second.licenseTextIds, [])
  assert.equal(third.name, 'vue')
  assert.equal(third.authors, 'Evan You')
  assert.equal(third.licenseTextIds.length, 1)
})

void test('extractProdPackages: 存在しないパスが含まれるときは黙ってスキップせず例外を出す', () => {
  assert.throws(
    () =>
      extractProdPackages(
        [
          {
            dependencies: {
              'missing-pkg': {
                version: '1.2.3',
                path: '/nonexistent/missing-pkg',
              },
            },
          },
        ],
        {
          exists: () => false,
          realpath: (p) => p,
        },
      ),
    /missing-pkg@1\.2\.3/,
  )
})

void test('parseCargoLockPackages: Cargo.lock の [[package]] から name@version 一覧を抽出する', () => {
  const lock = `
version = 4

[[package]]
name = "alpha"
version = "1.0.0"

[[package]]
name = "beta"
version = "0.2.3"
`
  const packages = parseCargoLockPackages(lock)
  assert.deepEqual([...packages].toSorted(), ['alpha@1.0.0', 'beta@0.2.3'])
})

void test('parseDirectWorkspaceRustDeps: workspace 内の通常・非 optional の直接依存だけを抽出する', () => {
  const metadata = JSON.stringify({
    [WORKSPACE_MEMBERS]: ['tepst-a 0.1.0', 'tepst-b 0.1.0'],
    packages: [
      {
        id: 'tepst-a 0.1.0',
        name: 'tepst-a',
        dependencies: [
          { name: 'tepst-b', kind: null, optional: false },
          { name: 'serde', kind: null, optional: false },
          { name: 'opt-crate', kind: null, optional: true },
          { name: 'dev-crate', kind: 'dev', optional: false },
          { name: 'build-crate', kind: 'build', optional: false },
        ],
      },
      {
        id: 'tepst-b 0.1.0',
        name: 'tepst-b',
        dependencies: [],
      },
    ],
  })
  const deps = parseDirectWorkspaceRustDeps(metadata)
  assert.deepEqual([...deps].toSorted(), ['serde'])
})

void test('buildFontEntries: XITS は古い STIX の文言ではなく XITS-OFL.txt を根拠にする（07 §4.2）', () => {
  const store = createLicenseTextStore()
  const fonts = buildFontEntries(join(root, 'resources', 'fonts'), store)
  assert.deepEqual(
    fonts.map((font) => font.name),
    ['DejaVu Sans Mono', 'Noto Sans JP', 'Noto Serif JP', 'XITS / XITS Math'],
  )
  const xits = fonts.find((font) => font.name === 'XITS / XITS Math')
  assert.ok(xits !== undefined)
  assert.match(xits.license, /OFL-1\.1/)
  assert.match(xits.copyright ?? '', /STI Pub Companies/)
  assert.doesNotMatch(xits.copyright ?? '', /As a condition for receiving these fonts/)
})

void test('生成済みの third-party-licenses.json と THIRD-PARTY-LICENSES.txt が整合しローカルパスを含まない', () => {
  const jsonText = readFileSync(
    join(root, 'packages', 'app-core', 'src', 'licenses', 'third-party-licenses.json'),
    'utf8',
  )
  const txtText = readFileSync(join(root, 'resources', 'licenses', 'THIRD-PARTY-LICENSES.txt'), 'utf8')
  const data = JSON.parse(jsonText) as ThirdPartyLicenses

  assert.equal(data.app.name, 'Tepst')
  assert.equal(data.app.license, 'MIT')
  assert.equal(data.app.copyright, 'Copyright (c) 2026 iwnevaf')
  assert.equal(data.fonts.length, 4)
  assert.ok(data.rust.length > 0)
  assert.ok(data.npm.length > 0)
  assert.ok(data.npm.some((entry) => entry.name === 'vue'))
  assert.ok(data.npm.some((entry) => entry.name === 'electron'))
  assert.ok(!data.npm.some((entry) => entry.name === 'eslint' || entry.name === 'vitest'))

  for (const entry of [...data.fonts, ...data.rust, ...data.npm]) {
    assert.ok(entry.licenseTextIds.length > 0, `${entry.name}: licenseTextIds が空です`)
    for (const textId of entry.licenseTextIds) {
      assert.equal(typeof data.licenseTexts[textId], 'string', `${entry.name}: missing text ${textId}`)
    }
  }

  const fontLicenseFiles = readdirSync(join(root, 'resources', 'fonts'))
    .filter((file) => file.endsWith('.txt'))
    .toSorted()
  assert.deepEqual(fontLicenseFiles, ['DejaVu-LICENSE.txt', 'Noto-OFL.txt', 'XITS-OFL.txt'])

  assert.equal(txtText, renderPlainTextNotice(data))
  assert.doesNotMatch(jsonText, /C:\\Users\\|\/home\/|\/Users\//)
  assert.doesNotMatch(txtText, /C:\\Users\\|\/home\/|\/Users\//)
})

void test('生成済みの third-party-licenses.json が現在の依存（Cargo.lock・workspace の直接依存・pnpm 本番依存と electron）に追従している', () => {
  const jsonText = readFileSync(
    join(root, 'packages', 'app-core', 'src', 'licenses', 'third-party-licenses.json'),
    'utf8',
  )
  const data = JSON.parse(jsonText) as ThirdPartyLicenses

  const cargoLockPackages = parseCargoLockPackages(readFileSync(join(root, 'Cargo.lock'), 'utf8'))
  const staleRust = data.rust
    .map((entry) => `${entry.name}@${entry.version}`)
    .filter((id) => !cargoLockPackages.has(id))
  assert.deepEqual(
    staleRust,
    [],
    `Cargo.lock と一致しない Rust 依存があります。pnpm gen:licenses を再実行してください: ${staleRust.join(', ')}`,
  )

  const listedRustNames = new Set(data.rust.map((entry) => entry.name))
  const missingDirectRust = [...collectDirectWorkspaceRustDeps(root)].filter((name) => !listedRustNames.has(name))
  assert.deepEqual(
    missingDirectRust,
    [],
    `一覧に無い workspace 直接 Rust 依存があります。pnpm gen:licenses を再実行してください: ${missingDirectRust.join(', ')}`,
  )

  const expectedNpm = [...new Set(collectProdPackages(root).map((pkg) => `${pkg.name}@${pkg.version}`))].toSorted()
  const actualNpm = data.npm.map((entry) => `${entry.name}@${entry.version}`).toSorted()
  assert.deepEqual(
    actualNpm,
    expectedNpm,
    '本番 npm 依存（または electron）が third-party-licenses.json と食い違っています。pnpm gen:licenses を再実行してください',
  )
})
