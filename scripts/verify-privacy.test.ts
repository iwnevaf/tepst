// 初版: Claude Code / Opus 5.5 / 2026-12-05 (#562)
// scripts/verify-privacy.ts のテスト。`pnpm test:scripts`（node:test）で実行する。
// 一時ディレクトリに Git のリポジトリを作り、開発リポジトリ（private/ がある）と公開リポジトリ（private/ が無い）の両方で確かめる。

import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, unlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'

import { buildTree, buildTreeFromRepo } from './publish-tree.ts'
import { formatFinding, parseCheckArgs, parseNgWords, runCheck, scanTree, SKIP_NOTE } from './verify-privacy.ts'

const withRepo = (files: Readonly<Record<string, string>>, run: (dir: string) => void): void => {
  const dir = mkdtempSync(join(tmpdir(), 'tepst-privacy-test-'))
  try {
    for (const [path, content] of Object.entries(files)) {
      mkdirSync(join(dir, path, '..'), { recursive: true })
      writeFileSync(join(dir, path), content)
    }
    const result = spawnSync('git', ['init', '-q'], { cwd: dir })
    assert.equal(result.status, 0)
    assert.equal(spawnSync('git', ['add', '-A'], { cwd: dir }).status, 0)
    run(dir)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

const check = (dir: string, argv: readonly string[] = []): { readonly code: number; readonly lines: string[] } => {
  const lines: string[] = []
  const code = runCheck(dir, parseCheckArgs(argv), (line) => {
    lines.push(line)
  })
  return { code, lines }
}

const DEV_FILES = {
  'private/publish-allow.txt': 'docs/\n',
  'private/dev-repo.txt': 'https://github.com/example/dev\n',
  'private/publish-line-edits.txt': 'docs/a.md\t公開する文書\t公開する設計書\n',
  'private/ng-words.txt': '# コメント\nsecret-name\nre:[a-z]:[\\\\/]+users[\\\\/]\n',
  'docs/a.md': '公開する文書\n',
  // 許可リストに無いファイルは、NG ワードを含んでも検査しない（公開しない）
  'INTERNAL.md': 'secret-name\n',
}

void test('parseNgWords: そのままの語・正規表現・allow を読み、大文字と小文字を区別しない', () => {
  const list = parseNgWords('# c\n\nFoo.Bar\nre:^x\\d+$\nallow:ok@example.com\n')
  assert.deepEqual(
    list.words.map((word) => word.label),
    ['Foo.Bar', String.raw`re:^x\d+$`],
  )
  assert.ok(list.words[0]?.pattern.test('a foo.bar b'))
  assert.equal(list.words[0]?.pattern.test('fooxbar'), false)
  assert.deepEqual(list.allowed, ['ok@example.com'])
})

void test('scanTree: 行とパスで見つけ、allow の文字列とバイナリの中身は数えない', () => {
  const list = parseNgWords('secret\nre:@example\\.com\nallow:ok@example.com\n')
  const tree = buildTree(
    ['a.md', 'secret/b.txt', 'c.bin', 'd.txt'],
    '**',
    (path) =>
      ({
        'a.md': Buffer.from('1 行目\nこれは SECRET です\n'),
        'secret/b.txt': Buffer.from('x'),
        'c.bin': Buffer.from([0, ...Buffer.from('secret')]),
        'd.txt': Buffer.from('ok@example.com と ng@example.com\nok@example.com だけ\n'),
      })[path] ?? Buffer.alloc(0),
    'https://github.com/example/dev',
  )
  assert.deepEqual(scanTree(tree, list).map(formatFinding), [
    'a.md:2: secret',
    String.raw`d.txt:1: re:@example\.com`,
    'secret/b.txt（パス）: secret',
  ])
})

void test('runCheck: 公開ツリーに NG ワードを入れると失敗し、消すと通る', () => {
  withRepo({ ...DEV_FILES, 'docs/b.md': 'ここに secret-name がある\n' }, (dir) => {
    const ng = check(dir)
    assert.equal(ng.code, 1)
    assert.ok(ng.lines.includes('docs/b.md:1: secret-name'), ng.lines.join('\n'))
    assert.match(ng.lines.at(-1) ?? '', /^NG: 公開ツリー の 1 ファイルで 1 箇所/)

    writeFileSync(join(dir, 'docs', 'b.md'), 'ここには無い\n')
    const ok = check(dir)
    assert.equal(ok.code, 0, ok.lines.join('\n'))
    assert.match(ok.lines.at(-1) ?? '', /^OK: 公開ツリー（2 ファイル）/)
  })
})

void test('公開ツリーの生成は行編集の一覧を適用し、欠落や空の一覧を拒む', () => {
  withRepo(DEV_FILES, (dir) => {
    const editsPath = join(dir, 'private', 'publish-line-edits.txt')
    const entries = buildTreeFromRepo(dir)
    assert.deepEqual(
      entries.map((entry) => [entry.path, entry.data.toString('utf8')]),
      [['docs/a.md', '公開する設計書\n']],
    )
    assert.equal(readFileSync(join(dir, 'docs', 'a.md'), 'utf8'), DEV_FILES['docs/a.md'])

    writeFileSync(editsPath, '# 空の一覧\n')
    assert.throws(() => buildTreeFromRepo(dir), /publish-line-edits\.txt に行の指定がありません/)
    unlinkSync(editsPath)
    assert.throws(() => buildTreeFromRepo(dir), /publish-line-edits\.txt がありません/)
  })
})

void test('runCheck: ローカルのパスは区切りと大文字・小文字によらず見つける', () => {
  // このファイルも公開するので、検査に当たる文字列をそのまま書かずに組み立てる
  const users = ['Us', 'ers'].join('')
  const paths = [['C:', users, 'someone'].join('\\'), ['c:', users.toLowerCase(), 'x'].join('/'), `D:\\\\${users}\\\\x`]
  for (const path of paths) {
    withRepo({ ...DEV_FILES, 'docs/b.md': `${path}\n` }, (dir) => {
      assert.equal(check(dir).code, 1, path)
    })
  }
})

void test('runCheck: --dir で作り済みのディレクトリを検査する（目印のファイルは見ない）', () => {
  withRepo(DEV_FILES, (dir) => {
    mkdirSync(join(dir, 'out'))
    writeFileSync(join(dir, 'out', '.tepst-publish-tree'), 'secret-name')
    writeFileSync(join(dir, 'out', 'x.txt'), 'secret-name')
    const result = check(dir, ['--dir', 'out'])
    assert.equal(result.code, 1)
    assert.deepEqual(result.lines.slice(0, -1), ['x.txt:1: secret-name'])
  })
})

void test('runCheck: 公開リポジトリ（private/ が無い）ではスキップして失敗しない。--require-private なら失敗する', () => {
  withRepo({ 'docs/a.md': 'secret-name\n' }, (dir) => {
    assert.deepEqual(check(dir), { code: 0, lines: [`スキップ: ${SKIP_NOTE}`] })
    assert.equal(check(dir, ['--require-private']).code, 2)
  })
})

void test('runCheck: private/ があるのに NG ワードの一覧が無い・空なら失敗する（検査の空振りを防ぐ）', () => {
  withRepo({ 'private/publish-allow.txt': 'docs/\n', 'docs/a.md': 'x\n' }, (dir) => {
    assert.equal(check(dir).code, 2)
  })
  withRepo({ 'private/publish-allow.txt': 'docs/\n', 'private/ng-words.txt': '# 空\n', 'docs/a.md': 'x\n' }, (dir) => {
    assert.equal(check(dir).code, 2)
  })
})

void test('parseCheckArgs: 知らない引数と値の無い --dir は誤り', () => {
  assert.throws(() => parseCheckArgs(['--x']), /未知の引数/)
  assert.throws(() => parseCheckArgs(['--dir']), /--dir には/)
})

void test('runCheck（#571 のレビュー）: 一覧の正規表現の誤り・設定のファイルが無いときは 2（見つかった 1 と区別する）。--dir は .git を見ない', () => {
  withRepo({ ...DEV_FILES, 'private/ng-words.txt': 're:[\n' }, (dir) => {
    assert.equal(check(dir).code, 2)
  })
  withRepo({ 'private/ng-words.txt': 'secret-name\n', 'docs/a.md': 'x\n' }, (dir) => {
    const result = check(dir)
    assert.equal(result.code, 2)
    assert.match(result.lines.join('\n'), /publish-allow\.txt がありません/)
  })
  withRepo(DEV_FILES, (dir) => {
    mkdirSync(join(dir, 'out', '.git'), { recursive: true })
    writeFileSync(join(dir, 'out', '.git', 'config'), 'secret-name')
    writeFileSync(join(dir, 'out', 'x.txt'), 'ok')
    assert.equal(check(dir, ['--dir', 'out']).code, 0)
  })
})
