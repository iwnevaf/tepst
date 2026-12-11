// 初版: Claude Code / Sonnet 5.5 / 2026-11-21 (#318)
// scripts/verify-release-bundle.ts の findMarker のテスト。`pnpm test:scripts`（node:test）で実行する。

import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'

import { DEV_ONLY_MARKER, findMarker } from './verify-release-bundle.ts'
// eslint-disable-next-line import-x/no-relative-packages -- scripts/ から packages/ の値を読む（接頭辞の正本を 1 か所にする）
import { DEV_PLACEHOLDER_ACTIONS, DEV_PLACEHOLDER_PREFIX } from '../packages/app-core/src/dev-placeholders.ts'

const withTempDir = (run: (dir: string) => void): void => {
  const dir = mkdtempSync(join(tmpdir(), 'tepst-marker-test-'))
  try {
    run(dir)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

void test('findMarker: 入れ子のディレクトリの JS からも見つけ、マーカーの無いファイルと対象外の拡張子は無視する', () => {
  withTempDir((dir) => {
    mkdirSync(join(dir, 'assets'), { recursive: true })
    writeFileSync(join(dir, 'assets', 'index.js'), `x("${DEV_ONLY_MARKER}example")`)
    writeFileSync(join(dir, 'assets', 'clean.js'), 'x("file.open")')
    writeFileSync(join(dir, 'notes.txt'), DEV_ONLY_MARKER)
    assert.deepEqual(findMarker(dir), [join(dir, 'assets', 'index.js')])
  })
})

void test('findMarker: マーカーが無ければ空', () => {
  withTempDir((dir) => {
    writeFileSync(join(dir, 'index.html'), '<html></html>')
    assert.deepEqual(findMarker(dir), [])
  })
})

void test('DEV_ONLY_MARKER: app-core の接頭辞と同じで、未実装の項目の ID がすべてそれで始まる', () => {
  assert.equal(DEV_ONLY_MARKER, DEV_PLACEHOLDER_PREFIX)
  assert.ok(DEV_PLACEHOLDER_ACTIONS.length > 0)
  for (const placeholder of DEV_PLACEHOLDER_ACTIONS) {
    assert.ok(placeholder.id.startsWith(DEV_ONLY_MARKER))
  }
})
