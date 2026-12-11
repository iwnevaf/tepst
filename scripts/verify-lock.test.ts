// 初版: Claude Code / claude-opus-5-5 / 2026-11-12 (#219)
// scripts/verify-lock.ts（排他ロックと共有の CARGO_TARGET_DIR）のテスト。`pnpm test:scripts`（node:test）で実行する。

import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  rmSync,
  utimesSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { setTimeout as sleep } from 'node:timers/promises'

import { spawnCommandSync } from './spawn-command.ts'
import {
  acquireLock,
  cleanArgs,
  cleanWorkspaceMembers,
  currentEnvironment,
  decideTargetDir,
  isSamePath,
  describeHolder,
  detectWsl,
  errorCode,
  formatHolder,
  isProcessAlive,
  isSameEnvironment,
  isStale,
  nodeLockFs,
  parseHostTarget,
  parseLockInfo,
  parseMemberNames,
  QUEUE_STALE_MS,
  queueDirOf,
  ticketName,
  RECLAIM_MUTEX_STALE_MS,
  releaseLock,
  sharedTargetDir,
  UNREADABLE_GRACE_MS,
  type LockEnvironment,
  type LockFs,
  type LockInfo,
  type QueueFs,
  type RunCommand,
} from './verify-lock.ts'

const HERE: LockEnvironment = { host: 'here', platform: 'linux', wsl: false }

const info = (token: string, pid = 1000, env: LockEnvironment = HERE): LockInfo => ({
  token,
  pid,
  host: env.host,
  platform: env.platform,
  wsl: env.wsl,
  startedAt: '2026-11-12T00:00:00.000Z',
  worktree: `/repo/wt/${token}`,
  commit: 'abc1234',
})
const text = (value: LockInfo): string => `${JSON.stringify(value)}\n`
/** 環境の項目（platform・wsl）が無い、古い形式のロック */
const oldFormat = (value: LockInfo): LockInfo => ({
  token: value.token,
  pid: value.pid,
  host: value.host,
  startedAt: value.startedAt,
  worktree: value.worktree,
  commit: value.commit,
})

/** メモリ上のファイル。経過時間はファイルごとに設定でき、無ければ 0 */
const memoryFs = (
  files = new Map<string, string>(),
  ages = new Map<string, number>(),
): LockFs & { readonly files: Map<string, string>; readonly ages: Map<string, number> } => ({
  files,
  ages,
  create: (path, value) => {
    if (files.has(path)) {
      return false
    }
    files.set(path, value)
    ages.set(path, 0)
    return true
  },
  read: (path) => files.get(path),
  age: (path) => (files.has(path) ? (ages.get(path) ?? 0) : undefined),
  remove: (path) => {
    files.delete(path)
    ages.delete(path)
  },
})

/** 時刻を進める待機。待った回数を数える */
const fakeClock = () => {
  let now = 0
  let waits = 0
  return {
    now: () => now,
    wait: async (ms: number) => {
      now += ms
      waits += 1
      await Promise.resolve()
    },
    waits: () => waits,
  }
}

void test('parseLockInfo: 正しい中身だけを読む。壊れた・欠けた中身は undefined。古い形式（環境の項目なし）も読む', () => {
  assert.deepEqual(parseLockInfo(text(info('a'))), info('a'))
  assert.equal(parseLockInfo(''), undefined)
  assert.equal(parseLockInfo('{"token":"a"'), undefined)
  assert.equal(parseLockInfo('null'), undefined)
  assert.equal(parseLockInfo(JSON.stringify({ ...info('a'), pid: '1' })), undefined)
  const old = oldFormat(info('a'))
  assert.deepEqual(parseLockInfo(JSON.stringify(old)), old)
})

void test('isSameEnvironment: ホスト名・プラットフォーム・WSL かどうかがすべて一致するときだけ', () => {
  assert.equal(isSameEnvironment(info('a'), HERE), true)
  assert.equal(isSameEnvironment(info('a', 1, { ...HERE, host: 'other' }), HERE), false)
  // WSL と Windows は既定で同じホスト名を名乗る
  assert.equal(isSameEnvironment(info('a', 1, { host: 'here', platform: 'win32', wsl: false }), HERE), false)
  assert.equal(isSameEnvironment(info('a', 1, { ...HERE, wsl: true }), HERE), false)
  // 古い形式（項目なし）は同じとみなさない
  const old = oldFormat(info('a'))
  assert.equal(isSameEnvironment(old, HERE), false)
})

void test('isStale: 同じ環境で持ち主が死んでいるときだけ古い。別の環境・古い形式は生きているとみなす', () => {
  const dead = () => false
  assert.equal(isStale(info('a', 1), HERE, dead), true)
  assert.equal(
    isStale(info('a', 1), HERE, () => true),
    false,
  )
  assert.equal(isStale(info('a', 1, { ...HERE, host: 'other' }), HERE, dead), false)
  assert.equal(
    isStale(info('a', 1, { host: 'here', platform: 'win32', wsl: false }), { ...HERE, wsl: true }, dead),
    false,
  )
  const old = oldFormat(info('a', 1))
  assert.equal(isStale(old, HERE, dead), false)
})

void test('detectWsl: Linux で WSL_DISTRO_NAME があるか、/proc/version に microsoft があるとき', () => {
  const none = () => 'Linux version 6.18.44 (gcc)'
  assert.equal(detectWsl('linux', {}, none), false)
  assert.equal(detectWsl('linux', { WSL_DISTRO_NAME: 'Ubuntu' }, none), true)
  assert.equal(
    detectWsl('linux', {}, () => 'Linux version 5.15.167.4-microsoft-standard-WSL2'),
    true,
  )
  assert.equal(
    detectWsl('linux', {}, () => undefined),
    false,
  )
  assert.equal(
    detectWsl('win32', { WSL_DISTRO_NAME: 'Ubuntu' }, () => 'microsoft'),
    false,
  )
})

void test('errorCode: Node のエラーのコードだけを読む', () => {
  assert.equal(errorCode(Object.assign(new Error('x'), { code: 'EPERM' })), 'EPERM')
  assert.equal(errorCode(new Error('x')), undefined)
  assert.equal(errorCode('EPERM'), undefined)
  assert.equal(errorCode({ code: 'EPERM' }), undefined)
})

void test('isProcessAlive: 自分は生きている。終わった子プロセスは死んでいる', async () => {
  assert.equal(isProcessAlive(process.pid), true)
  const child = spawn(process.execPath, ['-e', ''])
  await new Promise((resolve) => child.on('close', resolve))
  assert.ok(child.pid !== undefined)
  assert.equal(isProcessAlive(child.pid), false)
})

void test('取得: 空いていればすぐ取れ、中身に PID・worktree・コミット・環境が入る', async () => {
  const fs = memoryFs()
  // 実際の時計（Date.now）で測ると、取得が 1ms をまたいだときに waitedMs が 1 になって不安定になる（#240）
  const clock = fakeClock()
  const result = await acquireLock({ path: 'L', info: info('me'), fs, now: clock.now })
  assert.deepEqual(result, { ok: true, waitedMs: 0 })
  assert.deepEqual(parseLockInfo(fs.files.get('L') ?? ''), info('me'))
})

void test('待機: 持ち主が生きている間は待ち、解放されたら取る。待機中は持ち主を表示する', async () => {
  const fs = memoryFs(new Map([['L', text(info('other', 42))]]))
  const clock = fakeClock()
  const notices: [string | undefined, number][] = []
  const result = await acquireLock({
    path: 'L',
    info: info('me'),
    fs,
    alive: () => true,
    now: clock.now,
    wait: async (ms) => {
      await clock.wait(ms)
      if (clock.waits() === 3) {
        fs.files.delete('L')
      }
    },
    pollMs: 1000,
    onWait: (holder, waitedMs) => notices.push([holder?.token, waitedMs]),
  })
  assert.deepEqual(result, { ok: true, waitedMs: 3000 })
  assert.equal(parseLockInfo(fs.files.get('L') ?? '')?.token, 'me')
  // 待ち始めに 1 回だけ（30 秒ごとの表示までは待っていない）
  assert.deepEqual(notices, [['other', 0]])
})

void test('待機: 表示は約 30 秒ごと。上限を過ぎたら ok: false で持ち主を返し、ロックは残す', async () => {
  const fs = memoryFs(new Map([['L', text(info('other', 42))]]))
  const clock = fakeClock()
  const notices: number[] = []
  const result = await acquireLock({
    path: 'L',
    info: info('me'),
    fs,
    alive: () => true,
    now: clock.now,
    wait: clock.wait,
    pollMs: 10_000,
    timeoutMs: 65_000,
    onWait: (_holder, waitedMs) => notices.push(waitedMs),
  })
  assert.equal(result.ok, false)
  assert.equal(result.holder?.token, 'other')
  assert.deepEqual(notices, [0, 30_000, 60_000])
  assert.equal(parseLockInfo(fs.files.get('L') ?? '')?.token, 'other')
})

void test('待機の上限 0: 空いていなければ待たずに ok: false', async () => {
  const fs = memoryFs(new Map([['L', text(info('other'))]]))
  const result = await acquireLock({ path: 'L', info: info('me'), fs, alive: () => true, timeoutMs: 0 })
  assert.equal(result.ok, false)
})

void test('古いロックの回収: 持ち主が死んでいれば、回収して取る。回収の排他の残骸は残さない', async () => {
  const fs = memoryFs(new Map([['L', text(info('dead', 7))]]))
  const stale: (string | undefined)[] = []
  const result = await acquireLock({
    path: 'L',
    info: info('me'),
    fs,
    alive: (pid) => pid !== 7,
    onStale: (holder) => stale.push(holder?.token),
  })
  assert.equal(result.ok, true)
  assert.deepEqual(stale, ['dead'])
  assert.deepEqual([...fs.files.keys()], ['L'])
  assert.equal(parseLockInfo(fs.files.get('L') ?? '')?.token, 'me')
})

void test('古いロックの回収: 別の環境（ホスト名が同じ WSL・古い形式）の死んだ PID は回収しない（待つ）', async () => {
  for (const holder of [
    info('other-host', 7, { ...HERE, host: 'other-host' }),
    info('windows', 7, { host: 'here', platform: 'win32', wsl: false }),
    info('wsl', 7, { ...HERE, wsl: true }),
  ]) {
    const fs = memoryFs(new Map([['L', text(holder)]]))
    const result = await acquireLock({ path: 'L', info: info('me'), fs, alive: () => false, timeoutMs: 0 })
    assert.equal(result.ok, false, holder.token)
  }
})

void test('古いロックの回収: 読めない中身は、猶予の間は待ち、猶予を過ぎたら回収する', async () => {
  const young = memoryFs(new Map([['L', '']]))
  assert.equal((await acquireLock({ path: 'L', info: info('me'), fs: young, timeoutMs: 0 })).ok, false)
  const old = memoryFs(new Map([['L', '{']]), new Map([['L', UNREADABLE_GRACE_MS + 1]]))
  assert.equal((await acquireLock({ path: 'L', info: info('me'), fs: old, timeoutMs: 0 })).ok, true)
})

void test('L1: 回収で消せない状態が続いても、待機と上限の確認を通って終わる（busy loop にならない）', async () => {
  const base = memoryFs(new Map([['L', text(info('dead', 7))]]))
  let removes = 0
  const fs: LockFs = {
    ...base,
    remove: (path) => {
      if (path === 'L') {
        removes += 1
        throw Object.assign(new Error('EPERM'), { code: 'EPERM' })
      }
      base.remove(path)
    },
  }
  const clock = fakeClock()
  const stale: (string | undefined)[] = []
  const result = await acquireLock({
    path: 'L',
    info: info('me'),
    fs,
    alive: () => false,
    now: clock.now,
    wait: clock.wait,
    pollMs: 1000,
    timeoutMs: 5000,
    onStale: (holder) => stale.push(holder?.token),
  })
  assert.equal(result.ok, false)
  assert.equal(clock.waits(), 5)
  // 1 秒ごとに 1 回だけ試す（待たずに回り続けない）。表示は同じロックについて 1 回だけ
  assert.equal(removes, 6)
  assert.deepEqual(stale, ['dead'])
  // 回収の排他は残さない
  assert.deepEqual([...base.files.keys()], ['L'])
})

void test('L1: 読めない状態（ファイルはあるのに読めない）が続いても、上限で終わる', async () => {
  const base = memoryFs(new Map([['L', text(info('other'))]]))
  let creates = 0
  const fs: LockFs = {
    ...base,
    create: (path, value) => {
      creates += 1
      return base.create(path, value)
    },
    read: () => undefined,
  }
  const clock = fakeClock()
  const result = await acquireLock({
    path: 'L',
    info: info('me'),
    fs,
    now: clock.now,
    wait: clock.wait,
    timeoutMs: 3000,
  })
  assert.equal(result.ok, false)
  assert.equal(clock.waits(), 3)
  // 待たずに取り直すのは、1 回の待機の間に 3 回まで（4 周期 × 4 回）
  assert.equal(creates, 16)
})

void test('L2: 回収の排他の中で読み直し、別の待機者が作った新しいロックは消さない', async () => {
  const base = memoryFs(new Map([['L', text(info('dead', 7))]]))
  // 古いロックを読んだ直後（排他を取る瞬間）に、別の待機者が回収して新しいロックを作った状態を再現する
  const fs: LockFs = {
    ...base,
    create: (path, value) => {
      if (path === 'L.reclaim') {
        base.files.set('L', text(info('second', 8)))
      }
      return base.create(path, value)
    },
  }
  const result = await acquireLock({ path: 'L', info: info('me'), fs, alive: (pid) => pid !== 7, timeoutMs: 0 })
  assert.equal(result.ok, false)
  assert.equal(parseLockInfo(base.files.get('L') ?? '')?.token, 'second')
  assert.deepEqual([...base.files.keys()], ['L'])
})

void test('L2: 回収の排他を別の待機者が持っていれば回収しない。30 秒を過ぎた排他は消して、次の周回で回収する', async () => {
  const fresh = memoryFs(
    new Map([
      ['L', text(info('dead', 7))],
      ['L.reclaim', '1\n'],
    ]),
  )
  assert.equal(
    (await acquireLock({ path: 'L', info: info('me'), fs: fresh, alive: () => false, timeoutMs: 0 })).ok,
    false,
  )
  assert.equal(parseLockInfo(fresh.files.get('L') ?? '')?.token, 'dead')

  const old = memoryFs(
    new Map([
      ['L', text(info('dead', 7))],
      ['L.reclaim', '1\n'],
    ]),
    new Map([['L.reclaim', RECLAIM_MUTEX_STALE_MS + 1]]),
  )
  const clock = fakeClock()
  const result = await acquireLock({
    path: 'L',
    info: info('me'),
    fs: old,
    alive: () => false,
    now: clock.now,
    wait: clock.wait,
    timeoutMs: 5000,
  })
  assert.equal(result.ok, true)
  assert.deepEqual([...old.files.keys()], ['L'])
})

void test('L2: 中身が空のロック同士でも、排他の中で新しく作られた（若い）ものは消さない', async () => {
  const base = memoryFs(new Map([['L', '']]), new Map([['L', UNREADABLE_GRACE_MS + 1]]))
  const fs: LockFs = {
    ...base,
    create: (path, value) => {
      if (path === 'L.reclaim') {
        // 古い空のロックが消され、書き込みの途中の新しいロック（中身は同じく空）ができた
        base.files.set('L', '')
        base.ages.set('L', 0)
      }
      return base.create(path, value)
    },
  }
  const result = await acquireLock({ path: 'L', info: info('me'), fs, timeoutMs: 0 })
  assert.equal(result.ok, false)
  assert.equal(base.files.get('L'), '')
})

void test('解放: 自分のトークンのときだけ消す', () => {
  const fs = memoryFs(new Map([['L', text(info('me'))]]))
  assert.equal(releaseLock('L', 'someone-else', fs), false)
  assert.ok(fs.files.has('L'))
  assert.equal(releaseLock('L', 'me', fs), true)
  assert.equal(fs.files.has('L'), false)
  // 2 回目（既に無い）も壊れない
  assert.equal(releaseLock('L', 'me', fs), false)
})

void test('formatHolder・describeHolder: 持ち主・環境と待った時間を出す', () => {
  assert.equal(
    formatHolder(info('x', 42), 185_000),
    'ロック待ち（3分5秒）: /repo/wt/x（abc1234、PID 42@here（linux）、2026-11-12T00:00:00.000Z から）',
  )
  assert.match(describeHolder(info('x', 42, { ...HERE, wsl: true })), /PID 42@here（linux・WSL）/)
  assert.match(formatHolder(undefined, 2000), /^ロック待ち（2秒）: 持ち主不明/)
})

void test('実ファイル: open(wx) で 1 人だけが取れ、解放後は次が取れる', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'verify-lock-'))
  try {
    const path = join(dir, 'lock')
    const first = await acquireLock({ path, info: info('a', process.pid) })
    assert.equal(first.ok, true)
    const second = await acquireLock({ path, info: info('b', process.pid), timeoutMs: 0 })
    assert.equal(second.ok, false)
    assert.equal(releaseLock(path, 'a'), true)
    assert.equal((await acquireLock({ path, info: info('b', process.pid), timeoutMs: 0 })).ok, true)
    assert.equal(existsSync(path), true)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

void test('実ファイル: 死んだ PID のロックを回収し、回収の排他の残骸を残さない', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'verify-lock-'))
  try {
    const path = join(dir, 'lock')
    writeFileSync(path, text(info('dead', 2_147_483_000)))
    const result = await acquireLock({ path, info: info('me', process.pid), timeoutMs: 0 })
    assert.equal(result.ok, true)
    assert.deepEqual(readdirSync(dir), ['lock'])
    assert.equal(parseLockInfo(nodeLockFs.read(path) ?? '')?.token, 'me')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

void test('sharedTargetDir: Git の共通ディレクトリの下の専用ディレクトリ（メインの作業ツリーの target/ ではない）', () => {
  assert.equal(sharedTargetDir(join('/repo', '.git')), join('/repo', '.git', 'tepst-verify-target'))
  assert.equal(sharedTargetDir(join('/srv', 'repo.git')), join('/srv', 'repo.git', 'tepst-verify-target'))
})

void test('decideTargetDir: ロックを取ったときだけ共有する。利用者の CARGO_TARGET_DIR と --no-shared-target を優先する', () => {
  const common = join('/repo', '.git')
  const on = { isLocked: true, noSharedTarget: false }
  assert.equal(decideTargetDir(common, on, {}).dir, join('/repo', '.git', 'tepst-verify-target'))
  assert.equal(decideTargetDir(common, { ...on, isLocked: false }, {}).dir, undefined)
  assert.equal(decideTargetDir(common, { ...on, noSharedTarget: true }, {}).dir, undefined)
  assert.equal(decideTargetDir(undefined, on, {}).dir, undefined)
  const given = decideTargetDir(common, on, { CARGO_TARGET_DIR: '/mine' })
  assert.equal(given.dir, undefined)
  assert.match(given.note, /環境変数の CARGO_TARGET_DIR（\/mine）/)
})

void test('decideTargetDir: 環境変数が共有の置き場所と同じ場所なら、ロックを取っているときは共有として扱う（掃除の対象）', () => {
  const common = join('/repo', '.git')
  const shared = join('/repo', '.git', 'tepst-verify-target')
  const on = { isLocked: true, noSharedTarget: false }
  const same = decideTargetDir(common, on, { CARGO_TARGET_DIR: shared })
  assert.equal(same.dir, shared)
  assert.match(same.note, /環境変数の CARGO_TARGET_DIR と同じ場所/)
  // 末尾の区切りや、相対的な書き方でも、同じ場所なら同じ扱い
  assert.equal(decideTargetDir(common, on, { CARGO_TARGET_DIR: `${shared}/` }).dir, shared)
  assert.equal(
    decideTargetDir(common, on, { CARGO_TARGET_DIR: join('/repo', '.git', '.', 'tepst-verify-target') }).dir,
    shared,
  )
})

void test('decideTargetDir: 共有と同じ場所でも、ロックを取っていない・--no-shared-target なら掃除せず、警告を出す', () => {
  const common = join('/repo', '.git')
  const shared = join('/repo', '.git', 'tepst-verify-target')
  for (const options of [
    { isLocked: false, noSharedTarget: false },
    { isLocked: true, noSharedTarget: true },
  ]) {
    const result = decideTargetDir(common, options, { CARGO_TARGET_DIR: shared })
    assert.equal(result.dir, undefined)
    assert.match(result.note, /掃除しない。別の worktree の成果物を使う恐れがある/)
  }
  // 別の場所なら、従来どおり警告なしで尊重する
  assert.doesNotMatch(
    decideTargetDir(common, { isLocked: true, noSharedTarget: false }, { CARGO_TARGET_DIR: '/mine' }).note,
    /掃除しない/,
  )
})

void test('isSamePath: 絶対パスにして比べる。Windows は大文字・小文字を区別しない', () => {
  assert.equal(isSamePath('/a/b', '/a/b/'), true)
  assert.equal(isSamePath('/a/b', '/a/c'), false)
  assert.equal(isSamePath('/A/b', '/a/b', 'linux'), false)
  assert.equal(isSamePath('/A/b', '/a/b', 'win32'), true)
})

void test('parseHostTarget: rustc -vV の出力から host のターゲット三つ組を読む', () => {
  assert.equal(
    parseHostTarget('rustc 1.99.1\r\nhost: x86_64-pc-windows-msvc\r\nrelease: 1.99.1\r\n'),
    'x86_64-pc-windows-msvc',
  )
  assert.equal(parseHostTarget('rustc 1.99.1\nhost: x86_64-unknown-linux-gnu\n'), 'x86_64-unknown-linux-gnu')
  assert.equal(parseHostTarget('rustc 1.99.1\n'), undefined)
  assert.equal(parseHostTarget('host:   \n'), undefined)
})

void test('cleanArgs: メンバーごとに -p を並べ、ホストの三つ組と wasm-release を含む最大 7 組を消す', () => {
  assert.deepEqual(cleanArgs(['a', 'b'], 'x86_64-pc-windows-msvc'), [
    ['clean', '-p', 'a', '-p', 'b'],
    ['clean', '-p', 'a', '-p', 'b', '--release'],
    ['clean', '-p', 'a', '-p', 'b', '--target', 'wasm32-unknown-unknown'],
    ['clean', '-p', 'a', '-p', 'b', '--release', '--target', 'wasm32-unknown-unknown'],
    ['clean', '-p', 'a', '-p', 'b', '--profile', 'wasm-release', '--target', 'wasm32-unknown-unknown'],
    ['clean', '-p', 'a', '-p', 'b', '--target', 'x86_64-pc-windows-msvc'],
    ['clean', '-p', 'a', '-p', 'b', '--release', '--target', 'x86_64-pc-windows-msvc'],
  ])
  assert.deepEqual(cleanArgs(['a'], 'x86_64-unknown-linux-gnu'), [
    ['clean', '-p', 'a'],
    ['clean', '-p', 'a', '--release'],
    ['clean', '-p', 'a', '--target', 'wasm32-unknown-unknown'],
    ['clean', '-p', 'a', '--release', '--target', 'wasm32-unknown-unknown'],
    ['clean', '-p', 'a', '--profile', 'wasm-release', '--target', 'wasm32-unknown-unknown'],
    ['clean', '-p', 'a', '--target', 'x86_64-unknown-linux-gnu'],
    ['clean', '-p', 'a', '--release', '--target', 'x86_64-unknown-linux-gnu'],
  ])
  for (const omitted of [undefined, '', 'wasm32-unknown-unknown']) {
    assert.equal(cleanArgs(['a'], omitted).length, 5)
  }
  assert.deepEqual(cleanArgs([], 'x86_64-pc-windows-msvc'), [])
})

void test('parseMemberNames: cargo metadata の packages の名前', () => {
  assert.deepEqual(parseMemberNames(JSON.stringify({ packages: [{ name: 'a' }, { name: 'b' }, { id: 'x' }] })), [
    'a',
    'b',
  ])
  assert.deepEqual(parseMemberNames('{}'), [])
})

void test('cleanWorkspaceMembers: metadata・rustc -vV・clean を共有の target を指して実行し、どれかが失敗したら ok: false', () => {
  const calls: [string, readonly string[], string | undefined, string][] = []
  const ok: RunCommand = (command, args, env, cwd) => {
    calls.push([command, args, env.CARGO_TARGET_DIR, cwd])
    if (command === 'rustc') {
      return { status: 0, stdout: 'host: x86_64-unknown-linux-gnu\n', stderr: '' }
    }
    return { status: 0, stdout: JSON.stringify({ packages: [{ name: 'm' }] }), stderr: '' }
  }
  assert.deepEqual(cleanWorkspaceMembers('/shared', '/wt', ok), {
    ok: true,
    note: 'workspace メンバー 1 個の成果物を消してから使う',
  })
  assert.equal(calls.length, 9)
  assert.ok(
    calls.every(
      ([command, , target, cwd]) =>
        (command === 'cargo' || command === 'rustc') && target === '/shared' && cwd === '/wt',
    ),
  )
  assert.ok(
    calls.some(
      ([command, args]) =>
        command === 'cargo' && args.includes('--target') && args.includes('x86_64-unknown-linux-gnu'),
    ),
  )
  assert.ok(
    calls.some(
      ([command, args]) =>
        command === 'cargo' &&
        args.includes('--release') &&
        args.includes('--target') &&
        args.includes('x86_64-unknown-linux-gnu'),
    ),
  )

  const failing: RunCommand = (command, args) => {
    if (command === 'rustc') {
      return { status: 0, stdout: 'host: x86_64-unknown-linux-gnu\n', stderr: '' }
    }
    return args[0] === 'clean' && args.includes('--release')
      ? { status: 101, stdout: '', stderr: 'error: boom' }
      : { status: 0, stdout: JSON.stringify({ packages: [{ name: 'm' }] }), stderr: '' }
  }
  const result = cleanWorkspaceMembers('/shared', '/wt', failing)
  assert.equal(result.ok, false)
  assert.match(result.note, /cargo clean -p m --release が失敗した: error: boom/)
  assert.equal(
    cleanWorkspaceMembers('/shared', '/wt', () => ({ status: 1, stdout: '', stderr: 'no Cargo.toml' })).ok,
    false,
  )
  const rustcFailing: RunCommand = (command) =>
    command === 'rustc'
      ? { status: 1, stdout: '', stderr: 'rustc missing' }
      : { status: 0, stdout: JSON.stringify({ packages: [{ name: 'm' }] }), stderr: '' }
  const rustcFailResult = cleanWorkspaceMembers('/shared', '/wt', rustcFailing)
  assert.equal(rustcFailResult.ok, false)
  assert.match(rustcFailResult.note, /rustc -vV が失敗した: rustc missing/)

  const rustcNoHost: RunCommand = (command) =>
    command === 'rustc'
      ? { status: 0, stdout: 'rustc 1.99.1\n', stderr: '' }
      : { status: 0, stdout: JSON.stringify({ packages: [{ name: 'm' }] }), stderr: '' }
  const noHostResult = cleanWorkspaceMembers('/shared', '/wt', rustcNoHost)
  assert.equal(noHostResult.ok, false)
  assert.match(noHostResult.note, /rustc -vV の出力から host を読めない/)
})

// H1: 共有の target で、同じ相対配置の 2 つの workspace を交互に実行すると、後の側が前の側の成果物を
// 「Fresh」として使う（cargo は相対パスでハッシュし、mtime で鮮度を決める）。cleanWorkspaceMembers で防げることを確かめる。
const hasCargo = spawnCommandSync('cargo', ['--version'], { stdio: 'ignore' }).status === 0
void test(
  'H1: 共有の target で、メンバーを消さないと別の workspace のコードが走り、消すと自分のコードが走る',
  { skip: !hasCargo && 'cargo が無い' },
  () => {
    const dir = mkdtempSync(join(tmpdir(), 'verify-shared-target-'))
    try {
      const target = join(dir, 'target')
      const make = (name: string): string => {
        const root = join(dir, name)
        mkdirSync(join(root, 'crates', 'demo', 'src'), { recursive: true })
        writeFileSync(
          join(root, 'Cargo.toml'),
          '[workspace]\nresolver = "2"\nmembers = ["crates/demo"]\n\n[profile.wasm-release]\ninherits = "release"\n',
        )
        writeFileSync(
          join(root, 'crates', 'demo', 'Cargo.toml'),
          '[package]\nname = "demo"\nversion = "0.1.0"\nedition = "2021"\n',
        )
        writeFileSync(join(root, 'crates', 'demo', 'src', 'main.rs'), `fn main() { println!("${name}"); }\n`)
        // リポジトリと同じ toolchain を使う（無ければ既定の toolchain）
        if (existsSync('rust-toolchain.toml')) {
          copyFileSync('rust-toolchain.toml', join(root, 'rust-toolchain.toml'))
        }
        return root
      }
      const a = make('A')
      const b = make('B')
      // B のソースは A のビルドより古い（先に編集して、後から A を検証した状況）
      const past = new Date('2020-01-01T00:00:00Z')
      utimesSync(join(b, 'crates', 'demo', 'src', 'main.rs'), past, past)
      const runIn = (cwd: string, extraArgs: readonly string[] = []): string => {
        const result = spawnCommandSync('cargo', ['run', '-q', '--offline', ...extraArgs], {
          cwd,
          env: { ...process.env, CARGO_TARGET_DIR: target },
        })
        assert.equal(result.status, 0, result.stderr)
        return result.stdout.trim()
      }
      assert.equal(runIn(a), 'A')
      // 消さないと、B で A のコードが走る（この現象が起きることを確かめ、テストの意味を示す）
      assert.equal(runIn(b), 'A')
      const cleaned = cleanWorkspaceMembers(target, b)
      assert.equal(cleaned.ok, true, cleaned.note)
      assert.equal(runIn(b), 'B')
      // 逆向きも同じ
      assert.equal(cleanWorkspaceMembers(target, a).ok, true)
      assert.equal(runIn(a), 'A')

      // napi が使う `--release --target <host>` でも同じ現象を防げることを確かめる（#401）
      const hostResult = spawnCommandSync('cargo', ['-vV'])
      assert.equal(hostResult.status, 0, hostResult.stderr)
      const hostTarget = parseHostTarget(hostResult.stdout)
      assert.ok(hostTarget !== undefined)
      const releaseTargetArgs = ['--release', '--target', hostTarget]
      assert.equal(runIn(a, releaseTargetArgs), 'A')
      assert.equal(runIn(b, releaseTargetArgs), 'A')
      assert.equal(cleanWorkspaceMembers(target, b).ok, true)
      assert.equal(runIn(b, releaseTargetArgs), 'B')
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  },
)

// ---- 待ち行列（#433）: 先に待ち始めた待機者が先に取る ----

/** memoryFs と同じ表を使う、待ち行列のファイル操作。fail を立てると例外を投げる */
const memoryQueueFs = (
  fs: ReturnType<typeof memoryFs>,
  options: { fail?: boolean | (() => boolean) } = {},
): QueueFs & { readonly names: (dir: string) => readonly string[] } => {
  const prefix = (dir: string): string => join(dir, 'x').slice(0, -1)
  const names = (dir: string): readonly string[] =>
    [...fs.files.keys()].filter((key) => key.startsWith(prefix(dir))).map((key) => key.slice(prefix(dir).length))
  const guard = (): void => {
    if (options.fail === true || (typeof options.fail === 'function' && options.fail())) {
      throw new Error('EBUSY')
    }
  }
  return {
    names,
    ensureDir: guard,
    list: (dir) => {
      guard()
      return names(dir)
    },
    write: (path, value) => {
      guard()
      fs.files.set(path, value)
      fs.ages.set(path, 0)
    },
    touch: (path) => {
      guard()
      if (!fs.files.has(path)) {
        return false
      }
      fs.ages.set(path, 0)
      return true
    },
  }
}

void test('ticketName: 名前の順が待ち始めた順になる（桁をそろえ、同じ時刻はトークンの順）', () => {
  const names = [ticketName(10_000, 'a'), ticketName(9, 'z'), ticketName(10_000, 'b'), ticketName(123_456, 'a')]
  assert.deepEqual(names.toSorted(), [
    ticketName(9, 'z'),
    ticketName(10_000, 'a'),
    ticketName(10_000, 'b'),
    ticketName(123_456, 'a'),
  ])
  assert.equal(queueDirOf('/repo/.git/tepst-verify-local.lock'), '/repo/.git/tepst-verify-local.lock.queue')
})

void test('待ち行列: ロックが空いていても、前に生きた待機者がいれば取らない。前の札が消えたら取り、自分の札を消す', async () => {
  const fs = memoryFs()
  const queue = memoryQueueFs(fs)
  fs.files.set(join('Q', ticketName(0, 'a')), text(info('a', 41)))
  const clock = fakeClock()
  const notices: number[] = []
  const result = await acquireLock({
    path: 'L',
    queueDir: 'Q',
    queueFs: queue,
    info: info('me'),
    fs,
    alive: () => true,
    now: clock.now,
    wait: async (ms) => {
      await clock.wait(ms)
      assert.equal(fs.files.has('L'), false, '前の待機者がいる間はロックを作らない')
      assert.deepEqual(queue.names('Q'), [ticketName(0, 'a'), ticketName(0, 'me')])
      if (clock.waits() === 3) {
        fs.files.delete(join('Q', ticketName(0, 'a')))
      }
    },
    onWait: (_holder, _waitedMs, ahead) => notices.push(ahead),
  })
  assert.deepEqual(result, { ok: true, waitedMs: 3000 })
  assert.equal(parseLockInfo(fs.files.get('L') ?? '')?.token, 'me')
  assert.deepEqual(notices, [1])
  assert.deepEqual(queue.names('Q'), [])
})

void test('待ち行列: 後ろの札は無視する（自分より後に待ち始めた待機者を待たない）', async () => {
  const fs = memoryFs()
  const queue = memoryQueueFs(fs)
  fs.files.set(join('Q', ticketName(5000, 'late')), text(info('late', 41)))
  // 待ち始めた時刻を 0 にする（実際の時計だと、時刻 5000 の札が前になる）
  const clock = fakeClock()
  const result = await acquireLock({
    path: 'L',
    queueDir: 'Q',
    queueFs: queue,
    info: info('me'),
    fs,
    alive: () => true,
    now: clock.now,
    timeoutMs: 0,
  })
  assert.equal(result.ok, true)
  assert.deepEqual(queue.names('Q'), [ticketName(5000, 'late')])
})

void test('待ち行列: 前の札のうち、同じ環境で死んだ PID・長く更新されない・読めないまま猶予を過ぎたものは消して進む', async () => {
  const otherEnv: LockEnvironment = { host: 'here', platform: 'win32', wsl: false }
  const cases: readonly (readonly [string, string, number])[] = [
    ['死んだ PID', text(info('dead', 7)), 0],
    ['別の環境で更新が止まった', text(info('wsl', 7, otherEnv)), QUEUE_STALE_MS + 1],
    ['同じ環境で更新が止まった', text(info('hung', 8)), QUEUE_STALE_MS + 1],
    ['読めない', '{', UNREADABLE_GRACE_MS + 1],
  ]
  for (const [label, value, age] of cases) {
    const fs = memoryFs()
    const queue = memoryQueueFs(fs)
    const key = join('Q', ticketName(0, 'a'))
    fs.files.set(key, value)
    fs.ages.set(key, age)
    const result = await acquireLock({
      path: 'L',
      queueDir: 'Q',
      queueFs: queue,
      info: info('me'),
      fs,
      alive: (pid) => pid !== 7,
      timeoutMs: 0,
    })
    assert.equal(result.ok, true, label)
    assert.equal(fs.files.has(key), false, label)
  }
})

void test('待ち行列: 別の環境の札は、更新が続いていれば（PID を確かめられなくても）待つ。読めない札も猶予の間は待つ', async () => {
  for (const value of [text(info('wsl', 7, { ...HERE, wsl: true })), '']) {
    const fs = memoryFs()
    const queue = memoryQueueFs(fs)
    fs.files.set(join('Q', ticketName(0, 'a')), value)
    const result = await acquireLock({
      path: 'L',
      queueDir: 'Q',
      queueFs: queue,
      info: info('me'),
      fs,
      alive: () => false,
      timeoutMs: 0,
    })
    assert.equal(result.ok, false)
    assert.equal(fs.files.has('L'), false)
    // 上限で終わったときも、自分の札は残さない
    assert.deepEqual(queue.names('Q'), [ticketName(0, 'a')])
  }
})

void test('待ち行列: 待機中に自分の札が消されても、同じ名前で作り直して順番を保つ', async () => {
  const fs = memoryFs(new Map([['L', text(info('holder', 42))]]))
  const queue = memoryQueueFs(fs)
  const clock = fakeClock()
  const mine = join('Q', ticketName(0, 'me'))
  const seen: boolean[] = []
  const result = await acquireLock({
    path: 'L',
    queueDir: 'Q',
    queueFs: queue,
    info: info('me'),
    fs,
    alive: () => true,
    now: clock.now,
    wait: async (ms) => {
      await clock.wait(ms)
      if (clock.waits() === 1) {
        fs.files.delete(mine)
      } else {
        seen.push(fs.files.has(mine))
      }
      if (clock.waits() === 3) {
        fs.files.delete('L')
      }
    },
  })
  assert.equal(result.ok, true)
  // 1 回目の待機の後に消され、次の周回で作り直されている
  assert.deepEqual(seen, [true, true])
  assert.equal(fs.files.has(mine), false)
})

void test('待ち行列: 操作に失敗したら、順番を持たずに取りに行く（排他はロックファイルで守る）', async () => {
  const fs = memoryFs()
  const result = await acquireLock({
    path: 'L',
    queueDir: 'Q',
    queueFs: memoryQueueFs(fs, { fail: true }),
    info: info('me'),
    fs,
  })
  assert.equal(result.ok, true)
  assert.equal(parseLockInfo(fs.files.get('L') ?? '')?.token, 'me')
})

void test('formatHolder: 前にいる待機者の数を出す（0 件なら出さない）', () => {
  assert.match(formatHolder(undefined, 2000, 2), /^ロック待ち（2秒・前に 2 件）: /)
  assert.match(formatHolder(undefined, 2000, 0), /^ロック待ち（2秒）: /)
})

void test('待ち行列（実際のファイル）: 解放されたら、先に待ち始めた方が先に取る。後から来た方は追い越さない', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'tepst-lock-queue-'))
  try {
    const path = join(dir, 'tepst-verify-local.lock')
    const queueDir = queueDirOf(path)
    const here = currentEnvironment()
    writeFileSync(path, text(info('holder', process.pid, here)))
    const order: string[] = []
    const take = async (token: string): Promise<void> => {
      const result = await acquireLock({ path, queueDir, info: info(token, process.pid, here), pollMs: 10 })
      assert.equal(result.ok, true)
      order.push(token)
      await sleep(40)
      assert.equal(releaseLock(path, token), true)
    }
    const first = take('first')
    await sleep(30)
    // 後から来た方は、ロックが空く瞬間に周回が当たっても取らない
    const second = take('second')
    await sleep(30)
    assert.equal(readdirSync(queueDir).length, 2)
    rmSync(path)
    await Promise.all([first, second])
    assert.deepEqual(order, ['first', 'second'])
    assert.deepEqual(readdirSync(queueDir), [])
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

// ---- #442: PR #440 のレビューの指摘 ----

void test('待ち行列: 一時的な失敗（EBUSY など）の周回の後は、札を作り直して順番に戻る（前の待機者を追い越さない）', async () => {
  const fs = memoryFs(new Map([['L', text(info('holder', 42))]]))
  let isFailing = false
  const queue = memoryQueueFs(fs, { fail: () => isFailing })
  const ahead = join('Q', ticketName(0, 'a'))
  fs.files.set(ahead, text(info('a', 41)))
  const clock = fakeClock()
  const result = await acquireLock({
    path: 'L',
    queueDir: 'Q',
    queueFs: queue,
    info: info('me'),
    fs,
    alive: () => true,
    now: clock.now,
    wait: async (ms) => {
      await clock.wait(ms)
      // 2 回目の周回だけ失敗させ、そのあいだに自分の札が消えたことにする
      isFailing = clock.waits() === 1
      if (clock.waits() === 1) {
        fs.files.delete(join('Q', ticketName(0, 'me')))
      }
      if (clock.waits() === 2) {
        // 失敗が直った後: ロックが空いても、前の待機者がいるので取らない
        fs.files.delete('L')
      }
      if (clock.waits() >= 3) {
        assert.equal(fs.files.has(join('Q', ticketName(0, 'me'))), true, '札を作り直している')
      }
      if (clock.waits() === 4) {
        assert.equal(parseLockInfo(fs.files.get('L') ?? '')?.token, undefined, '前の待機者を追い越さない')
        fs.files.delete(ahead)
      }
    },
  })
  assert.equal(result.ok, true)
  assert.equal(clock.waits(), 4)
})

void test('待ち行列: 前に生きた待機者がいるときは、古いロックを回収しても自分では取らない', async () => {
  const fs = memoryFs(new Map([['L', text(info('dead', 7))]]))
  const queue = memoryQueueFs(fs)
  const ahead = join('Q', ticketName(0, 'a'))
  fs.files.set(ahead, text(info('a', 41)))
  const clock = fakeClock()
  const result = await acquireLock({
    path: 'L',
    queueDir: 'Q',
    queueFs: queue,
    info: info('me'),
    fs,
    alive: (pid) => pid !== 7,
    now: clock.now,
    wait: async (ms) => {
      await clock.wait(ms)
      // 古いロックは回収した（消えた）が、自分では作っていない
      assert.equal(fs.files.has('L'), false)
      if (clock.waits() === 2) {
        fs.files.delete(ahead)
      }
    },
  })
  assert.equal(result.ok, true)
  assert.equal(clock.waits(), 2)
})

void test('待ち行列: 自分の札は周回のたびに更新され、ほかの待機者から古いとみなされない（ハートビート）', async () => {
  const fs = memoryFs(new Map([['L', text(info('holder', 42))]]))
  const queue = memoryQueueFs(fs)
  const clock = fakeClock()
  const mine = join('Q', ticketName(0, 'me'))
  const ages: (number | undefined)[] = []
  await acquireLock({
    path: 'L',
    queueDir: 'Q',
    queueFs: queue,
    info: info('me'),
    fs,
    alive: () => true,
    now: clock.now,
    wait: async (ms) => {
      await clock.wait(ms)
      ages.push(fs.ages.get(mine))
      // 待っている間に古くなったことにする。次の周回で 0 に戻ること
      fs.ages.set(mine, QUEUE_STALE_MS + 1)
      if (clock.waits() === 3) {
        fs.files.delete('L')
      }
    },
  })
  assert.deepEqual(ages, [0, 0, 0])
})

void test('待ち行列: 上限で終わったとき、前にいた待機者の数を返す（ロックが空いていても）', async () => {
  const fs = memoryFs()
  const queue = memoryQueueFs(fs)
  fs.files.set(join('Q', ticketName(0, 'a')), text(info('a', 41)))
  fs.files.set(join('Q', ticketName(0, 'b')), text(info('b', 43)))
  const result = await acquireLock({
    path: 'L',
    queueDir: 'Q',
    queueFs: queue,
    info: info('me'),
    fs,
    alive: () => true,
    now: fakeClock().now,
    timeoutMs: 0,
  })
  assert.deepEqual(result, { ok: false, waitedMs: 0, holder: undefined, ahead: 2 })
})
