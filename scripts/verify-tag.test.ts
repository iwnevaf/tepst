// 初版: Claude Code / Opus 5.5 / 2026-12-06 (#563)
// verified タグを付けるコマンド（scripts/verify-tag.ts）と、タグの証跡の照合（verify:check --require-full）のテスト。
// `pnpm test:scripts`（node:test）で実行する。一時リポジトリで、条件を満たさないときにタグを付けないことと、
// 付けたタグのメッセージを verify:check --require-full --head <タグのコミット> で照合して OK になることを確かめる（#563 の完了条件）。

import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { test } from 'node:test'

import { UsageError } from './verify-check.ts'
import {
  digestLog,
  formatEvidenceBlock,
  hashScript,
  sealEvidence,
  type Evidence,
  type StepEvidence,
} from './verify-evidence.ts'
import { codeLine, stepNames } from './verify-local.ts'
import { isValidDate, nextTagName, parseTagArgs, tagDate } from './verify-tag.ts'

void test('parseTagArgs: 既定は target/verify-local/summary.txt。--date は YYYY-MM-DD だけを受ける', () => {
  const defaults = parseTagArgs([])
  assert.equal(defaults.file.replaceAll('\\', '/'), 'target/verify-local/summary.txt')
  assert.equal(defaults.logs, undefined)
  assert.equal(defaults.dryRun, false)
  const given = parseTagArgs(['--file', 's.txt', '--logs', 'l', '--date', '2026-12-06', '--dry-run'])
  assert.deepEqual(given, { file: 's.txt', logs: 'l', date: '2026-12-06', dryRun: true, help: false })
  assert.throws(() => parseTagArgs(['--date', '2026-12-6']), UsageError)
  // 実在しない日付（レビュー nit 3）
  assert.throws(() => parseTagArgs(['--date', '2026-13-45']), UsageError)
  assert.throws(() => parseTagArgs(['--date', '2026-02-30']), UsageError)
  assert.ok(isValidDate('2028-02-29'))
  assert.ok(!isValidDate('2026-02-29'))
  assert.ok(!isValidDate('2026-00-10'))
  assert.throws(() => parseTagArgs(['--file']), UsageError)
  assert.throws(() => parseTagArgs(['--push']), UsageError)
})

void test('nextTagName: その日の最初は verified/<日付>、2 回目からは .2・.3', () => {
  assert.equal(nextTagName('2026-12-06', []), 'verified/2026-12-06')
  assert.equal(nextTagName('2026-12-06', ['verified/2026-12-05']), 'verified/2026-12-06')
  assert.equal(nextTagName('2026-12-06', ['verified/2026-12-06']), 'verified/2026-12-06.2')
  assert.equal(
    nextTagName('2026-12-06', ['verified/2026-12-06', 'verified/2026-12-06.2', 'verified/2026-12-06.3']),
    'verified/2026-12-06.4',
  )
})

void test('tagDate: 実行環境のタイムゾーンによらず、日本時間の日付を YYYY-MM-DD にする（レビュー nit 2）', () => {
  // UTC の 2026-01-04 15:00 は、日本時間の 2026-01-05 0:00
  assert.equal(tagDate(new Date(Date.UTC(2026, 0, 4, 15, 0))), '2026-01-05')
  assert.equal(tagDate(new Date(Date.UTC(2026, 0, 4, 14, 59))), '2026-01-04')
  assert.equal(tagDate(new Date(Date.UTC(2026, 11, 31, 14, 0))), '2026-12-31')
})

// --- 一時リポジトリで verify-tag.ts を実行する ---

const LOG_TEXT = 'ok\n'

/** 外の Git の設定（署名・フックなど）を使わない環境 */
const isolatedEnv = (outer: string): NodeJS.ProcessEnv => ({
  ...Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.toUpperCase().startsWith('GIT_'))),
  GIT_CONFIG_NOSYSTEM: '1',
  GIT_CONFIG_GLOBAL: join(outer, 'gitconfig'),
  GIT_AUTHOR_NAME: 'test',
  GIT_AUTHOR_EMAIL: 'test@example.com',
  GIT_COMMITTER_NAME: 'test',
  GIT_COMMITTER_EMAIL: 'test@example.com',
})

interface Fixture {
  readonly outer: string
  readonly root: string
  readonly logs: string
  readonly env: NodeJS.ProcessEnv
  readonly git: (...args: string[]) => string
}

const setUp = (): Fixture => {
  const outer = mkdtempSync(join(tmpdir(), 'tepst-verify-tag-'))
  const root = join(outer, 'repo')
  const logs = join(outer, 'logs')
  mkdirSync(join(root, 'scripts'), { recursive: true })
  mkdirSync(logs)
  writeFileSync(join(outer, 'gitconfig'), '')
  const env = isolatedEnv(outer)
  const git = (...args: string[]): string => {
    const result = spawnSync('git', ['-c', 'core.hooksPath=', ...args], { cwd: root, encoding: 'utf8', env })
    assert.equal(result.status, 0, `git ${args.join(' ')}: ${result.stderr}`)
    return result.stdout.trim()
  }
  git('init', '--quiet', '--initial-branch=main')
  copyFileSync(resolve(import.meta.dirname, 'verify-local.ts'), join(root, 'scripts', 'verify-local.ts'))
  writeFileSync(join(root, 'a.ts'), 'export {}\n')
  git('add', '.')
  git('commit', '--quiet', '-m', 'init')
  // main の最新を取ってきた状態（origin/main = HEAD）
  git('update-ref', 'refs/remotes/origin/main', git('rev-parse', 'HEAD'))
  return { outer, root, logs, env, git }
}

/** main の HEAD で全部の検証が通った証跡。commitlint は対象のコミットが無いのでスキップ（例外の一覧） */
const mainEvidence = (fixture: Fixture, overrides: Partial<Omit<Evidence, 'code'>> = {}): Evidence => {
  const head = fixture.git('rev-parse', 'HEAD')
  const steps = stepNames().map((name, index): StepEvidence => {
    if (name === 'commitlint') {
      return { name, status: 'skip', reason: 'benign', exit: null, seconds: 0, command: 'commitlint', metrics: {} }
    }
    const file = `${String(index + 1).padStart(2, '0')}-${name}.log`
    writeFileSync(join(fixture.logs, file), LOG_TEXT)
    const command = name === 'clippy' || name === 'test-rust' ? `cargo ${name} --workspace` : `run ${name}`
    return { name, status: 'pass', exit: 0, seconds: 1, command, log: { file, ...digestLog(LOG_TEXT) }, metrics: {} }
  })
  return sealEvidence({
    version: 1,
    head,
    tree: fixture.git('rev-parse', 'HEAD^{tree}'),
    base: head,
    worktree: 'clean',
    drift: false,
    script: 'pnpm verify:full',
    mode: 'full',
    scriptHash: hashScript(readFileSync(join(fixture.root, 'scripts', 'verify-local.ts'), 'utf8')),
    platform: 'linux',
    node: 'v24.0.0',
    steps,
    ...overrides,
  })
}

/** 要約を書き（verify:local と同じく、検証コードの行と証跡のブロックを入れる）、verify-tag.ts を実行する */
const tag = (
  fixture: Fixture,
  evidence: Evidence,
  extra: readonly string[] = [],
): { readonly status: number | null; readonly stdout: string } => {
  const summary = join(fixture.logs, 'summary.txt')
  writeFileSync(summary, `ローカル検証: 失敗なし\n\n${codeLine(evidence)}\n\n${formatEvidenceBlock(evidence)}\n`)
  return spawnSync(
    process.execPath,
    [resolve(import.meta.dirname, 'verify-tag.ts'), '--file', summary, '--date', '2026-12-06', ...extra],
    { cwd: fixture.root, encoding: 'utf8', env: fixture.env },
  )
}

const tags = (fixture: Fixture): readonly string[] =>
  fixture
    .git('tag', '--list', 'verified/*')
    .split('\n')
    .filter((name) => name !== '')

/**
 * `git cat-file tag <タグ> | sed '1,/^$/d'` に相当する切り出し（見出しの後の最初の空行までを落とす）。
 * Windows に sed が無いことがあるので JS で模す。注釈付きタグの見出しの後には必ず空行があるので、ここでは同じ結果になる
 * （空行が無いときの振る舞いは sed と違うが、git cat-file tag の出力では起きない）
 */
const tagMessage = (fixture: Fixture, name: string): string => {
  const raw = spawnSync('git', ['cat-file', 'tag', name], { cwd: fixture.root, encoding: 'utf8', env: fixture.env })
  assert.equal(raw.status, 0, raw.stderr)
  const lines = raw.stdout.split('\n')
  return lines.slice(lines.indexOf('') + 1).join('\n')
}

void test('verify-tag.ts: 条件を満たせば要約の全文を入れたタグを付け、verify:check --require-full で照合できる', () => {
  const fixture = setUp()
  try {
    const evidence = mainEvidence(fixture)
    const first = tag(fixture, evidence)
    assert.equal(first.status, 0, first.stdout)
    assert.match(first.stdout, /タグ verified\/2026-12-06 を .{7} に付けた（push はしていない）/)
    assert.deepEqual(tags(fixture), ['verified/2026-12-06'])
    assert.equal(fixture.git('rev-parse', 'verified/2026-12-06^{commit}'), evidence.head)
    assert.equal(fixture.git('cat-file', '-t', 'verified/2026-12-06'), 'tag')
    // メッセージは要約の全文そのもの
    const message = tagMessage(fixture, 'verified/2026-12-06')
    assert.equal(message, readFileSync(join(fixture.logs, 'summary.txt'), 'utf8'))

    // 公開用のワークフローと同じ照合: タグのメッセージを標準入力で渡し、--head にタグのコミットを渡す
    const check = (input: string): { readonly status: number | null; readonly stdout: string } =>
      spawnSync(
        process.execPath,
        [resolve(import.meta.dirname, 'verify-check.ts'), '--require-full', '--head', evidence.head],
        { cwd: fixture.root, encoding: 'utf8', env: fixture.env, input },
      )
    const verified = check(message)
    assert.equal(verified.status, 0, verified.stdout)
    assert.match(verified.stdout, /^verify:check: OK/)

    // 同じ日の 2 回目は .2
    const second = tag(fixture, evidence)
    assert.equal(second.status, 0, second.stdout)
    assert.deepEqual(tags(fixture), ['verified/2026-12-06', 'verified/2026-12-06.2'])
    // 同じコミットに既にタグがあることを知らせる（レビュー nit 4）
    assert.match(second.stdout, /すでにタグ verified\/2026-12-06 がある/)

    // --dry-run はタグを付けない
    const dry = tag(fixture, evidence, ['--dry-run'])
    assert.equal(dry.status, 0, dry.stdout)
    assert.match(dry.stdout, /verified\/2026-12-06\.3/)
    assert.equal(tags(fixture).length, 2)

    // 一部だけの検証の証跡は、--require-full では NG（--require-full が無ければ OK）
    const partial = mainEvidence(fixture, { mode: 'changed', script: 'pnpm verify:local' })
    const partialMessage = `${codeLine(partial)}\n\n${formatEvidenceBlock(partial)}\n`
    const rejected = check(partialMessage)
    assert.equal(rejected.status, 1, rejected.stdout)
    assert.match(rejected.stdout, /全部の検証ではない（範囲: changed）/)
    const plain = spawnSync(
      process.execPath,
      [resolve(import.meta.dirname, 'verify-check.ts'), '--head', evidence.head],
      { cwd: fixture.root, encoding: 'utf8', env: fixture.env, input: partialMessage },
    )
    assert.equal(plain.status, 0, plain.stdout)
  } finally {
    rmSync(fixture.outer, { recursive: true, force: true })
  }
})

void test('verify-tag.ts: 一部だけの検証・スキップあり・作業ツリーの変更あり・失敗ありの証跡にはタグを付けない', () => {
  const fixture = setUp()
  try {
    const base = mainEvidence(fixture)
    const withStep = (name: string, step: Partial<StepEvidence>): Evidence =>
      mainEvidence(fixture, {
        steps: base.steps.map((s) => (s.name === name ? { ...s, ...step } : s)),
      })
    /** 実行しなかった工程（ログが無い。証跡を作る側と同じく、log を持たない） */
    const skippedStep = (name: string, reason: string): StepEvidence => ({
      name,
      status: 'skip',
      reason,
      exit: null,
      seconds: 0,
      command: `run ${name}`,
      metrics: {},
    })
    const withSkip = (name: string, reason: string): Evidence =>
      mainEvidence(fixture, {
        steps: base.steps.map((s) => (s.name === name ? skippedStep(name, reason) : s)),
      })
    const cases: readonly (readonly [string, Evidence, RegExp])[] = [
      ['一部だけの検証', mainEvidence(fixture, { mode: 'changed' }), /全部の検証ではない/],
      ['範囲ごとの検証', mainEvidence(fixture, { mode: 'scope:docs' }), /全部の検証ではない/],
      // private/ が無いときの privacy のスキップは、対象が無いだけ（benign）でも、例外の一覧に無いので NG（ADR-0013 の D14）
      ['privacy のスキップ', withSkip('privacy', 'benign'), /privacy: スキップしている（benign）/],
      ['ツールの未導入', withSkip('tauri', 'missing'), /tauri: スキップしている（missing）/],
      ['--skip で外した工程', withSkip('e2e-electron', 'excluded'), /e2e-electron: スキップしている/],
      // 例外の一覧の工程でも、未導入などのスキップは許さない
      ['commitlint の未導入', withStep('commitlint', { reason: 'missing' }), /commitlint: スキップしている（missing）/],
      ['失敗', withStep('test-ts', { status: 'fail', exit: 1 }), /test-ts: (失敗している|成功していない)/],
      ['作業ツリーの変更あり', mainEvidence(fixture, { worktree: 'dirty' }), /未コミットの変更がある/],
      ['実行中の変更', mainEvidence(fixture, { drift: true }), /実行中に HEAD か作業ツリーが変わった/],
    ]
    for (const [label, evidence, pattern] of cases) {
      const result = tag(fixture, evidence)
      assert.equal(result.status, 1, `${label}: ${result.stdout}`)
      assert.match(result.stdout, pattern, label)
      assert.match(result.stdout, /verify:tag: NG/, label)
      assert.deepEqual(tags(fixture), [], label)
    }
  } finally {
    rmSync(fixture.outer, { recursive: true, force: true })
  }
})

void test('verify-tag.ts: 証跡の HEAD が今の HEAD・origin/main と違うとき、要約・ログが無いときはタグを付けない', () => {
  const fixture = setUp()
  try {
    const evidence = mainEvidence(fixture)

    // 証跡の後に、HEAD を進めた（説明の Markdown だけの変更でも許さない）
    writeFileSync(join(fixture.root, 'notes.md'), '# メモ\n')
    fixture.git('add', '.')
    fixture.git('commit', '--quiet', '-m', 'docs')
    const moved = tag(fixture, evidence)
    assert.equal(moved.status, 1, moved.stdout)
    assert.match(moved.stdout, /記載の HEAD（.{7}）が、タグのコミット（.{7}）と違う/)
    assert.deepEqual(tags(fixture), [])

    // HEAD は証跡と同じだが、origin/main が先に進んでいる（main の最新ではない）
    fixture.git('update-ref', 'refs/remotes/origin/main', fixture.git('rev-parse', 'HEAD'))
    fixture.git('checkout', '--quiet', '--detach', evidence.head)
    const behind = tag(fixture, evidence)
    assert.equal(behind.status, 1, behind.stdout)
    assert.match(behind.stdout, /記載の HEAD（.{7}）が origin\/main（.{7}）と違う/)
    assert.deepEqual(tags(fixture), [])

    // origin/main が手元に無い
    fixture.git('update-ref', '-d', 'refs/remotes/origin/main')
    const noOrigin = tag(fixture, evidence)
    assert.equal(noOrigin.status, 1, noOrigin.stdout)
    assert.match(noOrigin.stdout, /origin\/main が手元に無い/)
    assert.deepEqual(tags(fixture), [])
    fixture.git('update-ref', 'refs/remotes/origin/main', evidence.head)

    // ログが書き換わった（別の検証を実行した後など）
    const log = evidence.steps.find((step) => step.name === 'lint')?.log?.file ?? ''
    writeFileSync(join(fixture.logs, log), 'changed\n')
    const changedLog = spawnSync(
      process.execPath,
      [
        resolve(import.meta.dirname, 'verify-tag.ts'),
        '--file',
        join(fixture.logs, 'summary.txt'),
        '--date',
        '2026-12-06',
      ],
      { cwd: fixture.root, encoding: 'utf8', env: fixture.env },
    )
    assert.equal(changedLog.status, 1, changedLog.stdout)
    assert.match(changedLog.stdout, /lint: ログ .* が記載と違う/)
    assert.deepEqual(tags(fixture), [])

    // 要約が無い
    const missing = spawnSync(
      process.execPath,
      [resolve(import.meta.dirname, 'verify-tag.ts'), '--file', join(fixture.outer, 'none.txt')],
      { cwd: fixture.root, encoding: 'utf8', env: fixture.env },
    )
    assert.equal(missing.status, 1, missing.stdout)
    assert.match(missing.stdout, /先に pnpm verify:full を実行する/)
    assert.deepEqual(tags(fixture), [])
  } finally {
    rmSync(fixture.outer, { recursive: true, force: true })
  }
})
