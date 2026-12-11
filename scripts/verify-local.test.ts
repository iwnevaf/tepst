// 初版: Claude Code / claude-sonnet-5-5 / 2026-11-10 (#199)
// scripts/verify-local.ts の終了コードと要約の見出しのテスト。`pnpm test:scripts`（node:test）で実行する。

import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { after, test } from 'node:test'

import {
  abortReason,
  cargoTargets,
  driftLine,
  emptyChangeLine,
  DEFAULT_MODE,
  exitCodeOf,
  forcedLine,
  modeOf,
  checkExpected,
  formatDuration,
  LOG_DIR_ENV,
  markdownSummary,
  memoryLine,
  needsLock,
  parseArgs,
  pnpmTargets,
  isPartialSelection,
  presetArgs,
  scopeSteps,
  scriptName,
  scriptLine,
  selectSteps,
  SIGNAL_EXIT_CODES,
  STATIC_STEPS,
  stepNames,
  stopChild,
  summaryHeading,
  tauriStep,
  timeoutMessage,
  UsageError,
  type Result,
  type SkipReason,
  type Step,
} from './verify-local.ts'
import { currentEnvironment, LOCK_FILE, newLockInfo } from './verify-lock.ts'
import { resolveLimits } from './verify-memory.ts'
import { fullPlan, planChanged, type Workspace } from './verify-scope.ts'

const step = (name: string): Step => ({ name, ci: 'lint', command: 'true' })
const pass = (name: string): Result => ({ step: step(name), status: 'pass', seconds: 1, note: '' })
const fail = (name: string): Result => ({ step: step(name), status: 'fail', seconds: 1, note: 'x' })
const skip = (name: string, reason: SkipReason): Result => ({
  step: step(name),
  status: 'skip',
  seconds: 0,
  note: 'x',
  reason,
})
const strict = { allowMissingTools: false, allowPartial: false }

void test('全部成功なら 0 で、見出しは「失敗なし」だけ', () => {
  const results = [pass('a'), pass('b')]
  assert.equal(exitCodeOf(results, strict), 0)
  assert.match(summaryHeading(results), /: 失敗なし$/)
})

void test('失敗があれば 1', () => {
  assert.equal(exitCodeOf([pass('a'), fail('b')], { allowMissingTools: true, allowPartial: true }), 1)
  assert.match(summaryHeading([fail('b')]), /失敗 1 件/)
})

void test('未導入のツールは既定で 1、--allow-missing-tools のときだけ 0（見出しは完全成功と区別する）', () => {
  const results = [pass('a'), skip('gitleaks', 'missing')]
  assert.equal(exitCodeOf(results, strict), 1)
  assert.equal(exitCodeOf(results, { ...strict, allowMissingTools: true }), 0)
  assert.match(summaryHeading(results), /失敗なし・スキップ 1 件/)
})

void test('外したステップは既定で 1、--allow-partial のときだけ 0。見出しに「一部のみ実行」と出る', () => {
  const results = [pass('a'), skip('b', 'excluded')]
  assert.equal(exitCodeOf(results, strict), 1)
  assert.equal(exitCodeOf(results, { ...strict, allowPartial: true }), 0)
  assert.match(summaryHeading(results), /一部のみ実行（全部ではない）/)
})

void test('対象が無いだけのスキップ（benign）は終了コードに影響しない', () => {
  assert.equal(exitCodeOf([pass('a'), skip('commitlint', 'benign')], strict), 0)
})

void test('selectSteps: --only / --skip で外したステップが excluded に備考つきで入る', () => {
  const all = [step('a'), step('b'), step('c')]
  const byOnly = selectSteps(all, ['b'], [])
  assert.deepEqual(
    byOnly.selected.map((s) => s.name),
    ['b'],
  )
  assert.deepEqual(
    byOnly.excluded.map((r) => [r.step.name, r.note, r.reason]),
    [
      ['a', '--only の対象外', 'excluded'],
      ['c', '--only の対象外', 'excluded'],
    ],
  )
  const bySkip = selectSteps(all, [], ['c'])
  assert.deepEqual(
    bySkip.excluded.map((r) => [r.step.name, r.note]),
    [['c', '--skip で除外']],
  )
  assert.equal(selectSteps(all, [], []).excluded.length, 0)
})

void test('selectSteps: 知らない名前は使い方の誤り', () => {
  assert.throws(() => selectSteps([step('a')], ['zzz'], []), UsageError)
})

void test('parseArgs: --only / --skip の値が無い・空なら使い方の誤り', () => {
  assert.throws(() => parseArgs(['--only']), UsageError)
  assert.throws(() => parseArgs(['--skip', '']), UsageError)
  assert.throws(() => parseArgs(['--only', ',']), UsageError)
  assert.throws(() => parseArgs(['--base']), UsageError)
  assert.throws(() => parseArgs(['--nothing']), UsageError)
})

void test('parseArgs: 値とフラグを読む', () => {
  const options = parseArgs(['--only', 'a,b', '--skip', 'c', '--allow-missing-tools', '--allow-partial', '--list'])
  assert.deepEqual(options.only, ['a', 'b'])
  assert.deepEqual(options.skip, ['c'])
  assert.ok(options.allowMissingTools && options.allowPartial && options.list)
})

const workspace: Workspace = {
  crates: [
    { name: 'tepst-model', dir: 'crates/tepst-model', deps: [] },
    { name: 'tepst-convert', dir: 'crates/tepst-convert', deps: ['tepst-model'] },
  ],
  packages: [
    { name: '@tepst/ui', dir: 'packages/ui', deps: [] },
    { name: '@tepst/app', dir: 'packages/app', deps: ['@tepst/ui'] },
  ],
}
const named = (...names: string[]): Step[] => names.map((name) => step(name))

void test('parseArgs: --changed・--full・--scope は 1 つだけ。--scope は既知の範囲だけ', () => {
  assert.equal(parseArgs(['--changed']).changed, true)
  assert.equal(parseArgs(['--full']).full, true)
  assert.equal(parseArgs(['--scope', 'ts']).scope, 'ts')
  assert.throws(() => parseArgs(['--scope', 'nope']), UsageError)
  assert.throws(() => parseArgs(['--scope']), UsageError)
  assert.throws(() => parseArgs(['--changed', '--full']), UsageError)
  assert.throws(() => parseArgs(['--changed', '--scope', 'docs']), UsageError)
})

void test('既定は --changed（ADR-0010 D3）', () => {
  assert.equal(DEFAULT_MODE, 'changed')
  assert.deepEqual(modeOf({ changed: false, full: false, scope: undefined }), { kind: 'changed' })
})

void test('modeOf: 指定が無ければ既定（full / changed）、--scope full は --full と同じ', () => {
  const none = { changed: false, full: false, scope: undefined }
  assert.deepEqual(modeOf(none, 'full'), { kind: 'full' })
  assert.deepEqual(modeOf(none, 'changed'), { kind: 'changed' })
  assert.deepEqual(modeOf({ ...none, full: true }, 'changed'), { kind: 'full' })
  assert.deepEqual(modeOf({ ...none, changed: true }, 'full'), { kind: 'changed' })
  assert.deepEqual(modeOf({ ...none, scope: 'full' }, 'changed'), { kind: 'full' })
  assert.deepEqual(modeOf({ ...none, scope: 'rust' }, 'full'), { kind: 'scope', scope: 'rust' })
})

void test('scopeSteps --changed: 要らないステップは scoped（終了コード 0）で、見出しに範囲選択と出る', () => {
  const plan = planChanged(['docs/a.md'], workspace)
  const { selected, scoped } = scopeSteps(named('fmt', 'lychee', 'clippy', 'contract'), { kind: 'changed' }, plan)
  assert.deepEqual(
    selected.map((s) => s.name),
    ['fmt', 'lychee'],
  )
  assert.deepEqual(
    scoped.map((r) => [r.step.name, r.reason, r.note]),
    [
      ['clippy', 'scoped', '範囲外（変更に関わらない）'],
      ['contract', 'scoped', '範囲外（変更に関わらない）'],
    ],
  )
  const results = [pass('fmt'), pass('lychee'), ...scoped]
  assert.equal(exitCodeOf(results, strict), 0)
  assert.match(summaryHeading(results), /: 範囲選択（全部ではない）。失敗なし$/)
})

void test('scopeSteps --scope: 変更範囲から必要なのに範囲の外なら excluded（終了コード 1）', () => {
  const plan = planChanged(['packages/ui/src/a.ts'], workspace)
  const { selected, scoped } = scopeSteps(named('fmt', 'typecheck', 'clippy'), { kind: 'scope', scope: 'docs' }, plan)
  assert.deepEqual(
    selected.map((s) => s.name),
    ['fmt'],
  )
  const typecheck = scoped.find((r) => r.step.name === 'typecheck')
  assert.ok(typecheck !== undefined)
  assert.equal(typecheck.reason, 'excluded')
  assert.match(
    typecheck.note,
    /変更範囲から必要（パッケージの変更（@tepst\/app・@tepst\/ui））だが verify:docs の範囲外/,
  )
  assert.equal(scoped.find((r) => r.step.name === 'clippy')?.reason, 'scoped')
  assert.equal(exitCodeOf([pass('fmt'), ...scoped], strict), 1)
  // 範囲が足りていれば 0
  const enough = scopeSteps(named('fmt', 'typecheck', 'clippy'), { kind: 'scope', scope: 'ts' }, plan)
  assert.equal(exitCodeOf([pass('fmt'), pass('typecheck'), ...enough.scoped], strict), 0)
})

void test('scopeSteps --full: 何も外さない', () => {
  const all = named('fmt', 'clippy')
  assert.deepEqual(scopeSteps(all, { kind: 'full' }, fullPlan('x')).selected, all)
})

/** main と同じ順で、範囲選択（scopeSteps）の後に --only / --skip（selectSteps）を当てる */
const pick = (files: string[], mode: Parameters<typeof scopeSteps>[1], only: string[], skip: string[]) => {
  const all = named('fmt', 'lychee', 'clippy', 'typecheck', 'contract')
  return selectSteps(all, only, skip, scopeSteps(all, mode, planChanged(files, workspace)).scoped)
}
const rows = (results: readonly Result[]): string[][] => results.map((r) => [r.step.name, r.reason ?? '', r.note])

void test('scopeSteps + selectSteps: 範囲選択で外れたステップを --skip に書いても、何もしない（エラーにしない）', () => {
  const picked = pick(['docs/a.md'], { kind: 'changed' }, [], ['contract'])
  assert.deepEqual(
    picked.selected.map((s) => s.name),
    ['fmt', 'lychee'],
  )
  assert.deepEqual(rows(picked.excluded), [
    ['clippy', 'scoped', '範囲外（変更に関わらない）'],
    ['typecheck', 'scoped', '範囲外（変更に関わらない）'],
    ['contract', 'scoped', '範囲外（変更に関わらない）'],
  ])
  assert.deepEqual(picked.forced, [])
  // 範囲の中のものを --skip で外したときだけ excluded（--allow-partial が要る）
  const inScope = pick(['docs/a.md'], { kind: 'changed' }, [], ['lychee', 'contract'])
  assert.deepEqual(rows(inScope.excluded)[0], ['lychee', 'excluded', '--skip で除外'])
  assert.equal(exitCodeOf([pass('fmt'), ...inScope.excluded], strict), 1)
  // 名前の誤りは、範囲選択に関わらず使い方の誤り
  assert.throws(() => pick(['docs/a.md'], { kind: 'changed' }, [], ['no-such-step']), UsageError)
})

void test('scopeSteps + selectSteps: --only に書いた範囲外のステップは実行し、forced に入れる', () => {
  const picked = pick(['docs/a.md'], { kind: 'changed' }, ['fmt', 'clippy'], [])
  assert.deepEqual(
    picked.selected.map((s) => s.name),
    ['fmt', 'clippy'],
  )
  assert.deepEqual(picked.forced, ['clippy'])
  // 範囲の中で --only に無いもの（lychee）は excluded、範囲外のもの（typecheck・contract）は scoped のまま
  assert.deepEqual(rows(picked.excluded), [
    ['lychee', 'excluded', '--only の対象外'],
    ['typecheck', 'scoped', '範囲外（変更に関わらない）'],
    ['contract', 'scoped', '範囲外（変更に関わらない）'],
  ])
  assert.equal(exitCodeOf([pass('fmt'), pass('clippy'), ...picked.excluded], strict), 1)
  assert.equal(exitCodeOf([pass('fmt'), pass('clippy'), ...picked.excluded], { ...strict, allowPartial: true }), 0)
  assert.equal(forcedLine(picked.forced), '- --only の指定: clippy は範囲外だが --only で指定したので実行した')
  assert.equal(forcedLine([]), undefined)
  // 範囲の中のものだけを --only にしたら forced は空。--only と --skip の両方に書いたら --skip が勝つ
  assert.deepEqual(pick(['docs/a.md'], { kind: 'changed' }, ['fmt'], []).forced, [])
  const both = pick(['docs/a.md'], { kind: 'changed' }, ['fmt', 'clippy'], ['clippy'])
  assert.deepEqual(
    both.selected.map((s) => s.name),
    ['fmt'],
  )
  assert.deepEqual(both.forced, [])
})

void test('scopeSteps + selectSteps: --scope で変更範囲から必要なのに外れたものは、--only に書けば実行する', () => {
  const files = ['packages/ui/src/a.ts']
  const picked = pick(files, { kind: 'scope', scope: 'docs' }, ['typecheck'], [])
  assert.deepEqual(
    picked.selected.map((s) => s.name),
    ['typecheck'],
  )
  assert.deepEqual(picked.forced, ['typecheck'])
  // --only に書かなければ、範囲選択の excluded（終了コード 1）のまま
  const notPicked = pick(files, { kind: 'scope', scope: 'docs' }, [], [])
  assert.equal(notPicked.excluded.find((r) => r.step.name === 'typecheck')?.reason, 'excluded')
})

void test('cargoTargets / pnpmTargets: 範囲選択では -p と --filter で絞り、それ以外は全体', () => {
  const plan = planChanged(['crates/tepst-convert/src/lib.rs', 'packages/ui/src/a.ts'], workspace)
  assert.equal(cargoTargets(plan), '-p tepst-convert')
  // workspace 全体のときは Tauri 層を外す（#222）
  assert.equal(cargoTargets(undefined), '--workspace --exclude tepst-tauri')
  assert.equal(cargoTargets(fullPlan('x')), '--workspace --exclude tepst-tauri')
  // 範囲選択で Tauri 層が依存先に入っても、-p には並べない（Plan.crates から外す。verify-scope.ts）
  const withTauri: Workspace = {
    crates: [...workspace.crates, { name: 'tepst-tauri', dir: 'apps/tauri/src-tauri', deps: ['tepst-convert'] }],
    packages: workspace.packages,
  }
  assert.equal(cargoTargets(planChanged(['crates/tepst-convert/src/lib.rs'], withTauri)), '-p tepst-convert')
  assert.equal(pnpmTargets(plan, 'test'), 'pnpm -r --filter "@tepst/app" --filter "@tepst/ui" run test')
  assert.equal(pnpmTargets(undefined, 'typecheck'), 'pnpm typecheck')
})

void test('scriptLine: スクリプトの名前と範囲を出す', () => {
  const plan = planChanged(['packages/ui/src/a.ts'], workspace)
  assert.equal(
    scriptLine({ kind: 'changed' }, plan, 'pnpm verify:changed'),
    '- スクリプト: `pnpm verify:changed`（範囲選択。相当する範囲: docs・ts。crate: なし。package: @tepst/app・@tepst/ui）',
  )
  assert.equal(
    scriptLine({ kind: 'changed' }, planChanged(['Cargo.lock'], workspace), 'pnpm verify:local'),
    '- スクリプト: `pnpm verify:local`（範囲選択の結果、全部。理由: Cargo.lock（ロックファイル））',
  )
  assert.equal(
    scriptLine({ kind: 'scope', scope: 'docs' }, plan, 'pnpm verify:docs'),
    '- スクリプト: `pnpm verify:docs`（範囲: docs。軽い検証: 書式・lint・typos・リンク・コミット・秘密情報・scripts のテスト）',
  )
  assert.equal(scriptLine({ kind: 'full' }, undefined, 'pnpm verify:full'), '- スクリプト: `pnpm verify:full`（全部）')
})

void test('scriptLine: --only / --skip を使ったら、行の末尾に指定した事実だけを出す（「一部のみ」は見出しの側）', () => {
  assert.equal(
    scriptLine({ kind: 'full' }, undefined, 'pnpm verify:full --skip contract', true),
    '- スクリプト: `pnpm verify:full --skip contract`（全部）。--only / --skip を指定（外した工程は表を参照）',
  )
  assert.ok(!scriptLine({ kind: 'full' }, undefined, 'pnpm verify:full --skip contract', true).includes('一部のみ'))
  assert.ok(isPartialSelection({ only: ['a'], skip: [] }) && isPartialSelection({ only: [], skip: ['a'] }))
  assert.ok(!isPartialSelection({ only: [], skip: [] }))
})

void test('emptyChangeLine: 範囲選択で変更が 1 つも無いときだけ、pnpm verify:full を案内する行を出す', () => {
  const line = emptyChangeLine({ kind: 'changed' }, planChanged([], workspace))
  assert.equal(
    line,
    '- 注意: 変更が無い（基準から HEAD まで・作業ツリーとも）ので、常に実行する軽い工程だけを実行する。全部の検証なら `pnpm verify:full`',
  )
  assert.equal(emptyChangeLine({ kind: 'changed' }, planChanged(['docs/a.md'], workspace)), undefined)
  assert.equal(emptyChangeLine({ kind: 'changed' }, fullPlan('x')), undefined)
  assert.equal(emptyChangeLine({ kind: 'scope', scope: 'docs' }, planChanged([], workspace)), undefined)
  assert.equal(emptyChangeLine({ kind: 'full' }, undefined), undefined)
})

void test('scriptName: pnpm から起動しても、実行者が足した引数を残す（スクリプト自体の引数は重ねない）', () => {
  assert.equal(
    scriptName(['--scope', 'full', '--only', 'contract', '--allow-partial'], 'verify:local'),
    'pnpm verify:local --scope full --only contract --allow-partial',
  )
  assert.equal(scriptName(['--full', '--skip', 'contract'], 'verify:full'), 'pnpm verify:full --skip contract')
  assert.equal(scriptName(['--scope', 'docs'], 'verify:docs'), 'pnpm verify:docs')
  assert.equal(scriptName(['--changed', '--only', 'fmt'], 'verify:changed'), 'pnpm verify:changed --only fmt')
  assert.equal(scriptName(['--full'], undefined), 'node scripts/verify-local.ts --full')
  assert.equal(scriptName([], 'test'), 'node scripts/verify-local.ts')
})

void test('presetArgs: package.json の verify:* のスクリプトが渡す引数と一致する', () => {
  const manifest = JSON.parse(readFileSync(resolve(import.meta.dirname, '..', 'package.json'), 'utf8')) as {
    scripts: Record<string, string>
  }
  // verify:check は照合のスクリプト（scripts/verify-check.ts。#221）、verify:tag はタグを付けるスクリプト
  // （scripts/verify-tag.ts。#563）で、どちらも verify-local.ts を起動しない
  const verify = Object.entries(manifest.scripts).filter(
    ([name]) => name.startsWith('verify:') && name !== 'verify:check' && name !== 'verify:tag',
  )
  assert.ok(verify.length >= 7)
  for (const [name, command] of verify) {
    assert.equal(command, ['node scripts/verify-local.ts', ...presetArgs(name)].join(' '), name)
  }
  assert.equal(manifest.scripts['verify:check'], 'node scripts/verify-check.ts')
  assert.equal(manifest.scripts['verify:tag'], 'node scripts/verify-tag.ts')
})

void test('parseArgs: 値を取るフラグの後ろに、別のフラグが続いても読める', () => {
  const options = parseArgs(['--scope', 'ts', '--list'])
  assert.equal(options.scope, 'ts')
  assert.ok(options.list)
  const more = parseArgs(['--base', 'main', '--lock-timeout', '5', '--only', 'fmt', '--allow-partial'])
  assert.equal(more.base, 'main')
  assert.equal(more.lockTimeoutMinutes, 5)
  assert.deepEqual(more.only, ['fmt'])
  assert.ok(more.allowPartial)
})

const GIB = 1024 ** 3
const measured = (name: string, peak: number): Result => ({
  ...pass(name),
  memory: { total: 16 * GIB, baseline: 2 * GIB, peak, treePeak: undefined, samples: 4 },
})
const context = {
  base: '0123456789abcdef',
  total: 12,
  head: 'abc1234',
  clean: true,
  limits: resolveLimits({ cargoJobs: 3, vitestWorkers: 1, pnpmConcurrency: 2 }, {}),
  totalMemory: 16 * GIB,
  extraLines: [],
}

void test('要約: 表にピークメモリの列があり、実行しなかったステップは - になる', () => {
  const summary = markdownSummary([measured('fmt', 4 * GIB), skip('gitleaks', 'missing')], context)
  assert.match(
    summary,
    /\| ステップ \| 元の CI のジョブ \| 結果 \| 所要時間 \| ピークメモリ（全体 \/ 増分 \/ 子） \| 備考 \|/,
  )
  assert.match(summary, /\| fmt \| lint \| 成功 \| 1\.0秒 \| 4\.0GB（25%） \/ \+2\.0GB \| {2}\|/)
  assert.match(summary, /\| gitleaks \| lint \| スキップ \| - \| - \| x \|/)
  // 見出しの規則（既存）は変わらない
  assert.match(
    summary.split('\n')[0] ?? '',
    /^ローカル検証（`pnpm verify:local`）: 失敗なし・スキップ 1 件 \/ 合計 12\.0秒$/,
  )
  assert.match(
    summary,
    /- 並列度の上限: CARGO_BUILD_JOBS=3・VITEST_MAX_WORKERS=1・pnpm_config_workspace_concurrency=2（既定値）/,
  )
})

void test('driftLine: 範囲を決めた後に HEAD・作業ツリーが変わったら、要約の「コミット」の行の次に警告を出す', () => {
  const planned = { head: 'abc1234', clean: true }
  assert.equal(driftLine(planned, { head: 'abc1234', clean: true }), undefined)
  const moved = driftLine(planned, { head: 'def5678', clean: true })
  assert.equal(
    moved,
    '- **警告:** 範囲を決めた時点（コミット `abc1234`、作業ツリー: 変更なし）から、要約を作る時点（コミット `def5678`、作業ツリー: 変更なし）までに変わった。この要約は、今のコミット・作業ツリーを検証したものとは限らない。実行し直すこと',
  )
  assert.match(driftLine(planned, { head: 'abc1234', clean: false }) ?? '', /作業ツリー: 未コミットの変更あり/)
  const lines = markdownSummary([pass('fmt')], { ...context, head: 'def5678', drift: moved }).split('\n')
  const commit = lines.findIndex((line) => line.startsWith('- コミット:'))
  assert.equal(lines[commit + 1], moved)
  // 変わっていなければ、警告の行は出ない
  assert.ok(!markdownSummary([pass('fmt')], context).includes('警告'))
})

void test('要約: メモリの行に、全体のピークとその工程を出す。計測が無ければ総量だけ', () => {
  assert.equal(
    memoryLine([measured('fmt', 4 * GIB), measured('test-rust', 12 * GIB), measured('lint', 6 * GIB)], 16 * GIB),
    '- メモリ: 総量 16.0GB、全体のピーク 12.0GB（75%。`test-rust` の実行中）',
  )
  assert.equal(memoryLine([skip('gitleaks', 'missing')], 16 * GIB), '- メモリ: 総量 16.0GB')
  // cgroup の上限が総量より小さいときは、使用率の基準が上限ではないことを注記する
  assert.match(
    memoryLine([skip('gitleaks', 'missing')], 16 * GIB, 14 * GIB),
    /^- メモリ: 総量 16\.0GB（cgroup などによる上限 14\.0GB。/,
  )
})

void test('parseArgs: ロックのオプションを読む。--lock-timeout は 0 以上の整数だけ', () => {
  const options = parseArgs(['--no-lock', '--no-shared-target', '--lock-timeout', '0'])
  assert.ok(options.noLock && options.noSharedTarget)
  assert.equal(options.lockTimeoutMinutes, 0)
  assert.equal(parseArgs([]).lockTimeoutMinutes, undefined)
  assert.throws(() => parseArgs(['--lock-timeout']), UsageError)
  assert.throws(() => parseArgs(['--lock-timeout', '-1']), UsageError)
  assert.throws(() => parseArgs(['--lock-timeout', '1.5']), UsageError)
  assert.ok(parseArgs(['--help']).help && parseArgs(['-h']).help)
})

void test('needsLock: 実行しない操作（--list・--help）と --no-lock ではロックを取らない', () => {
  const none = { list: false, help: false, noLock: false }
  assert.equal(needsLock(none), true)
  assert.equal(needsLock({ ...none, list: true }), false)
  assert.equal(needsLock({ ...none, help: true }), false)
  assert.equal(needsLock({ ...none, noLock: true }), false)
})

// 実際にスクリプトを起動して、終了コードを確かめる。重いステップは実行しない。
// 別の worktree の verify:local がロックを持っていても待たないよう、--no-lock を付ける。
// verify:local の test-scripts から起動されると、親の CARGO_TARGET_DIR を受け継ぐので、外す
const childEnv = Object.fromEntries(Object.entries(process.env).filter(([key]) => key !== 'CARGO_TARGET_DIR'))
// 記録（summary.txt・memory.csv）は一時ディレクトリに書かせる。verify:local の test-scripts の中から実行したとき、
// 親が書いている target/verify-local/ の記録を消さないためである
const logDir = mkdtempSync(join(tmpdir(), 'verify-local-test-'))
after(() => {
  rmSync(logDir, { recursive: true, force: true })
})
const runScript = (...args: string[]) => {
  return spawnSync(process.execPath, ['scripts/verify-local.ts', '--no-lock', ...args], {
    encoding: 'utf8',
    env: { ...childEnv, [LOG_DIR_ENV]: logDir },
  })
}

void test('起動: --help は使い方を出して 0', () => {
  const result = spawnSync(process.execPath, ['scripts/verify-local.ts', '--help'], { encoding: 'utf8' })
  assert.equal(result.status, 0)
  assert.match(result.stdout, /--no-lock/)
})

void test('起動: 記録は TEPST_VERIFY_LOG_DIR の場所に書き、memory.csv は見出しから始まる', () => {
  const result = runScript('--only', 'commitlint', '--base', 'HEAD', '--allow-partial')
  assert.equal(result.status, 0)
  assert.match(readFileSync(join(logDir, 'summary.txt'), 'utf8'), /^ローカル検証/)
  assert.match(readFileSync(join(logDir, 'memory.csv'), 'utf8'), /^time,step,used_bytes,total_bytes,tree_rss_bytes\n/)
})

void test('起動: 値なしの --only は終了コード 2', () => {
  const result = runScript('--only')
  assert.equal(result.status, 2)
  assert.match(result.stderr, /ステップ名が要る/)
})

void test('起動: 一部だけ実行すると、既定は 1、--allow-partial で 0。要約に外したステップが出る', () => {
  // --base HEAD なので commitlint は「コミットが無い」で即スキップする（外部ツールを使わない）
  const strictRun = runScript('--only', 'commitlint', '--base', 'HEAD')
  assert.equal(strictRun.status, 1)
  assert.match(strictRun.stdout, /一部のみ実行（全部ではない）/)
  assert.match(strictRun.stdout, /\| fmt \|.*--only の対象外/)
  // ロックを取らなかったことと、共有の target を使わなかったことが要約に出る
  assert.match(strictRun.stdout, /- 排他ロック: なし（--no-lock）/)
  assert.match(strictRun.stdout, /- CARGO_TARGET_DIR: worktree の target\/（ロックを取っていないので共有しない）/)
  assert.equal(runScript('--only', 'commitlint', '--base', 'HEAD', '--allow-partial').status, 0)
})

// L4: ロックの結合部分。一時ディレクトリの Git リポジトリで、実際にロックを取る経路を起動する
const script = resolve('scripts/verify-local.ts')
const tempRepo = (): string => {
  const dir = mkdtempSync(join(tmpdir(), 'verify-local-repo-'))
  const git = (...args: string[]) => spawnSync('git', args, { cwd: dir, encoding: 'utf8' })
  git('init', '-q')
  git('-c', 'user.name=t', '-c', 'user.email=t@example.invalid', 'commit', '-q', '--allow-empty', '-m', 'test: 初め')
  return dir
}
const runIn = (cwd: string, ...args: string[]) =>
  spawnSync(process.execPath, [script, ...args], { cwd, encoding: 'utf8', env: { ...childEnv, [LOG_DIR_ENV]: logDir } })

void test('起動（ロック）: 持ち主が生きているロックがあると、--lock-timeout 0 で終了コード 4。持ち主を表示し、ロックは残す', () => {
  const repo = tempRepo()
  try {
    const lockPath = join(repo, '.git', LOCK_FILE)
    // 生きている PID（このテストのプロセス）と同じ環境のロック
    writeFileSync(lockPath, JSON.stringify({ ...newLockInfo('/elsewhere/holder', 'deadbee'), pid: process.pid }))
    const result = runIn(repo, '--only', 'commitlint', '--base', 'HEAD', '--allow-partial', '--lock-timeout', '0')
    assert.equal(result.status, 4, result.stderr)
    assert.match(
      result.stderr,
      /ロックを 0 分待っても取れなかった。ロック待ち（0秒）: \/elsewhere\/holder（deadbee、PID /,
    )
    assert.ok(existsSync(lockPath))
  } finally {
    rmSync(repo, { recursive: true, force: true })
  }
})

void test('起動（ロック）: 空いていれば取り、終わったら解放する。共有の target は、準備に失敗したら使わない', () => {
  const repo = tempRepo()
  try {
    const result = runIn(repo, '--only', 'commitlint', '--base', 'HEAD', '--allow-partial', '--lock-timeout', '0')
    assert.equal(result.status, 0, result.stderr)
    assert.match(result.stdout, /- 排他ロック: 取得（待ち 0秒）/)
    // この一時リポジトリには Cargo.toml が無いので、workspace メンバーを消す準備が失敗し、共有しない
    assert.match(result.stdout, /- CARGO_TARGET_DIR: worktree の target\/（共有の準備に失敗したので共有しない: /)
    assert.equal(existsSync(join(repo, '.git', LOCK_FILE)), false)
  } finally {
    rmSync(repo, { recursive: true, force: true })
  }
})

void test('起動（ロック）: 同じ環境の死んだ PID のロックは回収して取る', () => {
  const repo = tempRepo()
  try {
    const lockPath = join(repo, '.git', LOCK_FILE)
    writeFileSync(
      lockPath,
      JSON.stringify({ ...newLockInfo('/elsewhere/dead', 'deadbee', currentEnvironment()), pid: 2_147_483_000 }),
    )
    const result = runIn(repo, '--only', 'commitlint', '--base', 'HEAD', '--allow-partial', '--lock-timeout', '0')
    assert.equal(result.status, 0, result.stderr)
    assert.match(result.stdout, /持ち主が終了している古いロックを回収する: \/elsewhere\/dead/)
    assert.equal(existsSync(lockPath), false)
  } finally {
    rmSync(repo, { recursive: true, force: true })
  }
})

void test('SIGNAL_EXIT_CODES: 慣例の 128 + シグナル番号（SIGBREAK は Windows の 21）', () => {
  assert.deepEqual(SIGNAL_EXIT_CODES, { SIGHUP: 129, SIGINT: 130, SIGTERM: 143, SIGBREAK: 149 })
})

// L3: シグナルを受けたときに、実行中のステップの子（孫を含む木）を止めてから終わる
void test('stopChild: shell 経由の子と、その孫まで止めて、終わるのを待つ', async () => {
  const grandchild = `${JSON.stringify(process.execPath)} -e "console.log(process.pid); setTimeout(() => {}, 60000)"`
  const child = spawn(grandchild, { shell: true, detached: process.platform !== 'win32' })
  const pid = await new Promise<number>((done) => {
    child.stdout.once('data', (chunk: Buffer) => {
      done(Number(chunk.toString().trim()))
    })
  })
  const isAlive = (target: number): boolean => {
    try {
      process.kill(target, 0)
      return true
    } catch {
      return false
    }
  }
  assert.ok(isAlive(pid))
  const started = Date.now()
  await stopChild(child)
  assert.ok(child.exitCode !== null || child.signalCode !== null)
  // 孫も止まっている（Windows の taskkill は少し遅れることがあるので、短く待って確かめる）
  for (let i = 0; i < 20 && isAlive(pid); i += 1) {
    await new Promise((done) => setTimeout(done, 100))
  }
  assert.equal(isAlive(pid), false)
  assert.ok(Date.now() - started < 10_000)
  // 既に終わった子・無い子には何もしない
  await stopChild(child)
  await stopChild(undefined)
})

void test('formatDuration: 1 分未満は小数 1 桁、それ以上は分と秒。繰り上げで「1分60秒」「60.0秒」にならない', () => {
  assert.equal(formatDuration(0.04), '0.0秒')
  assert.equal(formatDuration(12.34), '12.3秒')
  assert.equal(formatDuration(59.94), '59.9秒')
  assert.equal(formatDuration(59.95), '1分0秒')
  assert.equal(formatDuration(60), '1分0秒')
  assert.equal(formatDuration(100.4), '1分40秒')
  assert.equal(formatDuration(119.5), '2分0秒')
  assert.equal(formatDuration(119.4), '1分59秒')
  assert.equal(formatDuration(1646.4), '27分26秒')
})

void test('checkExpected: 成功したのに出力するはずのパスが無いステップは、失敗にする', () => {
  const generated = { ...step('gen-types'), expects: 'packages/platform/src/generated' }
  const ok = { ...pass('gen-types'), step: generated }
  assert.equal(
    checkExpected(ok, () => true),
    ok,
  )
  const missing = checkExpected(ok, () => false)
  assert.equal(missing.status, 'fail')
  assert.match(missing.note, /packages\/platform\/src\/generated が無い/)
  // 失敗・スキップ・expects の無いステップは、そのまま
  const failed = { ...ok, status: 'fail' as const }
  assert.equal(
    checkExpected(failed, () => false),
    failed,
  )
  const plain = pass('lint')
  assert.equal(
    checkExpected(plain, () => false),
    plain,
  )
})

void test('tauriStep: Windows では Tauri 層の clippy と cargo test を必須で、それ以外は cargo-xwin のクロスの clippy を任意で実行する', () => {
  const windows = tauriStep('win32')
  assert.equal(windows.name, 'tauri')
  assert.match(
    windows.command,
    /^cargo clippy --locked -p tepst-tauri .*-D warnings && cargo test --locked -p tepst-tauri /,
  )
  assert.equal(windows.tool, undefined)
  assert.equal(windows.optionalTool, undefined)
  const linux = tauriStep('linux')
  assert.equal(linux.name, 'tauri')
  assert.match(linux.command, /^cargo xwin clippy --locked -p tepst-tauri --target x86_64-pc-windows-msvc /)
  assert.equal(linux.tool, 'cargo xwin')
  assert.equal(linux.optionalTool, true)
  assert.deepEqual(tauriStep('darwin'), linux)
})

// ---- 静的解析を先に実行し、失敗したら後の工程を実行しない（#434） ----

void test('段の順序: 前の段（静的解析）のステップが、後ろの段のどのステップよりも先に並ぶ', () => {
  const names = stepNames()
  for (const name of STATIC_STEPS) {
    assert.ok(names.includes(name), name)
  }
  const lastStatic = Math.max(...STATIC_STEPS.map((name) => names.indexOf(name)))
  const firstOther = names.findIndex((name) => !STATIC_STEPS.includes(name))
  assert.ok(lastStatic < firstOther, `${String(lastStatic)} < ${String(firstOther)}`)
  // gen-types は lint・typecheck の型情報に要るので、その前
  assert.ok(names.indexOf('gen-types') < names.indexOf('lint'))
  assert.ok(names.indexOf('gen-types') < names.indexOf('typecheck'))
  // deny・machete は後ろの段（変更と関係なく落ちることがあるので、テストの結果まで止めない）
  assert.ok(!STATIC_STEPS.includes('deny') && !STATIC_STEPS.includes('machete'))
})

void test('abortReason: 前の段に失敗があれば、後ろの段だけを止める。前の段の残りは実行する', () => {
  const done = new Map<string, Pick<Result, 'status'>>([
    ['fmt', { status: 'pass' }],
    ['lint', { status: 'fail' }],
    ['clippy', { status: 'fail' }],
    ['gitleaks', { status: 'skip' }],
  ])
  const options = { noFailFast: false }
  assert.equal(abortReason({ name: 'typecheck' }, done, options), undefined)
  assert.match(abortReason({ name: 'test-ts' }, done, options) ?? '', /静的解析の失敗（clippy・lint）で実行しない/)
  assert.match(abortReason({ name: 'deny' }, done, options) ?? '', /--no-fail-fast/)
  // --no-fail-fast なら止めない
  assert.equal(abortReason({ name: 'test-ts' }, done, { noFailFast: true }), undefined)
  // 失敗が後ろの段だけ・スキップ（未導入など）だけなら止めない
  const other = new Map<string, Pick<Result, 'status'>>([
    ['test-rust', { status: 'fail' }],
    ['gitleaks', { status: 'skip' }],
  ])
  assert.equal(abortReason({ name: 'test-ts' }, other, options), undefined)
})

void test('--no-fail-fast を読む。既定は止める', () => {
  assert.equal(parseArgs([]).noFailFast, false)
  assert.equal(parseArgs(['--no-fail-fast']).noFailFast, true)
})

void test('要約: 静的解析の失敗で実行しなかった工程は、見出しと末尾の行で分かる。終了コードは 1', () => {
  const results = [fail('lint'), skip('test-ts', 'aborted'), skip('contract', 'aborted')]
  assert.equal(exitCodeOf(results, strict), 1)
  assert.match(summaryHeading(results), /失敗 1 件（静的解析の失敗で、テスト・ビルドは未実行）$/)
  const summary = markdownSummary(results, context)
  assert.match(summary, /静的解析に失敗したので、テスト・ビルドの工程（test-ts・contract）を実行していない/)
  // 「PR 本文に理由を書く」の案内（未導入・外したステップ向け）には入れない
  assert.ok(!summary.includes('PR 本文に理由を書き'))
  // 静的解析の失敗が無ければ、見出しに注記は出ない
  assert.match(summaryHeading([fail('test-ts')]), /失敗 1 件$/)
})

void test('scopeSteps --changed: 全部を実行する変更で main に回したステップ（#435）は、理由つきの scoped', () => {
  const all = named('fmt', 'test-ts', 'contract', 'e2e-electron')
  const { selected, scoped } = scopeSteps(all, { kind: 'changed' }, planChanged(['Cargo.lock'], workspace))
  assert.deepEqual(
    selected.map((s) => s.name),
    ['fmt', 'test-ts'],
  )
  assert.deepEqual(
    scoped.map((r) => [r.step.name, r.reason]),
    [
      ['contract', 'scoped'],
      ['e2e-electron', 'scoped'],
    ],
  )
  assert.match(scoped[0]?.note ?? '', /^main の全部の検証で実行する（エンジンの境界/)
  assert.equal(exitCodeOf([pass('fmt'), pass('test-ts'), ...scoped], strict), 0)
})

void test('timeoutMessage: ロックが空いていて前の待機者を待っていたときは、ロックファイルではなく待ち行列を案内する（#442）', () => {
  const lock = '/repo/.git/tepst-verify-local.lock'
  const queued = timeoutMessage({ waitedMs: 0, holder: undefined, ahead: 2 }, 0, lock)
  assert.match(queued, /前に 2 件の待機者がいる（ロックの持ち主はいないか、読めない）/)
  assert.match(queued, /tepst-verify-local\.lock\.queue の古い札を消して/)
  assert.ok(!queued.includes(`${lock} を消して`))
  const held = timeoutMessage(
    { waitedMs: 60_000, holder: newLockInfo('/repo/wt/x', 'abc1234', currentEnvironment()), ahead: 0 },
    1,
    lock,
  )
  assert.match(held, new RegExp(`持ち主が動いていないなら、${lock.replaceAll('.', String.raw`\.`)} を消して`))
})
