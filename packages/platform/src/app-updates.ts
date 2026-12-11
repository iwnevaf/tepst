// 初版: Codex / GPT-6.2 Sol / 2026-12-10 (#139)

// 配布で使う X.Y.Z と X.Y.Z-alpha.N だけを比べる（07 §4.3）。正式版は同じ X.Y.Z のアルファ版より新しい。
const VERSION_PATTERN = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-alpha\.(0|[1-9]\d*))?$/u
const PAGE_SIZE = 100

const versionParts = (version: string): readonly number[] | null => {
  const match = VERSION_PATTERN.exec(version)
  if (match === null) return null
  const parts = [Number(match[1]), Number(match[2]), Number(match[3])]
  if (match[4] !== undefined) parts.push(Number(match[4]))
  if (!parts.every(Number.isSafeInteger)) return null
  if (match[4] === undefined) parts.push(Infinity)
  return parts
}

const isNewer = (candidate: readonly number[], current: readonly number[]): boolean => {
  const difference = candidate.findIndex((part, index) => part !== current[index])
  return difference !== -1 && (candidate[difference] ?? 0) > (current[difference] ?? 0)
}

const publishedVersion = (release: unknown): string | null => {
  if (typeof release !== 'object' || release === null || !('draft' in release) || release.draft !== false) return null
  if (!('tag_name' in release) || typeof release.tag_name !== 'string' || !release.tag_name.startsWith('v')) return null
  return release.tag_name.slice(1)
}

/** 公開済みの Release 一覧から、現在より新しい版を探す。版の比較は取得後に行う。 */
export const findAppUpdate = async (
  endpoint: string,
  currentVersion: string,
  signal: AbortSignal,
): Promise<string | null> => {
  let newestParts = versionParts(currentVersion)
  if (newestParts === null) return null
  const isCurrentStable = newestParts[3] === Infinity
  let newest: string | null = null
  const url = new URL(endpoint)
  url.searchParams.set('per_page', String(PAGE_SIZE))

  for (let page = 1; ; page += 1) {
    url.searchParams.set('page', String(page))
    // リポジトリの移管などでリダイレクトされても、同じ API の応答なら使う。
    const response = await fetch(url, {
      signal,
      credentials: 'omit',
      redirect: 'follow',
      referrerPolicy: 'no-referrer',
    })
    if (!response.ok || (response.redirected && new URL(response.url).origin !== url.origin)) return null
    const data: unknown = await response.json()
    if (!Array.isArray(data)) return null
    for (const release of data as readonly unknown[]) {
      const version = publishedVersion(release)
      if (version === null) continue
      const parts = versionParts(version)
      if (parts !== null && (!isCurrentStable || parts[3] === Infinity) && isNewer(parts, newestParts)) {
        newest = version
        newestParts = parts
      }
    }
    if (data.length < PAGE_SIZE) return newest
  }
}
