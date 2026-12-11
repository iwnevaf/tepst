// 初版: Claude Code / Opus 5.5 / 2026-12-05 (#562)
// 開発リポジトリから、公開リポジトリに出す形（公開ツリー）を作る（ADR-0013 の D3・D13、docs/07_build_and_release.md §4.4）。
// 使い方: `pnpm publish:tree [--out <dir>]`（既定の出力先は target/publish-tree）。秘匿情報の検査は scripts/verify-privacy.ts。
// - 公開するファイルは、Git が追跡しているファイルのうち、private/publish-allow.txt の許可リストに当たるもの。
// - publish/ の下のファイル（公開リポジトリだけで使う README など）は、公開ツリーの直下に写す（同じ名前は publish/ を優先する）。
// - 開発リポジトリの Issue・PR への URL と、Markdown の地の文の素の `#N` を「（開発リポジトリ#N）」に変える（D6・D13）。
//   開発リポジトリの URL は private/dev-repo.txt に置く（このスクリプトも公開するので、開発リポジトリの名前を書かない）。
// private/ は公開しない（D7）。private/ が無い環境（公開リポジトリ）では、公開ツリーを作れない（許可リストが無いため）。

import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'

/** 公開しない情報を置くディレクトリ（D7）。リポジトリのルートからの相対 */
export const PRIVATE_DIR = 'private'
/** 公開リポジトリだけで使うファイルを置くディレクトリ（D3）。中身は公開ツリーの直下に写す */
export const PUBLISH_DIR = 'publish'
/** 公開するパスの許可リスト */
export const ALLOW_LIST = `${PRIVATE_DIR}/publish-allow.txt`
/** 開発リポジトリの GitHub の URL（Issue・PR のリンクを変える対象。`https://github.com/<owner>/<repo>`）を書いたファイル */
export const DEV_REPO_FILE = `${PRIVATE_DIR}/dev-repo.txt`
/** 公開するときに取り除く・置き換える設定行の一覧 */
const LINE_EDITS_FILE = `${PRIVATE_DIR}/publish-line-edits.txt`
/** 出力先のディレクトリに置く目印。目印の無い既存のディレクトリは消さない（誤って別のディレクトリを消さないため） */
export const OUT_MARKER = '.tepst-publish-tree'
/** 出力先の既定 */
export const DEFAULT_OUT = 'target/publish-tree'

/** 公開ツリーの 1 ファイル */
export interface TreeEntry {
  /** 公開ツリーの中のパス（`/` 区切り） */
  readonly path: string
  /** 開発リポジトリの中のパス（publish/ から写したものは publish/ の下） */
  readonly source: string
  readonly data: Buffer
}

interface AllowRule {
  readonly isNegated: boolean
  readonly pattern: RegExp
}

const escapeRegExp = (text: string): string => text.replaceAll(/[.+?^${}()|[\]\\]/g, String.raw`\$&`)

/** glob（`**` は `/` をまたぐ、`*` はまたがない）を正規表現にする。末尾が `/` ならディレクトリの下全部 */
const globToRegExp = (glob: string): RegExp => {
  const body = glob.endsWith('/') ? `${glob}**` : glob
  const source = body
    .split('**')
    .map((part) => part.split('*').map(escapeRegExp).join('[^/]*'))
    .join('.*')
  return new RegExp(`^${source}$`)
}

/**
 * 許可リストを読む。1 行に 1 つのパス（リポジトリのルートからの相対、`/` 区切り）。`#` で始まる行と空行は無視する。
 * 末尾が `/` ならディレクトリの下全部、`*`・`**` の glob も書ける。`!` で始めると除外する。後に書いた行を優先する（.gitignore と同じ）。
 */
export const parseAllowList = (text: string): readonly AllowRule[] =>
  text
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line !== '' && !line.startsWith('#'))
    .map((line) => {
      const isNegated = line.startsWith('!')
      return { isNegated, pattern: globToRegExp(isNegated ? line.slice(1) : line) }
    })

/** 許可リストで公開するか。どの行にも当たらなければ公開しない */
export const isAllowed = (path: string, rules: readonly AllowRule[]): boolean => {
  let isMatched = false
  for (const rule of rules) {
    if (rule.pattern.test(path)) {
      isMatched = !rule.isNegated
    }
  }
  return isMatched
}

/** 変換後の書き方（D6）。括弧の中に書くときは括弧を付けない */
const devRef = (num: string, isInParens: boolean): string =>
  isInParens ? `開発リポジトリ#${num}` : `（開発リポジトリ#${num}）`

/** 開発リポジトリ（repo は `https://github.com/<owner>/<repo>`）の Issue・PR の URL の正規表現。番号を 1 つ目のグループに取る */
// 番号（とアンカー）の後に `/` や英数字が続く URL（`/pull/N/files` など）は変えない。リポジトリの名前が残るので、検査で見つかる
const devUrl = (repo: string): string => `${escapeRegExp(repo)}/(?:issues|pull)/(\\d+)(?:#[\\w-]*)?(?![\\w/])`

/**
 * Markdown 以外のテキストの変換: 開発リポジトリの Issue・PR の URL を「（開発リポジトリ#N）」に変える。
 * 素の `#N` は、コードの中では他の意味（Rust の属性、CSS の色など）と区別できないので変えない。
 */
export const convertUrls = (text: string, repo: string): string =>
  text.replaceAll(new RegExp(devUrl(repo), 'g'), (_whole, num: string) => devRef(num, false))

/** 行の position より前で、閉じていない括弧（`(`・`（`）があるか。isSkipped の位置（インラインコードの中）の文字は数えない */
const isInParens = (line: string, position: number, isSkipped: (offset: number) => boolean = () => false): boolean => {
  let depth = 0
  // 位置は UTF-16 の単位（正規表現の index と同じ）で数える。括弧はどれも BMP の文字なので、charAt で足りる
  for (let offset = 0; offset < position; offset += 1) {
    const char = line.charAt(offset)
    if (isSkipped(offset)) {
      continue
    }
    if (char === '(' || char === '（') {
      depth += 1
    } else if ((char === ')' || char === '）') && depth > 0) {
      depth -= 1
    }
  }
  return depth > 0
}

/**
 * 1 行の変換。次の 3 つを 1 回の走査で置き換える（括弧の深さは、置き換える前の行全体で数える）。インラインコード（`` `...` ``）の中は変えない。
 * 1. リンク [文字](開発リポジトリの URL): 文字が `#N` か URL そのものなら置き換え、それ以外は文字の後に付ける。
 *    行き先が開発リポジトリでないリンク（他のリポジトリの PR・文書の中の節など）は、文字の `#N` も含めてそのまま残す。
 *    対象はインラインの形（題は `"…"` だけ）で、文字にバッククォートを含まないもの（インラインコードの中の閉じていない `[` から
 *    コードの外まで一致を伸ばし、間の素の `#N` を残さないため）。参照の形・HTML の `<a>` などは、文字の `#N` を 3. で変える。
 *    開発リポジトリの URL の変形（`www.` 付き・リポジトリの直下など）も「開発リポジトリでない」とみなすが、URL が残るので検査で見つかる。
 *    行き先が開発リポジトリで、番号の後に続きのある URL（`/pull/N/files` など）のリンクは、これに当たらず、文字の `#N` を 3. で変える。
 * 2. 素の URL（山括弧で囲んだものも含む）。
 * 3. 素の `#N`。直前が英数字・`&`（文字参照）・`#`・`/`、直前が「開発リポジトリ」（変換済み）、同じ文書のアンカー（`](#N…`・`href="#N…`）、
 *    直後が英数字・`-`（`#53-範囲` のような見出しのアンカー）のものは除く。
 */
const convertLine = (line: string, repo: string): string => {
  const codes = [...line.matchAll(/`+[^`]*`+/g)].map((match) => [match.index, match.index + match[0].length])
  const isInCode = (offset: number): boolean => codes.some(([start = 0, end = 0]) => offset >= start && offset < end)
  const url = devUrl(repo)
  const pattern = new RegExp(
    `\\[([^\\]]*)\\]\\(${url}\\)|\\[[^\\]\`]*\\]\\((?!${escapeRegExp(repo)}/)[^)\\s]*(?:\\s+"[^"]*")?\\)|<?${url}>?|(?<![\\w&#/]|開発リポジトリ|\\]\\(|href=["'])#(\\d+)(?![\\w-])`,
    'g',
  )
  return line.replaceAll(
    pattern,
    (
      whole: string,
      text: string | undefined,
      linkNum: string | undefined,
      urlNum: string | undefined,
      hashNum: string | undefined,
      offset: number,
    ) => {
      // 番号のグループがどれも無いのは、行き先が開発リポジトリでないリンク。文字の `#N` も含めてそのまま残す
      if (isInCode(offset) || (linkNum === undefined && urlNum === undefined && hashNum === undefined)) {
        return whole
      }
      const isNested = isInParens(line, offset, isInCode)
      if (linkNum !== undefined) {
        const label = text ?? ''
        return label === `#${linkNum}` || label.startsWith(repo)
          ? devRef(linkNum, isNested)
          : `${label}${devRef(linkNum, false)}`
      }
      return devRef(urlNum ?? hashNum ?? '', isNested)
    },
  )
}

/** 参照の形のリンクの定義（`[ラベル]: URL`）で、行き先が開発リポジトリの Issue・PR のものか */
const isDevRefDefinition = (line: string, repo: string): boolean =>
  new RegExp(`^\\s{0,3}\\[[^\\]]+\\]:\\s*<?${devUrl(repo)}>?(?:\\s+["'(].*)?\\s*$`).test(line)

/**
 * Markdown の変換（D13）: 開発リポジトリの Issue・PR へのリンクと URL、地の文の素の `#N` を「（開発リポジトリ#N）」に変える。
 * フェンスのコードブロックとインラインコードの中は変えない。閉じていない括弧の中では、括弧を重ねない。
 * 行き先が開発リポジトリの Issue・PR である参照の形のリンクの定義（`[#5]: URL`）の行は消す（行き先を公開しないため）。
 */
export const convertMarkdown = (text: string, repo: string): string => {
  let fence: string | undefined
  const out: string[] = []
  for (const line of text.split('\n')) {
    const marker = /^\s*(`{3,}|~{3,})/.exec(line)?.[1]
    if (marker !== undefined) {
      if (fence === undefined) {
        fence = marker
      } else if (marker.startsWith(fence)) {
        fence = undefined
      }
      out.push(line)
    } else if (fence !== undefined) {
      out.push(line)
    } else if (!isDevRefDefinition(line, repo)) {
      out.push(convertLine(line, repo))
    }
  }
  return out.join('\n')
}

/** バイナリか（先頭 8 KiB に NUL がある） */
export const isBinary = (data: Buffer): boolean => data.subarray(0, 8192).includes(0)

/**
 * Markdown の変換をしないファイル: fixtures（テストの入力と期待値。変えるとテストが壊れる）。
 * URL の変換はする（fixtures に開発リポジトリの URL を書く理由は無い。書いてあれば検査で分かる）
 */
const keepsHashRefs = (path: string): boolean => path.startsWith('fixtures/')

/** 1 ファイルの変換。テキストでなければそのまま */
export const convertFile = (path: string, data: Buffer, repo: string): Buffer => {
  if (isBinary(data)) {
    return data
  }
  const text = data.toString('utf8')
  const converted = path.endsWith('.md') && !keepsHashRefs(path) ? convertMarkdown(text, repo) : convertUrls(text, repo)
  return converted === text ? data : Buffer.from(converted, 'utf8')
}

/** Git が追跡しているファイル（作業ツリーに無いものを除く） */
export const trackedFiles = (root: string): readonly string[] => {
  const result = spawnSync('git', ['ls-files', '-z'], { cwd: root, encoding: 'utf8' })
  if (result.status !== 0) {
    throw new Error(`git ls-files に失敗しました: ${result.stderr}`)
  }
  return result.stdout
    .split('\0')
    .filter((path) => path !== '')
    .filter((path) => existsSync(join(root, path)))
}

/**
 * 公開ツリーを作る（ファイルには書かない）。files は Git が追跡しているファイル、allowText は許可リストの中身。
 * private/ は許可リストに書いても出さない。publish/ の下は許可リストによらず出し、直下に写す。
 */
export const buildTree = (
  files: readonly string[],
  allowText: string,
  read: (path: string) => Buffer,
  repo: string,
): readonly TreeEntry[] => {
  const rules = parseAllowList(allowText)
  const entries = new Map<string, TreeEntry>()
  for (const path of files) {
    if (path.startsWith(`${PRIVATE_DIR}/`) || path.startsWith(`${PUBLISH_DIR}/`) || !isAllowed(path, rules)) {
      continue
    }
    entries.set(path, { path, source: path, data: convertFile(path, read(path), repo) })
  }
  for (const source of files.filter((path) => path.startsWith(`${PUBLISH_DIR}/`))) {
    const path = source.slice(PUBLISH_DIR.length + 1)
    entries.set(path, { path, source, data: convertFile(path, read(source), repo) })
  }
  return [...entries.values()].toSorted((a, b) => a.path.localeCompare(b.path))
}

/** 設定のファイル（private/ の下）を読む。無ければ例外 */
const readConfig = (root: string, path: string): string => {
  const full = join(root, path)
  if (!existsSync(full)) {
    throw new Error(`${path} がありません（公開ツリーは開発リポジトリでだけ作れる）`)
  }
  return readFileSync(full, 'utf8')
}

/** private/dev-repo.txt から開発リポジトリの URL を読む（`#` の行と空行を除いた最初の行。末尾の `/` は除く） */
export const parseDevRepo = (text: string): string => {
  const line = text
    .split(/\r?\n/)
    .map((item) => item.trim())
    .find((item) => item !== '' && !item.startsWith('#'))
  if (line === undefined || !/^https:\/\/github\.com\/[\w.-]+\/[\w.-]+\/?$/.test(line)) {
    throw new Error(`${DEV_REPO_FILE} に開発リポジトリの URL（https://github.com/<owner>/<repo>）が無い`)
  }
  return line.replace(/\/$/, '')
}

/** 公開ツリーにだけ行の変更を当てる。行の不足・重複を検出して、設定の変更で除去が漏れるのを防ぐ */
export const applyLineEdits = (tree: readonly TreeEntry[], text: string): readonly TreeEntry[] => {
  const files = new Map(tree.map((entry) => [entry.path, entry]))
  let hasRule = false
  for (const [index, rule] of text.split(/\r?\n/).entries()) {
    if (rule.trim() === '' || rule.startsWith('#')) continue
    hasRule = true
    const [path, before, after, extra] = rule.split('\t')
    const entry = path === undefined ? undefined : files.get(path)
    const location = `${LINE_EDITS_FILE}:${String(index + 1)}`
    if (
      entry === undefined ||
      before === undefined ||
      before.trim() === '' ||
      extra !== undefined ||
      isBinary(entry.data)
    ) {
      throw new Error(`${location} の公開先または行の指定が不正です`)
    }
    const lines = entry.data.toString('utf8').split(/\r?\n/)
    const line = lines.indexOf(before)
    if (line === -1 || line !== lines.lastIndexOf(before)) {
      throw new Error(`${location} の指定は ${entry.path} 内の 1 行に一致する必要があります`)
    }
    lines.splice(line, 1, ...(after === undefined ? [] : [after]))
    files.set(entry.path, { ...entry, data: Buffer.from(lines.join('\n')) })
  }
  if (!hasRule) throw new Error(`${LINE_EDITS_FILE} に行の指定がありません`)
  return [...files.values()]
}

/** リポジトリから公開ツリーを作る。必要な設定が欠けていれば例外 */
export const buildTreeFromRepo = (root: string): readonly TreeEntry[] => {
  const allowText = readConfig(root, ALLOW_LIST)
  const repo = parseDevRepo(readConfig(root, DEV_REPO_FILE))
  const lineEdits = readConfig(root, LINE_EDITS_FILE)
  const tree = buildTree(trackedFiles(root), allowText, (path) => readFileSync(join(root, path)), repo)
  return applyLineEdits(tree, lineEdits)
}

/** 公開ツリーを out に書く。out が目印の無い空でないディレクトリなら、消さずに例外にする */
export const writeTree = (entries: readonly TreeEntry[], out: string): void => {
  if (existsSync(out)) {
    if (!existsSync(join(out, OUT_MARKER)) && readdirSync(out).length > 0) {
      throw new Error(`${out} は公開ツリーの出力先ではありません（${OUT_MARKER} が無い）。別の出力先を指定してください`)
    }
    rmSync(out, { recursive: true, force: true })
  }
  mkdirSync(out, { recursive: true })
  writeFileSync(join(out, OUT_MARKER), '')
  for (const entry of entries) {
    const target = join(out, entry.path)
    mkdirSync(dirname(target), { recursive: true })
    writeFileSync(target, entry.data)
  }
}

const main = (): void => {
  const args = process.argv.slice(2)
  const outIndex = args.indexOf('--out')
  const out = resolve(outIndex === -1 ? DEFAULT_OUT : (args[outIndex + 1] ?? ''))
  if (outIndex !== -1 && (args[outIndex + 1] ?? '') === '') {
    console.error('--out には出力先のディレクトリが要る')
    process.exit(2)
  }
  const entries = buildTreeFromRepo(process.cwd())
  writeTree(entries, out)
  console.log(`公開ツリーを作りました: ${out}（${String(entries.length)} ファイル）`)
  console.log('秘匿情報の検査は pnpm check:privacy で行う')
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  main()
}
