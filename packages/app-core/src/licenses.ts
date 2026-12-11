// 初版: Antigravity / Gemini 4 Neon / 2026-11-26 (#147)

/** Tepst 本体のライセンス情報 */
export interface AppLicenseInfo {
  readonly name: string
  readonly license: string
  readonly copyright: string
  readonly licenseTextId: string
}

/** 依存・同梱フォント 1 件分のライセンス情報 */
export interface LicenseEntry {
  readonly name: string
  readonly version: string
  readonly license: string
  readonly copyright?: string
  readonly authors?: string
  readonly repository?: string
  readonly licenseTextIds: readonly string[]
}

/** 第三者ライセンス一覧（`scripts/gen-licenses.ts` が生成する JSON の形。07 §4） */
export interface ThirdPartyLicenses {
  readonly app: AppLicenseInfo
  readonly fonts: readonly LicenseEntry[]
  readonly rust: readonly LicenseEntry[]
  readonly npm: readonly LicenseEntry[]
  readonly licenseTexts: Readonly<Record<string, string>>
}

let cached: Promise<ThirdPartyLicenses> | undefined

const fetchThirdPartyLicenses = async (): Promise<ThirdPartyLicenses> => {
  try {
    const module = await import('./licenses/third-party-licenses.json')
    return module.default
  } catch (error: unknown) {
    cached = undefined
    throw error
  }
}

/** 第三者ライセンス一覧を遅延読み込みし、読み込み済みの結果を再利用する */
export const loadThirdPartyLicenses = (): Promise<ThirdPartyLicenses> => {
  cached ??= fetchThirdPartyLicenses()
  return cached
}
