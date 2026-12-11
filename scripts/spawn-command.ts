// 初版: Claude Code / Opus 5.5 / 2026-12-08 (#584)
// スクリプトから外部コマンド（pnpm・cargo など）を、引数の配列で起動する共通のヘルパー。
// Windows の pnpm などは .cmd で、Node は .cmd を shell 無しでは起動しない。一方、引数の配列と
// `shell: true` を併用すると、Node は引数をエスケープせずに連結し、DEP0190 の警告を出す。
// そこで、Windows では引数を自前で引用して 1 本のコマンド文字列にし、shell（cmd.exe）に渡す。
// それ以外（Linux・macOS）では shell を使わず、引数の配列をそのまま渡す（docs/08_testing.md §5.2）。

import { spawnSync, type SpawnSyncOptions, type SpawnSyncReturns } from 'node:child_process'

/**
 * 引用しなくても cmd.exe と、起動された側の引数の解析で意味が変わらない文字だけの引数。
 * `=`・`,`・`;` は、バッチが `%1` などで引数を分けるときに区切りとして扱われるので入れない（引用する）。
 */
const SAFE_WINDOWS_ARG = /^[\w\-+.:/\\@]+$/u

/**
 * cmd.exe で安全に引用できない文字。`"` は cmd.exe の引用の状態を反転させて `&` などを露出させ、
 * `%`（環境変数の展開）・`!`（遅延展開）・改行は二重引用符の中でも解釈される。
 */
const UNSAFE_WINDOWS_CHARS = /["%!\r\n\0]/u

/**
 * Windows（cmd.exe 経由）で渡す引数を 1 つ引用する。
 * 二重引用符の中では `&`・`|`・`<`・`>`・`^`・`(`・`)`・空白は cmd.exe にとって文字どおりになる。
 * 閉じる引用符の直前の `\` は、起動された側（MSVCRT の規則）で `\"` と読まれないよう 2 倍にする。
 * 安全に引用できない文字を含むときは、壊れた引数を渡さないよう例外にする。
 */
export const quoteWindowsArg = (arg: string): string => {
  if (UNSAFE_WINDOWS_CHARS.test(arg)) {
    throw new Error(`Windows の cmd.exe に安全に渡せない文字（" % ! 改行）を含む引数です: ${JSON.stringify(arg)}`)
  }
  if (SAFE_WINDOWS_ARG.test(arg)) {
    return arg
  }
  const trailing = /\\+$/u.exec(arg)?.[0] ?? ''
  return `"${arg}${trailing}"`
}

/** Windows で shell（cmd.exe）に渡す 1 本のコマンド文字列を作る */
export const windowsCommandLine = (command: string, args: readonly string[]): string =>
  [command, ...args].map(quoteWindowsArg).join(' ')

/** spawnSync に渡す形。shell を使うときは args を空にし、コマンド文字列 1 本だけを渡す（DEP0190 を避ける） */
export interface SpawnPlan {
  readonly file: string
  readonly args: readonly string[]
  readonly shell: boolean
}

/** プラットフォームごとの起動の仕方を決める（純粋関数。テストで両方の分岐を確かめる） */
export const planSpawn = (
  command: string,
  args: readonly string[],
  platform: NodeJS.Platform = process.platform,
): SpawnPlan =>
  platform === 'win32'
    ? { file: windowsCommandLine(command, args), args: [], shell: true }
    : { file: command, args, shell: false }

/** spawnCommandSync のオプション。shell はこのヘルパーが決め、出力は常に UTF-8 の文字列で受け取る */
export type SpawnCommandOptions = Omit<SpawnSyncOptions, 'shell' | 'encoding'>

/**
 * コマンドを引数の配列で同期実行する。Windows では .cmd（pnpm など）も名前だけで起動できる。
 * stdio を 'inherit'・'ignore' にしたときは、stdout・stderr は null になる（Node の型と同じく、型は string のまま）。
 * Windows で安全に引用できない引数があるときは、例外にせず、spawnSync が起動に失敗したときと同じ形
 * （status が null、error に理由。stderr にも同じ文）で返す。呼び出し元は失敗を値で扱えばよい。
 */
export const spawnCommandSync = (
  command: string,
  args: readonly string[],
  options: SpawnCommandOptions = {},
  platform: NodeJS.Platform = process.platform,
): SpawnSyncReturns<string> => {
  let plan: SpawnPlan
  try {
    plan = planSpawn(command, args, platform)
  } catch (error: unknown) {
    const reason = error instanceof Error ? error : new Error(String(error))
    return { pid: 0, output: [], stdout: '', stderr: reason.message, status: null, signal: null, error: reason }
  }
  const spawnOptions = { ...options, encoding: 'utf8' as const }
  return plan.shell
    ? spawnSync(plan.file, { ...spawnOptions, shell: true })
    : spawnSync(plan.file, plan.args, { ...spawnOptions, shell: false })
}
