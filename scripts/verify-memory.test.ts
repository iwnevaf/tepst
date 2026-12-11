// 初版: Claude Code / claude-opus-5-5 / 2026-11-12 (#218)
// scripts/verify-memory.ts（メモリの計測と並列度の上限）のテスト。`pnpm test:scripts`（node:test）で実行する。

import assert from 'node:assert/strict'
import { test } from 'node:test'
import { setTimeout as sleep } from 'node:timers/promises'

import {
  defaultLimits,
  formatLimits,
  formatStepMemory,
  constraintNote,
  createCsvLog,
  LIMIT_ENV,
  parseLimitValue,
  parsePpid,
  parseVmRss,
  peakOf,
  resolveLimits,
  startSampler,
  summarizeSamples,
  systemProbe,
  treeRss,
  type MemoryProbe,
  type ProcEntry,
} from './verify-memory.ts'

const GIB = 1024 ** 3

void test('summarizeSamples: 全体のピークと子の木のピークを別々に取る', () => {
  const memory = summarizeSamples(16 * GIB, 4 * GIB, [
    { used: 6 * GIB, tree: 1 * GIB },
    { used: 9 * GIB, tree: undefined },
    { used: 7 * GIB, tree: 3 * GIB },
  ])
  assert.deepEqual(memory, { total: 16 * GIB, baseline: 4 * GIB, peak: 9 * GIB, treePeak: 3 * GIB, samples: 3 })
})

void test('summarizeSamples: 採取が無ければ開始前の値をピークとし、子の RSS は不明のまま', () => {
  const memory = summarizeSamples(16 * GIB, 4 * GIB, [])
  assert.equal(memory.peak, 4 * GIB)
  assert.equal(memory.treePeak, undefined)
  assert.equal(memory.samples, 0)
})

void test('summarizeSamples: 実行中に開始前より減っても、ピークは開始前の値を下回らない', () => {
  assert.equal(summarizeSamples(16 * GIB, 8 * GIB, [{ used: 5 * GIB, tree: undefined }]).peak, 8 * GIB)
})

const procs = (entries: [number, number, number | undefined][]): Map<number, ProcEntry> =>
  new Map(entries.map(([pid, ppid, rss]) => [pid, { ppid, rss }]))

void test('treeRss: 根と子孫だけを合計し、無関係なプロセス・読めない RSS は数えない', () => {
  // 1 ─ 10（根）─ 11 ─ 12、10 ─ 13（RSS 不明）、1 ─ 20（無関係）
  const table = procs([
    [1, 0, 100],
    [10, 1, 5],
    [11, 10, 7],
    [12, 11, 11],
    [13, 10, undefined],
    [20, 1, 1000],
  ])
  assert.equal(treeRss(10, table), 23)
  assert.equal(treeRss(12, table), 11)
})

void test('treeRss: 根が既に終わっていれば undefined、親子が循環していても止まる', () => {
  assert.equal(treeRss(99, procs([[1, 0, 1]])), undefined)
  assert.equal(
    treeRss(
      5,
      procs([
        [5, 6, 1],
        [6, 5, 2],
      ]),
    ),
    3,
  )
})

void test('parsePpid: comm に空白と括弧を含んでも、最後の ) の後から読む', () => {
  assert.equal(parsePpid('1234 (node) S 42 1234 1234 0 -1'), 42)
  assert.equal(parsePpid('77 (a (b) c) R 3 77 77 0 -1'), 3)
  assert.equal(parsePpid('garbage'), undefined)
})

void test('parseVmRss: kB をバイトにする。行が無ければ undefined', () => {
  assert.equal(parseVmRss('Name:\tnode\nVmRSS:\t   2048 kB\nThreads:\t1\n'), 2048 * 1024)
  assert.equal(parseVmRss('Name:\tkthreadd\nThreads:\t1\n'), undefined)
})

void test('startSampler: 一定間隔で採取し、attach 後は子の木も取る。stop の直前にも 1 回取る', async () => {
  let used = 2 * GIB
  const seen: (number | undefined)[] = []
  const probe: MemoryProbe = {
    total: () => 8 * GIB,
    used: () => used,
    tree: (pid) => {
      seen.push(pid)
      return pid * 10
    },
  }
  const sampler = startSampler(probe, 5)
  sampler.attach(7)
  used = 6 * GIB
  await sleep(30)
  used = 3 * GIB
  const memory = sampler.stop()
  assert.equal(memory.baseline, 2 * GIB)
  assert.equal(memory.peak, 6 * GIB)
  assert.equal(memory.treePeak, 70)
  assert.ok(memory.samples >= 2, `採取は 2 回以上のはず（実際: ${String(memory.samples)}）`)
  assert.ok(seen.every((pid) => pid === 7))
})

void test('startSampler: attach の前（PID 不明）は子の木を読まない', () => {
  let isCalled = false
  const sampler = startSampler(
    {
      total: () => 1,
      used: () => 1,
      tree: () => {
        isCalled = true
        return 1
      },
    },
    1000,
  )
  const memory = sampler.stop()
  assert.equal(isCalled, false)
  assert.equal(memory.treePeak, undefined)
  assert.equal(memory.samples, 1)
})

void test('systemProbe: どの OS でも使用メモリは 0 より大きく総量以下。木は Linux だけ値を返す', () => {
  const total = systemProbe.total()
  const used = systemProbe.used()
  assert.ok(used > 0 && used <= total)
  const tree = systemProbe.tree(process.pid)
  if (process.platform === 'linux') {
    assert.ok(tree !== undefined && tree > 0)
  } else {
    assert.equal(tree, undefined)
  }
})

void test('formatStepMemory: 使用率・増分・子の RSS。子が不明なら省く', () => {
  const memory = { total: 16 * GIB, baseline: 4 * GIB, peak: 8 * GIB, treePeak: 1.5 * GIB, samples: 3 }
  assert.equal(formatStepMemory(memory), '8.0GB（50%） / +4.0GB / 子 1.5GB')
  assert.equal(formatStepMemory({ ...memory, treePeak: undefined }), '8.0GB（50%） / +4.0GB')
  // 開始前より減った場合でも、増分は負にしない
  assert.equal(
    formatStepMemory({ ...memory, baseline: 9 * GIB, peak: 9 * GIB, treePeak: undefined }),
    '9.0GB（56%） / +0.0GB',
  )
})

void test('peakOf: 全体のピークが最大の工程を選ぶ。計測が無ければ undefined', () => {
  const mem = (peak: number) => ({ total: 10, baseline: 0, peak, treePeak: undefined, samples: 1 })
  assert.equal(peakOf([{ step: { name: 'a' } }]), undefined)
  assert.equal(
    peakOf([
      { step: { name: 'a' }, memory: mem(3) },
      { step: { name: 'b' } },
      { step: { name: 'c' }, memory: mem(7) },
      { step: { name: 'd' }, memory: mem(5) },
    ])?.name,
    'c',
  )
})

void test('defaultLimits: iwnevaf の機（22 スレッド・32GB）、クラウド（4 コア・15GB）、小さい機の値', () => {
  assert.deepEqual(defaultLimits(22, 31.6 * GIB), { cargoJobs: 7, vitestWorkers: 3, pnpmConcurrency: 2 })
  assert.deepEqual(defaultLimits(4, 15 * GIB), { cargoJobs: 3, vitestWorkers: 1, pnpmConcurrency: 2 })
  // メモリが少なくても、CPU が多くても、どれも 1 以上・CPU 数以下
  assert.deepEqual(defaultLimits(2, 2 * GIB), { cargoJobs: 1, vitestWorkers: 1, pnpmConcurrency: 2 })
  assert.equal(defaultLimits(2, 256 * GIB).cargoJobs, 2)
  // CPU が少なくメモリが多い機では、Vitest は CPU の 1/4 で決まる（メモリの項は 8）
  assert.equal(defaultLimits(8, 64 * GIB).vitestWorkers, 2)
  // CPU 数が 1 でも、どれも 1
  assert.deepEqual(defaultLimits(1, 32 * GIB), { cargoJobs: 1, vitestWorkers: 1, pnpmConcurrency: 2 })
})

void test('resolveLimits: 環境変数の正の整数だけを上書きとして採り、出どころを記録する', () => {
  const defaults = { cargoJobs: 7, vitestWorkers: 3, pnpmConcurrency: 2 }
  const none = resolveLimits(defaults, {})
  assert.deepEqual(none.env, {
    CARGO_BUILD_JOBS: '7',
    VITEST_MAX_WORKERS: '3',
    [LIMIT_ENV.pnpmConcurrency]: '2',
  })
  assert.deepEqual(none.overridden, [])
  assert.match(
    formatLimits(none),
    /^CARGO_BUILD_JOBS=7・VITEST_MAX_WORKERS=3・pnpm_config_workspace_concurrency=2（既定値）$/,
  )

  const some = resolveLimits(defaults, {
    CARGO_BUILD_JOBS: '12',
    VITEST_MAX_WORKERS: '0',
    [LIMIT_ENV.pnpmConcurrency]: 'x',
  })
  assert.equal(some.limits.cargoJobs, 12)
  assert.equal(some.limits.vitestWorkers, 3)
  assert.equal(some.limits.pnpmConcurrency, 2)
  assert.deepEqual(some.overridden, ['CARGO_BUILD_JOBS'])
  assert.match(formatLimits(some), /環境変数で上書き: CARGO_BUILD_JOBS/)
})

void test('parseLimitValue: 先頭が 0 でない 10 進の正の整数で、安全な整数の範囲だけを受け付ける', () => {
  assert.equal(parseLimitValue('1'), 1)
  assert.equal(parseLimitValue('12'), 12)
  assert.equal(parseLimitValue(String(Number.MAX_SAFE_INTEGER)), Number.MAX_SAFE_INTEGER)
  for (const raw of [
    undefined,
    '',
    '0',
    '00',
    '08',
    '-1',
    '+1',
    '1.5',
    '1.0',
    '1e3',
    '0x10',
    '0b1',
    '0o7',
    'Infinity',
    'NaN',
    ' 4',
    '4 ',
    '\t4',
    '1_0',
    '4a',
    '９',
    '9'.repeat(400),
    String(Number.MAX_SAFE_INTEGER + 2),
  ]) {
    assert.equal(parseLimitValue(raw), undefined, JSON.stringify(raw))
  }
})

void test('resolveLimits: 3 つの変数のどれも、不正な値（Infinity になる桁数など）なら既定値のまま', () => {
  const defaults = { cargoJobs: 7, vitestWorkers: 3, pnpmConcurrency: 2 }
  for (const bad of ['9'.repeat(400), '1e3', '0x10', '08', ' 4', '1_0']) {
    const resolved = resolveLimits(defaults, {
      [LIMIT_ENV.cargoJobs]: bad,
      [LIMIT_ENV.vitestWorkers]: bad,
      [LIMIT_ENV.pnpmConcurrency]: bad,
    })
    assert.deepEqual(resolved.limits, defaults, bad)
    assert.deepEqual(resolved.overridden, [], bad)
    assert.ok(
      Object.values(resolved.env).every((value) => /^[1-9]\d*$/.test(value)),
      bad,
    )
  }
  const good = resolveLimits(defaults, { [LIMIT_ENV.vitestWorkers]: '5', [LIMIT_ENV.pnpmConcurrency]: '1' })
  assert.deepEqual(good.limits, { cargoJobs: 7, vitestWorkers: 5, pnpmConcurrency: 1 })
  assert.deepEqual(good.overridden, [LIMIT_ENV.vitestWorkers, LIMIT_ENV.pnpmConcurrency])
})

void test('createCsvLog: 開始時に作り直し（前回の記録を消す）、採取のたびに 1 行ずつ追記する', () => {
  const files = new Map<string, string>([['m.csv', 'old,record\n']])
  const log = createCsvLog('m.csv', {
    write: (path, text) => files.set(path, text),
    append: (path, text) => files.set(path, `${files.get(path) ?? ''}${text}`),
    now: () => new Date('2026-11-12T00:00:00.000Z'),
  })
  assert.equal(files.get('m.csv'), 'time,step,used_bytes,total_bytes,tree_rss_bytes\n')
  log.append('fmt', { used: 100, tree: undefined }, 1000)
  // 途中で終わっても、ここまでの行がファイルに残っている
  assert.equal(
    files.get('m.csv'),
    'time,step,used_bytes,total_bytes,tree_rss_bytes\n2026-11-12T00:00:00.000Z,fmt,100,1000,\n',
  )
  log.append('test-rust', { used: 200, tree: 50 }, 1000)
  assert.match(files.get('m.csv') ?? '', /\n2026-11-12T00:00:00\.000Z,test-rust,200,1000,50\n$/)
})

void test('createCsvLog: 書き込みに失敗しても例外を投げず、警告を 1 回だけ出して、以降は書かない', () => {
  const warnings: string[] = []
  let appends = 0
  const log = createCsvLog('m.csv', {
    write: () => {
      // 作成は成功する
    },
    append: () => {
      appends += 1
      throw new Error('ENOSPC')
    },
    warn: (message) => warnings.push(message),
  })
  log.append('fmt', { used: 1, tree: undefined }, 2)
  log.append('fmt', { used: 1, tree: undefined }, 2)
  assert.equal(appends, 1)
  assert.equal(warnings.length, 1)
  assert.match(warnings[0] ?? '', /m\.csv.*ENOSPC/)

  const failedCreate: string[] = []
  const broken = createCsvLog('m.csv', {
    write: () => {
      throw new Error('EACCES')
    },
    append: () => {
      throw new Error('呼ばれてはいけない')
    },
    warn: (message) => failedCreate.push(message),
  })
  broken.append('fmt', { used: 1, tree: undefined }, 2)
  assert.equal(failedCreate.length, 1)
})

void test('constraintNote: cgroup などの上限が総量より小さいときだけ注記する', () => {
  assert.equal(
    constraintNote(16 * GIB, 14 * GIB),
    '（cgroup などによる上限 14.0GB。使用率は総量に対する値で、上限に対する値ではない）',
  )
  assert.equal(constraintNote(16 * GIB, 0), undefined)
  assert.equal(constraintNote(16 * GIB, undefined), undefined)
  assert.equal(constraintNote(16 * GIB, 2 ** 64), undefined)
  assert.equal(constraintNote(16 * GIB, 16 * GIB), undefined)
})
