// 初版: Claude Code / Opus 5.5 / 2026-12-05 (#562)
// 公開ツリー（scripts/publish-tree.ts）に、個人の情報や公開しない情報が無いかを NG ワードで確かめる（ADR-0013 の D7・D14、docs/08_testing.md §5.2）。
// 使い方: `pnpm check:privacy [--require-private] [--dir <dir>]`。`pnpm verify:full` の工程 `privacy` でも実行する。
// - 既定では、公開ツリーをメモリの上で作って検査する。`--dir` を付けると、作り済みのディレクトリ（公開リポジトリに出すもの）を検査する。
// - private/ が無ければ、理由を出してスキップする（終了コード 0。公開リポジトリでスクリプトを動かしても失敗しないため。D14）。
//   `--require-private` を付けると、private/ が無いときは失敗にする（公開用のワークフローで使う。D12・D14）。
// 終了コード: 0 = 見つからない（またはスキップ）、1 = 見つかった、2 = 使い方の誤り・private/ が要るのに無い・設定の誤り（一覧が無い・空・正規表現の誤り、許可リストなどが無い）。

import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { join, relative, resolve, sep } from 'node:path'
import { pathToFileURL } from 'node:url'

import { buildTreeFromRepo, isBinary, OUT_MARKER, PRIVATE_DIR, type TreeEntry } from './publish-tree.ts'

/** NG ワードの一覧 */
export const NG_WORDS = `${PRIVATE_DIR}/ng-words.txt`

/** private/ が無いときのスキップの理由。verify:local の要約にも出す */
export const SKIP_NOTE = 'private/ が無い（公開版のため。NG ワードの一覧は開発リポジトリにだけある）'

export interface NgWord {
  /** 一覧に書いたとおりの行（見つかったときに出す） */
  readonly label: string
  readonly pattern: RegExp
}

export interface NgList {
  readonly words: readonly NgWord[]
  /** 見つけても数えない文字列（`allow:` の行） */
  readonly allowed: readonly string[]
}

export interface Finding {
  readonly path: string
  /** 行番号（1 から）。0 はファイルのパスで見つかったもの */
  readonly line: number
  readonly label: string
}

const escapeRegExp = (text: string): string => text.replaceAll(/[.*+?^${}()|[\]\\]/g, String.raw`\$&`)

/**
 * NG ワードの一覧を読む。1 行に 1 つ。`#` で始まる行と空行は無視する。
 * - そのまま書いた行は、大文字と小文字を区別せずに含むかを見る。
 * - `re:` で始めると正規表現（大文字と小文字を区別しない）。
 * - `allow:` で始めると、NG ワードに当たっても数えない文字列（例: 一般的なメールアドレスの正規表現に当たる、公開してよいアドレス）。
 */
export const parseNgWords = (text: string): NgList => {
  const words: NgWord[] = []
  const allowed: string[] = []
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim()
    if (line === '' || line.startsWith('#')) {
      continue
    }
    if (line.startsWith('allow:')) {
      allowed.push(line.slice('allow:'.length))
    } else if (line.startsWith('re:')) {
      words.push({ label: line, pattern: new RegExp(line.slice('re:'.length), 'iu') })
    } else {
      words.push({ label: line, pattern: new RegExp(escapeRegExp(line), 'iu') })
    }
  }
  return { words, allowed }
}

/** allow の文字列を、同じ長さの空白に置き換える（前後の語が繋がって新しく当たらないように） */
const maskAllowed = (text: string, allowed: readonly string[]): string =>
  allowed.reduce(
    (masked, word) => masked.replaceAll(new RegExp(escapeRegExp(word), 'giu'), (hit) => ' '.repeat(hit.length)),
    text,
  )

/** 1 つの文字列で当たった NG ワード */
const hits = (text: string, list: NgList): readonly NgWord[] => {
  const masked = maskAllowed(text, list.allowed)
  return list.words.filter((word) => word.pattern.test(masked))
}

/** 公開ツリーを検査する。バイナリは中身を見ず、パスだけを見る */
export const scanTree = (entries: readonly TreeEntry[], list: NgList): readonly Finding[] => {
  const findings: Finding[] = []
  for (const entry of entries) {
    for (const word of hits(entry.path, list)) {
      findings.push({ path: entry.path, line: 0, label: word.label })
    }
    if (isBinary(entry.data)) {
      continue
    }
    for (const [index, text] of entry.data.toString('utf8').split('\n').entries()) {
      for (const word of hits(text, list)) {
        findings.push({ path: entry.path, line: index + 1, label: word.label })
      }
    }
  }
  return findings
}

/**
 * 作り済みのディレクトリを、公開ツリーとして読む（目印のファイルと `.git/` は除く。公開リポジトリのクローンに写してから
 * 検査しても、Git の管理用のファイルで落ちないため。#571 のレビュー）
 */
export const readDir = (dir: string): readonly TreeEntry[] => {
  const walk = (current: string): readonly string[] =>
    readdirSync(current, { withFileTypes: true })
      .filter((entry) => entry.name !== '.git')
      .flatMap((entry) => (entry.isDirectory() ? walk(join(current, entry.name)) : [join(current, entry.name)]))
  return walk(dir)
    .map((file) => relative(dir, file).split(sep).join('/'))
    .filter((path) => path !== OUT_MARKER)
    .map((path) => ({ path, source: path, data: readFileSync(join(dir, path)) }))
}

/** 見つかったものの行。`パス:行: NG ワード` */
export const formatFinding = (finding: Finding): string =>
  `${finding.path}${finding.line === 0 ? '（パス）' : `:${String(finding.line)}`}: ${finding.label}`

export interface CheckOptions {
  readonly requirePrivate: boolean
  readonly dir: string | undefined
}

export const parseCheckArgs = (argv: readonly string[]): CheckOptions => {
  let options: CheckOptions = { requirePrivate: false, dir: undefined }
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index]
    if (arg === '--require-private') {
      options = { ...options, requirePrivate: true }
    } else if (arg === '--dir') {
      const value = argv[index + 1]
      if (value === undefined || value === '') {
        throw new Error('--dir には検査するディレクトリが要る')
      }
      options = { ...options, dir: value }
      index += 1
    } else {
      throw new Error(`未知の引数です: ${String(arg)}`)
    }
  }
  return options
}

/** 検査を実行し、終了コードを返す。出力は log に渡す */
export const runCheck = (root: string, options: CheckOptions, log: (line: string) => void): number => {
  if (!existsSync(join(root, PRIVATE_DIR))) {
    if (options.requirePrivate) {
      log(`失敗: ${SKIP_NOTE}。--require-private を指定したので、検査を省けない`)
      return 2
    }
    log(`スキップ: ${SKIP_NOTE}`)
    return 0
  }
  const listPath = join(root, NG_WORDS)
  if (!existsSync(listPath)) {
    log(`失敗: ${NG_WORDS} がありません`)
    return 2
  }
  // 一覧の正規表現の誤り・許可リストや dev-repo.txt が無いときは、「見つかった」（1）と区別して 2 にする（#571 のレビュー）
  let list: NgList
  let entries: readonly TreeEntry[]
  try {
    list = parseNgWords(readFileSync(listPath, 'utf8'))
    entries = options.dir === undefined ? buildTreeFromRepo(root) : readDir(resolve(root, options.dir))
  } catch (error) {
    log(`失敗: ${error instanceof Error ? error.message : String(error)}`)
    return 2
  }
  if (list.words.length === 0) {
    log(`失敗: ${NG_WORDS} に NG ワードが 1 つも無い（検査が空振りする）`)
    return 2
  }
  const findings = scanTree(entries, list)
  const target = options.dir === undefined ? '公開ツリー' : options.dir
  if (findings.length === 0) {
    log(
      `OK: ${target}（${String(entries.length)} ファイル）に NG ワード（${String(list.words.length)} 件）は見つからない`,
    )
    return 0
  }
  for (const finding of findings) {
    log(formatFinding(finding))
  }
  const files = new Set(findings.map((finding) => finding.path)).size
  log(`NG: ${target} の ${String(files)} ファイルで ${String(findings.length)} 箇所に NG ワードが見つかった`)
  return 1
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  let options: CheckOptions
  try {
    options = parseCheckArgs(process.argv.slice(2))
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error))
    process.exit(2)
  }
  process.exitCode = runCheck(process.cwd(), options, (line) => {
    console.log(line)
  })
}
