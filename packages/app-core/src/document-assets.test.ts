// 初版: Claude Code / Opus 5.5 / 2026-12-02 (#489)
// 置き場の替わり目（新規・開く・保存・取り込みの待ち時間）で、画像を別の文書に入れないことを確かめる。

import { createDocStore } from '@tepst/editor-core'
import { describe, expect, it, vi } from 'vitest'

import { createDocumentAssets } from './document-assets'
import { SAMPLE_DOCUMENT } from './test-document'

import type { AssetStoreHandle, PickedAsset, PlatformApi } from '@tepst/platform'

const STORE: AssetStoreHandle = { id: 'store' }
const ASSET: PickedAsset = { id: 'assets/a.png' }
const DATA = new Uint8Array([1])
const FAILURE = { code: 'INVALID_DOCUMENT', message: '対応していない画像です' }

const deferred = <T>() => {
  let resolve!: (value: T) => void
  let reject!: (reason: unknown) => void
  const promise = new Promise<T>((done, fail) => {
    resolve = done
    reject = fail
  })
  return { promise, resolve, reject }
}

const fixture = () => {
  const docStore = createDocStore({ document: SAMPLE_DOCUMENT })
  const createAssetStore = vi.fn<PlatformApi['createAssetStore']>().mockResolvedValue(STORE)
  const pickImage = vi.fn<PlatformApi['pickImage']>().mockResolvedValue(ASSET)
  const importImage = vi.fn<PlatformApi['importImage']>().mockResolvedValue(ASSET)
  const onStoreChange = vi.fn()
  const assets = createDocumentAssets({ createAssetStore, pickImage, importImage }, docStore, onStoreChange)
  return { docStore, createAssetStore, pickImage, importImage, onStoreChange, assets }
}

/** 次の文書に替える（新規・開く） */
const replace = (f: ReturnType<typeof fixture>, next: AssetStoreHandle | null = null): void => {
  f.docStore.load(SAMPLE_DOCUMENT, null, next)
}

describe('createDocumentAssets', () => {
  it('開いた文書の置き場に取り込み、新しい置き場を作らない', async () => {
    const f = fixture()
    const opened = { id: 'opened' }
    replace(f, opened)

    await expect(f.assets.pickImage()).resolves.toBe(ASSET)
    await expect(f.assets.importImage(DATA)).resolves.toBe(ASSET)
    expect(f.pickImage).toHaveBeenCalledExactlyOnceWith(opened)
    expect(f.importImage).toHaveBeenCalledExactlyOnceWith(opened, DATA)
    expect(f.createAssetStore).not.toHaveBeenCalled()
    expect(f.onStoreChange).not.toHaveBeenCalled()
  })

  it('保存と取り込みが重なっても、新しい文書の置き場を 1 つだけ作る', async () => {
    const f = fixture()

    await expect(Promise.all([f.assets.ensure(), f.assets.pickImage(), f.assets.importImage(DATA)])).resolves.toEqual([
      STORE,
      ASSET,
      ASSET,
    ])
    await expect(f.assets.ensure()).resolves.toBe(STORE)
    expect(f.createAssetStore).toHaveBeenCalledOnce()
    expect(f.onStoreChange).toHaveBeenCalledOnce()
    expect(f.docStore.getSnapshot()).toMatchObject({ assets: STORE, isDirty: false, canUndo: false })
  })

  it('キャンセルは null、取り込みの失敗はそのまま返し、続けて使える', async () => {
    const f = fixture()
    f.pickImage.mockResolvedValueOnce(null)
    f.importImage.mockRejectedValueOnce(FAILURE)

    await expect(f.assets.pickImage()).resolves.toBeNull()
    await expect(f.assets.importImage(DATA)).rejects.toBe(FAILURE)
    await expect(f.assets.importImage(DATA)).resolves.toBe(ASSET)
    expect(f.createAssetStore).toHaveBeenCalledOnce()
  })

  it('置き場を作れなければ失敗にし、次に作り直す', async () => {
    const f = fixture()
    f.createAssetStore.mockRejectedValueOnce(FAILURE)

    await expect(Promise.allSettled([f.assets.ensure(), f.assets.importImage(DATA)])).resolves.toEqual([
      { status: 'rejected', reason: FAILURE },
      { status: 'rejected', reason: FAILURE },
    ])
    expect(f.onStoreChange).not.toHaveBeenCalled()
    await expect(f.assets.importImage(DATA)).resolves.toBe(ASSET)
    expect(f.createAssetStore).toHaveBeenCalledTimes(2)
  })

  it.each([{ isOpened: false }, { isOpened: true }])(
    '置き場を作る間に文書が替わったら、前の置き場を新しい文書に付けない（開く: $isOpened）',
    async ({ isOpened }) => {
      const f = fixture()
      const creating = deferred<AssetStoreHandle>()
      f.createAssetStore.mockReturnValueOnce(creating.promise)
      const importing = f.assets.importImage(DATA)
      const ensuring = f.assets.ensure()
      const next = isOpened ? { id: 'opened' } : null
      replace(f, next)
      // 新しい文書の要求は、前の文書の置き場を待たない
      const ensuredNext = f.assets.ensure()
      creating.resolve({ id: 'previous' })

      await expect(importing).resolves.toBeNull()
      await expect(ensuring).resolves.toBeNull()
      expect(f.importImage).not.toHaveBeenCalled()
      await expect(ensuredNext).resolves.toEqual(next ?? STORE)
      expect(f.docStore.getSnapshot().assets).toEqual(next ?? STORE)
    },
  )

  it('置き場ができた直後に文書が替わっても、前の置き場を新しい文書に付けない', async () => {
    const f = fixture()
    const creating = deferred<AssetStoreHandle>()
    f.createAssetStore.mockReturnValueOnce(creating.promise)
    const ensuring = f.assets.ensure()
    await vi.waitFor(() => {
      expect(f.createAssetStore).toHaveBeenCalledOnce()
    })
    creating.resolve({ id: 'previous' })
    // 作成の結果を受け取る処理の直後に、文書を替える
    queueMicrotask(() => {
      replace(f)
    })
    await ensuring
    await Promise.resolve()

    expect(f.docStore.getSnapshot().assets).toBeNull()
  })

  it('置き場ができた直後の要求も、同じ置き場を使い、2 つ目を作らない', async () => {
    const f = fixture()
    const creating = deferred<AssetStoreHandle>()
    f.createAssetStore.mockReturnValueOnce(creating.promise)
    const first = f.assets.ensure()
    await vi.waitFor(() => {
      expect(f.createAssetStore).toHaveBeenCalledOnce()
    })
    creating.resolve(STORE)
    const later: Promise<AssetStoreHandle | null>[] = []
    // 作成の結果を受け取ってから、文書に結び付けるまでの間の要求
    for (let index = 0; index < 4; index += 1) {
      await Promise.resolve()
      later.push(f.assets.ensure())
    }

    await expect(Promise.all([first, ...later])).resolves.toEqual([STORE, STORE, STORE, STORE, STORE])
    expect(f.createAssetStore).toHaveBeenCalledOnce()
    expect(f.onStoreChange).toHaveBeenCalledOnce()
  })

  it('置き場の作成が同期で失敗しても、失敗にして次に作り直す', async () => {
    const f = fixture()
    f.createAssetStore.mockImplementationOnce(() => {
      // eslint-disable-next-line @typescript-eslint/only-throw-error -- 境界のエラーは Error ではなく { code, message } で投げられる
      throw FAILURE
    })

    await expect(f.assets.ensure()).rejects.toBe(FAILURE)
    await expect(f.assets.ensure()).resolves.toBe(STORE)
    expect(f.createAssetStore).toHaveBeenCalledTimes(2)
  })

  it('取り込む間に文書が替わったら、成功も失敗も新しい文書に届けない', async () => {
    const f = fixture()
    const picking = deferred<PickedAsset | null>()
    const importing = deferred<PickedAsset>()
    f.pickImage.mockReturnValueOnce(picking.promise)
    f.importImage.mockReturnValueOnce(importing.promise)
    const picked = f.assets.pickImage()
    const imported = f.assets.importImage(DATA)
    await vi.waitFor(() => {
      expect(f.importImage).toHaveBeenCalledOnce()
    })
    replace(f)
    picking.resolve(ASSET)
    importing.reject(FAILURE)

    await expect(picked).resolves.toBeNull()
    await expect(imported).resolves.toBeNull()
    expect(f.docStore.getSnapshot().assets).toBeNull()
  })

  it('取り込む間に編集・名前を付けて保存をしても、同じ文書なので結果を返す', async () => {
    const f = fixture()
    const importing = deferred<PickedAsset>()
    f.importImage.mockReturnValueOnce(importing.promise)
    const imported = f.assets.importImage(DATA)
    await vi.waitFor(() => {
      expect(f.importImage).toHaveBeenCalledOnce()
    })
    f.docStore.commit({ ...SAMPLE_DOCUMENT, meta: { ...SAMPLE_DOCUMENT.meta, title: '変えた' } })
    f.docStore.markSaved({ id: 'file', name: 'a.tepst' }, f.docStore.getSnapshot().document, STORE)
    importing.resolve(ASSET)

    await expect(imported).resolves.toBe(ASSET)
  })
})
