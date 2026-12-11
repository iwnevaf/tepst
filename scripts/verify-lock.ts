// 初版: Claude Code / claude-opus-5-5 / 2026-11-12 (#219)
// verify:local を worktree をまたいで 1 つずつ実行する排他ロックと、共有の CARGO_TARGET_DIR（docs/08_testing.md §5.8）。
// ロックファイルは Git の共通ディレクトリ（全 worktree で同じ。`git rev-parse --git-common-dir`）に置く。
// ファイル操作と時刻・待機は差し替えられる形にして、取得・待機・解放・古いロックの回収をテストする。

import { randomUUID } from 'node:crypto'
import {
  closeSync,
  mkdirSync,
  openSync,
  readdirSync,
  readFileSync,
  statSync,
  unlinkSync,
  utimesSync,
  writeFileSync,
  writeSync,
} from 'node:fs'
import { hostname } from 'node:os'
import { join, resolve } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'

import { spawnCommandSync } from './spawn-command.ts'

/** 同じ環境（PID で生死を確かめられる範囲）かを決める項目 */
export interface LockEnvironment {
  readonly host: string
  /** `process.platform` */
  readonly platform: string
  /** WSL の中か（WSL と Windows はホスト名が同じでも PID の名前空間が違う） */
  readonly wsl: boolean
}

/** ロックファイルの中身 */
export interface LockInfo extends Partial<Omit<LockEnvironment, 'host'>> {
  /** 取得ごとの識別子。解放のときに、自分のロックかを確かめる */
  readonly token: string
  readonly pid: number
  readonly host: string
  /** ISO 8601 */
  readonly startedAt: string
  readonly worktree: string
  readonly commit: string
}

/** ロックファイルの名前（Git の共通ディレクトリの直下） */
export const LOCK_FILE = 'tepst-verify-local.lock'

/** 中身を書く前に別の待機者が読んだときの、空・壊れたファイルを古いとみなすまでの時間 */
export const UNREADABLE_GRACE_MS = 10_000

/** 回収の排他（`<ロック>.reclaim`）を、持ち主が落ちたとみなして消すまでの時間。回収は数ミリ秒で終わる */
export const RECLAIM_MUTEX_STALE_MS = 30_000

/** 回収・読み込みが続けて失敗したとき、待たずに取り直す回数の上限（これを超えたら待機と上限の確認を通る） */
const FAST_RETRIES = 3

/** Node のエラーのコード（`ENOENT` など）。エラーでなければ undefined */
export const errorCode = (error: unknown): string | undefined =>
  error instanceof Error && 'code' in error && typeof error.code === 'string' ? error.code : undefined

export const parseLockInfo = (text: string): LockInfo | undefined => {
  let value: unknown
  try {
    value = JSON.parse(text)
  } catch {
    return undefined
  }
  if (typeof value !== 'object' || value === null) {
    return undefined
  }
  const record = value as Record<string, unknown>
  const { token, pid, host, startedAt, worktree, commit, platform, wsl } = record
  if (
    typeof token !== 'string' ||
    typeof pid !== 'number' ||
    typeof host !== 'string' ||
    typeof startedAt !== 'string' ||
    typeof worktree !== 'string' ||
    typeof commit !== 'string'
  ) {
    return undefined
  }
  return {
    token,
    pid,
    host,
    startedAt,
    worktree,
    commit,
    ...(typeof platform === 'string' ? { platform } : {}),
    ...(typeof wsl === 'boolean' ? { wsl } : {}),
  }
}

/** プロセスが生きているか。`kill(pid, 0)` は送らずに存在だけを確かめる。権限が無い（EPERM）のは生きている */
export const isProcessAlive = (pid: number): boolean => {
  try {
    process.kill(pid, 0)
    return true
  } catch (error) {
    return errorCode(error) === 'EPERM'
  }
}

/** WSL の中か。`WSL_DISTRO_NAME` か、`/proc/version` の `microsoft` で判定する */
export const detectWsl = (
  platform: string,
  env: Readonly<Record<string, string | undefined>>,
  readVersion: () => string | undefined,
): boolean => {
  if (platform !== 'linux') {
    return false
  }
  if ((env.WSL_DISTRO_NAME ?? '') !== '') {
    return true
  }
  return /microsoft/i.test(readVersion() ?? '')
}

export const currentEnvironment = (): LockEnvironment => ({
  host: hostname(),
  platform: process.platform,
  wsl: detectWsl(process.platform, process.env, () => {
    try {
      return readFileSync('/proc/version', 'utf8')
    } catch {
      return undefined
    }
  }),
})

/**
 * 持ち主と同じ環境か。ホスト名・プラットフォーム・WSL かどうかが**すべて**一致するときだけ同じとみなす。
 * WSL（2）は既定で Windows と同じホスト名を名乗るので、ホスト名だけでは区別できない。
 * 項目が無い古い形式のロックは、同じ環境とは言えないので false（安全側。待つ）。
 */
export const isSameEnvironment = (holder: LockInfo, here: LockEnvironment): boolean =>
  holder.host === here.host && holder.platform === here.platform && holder.wsl === here.wsl

/**
 * 持ち主が死んでいて、回収してよいか。同じ環境で、PID が動いていないときだけ。
 * 別の環境のロックは PID で確かめられないので、生きているとみなす（待機の上限か、ロックファイルの手動の削除で抜ける）。
 */
export const isStale = (holder: LockInfo, here: LockEnvironment, alive: (pid: number) => boolean): boolean =>
  isSameEnvironment(holder, here) && !alive(holder.pid)

/** ファイル操作。テストでは差し替える */
export interface LockFs {
  /** 無ければ作って中身を書く。既にあれば false（原子的に。`open(path, 'wx')`） */
  readonly create: (path: string, text: string) => boolean
  /** 中身。無い・読めなければ undefined */
  readonly read: (path: string) => string | undefined
  /** 最終更新からの経過（ミリ秒）。無ければ undefined */
  readonly age: (path: string) => number | undefined
  /** 消す。無ければ何もしない。消せなければ例外 */
  readonly remove: (path: string) => void
}

export const nodeLockFs: LockFs = {
  create: (path, text) => {
    let fd: number
    try {
      fd = openSync(path, 'wx')
    } catch (error) {
      if (errorCode(error) === 'EEXIST') {
        return false
      }
      throw error
    }
    try {
      writeSync(fd, text)
    } finally {
      closeSync(fd)
    }
    return true
  },
  read: (path) => {
    try {
      return readFileSync(path, 'utf8')
    } catch {
      return undefined
    }
  },
  age: (path) => {
    try {
      return Date.now() - statSync(path).mtimeMs
    } catch {
      return undefined
    }
  },
  remove: (path) => {
    try {
      unlinkSync(path)
    } catch (error) {
      if (errorCode(error) !== 'ENOENT') {
        throw error
      }
    }
  },
}

/**
 * 待ち行列の札が古いとみなすまでの時間。待機者は確かめるたび（既定 1 秒ごと）に札の更新時刻を新しくするので、
 * これより長く更新されない札は、持ち主が止まっている（別の環境で PID を確かめられない場合も含む）。
 * 誤って消しても、生きている持ち主が同じ名前で作り直すので、順番がずれるだけで、排他は崩れない。
 */
export const QUEUE_STALE_MS = 60_000

/** 待ち行列（`<ロック>.queue/`）のファイル操作。テストでは差し替える */
export interface QueueFs {
  /** ディレクトリが無ければ作る */
  readonly ensureDir: (dir: string) => void
  /** ディレクトリの中のファイル名。ディレクトリが無ければ空。ほかの理由で読めなければ例外 */
  readonly list: (dir: string) => readonly string[]
  /** 中身を書く（上書き） */
  readonly write: (path: string, text: string) => void
  /** 更新時刻を今にする。無ければ false */
  readonly touch: (path: string) => boolean
}

const nodeQueueFs: QueueFs = {
  ensureDir: (dir) => {
    mkdirSync(dir, { recursive: true })
  },
  list: (dir) => {
    try {
      return readdirSync(dir)
    } catch (error) {
      // 無いとき以外は例外にする。その周回は順番を持たずに取りに行く（一時的な失敗なら、次の周回で順番に戻る）。
      // 例外にしても、その周回で 1 回追い越しうることは変わらない（08 §5.8）
      if (errorCode(error) === 'ENOENT') {
        return []
      }
      throw error
    }
  },
  write: (path, text) => {
    writeFileSync(path, text)
  },
  touch: (path) => {
    try {
      const now = new Date()
      utimesSync(path, now, now)
      return true
    } catch {
      return false
    }
  },
}

/** 待ち行列のディレクトリ（ロックファイルの隣） */
export const queueDirOf = (lockPath: string): string => `${lockPath}.queue`

/** 札の名前。待ち始めた時刻（ミリ秒。桁をそろえる）とトークンで、名前の順が到着順になる */
export const ticketName = (startedMs: number, token: string): string =>
  `${String(Math.max(0, Math.floor(startedMs))).padStart(15, '0')}-${token}.json`

export interface AcquireOptions {
  readonly path: string
  /**
   * 待ち行列のディレクトリ。指定すると、先に待ち始めた待機者が先にロックを取る（#433）。
   * 省略すると、空いた直後に試した待機者が取る（順番を持たない）
   */
  readonly queueDir?: string
  readonly queueFs?: QueueFs
  readonly info: LockInfo
  /** 自分の環境。省略時は info の host・platform・wsl */
  readonly here?: LockEnvironment
  readonly fs?: LockFs
  readonly alive?: (pid: number) => boolean
  readonly now?: () => number
  readonly wait?: (ms: number) => Promise<void>
  /** 待機の上限（ミリ秒）。undefined なら上限なし */
  readonly timeoutMs?: number | undefined
  /** 確かめる間隔（ミリ秒） */
  readonly pollMs?: number
  /** 待機中の表示。待ち始めと、その後は約 30 秒ごとに呼ぶ。ahead は、待ち行列で自分より前にいる待機者の数 */
  readonly onWait?: (holder: LockInfo | undefined, waitedMs: number, ahead: number) => void
  /** 古いロックを見つけたときの表示（同じ中身については 1 回だけ） */
  readonly onStale?: (holder: LockInfo | undefined) => void
}

export type AcquireResult =
  | { readonly ok: true; readonly waitedMs: number }
  | {
      readonly ok: false
      readonly waitedMs: number
      readonly holder: LockInfo | undefined
      /** 最後に確かめたときに、待ち行列で前にいた待機者の数（待ち行列を使わないときは 0） */
      readonly ahead: number
    }

/**
 * 古いロックを回収する。回収は `<ロック>.reclaim` の排他の中でだけ行う。排他の中でロックをもう一度読み、
 * まだ古いままなら消す。ロックを置き換えられるのは「無いときの作成（wx）」と「排他の中の削除」だけなので、
 * 読んでから消すまでの間に、別の待機者が作った新しいロックを消すことは無い（3 者以上が同時に待っても同じ）。
 * 戻り値は、消したら true。排他を取れない・消せないときは false（呼び出し側は待機する）。
 */
const reclaim = (fs: LockFs, path: string, isStillStale: (text: string | undefined) => boolean): boolean => {
  const mutex = `${path}.reclaim`
  let isOwner: boolean
  try {
    isOwner = fs.create(mutex, `${String(process.pid)}\n`)
  } catch {
    return false
  }
  if (!isOwner) {
    // 回収の途中で落ちた待機者の排他は、十分に古ければ消す（次の周回で取り直す）
    if ((fs.age(mutex) ?? 0) > RECLAIM_MUTEX_STALE_MS) {
      try {
        fs.remove(mutex)
      } catch {
        // 消せなければ、次の周回でまた試す
      }
    }
    return false
  }
  try {
    if (!isStillStale(fs.read(path))) {
      return false
    }
    fs.remove(path)
    return true
  } catch {
    return false
  } finally {
    try {
      fs.remove(mutex)
    } catch {
      // 排他が残っても、RECLAIM_MUTEX_STALE_MS で回収される
    }
  }
}

/** ロックを取る。取れるまで待つ。上限を過ぎたら ok: false */
export const acquireLock = async (options: AcquireOptions): Promise<AcquireResult> => {
  const fs = options.fs ?? nodeLockFs
  const alive = options.alive ?? isProcessAlive
  const now = options.now ?? Date.now
  const wait = options.wait ?? (async (ms: number) => sleep(ms))
  const pollMs = options.pollMs ?? 1000
  const here: LockEnvironment = options.here ?? {
    host: options.info.host,
    platform: options.info.platform ?? process.platform,
    wsl: options.info.wsl ?? false,
  }
  const text = `${JSON.stringify(options.info, undefined, 2)}\n`
  const started = now()
  const queue = openQueue(options, fs, here, alive, started, text)
  try {
    return await acquireLoop(options, fs, queue, { here, alive, now, wait, pollMs, text, started })
  } finally {
    queue?.leave()
  }
}

interface Queue {
  /** 自分の札を保ち、前にいる生きた待機者の数を返す。待ち行列が使えなくなったら undefined（順番を持たずに取りに行く） */
  readonly ahead: () => number | undefined
  /** 自分の札を消す */
  readonly leave: () => void
}

/**
 * 待ち行列に札を置く。札の名前の順が到着順で、前の札が残っている間は、ロックを取りに行かない。
 * 前の札のうち、同じ環境で PID が死んでいるもの・QUEUE_STALE_MS より長く更新されないもの・読めないまま猶予を過ぎたものは消す。
 * 待ち行列の操作に失敗した周回は、順番を持たずに取りに行く（排他はロックファイルの作成で守られる）。
 * 失敗が一時的なもの（`.queue/` の削除・Windows の EBUSY・EPERM など）なら、次の周回で札を作り直して順番に戻る。
 */
const openQueue = (
  options: AcquireOptions,
  fs: LockFs,
  here: LockEnvironment,
  alive: (pid: number) => boolean,
  started: number,
  text: string,
): Queue | undefined => {
  if (options.queueDir === undefined) {
    return undefined
  }
  const dir = options.queueDir
  const qfs = options.queueFs ?? nodeQueueFs
  const mine = ticketName(started, options.info.token)
  const path = join(dir, mine)
  return {
    ahead: () => {
      try {
        // 最初の周回で作る。誤って消された（スリープからの復帰・.queue/ の削除など）ときは、同じ名前で作り直して順番を保つ
        if (!qfs.touch(path)) {
          qfs.ensureDir(dir)
          qfs.write(path, text)
        }
        let count = 0
        for (const name of [...qfs.list(dir)].toSorted()) {
          if (!name.endsWith('.json') || name >= mine) {
            continue
          }
          const other = join(dir, name)
          const seen = fs.read(other)
          if (seen === undefined) {
            continue
          }
          const parsed = parseLockInfo(seen)
          const age = fs.age(other) ?? 0
          const isOld =
            parsed === undefined ? age > UNREADABLE_GRACE_MS : isStale(parsed, here, alive) || age > QUEUE_STALE_MS
          if (isOld) {
            try {
              fs.remove(other)
            } catch {
              // 消せなければ、次の周回でまた試す
            }
            continue
          }
          count += 1
        }
        return count
      } catch {
        return undefined
      }
    },
    leave: () => {
      try {
        fs.remove(path)
      } catch {
        // 残っても、持ち主が死んでいるので次の待機者が消す
      }
    },
  }
}

const acquireLoop = async (
  options: AcquireOptions,
  fs: LockFs,
  queue: Queue | undefined,
  ctx: {
    readonly here: LockEnvironment
    readonly alive: (pid: number) => boolean
    readonly now: () => number
    readonly wait: (ms: number) => Promise<void>
    readonly pollMs: number
    readonly text: string
    readonly started: number
  },
): Promise<AcquireResult> => {
  const { here, alive, now, wait, pollMs, text, started } = ctx
  let lastNotice: number | undefined
  let lastStale: string | undefined
  let fastRetries = 0
  for (;;) {
    const ahead = queue?.ahead() ?? 0
    if (ahead === 0 && fs.create(options.path, text)) {
      return { ok: true, waitedMs: now() - started }
    }
    const seen = fs.read(options.path)
    const holder = seen === undefined ? undefined : parseLockInfo(seen)
    // 読む前に持ち主が解放した（seen が無い）か、古いロックを消せたら、待たずに取り直す（前に待機者がいれば待つ）
    let shouldRetryNow = seen === undefined && ahead === 0
    if (seen !== undefined) {
      const isOld = (text: string | undefined): boolean => {
        if (text === undefined) {
          return false
        }
        const parsed = parseLockInfo(text)
        if (parsed === undefined) {
          // 中身が読めない（書き込みの途中か、壊れた）ものは、猶予を過ぎたときだけ
          return (fs.age(options.path) ?? 0) > UNREADABLE_GRACE_MS
        }
        return isStale(parsed, here, alive)
      }
      if (isOld(seen)) {
        if (lastStale !== seen) {
          options.onStale?.(holder)
          lastStale = seen
        }
        shouldRetryNow = reclaim(fs, options.path, (current) => current === seen && isOld(current)) && ahead === 0
      }
    }
    if (shouldRetryNow && fastRetries < FAST_RETRIES) {
      fastRetries += 1
      continue
    }
    fastRetries = 0
    const waitedMs = now() - started
    if (options.timeoutMs !== undefined && waitedMs >= options.timeoutMs) {
      return { ok: false, waitedMs, holder, ahead }
    }
    if (lastNotice === undefined || waitedMs - lastNotice >= 30_000) {
      options.onWait?.(holder, waitedMs, ahead)
      lastNotice = waitedMs
    }
    await wait(pollMs)
  }
}

/** 自分のロックだけを解放する（トークンが違えば、別の誰かが回収して取り直したもの） */
export const releaseLock = (path: string, token: string, fs: LockFs = nodeLockFs): boolean => {
  const holder = parseLockInfo(fs.read(path) ?? '')
  if (holder?.token !== token) {
    return false
  }
  fs.remove(path)
  return true
}

export const newLockInfo = (
  worktree: string,
  commit: string,
  here: LockEnvironment = currentEnvironment(),
): LockInfo => ({
  token: randomUUID(),
  pid: process.pid,
  host: here.host,
  platform: here.platform,
  wsl: here.wsl,
  startedAt: new Date().toISOString(),
  worktree,
  commit,
})

const formatWait = (ms: number): string => {
  const seconds = Math.round(ms / 1000)
  return seconds >= 60 ? `${String(Math.floor(seconds / 60))}分${String(seconds % 60)}秒` : `${String(seconds)}秒`
}

/**
 * 待機中の表示: `ロック待ち（3分0秒・前に 2 件）: /path/to/worktree（abc1234、PID 1234@host、2026-11-12T03:00:00.000Z から）`。
 * 前にいる待機者が 0 件（または不明）なら件数を出さない
 */
export const formatHolder = (holder: LockInfo | undefined, waitedMs: number, ahead = 0): string =>
  `ロック待ち（${formatWait(waitedMs)}${ahead > 0 ? `・前に ${String(ahead)} 件` : ''}）: ${describeHolder(holder)}`

/** ロックの持ち主: `/path/to/worktree（abc1234、PID 1234@host（linux・WSL）、2026-11-12T03:00:00.000Z から）` */
export const describeHolder = (holder: LockInfo | undefined): string => {
  if (holder === undefined) {
    return '持ち主不明（書き込み中か、壊れたロックファイル）'
  }
  const where = holder.platform === undefined ? '' : `（${holder.platform}${holder.wsl === true ? '・WSL' : ''}）`
  return `${holder.worktree}（${holder.commit}、PID ${String(holder.pid)}@${holder.host}${where}、${holder.startedAt} から）`
}

/**
 * 共有の CARGO_TARGET_DIR の場所: Git の共通ディレクトリの下の `tepst-verify-target/`。
 * メインの作業ツリーの `target/` とは分ける（ふだんの cargo とロックを取り合わず、別のコードの成果物で汚さないため）。
 * `.git/` の中なので、リンタ・フォーマッタ・typos・gitleaks などの走査の対象にならない。
 */
export const sharedTargetDir = (commonDir: string): string => join(commonDir, 'tepst-verify-target')

/** 同じ場所を指すパスか（絶対パスにして比べる。Windows は大文字・小文字を区別しない） */
export const isSamePath = (a: string, b: string, platform: NodeJS.Platform = process.platform): boolean => {
  const norm = (path: string): string => (platform === 'win32' ? resolve(path).toLowerCase() : resolve(path))
  return norm(a) === norm(b)
}

/** 共有の CARGO_TARGET_DIR を使うか、使わないならその理由 */
export const decideTargetDir = (
  commonDir: string | undefined,
  options: { readonly isLocked: boolean; readonly noSharedTarget: boolean },
  env: Readonly<Record<string, string | undefined>>,
): { readonly dir: string | undefined; readonly note: string } => {
  const given = env.CARGO_TARGET_DIR
  if (given !== undefined && given !== '') {
    // 共有の置き場所と同じ場所を環境変数で指していても、掃除をしないと、別の worktree の同じ名前の成果物を
    // 「最新」として使ってしまう（#230）。ロックを取っているときは、共有として扱って掃除する
    if (commonDir !== undefined && isSamePath(given, sharedTargetDir(commonDir))) {
      if (options.isLocked && !options.noSharedTarget) {
        const dir = sharedTargetDir(commonDir)
        return { dir, note: `共有（${dir}。環境変数の CARGO_TARGET_DIR と同じ場所）` }
      }
      return {
        dir: undefined,
        note: `環境変数の CARGO_TARGET_DIR（${given}）。共有の置き場所と同じだが、掃除しない。別の worktree の成果物を使う恐れがある`,
      }
    }
    return { dir: undefined, note: `環境変数の CARGO_TARGET_DIR（${given}）` }
  }
  if (options.noSharedTarget) {
    return { dir: undefined, note: 'worktree の target/（--no-shared-target）' }
  }
  if (!options.isLocked) {
    // ロック無しで共有すると、cargo のロック待ちで並行できなくなる（ADR-0010 D6）
    return { dir: undefined, note: 'worktree の target/（ロックを取っていないので共有しない）' }
  }
  if (commonDir === undefined) {
    return { dir: undefined, note: 'worktree の target/（Git の共通ディレクトリが分からない）' }
  }
  const dir = sharedTargetDir(commonDir)
  return { dir, note: `共有（${dir}）` }
}

/** 共有の target で、workspace メンバーの成果物を消す対象の組（プロファイル × ターゲット） */
const CLEAN_VARIANTS: readonly (readonly string[])[] = [
  [],
  ['--release'],
  ['--target', 'wasm32-unknown-unknown'],
  ['--release', '--target', 'wasm32-unknown-unknown'],
  ['--profile', 'wasm-release', '--target', 'wasm32-unknown-unknown'],
]

/** `rustc -vV` の出力から `host:` のターゲット三つ組を読む */
export const parseHostTarget = (stdout: string): string | undefined => {
  for (const line of stdout.split(/\r?\n/)) {
    const match = /^host:\s*(\S+)\s*$/.exec(line.trim())
    if (match?.[1] !== undefined) {
      return match[1]
    }
  }
  return undefined
}

/**
 * workspace メンバーの成果物を消すコマンドの引数（ADR-0010 D6 の追補。08 §5.8）。
 * cargo は、メンバーの成果物を workspace のルートからの相対パスで識別し、鮮度をソースの mtime で決めるので、
 * 共有の target では、別の worktree の同じ名前の成果物を「Fresh」として使ってしまう。そこで、使う前にメンバーの分だけを消す。
 * `cargo clean -p` は、指定したプロファイルとターゲットの分しか消さない（`--release` を付けないと release の分が残る）うえ、
 * napi CLI は `--target <host>` を付けて cargo を呼ぶため、ターゲット無指定（`<CARGO_TARGET_DIR>/{debug,release}`）とは
 * 別のディレクトリ（`<CARGO_TARGET_DIR>/<host>/{debug,release}`）の成果物も消す必要がある（#401）。
 * dev・release とターゲット無指定・wasm32・ホストの 6 組に加え、wasm32 の wasm-release の分も消す。
 * 依存（Typst など）の成果物は残る。
 */
export const cleanArgs = (members: readonly string[], hostTarget?: string): readonly (readonly string[])[] => {
  if (members.length === 0) {
    return []
  }
  const variants =
    hostTarget !== undefined && hostTarget !== '' && hostTarget !== 'wasm32-unknown-unknown'
      ? [...CLEAN_VARIANTS, ['--target', hostTarget], ['--release', '--target', hostTarget]]
      : CLEAN_VARIANTS
  return variants.map((variant) => ['clean', ...members.flatMap((name) => ['-p', name]), ...variant])
}

/** `cargo metadata --no-deps` の出力から、workspace メンバーの名前を読む */
export const parseMemberNames = (json: string): readonly string[] => {
  const value: unknown = JSON.parse(json)
  if (typeof value !== 'object' || value === null || !('packages' in value) || !Array.isArray(value.packages)) {
    return []
  }
  return value.packages.flatMap((entry: unknown) =>
    typeof entry === 'object' && entry !== null && 'name' in entry && typeof entry.name === 'string'
      ? [entry.name]
      : [],
  )
}

/** コマンドの実行。テストでは差し替える */
export type RunCommand = (
  command: string,
  args: readonly string[],
  env: Readonly<Record<string, string>>,
  cwd: string,
) => { readonly status: number | null; readonly stdout: string; readonly stderr: string }

const nodeRun: RunCommand = (command, args, env, cwd) => {
  const result = spawnCommandSync(command, args, {
    cwd,
    env: { ...process.env, ...env },
    maxBuffer: 64 * 1024 * 1024,
  })
  return { status: result.status, stdout: result.stdout, stderr: result.stderr }
}

/**
 * 共有の target から、この worktree の workspace メンバーの成果物を消す。失敗したら ok: false と理由を返す
 * （呼び出し側は共有をやめて worktree の target/ を使う）。
 */
export const cleanWorkspaceMembers = (
  targetDir: string,
  cwd: string,
  run: RunCommand = nodeRun,
): { readonly ok: boolean; readonly note: string } => {
  const env = { CARGO_TARGET_DIR: targetDir }
  const metadata = run('cargo', ['metadata', '--format-version', '1', '--no-deps'], env, cwd)
  if (metadata.status !== 0) {
    return { ok: false, note: `cargo metadata が失敗した: ${metadata.stderr.trim().split('\n').at(-1) ?? ''}` }
  }
  let members: readonly string[]
  try {
    members = parseMemberNames(metadata.stdout)
  } catch {
    return { ok: false, note: 'cargo metadata の出力を読めない' }
  }
  const rustc = run('rustc', ['-vV'], env, cwd)
  if (rustc.status !== 0) {
    return { ok: false, note: `rustc -vV が失敗した: ${rustc.stderr.trim().split('\n').at(-1) ?? ''}` }
  }
  const hostTarget = parseHostTarget(rustc.stdout)
  if (hostTarget === undefined) {
    return { ok: false, note: 'rustc -vV の出力から host を読めない' }
  }
  for (const args of cleanArgs(members, hostTarget)) {
    const result = run('cargo', args, env, cwd)
    if (result.status !== 0) {
      return { ok: false, note: `cargo ${args.join(' ')} が失敗した: ${result.stderr.trim().split('\n').at(-1) ?? ''}` }
    }
  }
  return { ok: true, note: `workspace メンバー ${String(members.length)} 個の成果物を消してから使う` }
}
