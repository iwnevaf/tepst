// 初版: Claude Code / Opus 5.5 / 2026-12-04 (#503)

import type { AssetStoreHandle, PlatformApi, StoredAsset, TepstDocument } from '@tepst/platform'

/**
 * 組版（`check`）で読んだアセットの一覧を返す。組版に失敗したとき・書かれた内容の一部を枠にして組まなかったとき
 * （`CheckResult.usedAssets` が無いとき。03 §3）は `undefined`
 */
export type CheckUsedAssets = (
  document: TepstDocument,
  assets: AssetStoreHandle,
) => Promise<readonly string[] | undefined>

/** 使っていない画像を探した結果 */
export type UnusedImagesSearch =
  | { readonly status: 'none' }
  /** 組版に失敗したか、文書に誤りがあり、組版で読む画像を確かめられなかった */
  | { readonly status: 'notChecked' }
  | { readonly status: 'found'; readonly assets: readonly StoredAsset[] }

/** 保存の前に印を確かめ直した結果 */
export type KeptImages =
  /** 印のある画像は無い・全部の印を外した（使い始めた） */
  | 'none'
  /** 使っていない画像の印が残っている */
  | 'marked'
  /** 組版で確かめられなかったので、全部の印を外した（削除しなかった） */
  | 'ignored'

type ImagePlatform = Pick<PlatformApi, 'listAssets' | 'setAssetsExcluded'>

/** 文書の JSON の文字列の中身を、入れ子の値も含めて全部たどる */
const collectStrings = (value: unknown, strings: string[]): void => {
  if (typeof value === 'string') {
    strings.push(value)
  } else if (Array.isArray(value)) {
    for (const item of value) collectStrings(item, strings)
  } else if (typeof value === 'object' && value !== null) {
    for (const item of Object.values(value)) collectStrings(item, strings)
  }
}

/**
 * `ids` のうち、文書の JSON のどこかの文字列に現れるもの（#503）。
 *
 * 図の `asset` のほか、`RawTypst` のソース・編集できない atom・未知のノードの中の文字列も見る。組版で評価されない
 * 参照（`#if false [#image("/assets/a.png")]` など）も使用中とみなし、切り替えたときに画像が消えないようにする
 * （エージェント決定 / 2026-12-04 / #503）。文字列を組み立てたパス・エスケープや `.`・`..` を含む書き方は、評価されたときだけ組版で読んだ一覧（`usedAssets`）で拾う。
 * 本文の文字に同じ名前を書いても使用中になるが、画像を残すだけで失うものは無い
 */
export const referencedAssetIds = (document: TepstDocument, ids: readonly string[]): ReadonlySet<string> => {
  const strings: string[] = []
  collectStrings(document, strings)
  return new Set(ids.filter((id) => strings.some((text) => text.includes(id))))
}

/**
 * 置き場の、開いたときからの画像のうち、使っていないもの（印の無いもの）を探す（#503）。
 * 使っている = 文書の JSON の文字列に現れる（図を含む）か、組版で読んだ
 */
export const findUnusedImages = async (
  platform: ImagePlatform,
  checkUsedAssets: CheckUsedAssets,
  document: TepstDocument,
  assets: AssetStoreHandle,
): Promise<UnusedImagesSearch> => {
  const listed = (await platform.listAssets(assets)).filter((asset) => !asset.excluded)
  const referenced = referencedAssetIds(
    document,
    listed.map((asset) => asset.id),
  )
  const candidates = listed.filter((asset) => !referenced.has(asset.id))
  if (candidates.length === 0) return { status: 'none' }
  const used = await checkUsedAssets(document, assets)
  if (used === undefined) return { status: 'notChecked' }
  const usedIds = new Set(used)
  const unused = candidates.filter((asset) => !usedIds.has(asset.id))
  return unused.length === 0 ? { status: 'none' } : { status: 'found', assets: unused }
}

/**
 * 保存の前に、印のある画像のうち、今の文書が使うものの印を外す（#503 の手順 4）。
 * 印を付けた後の Undo・貼り付け・`RawTypst` の編集で使い始めた画像を、保存で落とさないためである。
 * 組版で確かめられなければ、全部の印を外す。印を外せなければ（`setAssetsExcluded` の失敗）投げ、保存させない
 */
export const keepUsedImages = async (
  platform: ImagePlatform,
  checkUsedAssets: CheckUsedAssets,
  document: TepstDocument,
  assets: AssetStoreHandle,
): Promise<KeptImages> => {
  const marked = (await platform.listAssets(assets)).filter((asset) => asset.excluded).map((asset) => asset.id)
  if (marked.length === 0) return 'none'
  const used = await checkUsedAssets(document, assets)
  if (used === undefined) {
    await platform.setAssetsExcluded(assets, marked, false)
    return 'ignored'
  }
  const usedIds = new Set(used)
  const referenced = referencedAssetIds(document, marked)
  const kept = marked.filter((id) => usedIds.has(id) || referenced.has(id))
  if (kept.length > 0) await platform.setAssetsExcluded(assets, kept, false)
  return kept.length === marked.length ? 'none' : 'marked'
}
