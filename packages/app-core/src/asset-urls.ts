// 初版: Claude Code / Opus 5.5 / 2026-12-02 (#490)

import { isAssetImageType } from '@tepst/platform'

import type { AssetUrlLease, AssetUrlSource, DocStore } from '@tepst/editor-core'
import type { AssetImage, PlatformApi, TepstError } from '@tepst/platform'

/**
 * 今の文書の置き場の画像を、エディタの `img` に表示する Blob URL にする（04 §2.1。#486 の 3 の b、#490）。
 *
 * - 同じ画像は 1 つの URL を共有する。読み込み中の要求も共有する。
 * - 最後の借り手が返したとき（図が無くなったとき）、文書が替わったとき、`dispose` のときに URL を解放する。
 *   返した図が Undo で戻ったら、読み直す。
 * - 読み込み中に文書が替わった・全員が返したら、結果を捨てる（URL を作らない）。
 *
 * Blob の `type` は、ネイティブ側が中身で判定した形式（`ASSET_IMAGE_TYPES`）だけにする。
 * SVG の Blob URL はアプリと同じオリジンになるので、`img` の `src` にだけ使う（`a`・`iframe`・`object` などに使わない）。
 */
export interface AssetUrls extends AssetUrlSource {
  /** すべての URL を解放し、以後は貸さない */
  readonly dispose: () => void
}

/** URL の作り方。テストで差し替える */
export interface ObjectUrlApi {
  readonly create: (blob: Blob) => string
  readonly revoke: (url: string) => void
}

const browserObjectUrls: ObjectUrlApi = {
  create: (blob) => URL.createObjectURL(blob),
  revoke: (url) => {
    URL.revokeObjectURL(url)
  },
}

interface Entry {
  /** 借りている数 */
  refs: number
  /** 作った URL。読み込み中・読めなかったときは `undefined` */
  url: string | undefined
  promise: Promise<string | null>
}

/** 本文幅の半分で表示する図を高 DPI で描くための暫定値（03 §6.7） */
const EDITOR_IMAGE_MAX_EDGE = 1024

const NO_URL: AssetUrlLease = {
  url: Promise.resolve(null),
  release: () => undefined,
}

export const createAssetUrls = (
  platform: Pick<PlatformApi, 'readAsset'>,
  docStore: DocStore,
  objectUrls: ObjectUrlApi = browserObjectUrls,
): AssetUrls => {
  const entries = new Map<string, Entry>()
  let isDisposed = false
  /** 貸している URL の置き場。替わったら（文書の読み込み・置き場の結び付け）、前の置き場の URL を捨てる */
  let storeId = docStore.getSnapshot().assets?.id

  const revoke = (entry: Entry): void => {
    if (entry.url !== undefined) objectUrls.revoke(entry.url)
    entry.url = undefined
  }

  const clear = (): void => {
    for (const entry of entries.values()) revoke(entry)
    entries.clear()
  }

  const unsubscribe = docStore.subscribe((info) => {
    const nextStoreId = docStore.getSnapshot().assets?.id
    if (info !== 'load' && nextStoreId === storeId) return
    storeId = nextStoreId
    clear()
  })

  /** まだ貸しているか。全員が返した・文書が替わった・破棄した後なら `false` */
  const isLeased = (id: string, entry: Entry): boolean => !isDisposed && entries.get(id) === entry && entry.refs > 0

  /**
   * 読み終えたとき（成功も失敗も）、貸していなければ結果を捨てて `null` にする。全員が返した直後で解放を待つ
   * エントリは、ここで外す（解放の前に借り直した人が、捨てた結果を受け取らずに読み直すため）
   */
  const discard = (id: string, entry: Entry): null => {
    if (entries.get(id) === entry) entries.delete(id)
    return null
  }

  /** 読み終えたとき、まだ貸している画像なら URL を作る。返された・文書が替わった後なら捨てる */
  const load = async (id: string, entry: Entry, store: string): Promise<string | null> => {
    let image: AssetImage
    try {
      image = await platform.readAsset({ id: store }, id, EDITOR_IMAGE_MAX_EDGE)
    } catch (error: unknown) {
      // 前の文書・返した後の失敗は、借り手に届けない
      if (!isLeased(id, entry)) return discard(id, entry)
      throw error
    }
    if (!isLeased(id, entry)) return discard(id, entry)
    if (!isAssetImageType(image.type)) {
      const error: TepstError = { code: 'INTERNAL', message: '画像の形式が正しくありません' }
      // eslint-disable-next-line @typescript-eslint/only-throw-error -- 境界のエラーは { code, message } で渡す（02 §8 の 8）
      throw error
    }
    const url = objectUrls.create(new Blob([image.data], { type: image.type }))
    entry.url = url
    return url
  }

  const release = (id: string, entry: Entry): void => {
    if (entries.get(id) !== entry) return
    entry.refs -= 1
    if (entry.refs > 0) return
    // 同じ更新の中で図の NodeView を作り直す（外してから付け直す）ときに読み直さないよう、解放を少し待つ
    queueMicrotask(() => {
      if (entry.refs > 0 || entries.get(id) !== entry) return
      entries.delete(id)
      revoke(entry)
    })
  }

  const acquire = (id: string): AssetUrlLease => {
    if (isDisposed || storeId === undefined) return NO_URL
    let entry = entries.get(id)
    if (entry === undefined) {
      const created: Entry = { refs: 0, url: undefined, promise: Promise.resolve(null) }
      entries.set(id, created)
      created.promise = load(id, created, storeId)
      // 全員が返した後の失敗を、未処理の rejection にしない（借り手には reject のまま渡す）
      void (async () => {
        try {
          await created.promise
        } catch {
          // 失敗は借り手に返す
        }
      })()
      entry = created
    }
    const leased = entry
    leased.refs += 1
    let isReleased = false
    /**
     * 共有の読み込みの結果を、この借り手に渡す直前にもう一度確かめる。読み終えてから渡すまでの間に、この借り手が返した・
     * 文書が替わった・破棄した場合は、失効した URL や前の文書の失敗を渡さずに `null` にする
     */
    const isValid = (): boolean => !isReleased && !isDisposed && entries.get(id) === leased
    const deliver = async (): Promise<string | null> => {
      try {
        const url = await leased.promise
        return isValid() ? url : null
      } catch (error: unknown) {
        if (!isValid()) return null
        throw error
      }
    }
    return {
      url: deliver(),
      release: () => {
        if (isReleased) return
        isReleased = true
        release(id, leased)
      },
    }
  }

  return {
    acquire,
    dispose: () => {
      if (isDisposed) return
      isDisposed = true
      unsubscribe()
      clear()
    },
  }
}
