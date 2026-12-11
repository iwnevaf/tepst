// 初版: Claude Code / Opus 5.5 / 2026-12-08 (#584)
// scripts/spawn-command.ts のテスト。`pnpm test:scripts`（node:test）で実行する。

import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { pathToFileURL } from 'node:url'

import { planSpawn, quoteWindowsArg, spawnCommandSync, windowsCommandLine } from './spawn-command.ts'

void test('quoteWindowsArg: 記号の無い引数はそのまま、空白や cmd.exe の記号を含む引数は二重引用符で囲む', () => {
  assert.equal(quoteWindowsArg('--format-version'), '--format-version')
  assert.equal(quoteWindowsArg('@tepst/app-tauri'), '@tepst/app-tauri')
  assert.equal(quoteWindowsArg('C:\\Users\\me\\out.json'), 'C:\\Users\\me\\out.json')
  assert.equal(quoteWindowsArg('a b'), '"a b"')
  assert.equal(quoteWindowsArg('x&y|z<w>v^u'), '"x&y|z<w>v^u"')
  assert.equal(quoteWindowsArg('(a)'), '"(a)"')
  // バッチの %1 などでは = , ; も区切りになるので引用する
  assert.equal(quoteWindowsArg('--filter=foo'), '"--filter=foo"')
  assert.equal(quoteWindowsArg('a,b'), '"a,b"')
  assert.equal(quoteWindowsArg('a;b'), '"a;b"')
  assert.equal(quoteWindowsArg(''), '""')
})

void test('quoteWindowsArg: 閉じる引用符の直前の \\ は 2 倍にする（\\" と読まれないように）', () => {
  assert.equal(quoteWindowsArg('C:\\Program Files\\'), '"C:\\Program Files\\\\"')
  assert.equal(quoteWindowsArg('a b\\\\'), '"a b\\\\\\\\"')
  // 途中の \ はそのまま
  assert.equal(quoteWindowsArg('C:\\a b\\c'), '"C:\\a b\\c"')
})

void test('quoteWindowsArg: 安全に引用できない文字（" % ! 改行）は例外にする', () => {
  for (const bad of ['say "hi"', '%PATH%', 'wow!', 'a\nb', 'a\rb']) {
    assert.throws(() => quoteWindowsArg(bad), /安全に渡せない/u, bad)
  }
})

void test('windowsCommandLine: コマンドと引数を引用して空白でつなぐ', () => {
  assert.equal(
    windowsCommandLine('pnpm', ['--filter', '@tepst/app-tauri', 'exec', 'vite', '--outDir', 'C:\\tmp dir\\out']),
    'pnpm --filter @tepst/app-tauri exec vite --outDir "C:\\tmp dir\\out"',
  )
})

void test('planSpawn: Windows では shell を使い、1 本の文字列だけを渡す（引数の配列は空）', () => {
  assert.deepEqual(planSpawn('pnpm', ['ls', '-r', '--json'], 'win32'), {
    file: 'pnpm ls -r --json',
    args: [],
    shell: true,
  })
})

void test('planSpawn: Linux・macOS では shell を使わず、引数の配列をそのまま渡す（引用しない）', () => {
  for (const platform of ['linux', 'darwin'] as const) {
    assert.deepEqual(planSpawn('pnpm', ['a b', 'x&y', 'say "hi"', '%P%'], platform), {
      file: 'pnpm',
      args: ['a b', 'x&y', 'say "hi"', '%P%'],
      shell: false,
    })
  }
})

void test('spawnCommandSync: Windows で引用できない引数は、例外にせず起動の失敗と同じ形で返す（起動しない）', () => {
  const result = spawnCommandSync('pnpm', ['%PATH%'], {}, 'win32')
  assert.equal(result.status, null)
  assert.ok(result.error instanceof Error)
  assert.match(result.stderr, /安全に渡せない/u)
  assert.equal(result.stdout, '')
})

/** 子に渡った引数を JSON で返す node の -e スクリプト（引用符と % ! を含まない） */
const ECHO_ARGS = 'console.log(JSON.stringify(process.argv.slice(1)))'
const TRICKY_ARGS = ['plain', 'a b', 'x&y|z', '^caret', '(paren)', '', 'C:\\dir with space\\', 'C:\\a\\b']

void test('spawnCommandSync: 空白や記号を含む引数が、そのまま子に届く', () => {
  const result = spawnCommandSync(process.execPath, ['-e', ECHO_ARGS, ...TRICKY_ARGS])
  assert.equal(result.status, 0, result.stderr)
  assert.deepEqual(JSON.parse(result.stdout), TRICKY_ARGS)
})

void test(
  'spawnCommandSync: Windows で .cmd を名前だけで起動でき、引数がそのまま届く（pnpm と同じ形）',
  { skip: process.platform !== 'win32' && 'Windows だけ' },
  () => {
    const dir = mkdtempSync(join(tmpdir(), 'tepst-spawn-cmd-'))
    try {
      writeFileSync(join(dir, 'echo-args.cmd'), `@"${process.execPath}" -e "${ECHO_ARGS}" %*\r\n`)
      // Windows の環境変数の名前は大文字と小文字を区別しないので、既存の Path の名前のまま上書きする
      const pathKey = Object.keys(process.env).find((key) => key.toUpperCase() === 'PATH') ?? 'PATH'
      const result = spawnCommandSync('echo-args', TRICKY_ARGS, {
        env: { ...process.env, [pathKey]: `${dir};${process.env[pathKey] ?? ''}` },
      })
      assert.equal(result.status, 0, result.stderr)
      assert.deepEqual(JSON.parse(result.stdout), TRICKY_ARGS)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  },
)

/**
 * 別の node のプロセスで、--throw-deprecation を付けて code を実行する（ES モジュール）。
 * 非推奨の警告は例外になって終了コードが 0 でなくなる。テストのプロセス自体には警告を出さない。
 */
const runWithThrowDeprecation = (code: string): { readonly status: number | null; readonly stderr: string } => {
  const result = spawnSync(process.execPath, ['--throw-deprecation', '--input-type=module', '-e', code], {
    encoding: 'utf8',
  })
  return { status: result.status, stderr: result.stderr }
}

const HELPER_URL = pathToFileURL(join(import.meta.dirname, 'spawn-command.ts')).href

void test('spawnCommandSync: DEP0190（shell と引数の配列の併用）の警告を出さない', () => {
  const result = runWithThrowDeprecation(
    [
      `import { spawnCommandSync } from ${JSON.stringify(HELPER_URL)}`,
      `const r = spawnCommandSync(process.execPath, ['-e', '0', 'a b'], { encoding: 'utf8' })`,
      'process.exitCode = r.status ?? 1',
    ].join('\n'),
  )
  assert.doesNotMatch(result.stderr, /DEP0190/u)
  assert.equal(result.status, 0, result.stderr)
})

void test('対照: shell と引数の配列を併用すると、--throw-deprecation で DEP0190 が例外になる（上の検出の仕方を確かめる）', () => {
  const result = runWithThrowDeprecation(
    [
      "import { spawnSync } from 'node:child_process'",
      "spawnSync('node', ['--version'], { encoding: 'utf8', shell: true })",
    ].join('\n'),
  )
  assert.match(result.stderr, /DEP0190/u)
  assert.notEqual(result.status, 0)
})
