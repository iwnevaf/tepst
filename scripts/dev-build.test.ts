// 初版: Claude Code / Sonnet 5.5 / 2026-11-21 (#318)
// scripts/dev-build.ts（開発版と本番版の分け方）のテスト。`pnpm test:scripts`（node:test）で実行する。

import assert from 'node:assert/strict'
import { test } from 'node:test'

import { APP_BUILD_ID_CONSTANT, DEV_BUILD_CONSTANT, devBuildDefine, resolveBuildId } from './dev-build.ts'

const defined = (value: 'true' | 'false', buildId: string | null = 'a1b2c3d4'): Record<string, string> => ({
  [DEV_BUILD_CONSTANT]: value,
  [APP_BUILD_ID_CONSTANT]: JSON.stringify(buildId),
})

/** 警告を集める `warn` */
const collector = (): { readonly warnings: string[]; readonly warn: (message: string) => void } => {
  const warnings: string[] = []
  return {
    warnings,
    warn: (message) => {
      warnings.push(message)
    },
  }
}

void test('devBuildDefine: 開発サーバーは開発版にする', () => {
  assert.deepEqual(devBuildDefine('serve', undefined, undefined, undefined, 'a1b2c3d4'), defined('true'))
})

void test('devBuildDefine: ビルドは本番版にする（TEPST_DEV_BUILD が未設定・空・1 以外のとき）', () => {
  assert.deepEqual(devBuildDefine('build', undefined, undefined, undefined, 'a1b2c3d4'), defined('false'))
  assert.deepEqual(devBuildDefine('build', '', undefined, undefined, 'a1b2c3d4'), defined('false'))
  assert.deepEqual(devBuildDefine('build', '0', undefined, undefined, 'a1b2c3d4'), defined('false'))
})

void test('devBuildDefine: TEPST_DEV_BUILD=1 のときだけ、ビルドも開発版にし、配布用のビルドに残っていたときに気づけるよう警告する', () => {
  const { warnings, warn } = collector()
  assert.deepEqual(devBuildDefine('build', '1', warn, false, null), defined('true', null))
  assert.equal(warnings.length, 1)
  assert.match(warnings[0] ?? '', /TEPST_DEV_BUILD=1/)
})

void test('devBuildDefine: 本番ビルドの検査（TEPST_BUNDLE_CHECK=1）・開発サーバー・本番ビルドでは警告しない', () => {
  const { warnings, warn } = collector()
  devBuildDefine('build', '1', warn, true, 'a1b2c3d4')
  devBuildDefine('serve', '1', warn, false, 'a1b2c3d4')
  devBuildDefine('build', undefined, warn, false, 'a1b2c3d4')
  assert.deepEqual(warnings, [])
})

void test('resolveBuildId: 環境変数 TEPST_BUILD_ID が非空なら優先し、空なら Git から取得する', () => {
  assert.equal(resolveBuildId({ env: 'custom-id' }), 'custom-id')
  assert.equal(resolveBuildId({ env: '  trimmed-id  ' }), 'trimmed-id')

  const fromGit = resolveBuildId({ env: '' })
  assert.ok(fromGit !== null)
  assert.match(fromGit, /^[0-9a-f]{8}(?:-dirty)?$/)
})
