// 初版: Claude Code / Opus 5.5 / 2026-12-02 (#489)

import type { DocStore } from '@tepst/editor-core'
import type { AssetStoreHandle, PickedAsset, PlatformApi } from '@tepst/platform'

/** 今の文書の画像の置き場（04 §2.1）。待つ間に文書が替わったら、結果を新しい文書に入れない */
export interface DocumentAssets {
  /** 今の文書の置き場を返す。無ければ作る。待つ間に文書が替わったら `null` */
  readonly ensure: () => Promise<AssetStoreHandle | null>
  /** ダイアログで選んだ画像を取り込む。キャンセルされたか、待つ間に文書が替わったら `null` */
  readonly pickImage: () => Promise<PickedAsset | null>
  /** 画像のバイト列を取り込む。待つ間に文書が替わったら `null` */
  readonly importImage: (data: Uint8Array<ArrayBuffer>) => Promise<PickedAsset | null>
}

type AssetPlatform = Pick<PlatformApi, 'createAssetStore' | 'pickImage' | 'importImage'>

/** `onStoreChange` は、今の文書に置き場を結び付ける直前に呼ぶ（組版のセッションを開き直すため） */
export const createDocumentAssets = (
  platform: AssetPlatform,
  docStore: DocStore,
  onStoreChange: () => void,
): DocumentAssets => {
  // 文書を読み込むたびに進める。文書ごとの待ちを、次の文書と混ぜない
  let generation = 0
  /** 今の文書の置き場を作っている途中の処理。文書に結び付けるまで残し、重なった要求で共有する */
  let creating: { promise: Promise<AssetStoreHandle | null> } | undefined
  docStore.subscribe((info) => {
    if (info !== 'load') return
    generation += 1
    creating = undefined
  })

  /** 待つ間に文書が替わったら、成功も失敗も `null` にする（前の文書の失敗を、新しい文書の画面に出さない） */
  const forCurrentDocument = async <T>(run: () => Promise<T>): Promise<T | null> => {
    const requested = generation
    try {
      const result = await run()
      return requested === generation ? result : null
    } catch (error: unknown) {
      if (requested !== generation) return null
      throw error
    }
  }

  /** 置き場を作り、文書が替わっていなければ結び付ける。照合と結び付けを、間に await を挟まずに行う */
  const create = async (requested: number): Promise<AssetStoreHandle | null> => {
    // 同期の例外も、`creating` を登録した後の失敗にする
    await Promise.resolve()
    try {
      const created = await platform.createAssetStore()
      if (requested !== generation) return null
      const current = docStore.getSnapshot().assets
      if (current !== null) return current
      onStoreChange()
      docStore.setAssets(created)
      return created
    } catch (error: unknown) {
      if (requested !== generation) return null
      throw error
    }
  }

  const ensure = (): Promise<AssetStoreHandle | null> => {
    const existing = docStore.getSnapshot().assets
    if (existing !== null) return Promise.resolve(existing)
    // 保存と取り込みが重なっても、1 つの文書に置き場を 2 つ作らない
    if (creating !== undefined) return creating.promise
    const entry = { promise: create(generation) }
    creating = entry
    // 結び付けた後（失敗の後は、次の操作で作り直す）に外す。文書が替わっていれば、もう外れている
    void (async () => {
      try {
        await entry.promise
      } catch {
        // 失敗は呼び出し側に返す
      } finally {
        if (creating === entry) creating = undefined
      }
    })()
    return entry.promise
  }

  const importInto = (run: (store: AssetStoreHandle) => Promise<PickedAsset | null>): Promise<PickedAsset | null> =>
    forCurrentDocument(async () => {
      const store = await ensure()
      return store === null ? null : run(store)
    })

  return {
    ensure,
    pickImage: () => importInto((store) => platform.pickImage(store)),
    importImage: (data) => importInto((store) => platform.importImage(store, data)),
  }
}
