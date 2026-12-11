// 初版: Claude Code / claude-opus-5-5 / 2026-11-12 (#221)
// 検証の証跡（scripts/verify-evidence.ts）と、その照合（scripts/verify-check.ts）のテスト。`pnpm test:scripts`（node:test）で実行する。
// 照合は、一致・改ざん・HEAD のずれ・工程の不足を確かめる（#221 の完了条件）。

import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { test } from 'node:test'

import { parseCheckArgs, run, UsageError } from './verify-check.ts'
import {
  canonicalJson,
  checkEvidence,
  checkFullRun,
  computeCode,
  coversTargets,
  digestLog,
  extractMetrics,
  findCodeMentions,
  formatCheckResult,
  formatEvidenceBlock,
  FULL_SKIP_ALLOWED,
  hashScript,
  parseEvidence,
  planTarget,
  sealEvidence,
  stepNamesInScript,
  STEPS_ADDED_LATER,
  type CheckContext,
  type Evidence,
  type StepEvidence,
} from './verify-evidence.ts'
import { codeLine, modeLabel, stepEvidence, stepNames, type Result } from './verify-local.ts'
import { okLine } from './verify-release-bundle.ts'
import { fullPlan, planChanged, type Workspace } from './verify-scope.ts'

const HEAD = 'a'.repeat(40)
const TREE = 'b'.repeat(40)
const BASE = 'c'.repeat(40)
const SCRIPT_HASH = '0123456789ab'

const workspace: Workspace = {
  crates: [
    { name: 'tepst-model', dir: 'crates/tepst-model', deps: [] },
    { name: 'tepst-convert', dir: 'crates/tepst-convert', deps: ['tepst-model'] },
    { name: 'tepst-native', dir: 'crates/tepst-native', deps: [] },
  ],
  packages: [
    { name: '@tepst/platform', dir: 'packages/platform', deps: [] },
    { name: '@tepst/ui', dir: 'packages/ui', deps: [] },
    { name: '@tepst/app', dir: 'packages/app', deps: ['@tepst/ui'] },
  ],
}

const passStep = (name: string, command = `run ${name}`): StepEvidence => ({
  name,
  status: 'pass',
  exit: 0,
  seconds: 1.5,
  command,
  log: { file: `01-${name}.log`, hash: 'ffffffffffff', lines: 3 },
  metrics: {},
})

const scopedStep = (name: string): StepEvidence => ({
  name,
  status: 'skip',
  reason: 'scoped',
  exit: null,
  seconds: 0,
  command: `run ${name}`,
  metrics: {},
})

/** 全部の工程が成功した証跡（cargo・pnpm は全体を対象にする） */
const fullEvidence = (overrides: Partial<Omit<Evidence, 'code'>> = {}): Evidence =>
  sealEvidence({
    version: 1,
    head: HEAD,
    tree: TREE,
    base: BASE,
    worktree: 'clean',
    drift: false,
    script: 'pnpm verify:full',
    mode: 'full',
    scriptHash: SCRIPT_HASH,
    platform: 'linux',
    node: 'v24.0.0',
    steps: stepNames().map((name) => {
      if (name === 'clippy' || name === 'test-rust') {
        return passStep(name, `cargo test --locked --workspace --all-features`)
      }
      if (name === 'typecheck' || name === 'test-ts') {
        return passStep(name, name === 'typecheck' ? 'pnpm typecheck' : 'pnpm test')
      }
      return passStep(name)
    }),
    ...overrides,
  })

const context = (overrides: Partial<CheckContext> = {}): CheckContext => ({
  currentHead: HEAD,
  actualTree: TREE,
  scriptHashAtHead: SCRIPT_HASH,
  isAncestor: true,
  changedSince: [],
  plan: fullPlan('検証のスクリプト自体'),
  stepNames: stepNames(),
  mergeBase: BASE,
  isBaseCovering: true,
  ...overrides,
})

/** 検証コードを除いた中身 */
const bodyOf = (evidence: Evidence): Omit<Evidence, 'code'> => {
  const copy: Omit<Evidence, 'code'> & { code?: string } = { ...evidence }
  delete copy.code
  return copy
}

/** 工程を差し替えて、検証コードを付け直す（正しく作り直した証跡） */
const withSteps = (evidence: Evidence, map: (step: StepEvidence) => StepEvidence): Evidence =>
  sealEvidence({ ...bodyOf(evidence), steps: evidence.steps.map((step) => map(step)) })

// --- 一致 ---

void test('一致: 全部の工程が成功し、HEAD・ツリー・スクリプトが合えば OK', () => {
  const result = checkEvidence(fullEvidence(), context())
  assert.deepEqual(result.problems, [])
  assert.equal(result.ok, true)
  assert.match(formatCheckResult(fullEvidence(), result), /^verify:check: OK/)
})

void test('一致: 範囲選択の証跡は、計画で必要な工程と crate・パッケージを覆っていれば OK', () => {
  const plan = planChanged(['crates/tepst-convert/src/lib.rs'], workspace)
  const required = new Set([...plan.run.keys()])
  const evidence = withSteps(fullEvidence({ mode: 'changed', script: 'pnpm verify:local' }), (step) => {
    if (step.name === 'clippy' || step.name === 'test-rust') {
      return passStep(step.name, 'cargo test --locked -p tepst-convert --all-features')
    }
    return required.has(step.name) ? step : scopedStep(step.name)
  })
  const result = checkEvidence(evidence, context({ plan }))
  assert.deepEqual(result.problems, [])
})

void test('一致: 対象が無いだけのスキップ（benign。基準からのコミットが無い commitlint）は不足にしない', () => {
  const evidence = withSteps(fullEvidence(), (step) =>
    step.name === 'commitlint' ? { ...scopedStep(step.name), reason: 'benign' } : step,
  )
  assert.equal(checkEvidence(evidence, context()).ok, true)
})

// --- 改ざん（書き写し・手書きの誤り） ---

void test('改ざん: 結果の数値を書き換え、検証コードを付け直さなければ NG', () => {
  const evidence = fullEvidence()
  const tampered: Evidence = {
    ...evidence,
    steps: evidence.steps.map((step) =>
      step.name === 'lint' ? { ...step, metrics: { markdownlintFiles: 99 } } : step,
    ),
  }
  const result = checkEvidence(tampered, context())
  assert.equal(result.ok, false)
  assert.match(result.problems.join('\n'), /検証コードが合わない/)
})

void test('改ざん: HEAD だけを書き換えても検証コードが合わない', () => {
  const tampered: Evidence = { ...fullEvidence(), head: 'd'.repeat(40) }
  const result = checkEvidence(tampered, context({ currentHead: 'd'.repeat(40) }))
  assert.match(result.problems.join('\n'), /検証コードが合わない/)
})

void test('改ざん: 検証コードは記載の空白・キーの順に左右されない（JSON を整形し直しても同じ）', () => {
  const evidence = fullEvidence()
  // キーの順を（入れ子も）逆にし、インデントも変えて、書き直した JSON
  const reverse = (value: unknown): unknown => {
    if (Array.isArray(value)) {
      return value.map((item) => reverse(item))
    }
    if (typeof value === 'object' && value !== null) {
      return Object.fromEntries(
        Object.entries(value)
          .toReversed()
          .map(([key, item]) => [key, reverse(item)]),
      )
    }
    return value
  }
  const reordered = JSON.parse(JSON.stringify(reverse(evidence), undefined, 4)) as Evidence
  assert.notEqual(Object.keys(reordered)[0], Object.keys(evidence)[0])
  assert.equal(computeCode(reordered), evidence.code)
  assert.equal(canonicalJson({ b: 1, a: [1, { d: 2, c: 3 }] }), '{"a":[1,{"c":3,"d":2}],"b":1}')
})

void test('改ざん: 記載のツリー・スクリプトのハッシュが実際と違えば NG（存在しないコミットも NG）', () => {
  assert.match(checkEvidence(fullEvidence(), context({ actualTree: 'e'.repeat(40) })).problems.join('\n'), /ツリー/)
  assert.match(
    checkEvidence(fullEvidence(), context({ scriptHashAtHead: 'ffffffffffff' })).problems.join('\n'),
    /verify-local\.ts のハッシュ/,
  )
  assert.match(checkEvidence(fullEvidence(), context({ actualTree: undefined })).problems.join('\n'), /手元に無い/)
})

void test('改ざん: 未コミットの変更がある・実行中に変わった・失敗した工程・成功なのに終了コードが 0 でないのは NG', () => {
  assert.match(checkEvidence(fullEvidence({ worktree: 'dirty' }), context()).problems.join('\n'), /未コミット/)
  assert.match(checkEvidence(fullEvidence({ drift: true }), context()).problems.join('\n'), /実行中に/)
  const failed = withSteps(fullEvidence(), (step) =>
    step.name === 'lint' ? { ...step, status: 'fail', exit: 1 } : step,
  )
  assert.match(checkEvidence(failed, context()).problems.join('\n'), /lint: 失敗している/)
  const odd = withSteps(fullEvidence(), (step) => (step.name === 'lint' ? { ...step, exit: 1 } : step))
  assert.match(checkEvidence(odd, context()).problems.join('\n'), /成功なのに終了コードが 1/)
})

void test('改ざん: --logs のとき、ログのハッシュ・行数が記載と違う・ログが無いと NG', () => {
  const evidence = fullEvidence()
  const logs = new Map(evidence.steps.map((step) => [step.log?.file ?? '', { hash: 'ffffffffffff', lines: 3 }]))
  assert.equal(checkEvidence(evidence, context({ logs })).ok, true)
  logs.set('01-lint.log', { hash: '000000000000', lines: 3 })
  assert.match(checkEvidence(evidence, context({ logs })).problems.join('\n'), /lint: ログ 01-lint.log が記載と違う/)
  const missing = new Map([...logs].filter(([file]) => file !== '01-fmt.log'))
  assert.match(checkEvidence(evidence, context({ logs: missing })).problems.join('\n'), /fmt: ログ 01-fmt.log が無い/)
})

void test('改ざん: 知らない版の証跡は NG', () => {
  assert.match(checkEvidence(fullEvidence({ version: 2 }), context()).problems.join('\n'), /版（2）を知らない/)
})

// --- HEAD のずれ ---

void test('HEAD のずれ: 検証した後にコードを変えたら NG（再検証が要るファイルを挙げる）', () => {
  const result = checkEvidence(
    fullEvidence(),
    context({ currentHead: 'f'.repeat(40), changedSince: ['docs/x.md', 'packages/ui/src/a.ts'] }),
  )
  assert.equal(result.ok, false)
  assert.match(result.problems.join('\n'), /再検証が要るファイルの変更がある: packages\/ui\/src\/a\.ts$/)
})

void test('HEAD のずれ: 検証した後の変更が説明の Markdown だけなら OK（注記を出す。ADR-0010 D2）', () => {
  const result = checkEvidence(
    fullEvidence(),
    context({ currentHead: 'f'.repeat(40), changedSince: ['docs/08_testing.md', 'crates/tepst-model/README.md'] }),
  )
  assert.deepEqual(result.problems, [])
  assert.match(result.notes.join('\n'), /再検証は要らない/)
})

void test('HEAD のずれ: fixtures の Markdown は説明ではないので再検証が要る', () => {
  const result = checkEvidence(
    fullEvidence(),
    context({ currentHead: 'f'.repeat(40), changedSince: ['fixtures/a.md'] }),
  )
  assert.equal(result.ok, false)
})

void test('HEAD のずれ: 記載の HEAD が今の HEAD の祖先でない（rebase・別のブランチ）なら NG', () => {
  const result = checkEvidence(
    fullEvidence(),
    context({ currentHead: 'f'.repeat(40), isAncestor: false, changedSince: undefined }),
  )
  assert.match(result.problems.join('\n'), /祖先でない/)
})

// --- 工程の不足 ---

void test('工程の不足: 全部が要る変更なのに範囲選択の証跡なら、外した工程を挙げて NG', () => {
  const evidence = withSteps(fullEvidence({ mode: 'scope:docs' }), (step) =>
    ['clippy', 'test-rust', 'contract'].includes(step.name) ? scopedStep(step.name) : step,
  )
  const result = checkEvidence(evidence, context())
  assert.equal(result.ok, false)
  const text = result.problems.join('\n')
  assert.match(text, /clippy: 必要な工程だが、実行していない（scoped）/)
  assert.match(text, /contract: 必要な工程だが/)
  assert.match(result.notes.join('\n'), /全部を実行する条件/)
})

void test('工程の不足: 未導入・--only で外した工程、証跡に無い工程は NG', () => {
  const evidence = withSteps(fullEvidence(), (step) =>
    step.name === 'gitleaks' ? { ...scopedStep(step.name), reason: 'missing' } : step,
  )
  assert.match(checkEvidence(evidence, context()).problems.join('\n'), /gitleaks: .*（missing）/)
  const body = bodyOf(fullEvidence())
  const dropped = sealEvidence({ ...body, steps: body.steps.filter((step) => step.name !== 'typos') })
  assert.match(checkEvidence(dropped, context()).problems.join('\n'), /typos: 必要な工程だが、証跡に無い/)
})

void test('工程の不足: 必要な crate・パッケージを cargo・pnpm の対象が覆っていなければ NG', () => {
  const plan = planChanged(['crates/tepst-model/src/lib.rs'], workspace)
  assert.equal(plan.isFull, true)
  const narrowed = withSteps(fullEvidence(), (step) =>
    step.name === 'test-rust' ? passStep(step.name, 'cargo test --locked -p tepst-convert --all-features') : step,
  )
  assert.match(checkEvidence(narrowed, context({ plan })).problems.join('\n'), /test-rust: 対象が足りない.*必要: 全体/)

  const uiPlan = planChanged(['packages/ui/src/a.ts'], workspace)
  assert.equal(coversTargets('test-ts', 'pnpm -r --filter "@tepst/app" --filter "@tepst/ui" run test', uiPlan), true)
  assert.equal(coversTargets('test-ts', 'pnpm -r --filter "@tepst/ui" run test', uiPlan), false)
  assert.equal(coversTargets('test-ts', 'pnpm test', uiPlan), true)
  const rustPlan = planChanged(['crates/tepst-native/src/lib.rs'], workspace)
  assert.equal(coversTargets('clippy', 'cargo clippy --locked -p tepst-native --all-targets', rustPlan), true)
  assert.equal(coversTargets('clippy', 'cargo clippy --locked -p tepst-convert --all-targets', rustPlan), false)
})

void test('工程の不足: 名前の重複・知らない工程・ログの無い実行済みの工程は NG（レビュー指摘 / PR #232 低-2）', () => {
  const body = bodyOf(fullEvidence())
  const testRust = body.steps.find((step) => step.name === 'test-rust')
  assert.ok(testRust !== undefined)
  // 先に未導入のスキップ、後に成功を書いた重複
  const duplicated = sealEvidence({
    ...body,
    steps: [{ ...scopedStep('test-rust'), reason: 'missing' }, ...body.steps],
  })
  assert.match(checkEvidence(duplicated, context()).problems.join('\n'), /test-rust: 証跡に 2 回以上ある/)
  const unknown = sealEvidence({ ...body, steps: [...body.steps, passStep('no-such-step')] })
  assert.match(checkEvidence(unknown, context()).problems.join('\n'), /no-such-step: 知らない工程/)
  const noLog = withSteps(fullEvidence(), (step) => {
    if (step.name !== 'lint') {
      return step
    }
    const copy: StepEvidence & { log?: StepEvidence['log'] } = { ...step }
    delete copy.log
    return copy
  })
  assert.match(checkEvidence(noLog, context()).problems.join('\n'), /lint: 実行した工程なのに、ログ/)
  // 実行前に決まった失敗（終了コードが null）は、ログが無いことでは NG にしない（失敗としてだけ挙げる）
  const prechecked = withSteps(fullEvidence(), (step) =>
    step.name === 'lychee'
      ? { name: 'lychee', status: 'fail', exit: null, seconds: 0, command: 'run lychee', metrics: {} }
      : step,
  )
  const problems = checkEvidence(prechecked, context()).problems
  assert.deepEqual(problems, ['lychee: 失敗している'])
})

// --- release-bundle の工程（#327）: 工程を足す前の証跡との互換 ---

void test('release-bundle（#327）: 工程を足す前の証跡（工程が無い）は、必要な変更では NG、要らない変更では OK のまま', () => {
  assert.ok(stepNames().includes('release-bundle'))
  const body = bodyOf(fullEvidence())
  // 工程を足す前の verify-local.ts が作る証跡（版は同じ 1。工程の一覧に release-bundle が無い）
  const old = sealEvidence({ ...body, steps: body.steps.filter((step) => step.name !== 'release-bundle') })
  // 全部を実行する変更: 必要なので NG（古い証跡を誤って OK にしない）
  assert.match(checkEvidence(old, context()).problems.join('\n'), /release-bundle: 必要な工程だが、証跡に無い/)
  const appCore: Workspace = {
    ...workspace,
    packages: [...workspace.packages, { name: '@tepst/app-core', dir: 'packages/app-core', deps: ['@tepst/platform'] }],
  }
  for (const file of ['packages/app-core/src/dev-placeholders.ts', 'scripts/dev-build.ts', 'eslint.config.js']) {
    const plan = planChanged([file], appCore)
    assert.equal(plan.isFull, false, file)
    const required = new Set(plan.run.keys())
    const scoped = sealEvidence({
      ...bodyOf(old),
      mode: 'changed',
      steps: old.steps.map((step) => (required.has(step.name) ? step : scopedStep(step.name))),
    })
    assert.deepEqual(
      checkEvidence(scoped, context({ plan })).problems,
      ['release-bundle: 必要な工程だが、証跡に無い'],
      file,
    )
  }
  // 要らない変更（docs・UI だけ）: 工程が無くても OK のまま（古い証跡を誤って NG にしない）
  for (const file of ['docs/a.md', 'packages/ui/src/a.ts']) {
    const plan = planChanged([file], appCore)
    assert.equal(plan.run.has('release-bundle'), false, file)
    const required = new Set(plan.run.keys())
    const scoped = sealEvidence({
      ...bodyOf(old),
      mode: 'changed',
      steps: old.steps.map((step) => (required.has(step.name) ? step : scopedStep(step.name))),
    })
    assert.deepEqual(checkEvidence(scoped, context({ plan })).problems, [], file)
  }
})

void test('release-bundle（#327）: 新しい証跡は、成功なら OK、範囲外（scoped）は要らない変更でだけ OK、失敗・未実行は NG', () => {
  // 全部: 成功なら OK（新しい証跡を誤って NG にしない）
  assert.deepEqual(checkEvidence(fullEvidence(), context()).problems, [])
  const plan = planChanged(['scripts/dev-build.ts'], workspace)
  const required = new Set(plan.run.keys())
  const changed = withSteps(fullEvidence({ mode: 'changed' }), (step) =>
    required.has(step.name) ? step : scopedStep(step.name),
  )
  assert.deepEqual(checkEvidence(changed, context({ plan })).problems, [])
  // 必要なのに範囲外・失敗なら NG
  const skipped = withSteps(changed, (step) => (step.name === 'release-bundle' ? scopedStep(step.name) : step))
  assert.match(
    checkEvidence(skipped, context({ plan })).problems.join('\n'),
    /release-bundle: 必要な工程だが、実行していない（scoped）/,
  )
  const failed = withSteps(changed, (step) =>
    step.name === 'release-bundle' ? { ...step, status: 'fail', exit: 1 } : step,
  )
  assert.match(checkEvidence(failed, context({ plan })).problems.join('\n'), /release-bundle: 失敗している/)
  // docs だけの変更: 範囲外（scoped）で OK
  const docsPlan = planChanged(['docs/a.md'], workspace)
  const docsRequired = new Set(docsPlan.run.keys())
  const docs = withSteps(fullEvidence({ mode: 'changed' }), (step) =>
    docsRequired.has(step.name) ? step : scopedStep(step.name),
  )
  assert.deepEqual(checkEvidence(docs, context({ plan: docsPlan })).problems, [])
})

void test('後から足した工程（#531 のレビュー should 1）: 一覧の工程を記載の HEAD のスクリプトが知らなければ、証跡に無くても要求せず注記にする', () => {
  assert.deepEqual(STEPS_ADDED_LATER, ['release-bundle', 'privacy'])
  for (const name of STEPS_ADDED_LATER) {
    assert.ok(stepNames().includes(name), name)
  }
  const body = bodyOf(fullEvidence())
  const old = sealEvidence({ ...body, steps: body.steps.filter((step) => step.name !== 'release-bundle') })
  const before = stepNames().filter((name) => name !== 'release-bundle')
  // 工程を足す前の main から分かれた PR を、足した後の verify-check.ts で照合する（#527・#530 の状況）
  const result = checkEvidence(old, context({ stepNamesAtHead: before }))
  assert.deepEqual(result.problems, [])
  assert.match(
    result.notes.join('\n'),
    /release-bundle: 必要な工程だが、後から足した工程（STEPS_ADDED_LATER）で、記載の HEAD の verify-local.ts はこの工程を知らない/,
  )
  // 記載の HEAD のスクリプトが知っている工程を外した証跡は、従来どおり NG（古い証跡を誤って OK にしない）
  assert.match(
    checkEvidence(old, context({ stepNamesAtHead: stepNames() })).problems.join('\n'),
    /release-bundle: 必要な工程だが、証跡に無い/,
  )
  // 知っているのに実行していない（範囲外）なら NG のまま
  const skipped = withSteps(fullEvidence(), (step) => (step.name === 'release-bundle' ? scopedStep(step.name) : step))
  assert.match(
    checkEvidence(skipped, context({ stepNamesAtHead: before })).problems.join('\n'),
    /release-bundle: 必要な工程だが、実行していない/,
  )
})

void test('後から足した工程（#531 のレビュー should 1）: 既存の工程は、記載の HEAD のスクリプトが知らなくても（定義を消した・書き方を変えた）要求する', () => {
  const body = bodyOf(fullEvidence())
  // test-rust・contract の定義を消したスクリプトで、それらを実行していない証跡
  const dropped = sealEvidence({
    ...body,
    steps: body.steps.filter((step) => step.name !== 'test-rust' && step.name !== 'contract'),
  })
  const withoutDefinitions = stepNames().filter((name) => name !== 'test-rust' && name !== 'contract')
  const problems = checkEvidence(dropped, context({ stepNamesAtHead: withoutDefinitions })).problems.join('\n')
  assert.match(problems, /test-rust: 必要な工程だが、証跡に無い/)
  assert.match(problems, /contract: 必要な工程だが、証跡に無い/)
  // 書き方を変えて 1 つも読めないスクリプト（stepNamesAtHead が空）でも、既存の工程は全部要求する。免除は release-bundle だけ
  const onlyAddedLater = sealEvidence({ ...body, steps: [] })
  const all = checkEvidence(onlyAddedLater, context({ stepNamesAtHead: [] }))
  for (const name of stepNames().filter((step) => !STEPS_ADDED_LATER.includes(step))) {
    assert.match(all.problems.join('\n'), new RegExp(`${name}: 必要な工程だが、証跡に無い`), name)
  }
  assert.doesNotMatch(all.problems.join('\n'), /release-bundle: 必要な工程だが、証跡に無い/)
})

void test('stepNamesInScript: 今の verify-local.ts から全部の工程を読む。書き方（空白・引用符）を変えても読み、名前が無い本文からは読まない', () => {
  const script = readFileSync(new URL('verify-local.ts', import.meta.url), 'utf8')
  assert.deepEqual(stepNamesInScript(script, stepNames()), stepNames())
  // 空白を消す・二重引用符・テンプレートリテラル・定数への移し替えでも「知っている」と読む（免除が効かない安全な側）
  for (const variant of [
    "{name:'release-bundle'}",
    '{ name: "release-bundle" }',
    'const NAME = `release-bundle`',
    "const RELEASE_BUNDLE = 'release-bundle'",
  ]) {
    assert.deepEqual(stepNamesInScript(variant, ['release-bundle']), ['release-bundle'], variant)
  }
  // 工程を足す前のスクリプト（名前が引用符つきで現れない）からは読まない
  assert.deepEqual(
    stepNamesInScript("{ name: 'test-scripts' }\n// 本番ビルドの検査（release-bundle）は別", [
      'release-bundle',
      'test-scripts',
    ]),
    ['test-scripts'],
  )
})

void test('release-bundle（#327）: 結果の数値は、check:release-bundle が出す OK の行の数（検査したビルドの数）', () => {
  const log = ['> vite build', okLine('tauri'), '> electron-vite build', okLine('electron')].join('\n')
  assert.deepEqual(extractMetrics(log), { releaseBundleTargets: 2 })
  // 文中に同じ文字列があっても、行頭の OK でなければ数えない
  assert.deepEqual(extractMetrics(`説明: ${okLine('tauri')}`), {})
})

// --- 基準・実行の引数・本文（レビュー指摘 / PR #232 中-1・低-3・低-7） ---

void test('基準: 記載の基準が分岐点と違い、その祖先でもない（--base で狭めた）と NG。祖先なら注記だけ', () => {
  const narrowed = fullEvidence({ base: 'd'.repeat(40), script: 'pnpm verify:full --base HEAD~1' })
  const result = checkEvidence(narrowed, context({ isBaseCovering: false }))
  assert.equal(result.ok, false)
  assert.match(result.problems.join('\n'), /記載の基準（ddddddd）が分岐点（ccccccc）と違い/)
  assert.match(result.notes.join('\n'), /--base を指定して実行した/)
  const wider = checkEvidence(fullEvidence({ base: 'd'.repeat(40) }), context({ isBaseCovering: true }))
  assert.deepEqual(wider.problems, [])
  assert.match(wider.notes.join('\n'), /PR のコミットを全部含む/)
  const unknown = checkEvidence(fullEvidence(), context({ mergeBase: undefined, isBaseCovering: undefined }))
  assert.deepEqual(unknown.problems, [])
  assert.match(unknown.notes.join('\n'), /分岐点が分からないので、記載の基準を確かめていない/)
})

void test('実行の引数: --no-lock で実行した証跡は NG', () => {
  const result = checkEvidence(fullEvidence({ script: 'pnpm verify:full --no-lock' }), context())
  assert.match(result.problems.join('\n'), /--no-lock で実行した/)
})

void test('本文: 要約の検証コードの行が、証跡の検証コードと違えば NG（古い要約と新しい証跡が混ざっている）', () => {
  const evidence = fullEvidence()
  const text = `${codeLine(evidence)}\n\n${formatEvidenceBlock(evidence)}`
  assert.deepEqual(findCodeMentions(text), [evidence.code, evidence.code])
  assert.deepEqual(findCodeMentions('前の検証（検証コード `1e762cfaafd2f080`）は置き換えた'), [])
  assert.equal(checkEvidence(evidence, context({ mentionedCodes: findCodeMentions(text) })).ok, true)
  const stale = `- 検証コード: \`0000000000000000\`\n\n${formatEvidenceBlock(evidence)}`
  assert.match(
    checkEvidence(evidence, context({ mentionedCodes: findCodeMentions(stale) })).problems.join('\n'),
    /本文の検証コード（0000000000000000）が、証跡の検証コード/,
  )
})

void test('注記: Markdown だけの後のコミットは軽い工程の対象外と出す。作業ツリーの HEAD が違えば知らせる（判定は変えない）', () => {
  const result = checkEvidence(
    fullEvidence(),
    context({ currentHead: 'f'.repeat(40), changedSince: ['docs/a.md'], commitsSince: 2 }),
  )
  assert.equal(result.ok, true)
  assert.match(
    result.notes.join('\n'),
    /後の 2 個のコミットは、commitlint・gitleaks・lint・lychee の対象外.*pnpm verify:docs/,
  )
  const elsewhere = checkEvidence(fullEvidence(), context({ worktreeHead: 'e'.repeat(40) }))
  assert.equal(elsewhere.ok, true)
  assert.match(elsewhere.notes.join('\n'), /照合した作業ツリーの HEAD（eeeeeee）が今の HEAD（aaaaaaa）と違う/)
  assert.doesNotMatch(
    checkEvidence(fullEvidence(), context({ worktreeHead: HEAD })).notes.join('\n'),
    /作業ツリーの HEAD/,
  )
})

void test('計画の対象: 記載の HEAD の後が説明の Markdown だけなら、記載の HEAD までの差分で計画を作る（決裁 3）', () => {
  const later = 'f'.repeat(40)
  // Markdown だけ: 記載の HEAD まで（足した Markdown で lychee を必要にしない）
  assert.equal(planTarget(HEAD, later, ['docs/a.md', 'README.md']), HEAD)
  // コード・fixtures の Markdown が混ざる、祖先でない（undefined）、同じ HEAD: 今の HEAD まで
  assert.equal(planTarget(HEAD, later, ['docs/a.md', 'scripts/a.ts']), later)
  assert.equal(planTarget(HEAD, later, ['fixtures/a.md']), later)
  assert.equal(planTarget(HEAD, later, undefined), later)
  assert.equal(planTarget(HEAD, HEAD, []), HEAD)
  // 記載の HEAD までの差分（コードだけ）なら lychee は要らず、今の HEAD まで（Markdown を足した）なら要る
  assert.equal(planChanged(['packages/ui/src/a.ts'], workspace).run.has('lychee'), false)
  assert.equal(planChanged(['packages/ui/src/a.ts', 'docs/a.md'], workspace).run.has('lychee'), true)
})

// --- 証跡の書式と読み取り ---

void test('書式: 要約に貼ったブロックを読み戻すと同じ証跡になる（CRLF の本文でも）', () => {
  const evidence = fullEvidence()
  const body = `## ローカル検証の結果\n\n要約\n\n${formatEvidenceBlock(evidence)}\n`
  const parsed = parseEvidence(body.replaceAll('\n', '\r\n'))
  assert.ok(parsed.ok)
  assert.deepEqual(parsed.evidence, evidence)
})

void test('書式: ブロックが無い・2 つある・JSON が壊れている・形が違うと読めない', () => {
  const block = formatEvidenceBlock(fullEvidence())
  const errorOf = (text: string): string => {
    const parsed = parseEvidence(text)
    return parsed.ok ? '' : parsed.error
  }
  assert.match(errorOf('要約だけ'), /証跡.*が無い/)
  assert.match(errorOf(`${block}\n\n${block}`), /2 個ある/)
  assert.match(errorOf('```json verify-evidence\n{ broken\n```'), /JSON が読めない/)
  assert.match(errorOf('```json verify-evidence\n{"version": 1}\n```'), /形が違う/)
})

void test('ログ: ハッシュは改行を LF にそろえ、行数は末尾の改行を数えない', () => {
  assert.deepEqual(digestLog('a\r\nb\r\n'), digestLog('a\nb\n'))
  assert.equal(digestLog('a\nb\n').lines, 2)
  assert.equal(digestLog('').lines, 0)
  assert.equal(digestLog('a\nb\n').hash.length, 12)
})

void test('結果の数値: cargo test・Vitest（pnpm -r）・node --test・markdownlint・lychee・commitlint・gitleaks・cargo のビルド・pnpm', () => {
  const log = [
    'test result: ok. 12 passed; 0 failed; 1 ignored; 0 measured; 0 filtered out; finished in 0.10s',
    'test result: ok. 3 passed; 0 failed; 0 ignored; 0 measured; 0 filtered out; finished in 0.01s',
    'packages/ui test:       Tests  1 failed | 9 passed (10)',
    'packages/app test:       Tests  5 passed (5)',
    'packages/app test:  Test Files  2 passed (2)',
    'ℹ tests 40',
    'ℹ pass 39',
    'ℹ fail 1',
    'Finding: **/*.md',
    'Linting: 120 files',
    'Summary: 0 issues in 0 files',
    '🔍 45 Total (in 2s) ✅ 44 OK 🚫 1 Error',
    // commitlint --verbose の実際の出力（本文に紛らわしい文字列があっても数えない）
    '⧗   --- input ---',
    'feat(scripts): a',
    '',
    '本文: found 9 problems と書いても数えない',
    '✔   found 0 problems, 0 warnings',
    '⧗   --- input ---',
    'fix(scripts): b',
    '✔   found 0 problems, 0 warnings',
    'INF 7 commits scanned.',
    'INF no leaks found',
    '   Compiling tepst-model v0.1.0 (/x)',
    '    Checking tepst-convert v0.1.0 (/x)',
    '    Finished `dev` profile [unoptimized + debuginfo] target(s) in 1.00s',
    'Scope: 8 of 9 workspace projects',
  ].join('\n')
  assert.deepEqual(extractMetrics(log), {
    cargoTestPassed: 15,
    cargoTestFailed: 0,
    cargoTestIgnored: 1,
    cargoTestBinaries: 2,
    vitestPassed: 14,
    vitestFailed: 1,
    vitestTotal: 15,
    vitestRuns: 2,
    nodeTests: 40,
    nodePass: 39,
    nodeFail: 1,
    cargoUnits: 2,
    markdownlintFiles: 120,
    markdownlintErrors: 0,
    lycheeTotal: 45,
    lycheeOk: 44,
    lycheeErrors: 1,
    commitlintCommits: 2,
    commitlintProblems: 0,
    gitleaksCommits: 7,
    gitleaksLeaks: 0,
    pnpmProjects: 8,
  })
  assert.deepEqual(extractMetrics('出力なし\n'), {})
})

// --- verify-local.ts の証跡の作成 ---

void test('verify-local: 結果から証跡の工程を作る（ログのハッシュ・数値・終了コード。実行しなかった工程は null）', () => {
  const ran: Result = {
    step: { name: 'test-scripts', ci: 'x', command: 'pnpm test:scripts' },
    status: 'pass',
    seconds: 12.345,
    note: '',
    exitCode: 0,
    logPath: join('target', 'verify-local', '16-test-scripts.log'),
  }
  const evidence = stepEvidence(ran, () => 'ℹ tests 3\nℹ pass 3\n')
  assert.deepEqual(evidence, {
    name: 'test-scripts',
    status: 'pass',
    exit: 0,
    seconds: 12.3,
    command: 'pnpm test:scripts',
    log: { file: '16-test-scripts.log', ...digestLog('ℹ tests 3\nℹ pass 3\n') },
    metrics: { nodeTests: 3, nodePass: 3 },
  })
  const skipped: Result = { step: ran.step, status: 'skip', seconds: 0, note: 'x', reason: 'scoped' }
  assert.deepEqual(
    stepEvidence(skipped, () => 'never'),
    {
      name: 'test-scripts',
      status: 'skip',
      reason: 'scoped',
      exit: null,
      seconds: 0,
      command: 'pnpm test:scripts',
      metrics: {},
    },
  )
  assert.equal(modeLabel({ kind: 'scope', scope: 'docs' }), 'scope:docs')
  assert.equal(modeLabel({ kind: 'changed' }), 'changed')
  assert.match(codeLine(fullEvidence()), /検証コード: `[0-9a-f]{16}`/)
})

void test('checkFullRun: 全部の検証で、全工程が成功（例外の一覧の benign のスキップだけ可）、記載の HEAD が今の HEAD と同じなら OK', () => {
  const at = { currentHead: HEAD, stepNames: stepNames() }
  assert.deepEqual(checkFullRun(fullEvidence(), at), [])
  const withStep = (name: string, step: Partial<StepEvidence>): Evidence =>
    fullEvidence({ steps: fullEvidence().steps.map((s) => (s.name === name ? { ...s, ...step } : s)) })
  const skip = { status: 'skip', exit: null } as const
  // commitlint の対象が無いだけのスキップは、例外の一覧にあるので可
  assert.deepEqual(checkFullRun(withStep('commitlint', { ...skip, reason: 'benign' }), at), [])
  assert.ok(Object.hasOwn(FULL_SKIP_ALLOWED, 'commitlint'))
  // privacy は例外の一覧に入れない（ADR-0013 の D8）
  assert.ok(!Object.hasOwn(FULL_SKIP_ALLOWED, 'privacy'))
  assert.match(checkFullRun(withStep('privacy', { ...skip, reason: 'benign' }), at).join('\n'), /privacy: スキップ/)
  assert.match(checkFullRun(withStep('commitlint', { ...skip, reason: 'missing' }), at).join('\n'), /commitlint/)
  assert.match(checkFullRun(withStep('contract', { ...skip, reason: 'scoped' }), at).join('\n'), /contract/)
  assert.match(checkFullRun(withStep('lint', { status: 'fail', exit: 1 }), at).join('\n'), /lint: 成功していない/)
  assert.match(checkFullRun(fullEvidence({ mode: 'changed' }), at).join('\n'), /全部の検証ではない（範囲: changed）/)
  assert.match(
    checkFullRun(fullEvidence({ steps: fullEvidence().steps.filter((s) => s.name !== 'deny') }), at).join('\n'),
    /deny: 全部の検証なのに、証跡に無い/,
  )
  assert.match(
    checkFullRun(fullEvidence(), { ...at, currentHead: 'd'.repeat(40) }).join('\n'),
    /タグのコミット（ddddddd）と違う/,
  )
})

void test('verify:check の引数: 値の無いオプション・知らない引数・--pr と --file の併用は使い方の誤り', () => {
  assert.deepEqual(parseCheckArgs(['--file', 'a.txt', '--logs', 'target/verify-local']), {
    file: 'a.txt',
    pr: undefined,
    head: undefined,
    base: undefined,
    logs: 'target/verify-local',
    requireFull: false,
    help: false,
  })
  assert.equal(parseCheckArgs(['--require-full', '--head', 'abc']).requireFull, true)
  assert.throws(() => parseCheckArgs(['--file']), UsageError)
  assert.throws(() => parseCheckArgs(['--bogus']), UsageError)
  assert.throws(() => parseCheckArgs(['--pr', 'abc']), UsageError)
  assert.throws(() => parseCheckArgs(['--pr', '1', '--file', 'a']), UsageError)
})

void test('verify:check のコマンド実行: 起動できない（ENOENT）ときも例外にせず、理由を返す（レビュー指摘 / PR #232 低-4）', () => {
  const missing = run('tepst-no-such-command-for-test', ['--version'])
  assert.equal(missing.ok, false)
  assert.equal(missing.out, '')
  assert.match(missing.err, /ENOENT/)
  const failed = run(process.execPath, ['-e', 'process.stderr.write("boom"); process.exit(3)'])
  assert.deepEqual(failed, { ok: false, out: '', err: 'boom' })
})

// --- verify-check.ts を一時リポジトリで実行する ---

/** git に渡す環境（verify-scope.test.ts と同じ。外のリポジトリの GIT_ の変数を渡さない） */
const gitEnv = (): NodeJS.ProcessEnv => ({
  ...Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.toUpperCase().startsWith('GIT_'))),
  GIT_CONFIG_NOSYSTEM: '1',
})

const gitIn = (cwd: string, ...args: string[]): string => {
  const result = spawnSync(
    'git',
    [
      '-c',
      'user.name=test',
      '-c',
      'user.email=test@example.com',
      '-c',
      'commit.gpgsign=false',
      '-c',
      'core.hooksPath=',
      ...args,
    ],
    { cwd, encoding: 'utf8', env: gitEnv() },
  )
  assert.equal(result.status, 0, `git ${args.join(' ')}: ${result.stderr}`)
  return result.stdout.trim()
}

const writeIn = (root: string, file: string, text: string): void => {
  mkdirSync(join(root, dirname(file)), { recursive: true })
  writeFileSync(join(root, file), text)
}

void test('verify-check.ts: 一時リポジトリで、一致は OK、コードの変更後は NG、Markdown だけの変更後は OK', () => {
  const script = resolve(import.meta.dirname, 'verify-check.ts')
  const outer = mkdtempSync(join(tmpdir(), 'tepst-verify-check-'))
  const root = join(outer, 'repo')
  try {
    mkdirSync(root)
    gitIn(root, 'init', '--quiet', '--initial-branch=main')
    mkdirSync(join(root, 'scripts'))
    copyFileSync(resolve(import.meta.dirname, 'verify-local.ts'), join(root, 'scripts', 'verify-local.ts'))
    writeIn(root, 'src/a.ts', 'export {}\n')
    gitIn(root, 'add', '.')
    gitIn(root, 'commit', '--quiet', '-m', 'init')
    const head = gitIn(root, 'rev-parse', 'HEAD')
    // origin/main が無いので、範囲は全部になる（verify:local と同じく、判定できなければ全部）
    const evidence = fullEvidence({
      head,
      tree: gitIn(root, 'rev-parse', 'HEAD^{tree}'),
      scriptHash: hashScript(readFileSync(join(root, 'scripts', 'verify-local.ts'), 'utf8')),
    })
    // 要約はリポジトリの外に置く（コミットに入れない）
    const summary = join(outer, 'summary.txt')
    writeFileSync(summary, `要約\n\n${formatEvidenceBlock(evidence)}\n`)
    const check = (): { readonly status: number | null; readonly stdout: string } =>
      spawnSync(process.execPath, [script, '--file', summary], { cwd: root, encoding: 'utf8', env: gitEnv() })

    const ok = check()
    assert.equal(ok.status, 0, ok.stdout)
    assert.match(ok.stdout, /^verify:check: OK/)

    writeIn(root, 'docs/notes.md', '# メモ\n')
    gitIn(root, 'add', '.')
    gitIn(root, 'commit', '--quiet', '-m', 'docs')
    const docsOnly = check()
    assert.equal(docsOnly.status, 0, docsOnly.stdout)
    assert.match(docsOnly.stdout, /再検証は要らない/)

    writeIn(root, 'src/a.ts', 'export const a = 1\n')
    gitIn(root, 'add', '.')
    gitIn(root, 'commit', '--quiet', '-m', 'code')
    const changed = check()
    assert.equal(changed.status, 1, changed.stdout)
    assert.match(changed.stdout, /再検証が要るファイルの変更がある: src\/a\.ts/)

    const empty = join(outer, 'empty.txt')
    writeFileSync(empty, '要約だけ\n')
    const none = spawnSync(process.execPath, [script, '--file', empty], { cwd: root, encoding: 'utf8', env: gitEnv() })
    assert.equal(none.status, 1)
    assert.match(none.stdout, /証跡.*が無い/)
  } finally {
    rmSync(outer, { recursive: true, force: true })
  }
})

void test('verify-check.ts: 一時リポジトリに origin/main があれば、記載の基準を分岐点と照合する（--base で狭めると NG）', () => {
  const script = resolve(import.meta.dirname, 'verify-check.ts')
  const outer = mkdtempSync(join(tmpdir(), 'tepst-verify-check-'))
  const root = join(outer, 'repo')
  try {
    mkdirSync(root)
    gitIn(root, 'init', '--quiet', '--initial-branch=main')
    mkdirSync(join(root, 'scripts'))
    copyFileSync(resolve(import.meta.dirname, 'verify-local.ts'), join(root, 'scripts', 'verify-local.ts'))
    gitIn(root, 'add', '.')
    gitIn(root, 'commit', '--quiet', '-m', 'init')
    const fork = gitIn(root, 'rev-parse', 'HEAD')
    gitIn(root, 'update-ref', 'refs/remotes/origin/main', fork)
    writeIn(root, 'src/a.ts', 'export {}\n')
    gitIn(root, 'add', '.')
    gitIn(root, 'commit', '--quiet', '-m', 'feature')
    const head = gitIn(root, 'rev-parse', 'HEAD')
    const tree = gitIn(root, 'rev-parse', 'HEAD^{tree}')
    const evidenceWith = (base: string): Evidence =>
      fullEvidence({
        head,
        base,
        tree,
        scriptHash: hashScript(readFileSync(join(root, 'scripts', 'verify-local.ts'), 'utf8')),
      })
    const check = (evidence: Evidence): { readonly status: number | null; readonly stdout: string } => {
      const summary = join(outer, 'summary.txt')
      writeFileSync(summary, `${codeLine(evidence)}\n\n${formatEvidenceBlock(evidence)}\n`)
      return spawnSync(process.execPath, [script, '--file', summary], { cwd: root, encoding: 'utf8', env: gitEnv() })
    }

    const ok = check(evidenceWith(fork))
    assert.equal(ok.status, 0, ok.stdout)
    assert.doesNotMatch(ok.stdout, /基準/)

    // --base HEAD で実行した（PR のコミットを調べていない）証跡
    const narrowed = check(evidenceWith(head))
    assert.equal(narrowed.status, 1, narrowed.stdout)
    assert.match(narrowed.stdout, /分岐点（.{7}）と違い、その祖先でもない/)

    writeIn(root, 'docs/notes.md', '# メモ\n')
    gitIn(root, 'add', '.')
    gitIn(root, 'commit', '--quiet', '-m', 'docs')
    const docsOnly = check(evidenceWith(fork))
    assert.equal(docsOnly.status, 0, docsOnly.stdout)
    assert.match(docsOnly.stdout, /後の 1 個のコミットは、commitlint・gitleaks・lint・lychee の対象外/)
  } finally {
    rmSync(outer, { recursive: true, force: true })
  }
})
