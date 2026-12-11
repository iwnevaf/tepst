// 初版: Claude Code / Opus 5.5 / 2026-12-05 (#562)
// scripts/publish-tree.ts のテスト。`pnpm test:scripts`（node:test）で実行する。

import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'

import {
  applyLineEdits,
  buildTree,
  convertFile,
  convertMarkdown,
  convertUrls,
  isAllowed,
  OUT_MARKER,
  parseAllowList,
  parseDevRepo,
  writeTree,
} from './publish-tree.ts'

const URL = 'https://github.com/example/dev'

const withTempDir = (run: (dir: string) => void): void => {
  const dir = mkdtempSync(join(tmpdir(), 'tepst-publish-tree-test-'))
  try {
    run(dir)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

void test('isAllowed: ディレクトリ・ファイル・glob・除外を、後の行を優先して判定する', () => {
  const rules = parseAllowList(
    ['# コメント', '', 'scripts/', '!scripts/secret.ts', 'docs/**/*.md', '!docs/internal/', 'LICENSE'].join('\n'),
  )
  assert.equal(isAllowed('scripts/a.ts', rules), true)
  assert.equal(isAllowed('scripts/sub/b.ts', rules), true)
  assert.equal(isAllowed('scripts/secret.ts', rules), false)
  assert.equal(isAllowed('docs/a/b.md', rules), true)
  assert.equal(isAllowed('docs/a/b.png', rules), false)
  assert.equal(isAllowed('docs/internal/x.md', rules), false)
  assert.equal(isAllowed('LICENSE', rules), true)
  assert.equal(isAllowed('LICENSE.md', rules), false)
  assert.equal(isAllowed('INTERNAL.md', rules), false)
  // `.` は任意の文字ではない
  assert.equal(isAllowed('LICENSEX', parseAllowList('LICENSE.')), false)
})

void test('convertMarkdown: 開発リポジトリの Issue・PR へのリンク・URL・素の #N を変える', () => {
  assert.equal(convertMarkdown('詳しくは #12 を見る', URL), '詳しくは （開発リポジトリ#12） を見る')
  assert.equal(convertMarkdown(`[#12](${URL}/issues/12) で決めた`, URL), '（開発リポジトリ#12） で決めた')
  assert.equal(convertMarkdown(`[検証の Issue](${URL}/issues/12)`, URL), '検証の Issue（開発リポジトリ#12）')
  assert.equal(convertMarkdown(`見る: ${URL}/pull/34#issuecomment-1`, URL), '見る: （開発リポジトリ#34）')
  assert.equal(convertMarkdown(`見る: <${URL}/issues/5>`, URL), '見る: （開発リポジトリ#5）')
})

void test('convertMarkdown: 閉じていない括弧の中では括弧を重ねない', () => {
  assert.equal(convertMarkdown('（#204）', URL), '（開発リポジトリ#204）')
  assert.equal(
    convertMarkdown('（iwnevaf 決定 / 2026-11-11 / #204、ADR-0010）', URL),
    '（iwnevaf 決定 / 2026-11-11 / 開発リポジトリ#204、ADR-0010）',
  )
  assert.equal(convertMarkdown(`（[#7](${URL}/issues/7)）`, URL), '（開発リポジトリ#7）')
  assert.equal(convertMarkdown('（a）#3', URL), '（a）（開発リポジトリ#3）')
})

void test('convertMarkdown: コード・見出し・文字参照・アンカー・他のリポジトリは変えない', () => {
  const kept = [
    '`#12` はインラインコード',
    '## 見出し',
    '&#123; は文字参照',
    '[節](04_frontend.md#5-preview) へのリンク',
    'iwnevaf/tepst#3 は公開リポジトリの Issue',
    'C# と F#1x',
    '開発リポジトリ#9 は変換済み',
  ]
  for (const line of kept) {
    assert.equal(convertMarkdown(line, URL), line, line)
  }
  const fenced = ['```ts', 'const a = "#12"', '```', '#13'].join('\n')
  assert.equal(convertMarkdown(fenced, URL), ['```ts', 'const a = "#12"', '```', '（開発リポジトリ#13）'].join('\n'))
})

void test('convertMarkdown: 変換は 2 回かけても変わらない', () => {
  const once = convertMarkdown(`#1 と [#2](${URL}/issues/2) と（#3）`, URL)
  assert.equal(convertMarkdown(once, URL), once)
})

void test('convertUrls・convertFile: Markdown 以外は URL だけを変え、素の #N とバイナリは変えない', () => {
  assert.equal(convertUrls(`// 根拠: ${URL}/issues/9 (#9)`, URL), '// 根拠: （開発リポジトリ#9） (#9)')
  assert.equal(convertFile('a.ts', Buffer.from('#[derive(Debug)] #1'), URL).toString(), '#[derive(Debug)] #1')
  const binary = Buffer.from([0, 35, 49])
  assert.equal(convertFile('a.png', binary, URL), binary)
  // fixtures の Markdown はテストの入力なので、素の #N を変えない
  assert.equal(convertFile('fixtures/a.md', Buffer.from('#1'), URL).toString(), '#1')
})

void test('buildTree: 許可リストのファイルだけを出し、private/ は出さず、publish/ は直下に写して優先する', () => {
  const files = [
    'README.md',
    'docs/a.md',
    'INTERNAL.md',
    'private/ng-words.txt',
    'publish/README.md',
    'publish/.github/x.yml',
  ]
  const tree = buildTree(files, ['README.md', 'docs/', 'private/'].join('\n'), (path) => Buffer.from(`${path} #1`), URL)
  assert.deepEqual(
    tree.map((entry) => [entry.path, entry.source]),
    [
      ['.github/x.yml', 'publish/.github/x.yml'],
      ['docs/a.md', 'docs/a.md'],
      ['README.md', 'publish/README.md'],
    ],
  )
  assert.equal(tree.find((entry) => entry.path === 'docs/a.md')?.data.toString(), 'docs/a.md （開発リポジトリ#1）')
})

void test('applyLineEdits: 指定したファイルの行だけを取り除くか置き換える', () => {
  const data = Buffer.from('公開\n  開発\n  共通と開発\n')
  const entry = { path: 'config.txt', source: 'config.txt', data }
  const other = { ...entry, path: 'other.txt' }
  const [edited, kept] = applyLineEdits(
    [entry, other],
    '# コメント\nconfig.txt\t  開発\nconfig.txt\t  共通と開発\t  共通\n',
  )
  assert.equal(edited?.data.toString(), '公開\n  共通\n')
  assert.equal(kept, other)
  assert.equal(data.toString(), '公開\n  開発\n  共通と開発\n')
})

void test('applyLineEdits: 対象が存在しない・行が一致しない・複数の行が一致する指定は失敗する', () => {
  const tree = [{ path: 'config.txt', source: 'config.txt', data: Buffer.from('重複\n重複\n') }]
  for (const rule of ['missing.txt\t重複', 'config.txt\t別の行', 'config.txt\t重複', 'config.txt']) {
    assert.throws(() => applyLineEdits(tree, rule), /publish-line-edits\.txt:1/)
  }
})

void test('writeTree: 目印のある出力先は作り直し、目印の無い空でないディレクトリは消さない', () => {
  withTempDir((dir) => {
    const out = join(dir, 'out')
    writeTree([{ path: 'a/b.txt', source: 'a/b.txt', data: Buffer.from('x') }], out)
    assert.equal(readFileSync(join(out, 'a', 'b.txt'), 'utf8'), 'x')
    assert.ok(existsSync(join(out, OUT_MARKER)))
    writeTree([{ path: 'c.txt', source: 'c.txt', data: Buffer.from('y') }], out)
    assert.equal(existsSync(join(out, 'a', 'b.txt')), false)

    const other = join(dir, 'other')
    mkdirSync(other)
    writeFileSync(join(other, 'keep.txt'), 'keep')
    assert.throws(() => {
      writeTree([], other)
    }, /公開ツリーの出力先ではありません/)
    assert.equal(readFileSync(join(other, 'keep.txt'), 'utf8'), 'keep')
  })
})

void test('parseDevRepo: コメントと空行を除いた最初の行の URL を読み、末尾の / を除く。形が違えば例外', () => {
  assert.equal(parseDevRepo(['# コメント', '', `${URL}/`, ''].join('\n')), URL)
  assert.throws(() => parseDevRepo('# 無い'), /開発リポジトリの URL/)
  assert.throws(() => parseDevRepo('http://example.com/a/b'), /開発リポジトリの URL/)
})

void test('convertMarkdown（#571 のレビュー）: 同じ文書のアンカー・href は変えず、インラインコードの後でも括弧を重ねない', () => {
  for (const line of ['[§5.3](#53-範囲) を見る', '<a href="#12">戻る</a>', "<a href='#12'>戻る</a>", '[x](#12)']) {
    assert.equal(convertMarkdown(line, URL), line, line)
  }
  assert.equal(
    convertMarkdown('（`pnpm verify:full` で実行する。#435）', URL),
    '（`pnpm verify:full` で実行する。開発リポジトリ#435）',
  )
  assert.equal(convertMarkdown('`(` の後の #1', URL), '`(` の後の （開発リポジトリ#1）')
})

void test('convertMarkdown（#571 のレビュー）: 続きのある URL は変えず（検査で見つかる）、参照の形のリンクの定義の行は消す', () => {
  const files = `${URL}/pull/34/files`
  assert.equal(convertMarkdown(`差分: ${files}`, URL), `差分: ${files}`)
  assert.equal(convertUrls(`// ${URL}/issues/9/x`, URL), `// ${URL}/issues/9/x`)
  assert.equal(
    convertMarkdown(
      ['本文 [#5]', '', `[#5]: ${URL}/issues/5`, `  [a]: <${URL}/pull/6> "題"`, '[b]: https://example.com'].join('\n'),
      URL,
    ),
    ['本文 [（開発リポジトリ#5）]', '', '[b]: https://example.com'].join('\n'),
  )
})

void test('convertMarkdown（#576）: 行き先が開発リポジトリでないリンクは、文字の #N を変えない', () => {
  const kept = [
    '[PR #112](https://github.com/texmacs/texmacs/pull/112)',
    '（[Issue #7](https://github.com/example/other/issues/7)、[#8](https://example.com/a "題")）',
    '[節 #3](04_frontend.md#5-preview) を見る',
    '![PR #5](https://other.example/img.png)',
    '[PR #5](https://en.wikipedia.org/wiki/Foo_(bar))',
  ]
  for (const line of kept) {
    assert.equal(convertMarkdown(line, URL), line, line)
  }
  // 同じ行の他のリポジトリへのリンクの後の素の #N・開発リポジトリへのリンクは、これまでどおり変える
  assert.equal(
    convertMarkdown(`[PR #112](https://github.com/texmacs/texmacs/pull/112) と #12 と [#13](${URL}/issues/13)`, URL),
    '[PR #112](https://github.com/texmacs/texmacs/pull/112) と （開発リポジトリ#12） と （開発リポジトリ#13）',
  )
  // 名前が開発リポジトリの URL で始まる他のリポジトリ（`<repo>-x`）は、開発リポジトリではない
  assert.equal(convertMarkdown(`[PR #1](${URL}-x/pull/1)`, URL), `[PR #1](${URL}-x/pull/1)`)
  // インラインコードの中の閉じていない `[` から、コードの外のリンクまで一致を伸ばさない（間の素の #N を変える。#618 のレビュー）
  assert.equal(
    convertMarkdown('`a[` #7 [b](rel.md) と #8', URL),
    '`a[` （開発リポジトリ#7） [b](rel.md) と （開発リポジトリ#8）',
  )
  // 開発リポジトリの続きのある URL へのリンクは、従来どおり文字の #N を変える（URL は検査で見つかる）
  assert.equal(convertMarkdown(`[#34](${URL}/pull/34/files)`, URL), `[（開発リポジトリ#34）](${URL}/pull/34/files)`)
})
