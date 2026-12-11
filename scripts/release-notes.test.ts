// 初版: Claude Code / Opus 5.5 / 2026-12-06 (#149)
// scripts/release-notes.ts のテスト。`pnpm test:scripts`（node:test）で実行する。

import assert from 'node:assert/strict'
import { test } from 'node:test'

import { isAlpha, releaseNotes } from './release-notes.ts'

const SCHEMA_WARNING = 'このアルファ版で保存した文書が、後の版で読めなくなることがあります'

void test('releaseNotes: アルファ版には、保存した文書が後の版で読めなくなることがあると書く（07 §5）', () => {
  const notes = releaseNotes('1.0.0-alpha.1')
  assert.match(notes, /^# Tepst 1\.0\.0-alpha\.1\n/)
  assert.ok(notes.includes(SCHEMA_WARNING))
  assert.ok(isAlpha('1.0.0-alpha.1'))
})

void test('releaseNotes: 正式版にはアルファ版の注意を書かない', () => {
  const notes = releaseNotes('1.0.0')
  assert.match(notes, /^# Tepst 1\.0\.0\n/)
  assert.ok(!notes.includes(SCHEMA_WARNING))
  assert.ok(!isAlpha('1.0.0'))
})

void test('releaseNotes: 配布物・SmartScreen・ダウングレード・FUSE 2・サンドボックスの注意を書く（07 §4）', () => {
  const notes = releaseNotes('1.0.0-alpha.1')
  for (const text of [
    '.msi',
    '.AppImage',
    '.pkg.tar.zst',
    'SHA256SUMS.txt',
    '詳細情報',
    '古い版へ置き換わることがあります',
    'FUSE 2',
    'サンドボックスを無効にして起動します',
  ]) {
    assert.ok(notes.includes(text), text)
  }
  assert.ok(notes.endsWith('\n'))
})

void test('releaseNotes: 公開リポジトリの Issue へのリンクになる #N の形を含まない', () => {
  assert.doesNotMatch(releaseNotes('1.0.0-alpha.1'), /#\d/)
})

void test('releaseNotes: .msi の版にできない版を受け付けない', () => {
  assert.throws(() => releaseNotes('1.0.0-beta.1'))
  assert.throws(() => releaseNotes('v1.0.0'))
})
