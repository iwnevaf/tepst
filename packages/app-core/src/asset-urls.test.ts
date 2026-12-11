// 初版: Claude Code / Opus 5.5 / 2026-12-02 (#490)
// 図の画像の URL の共有・解放と、読み込み中の文書の切り替えを確かめる。

import { createDocStore } from '@tepst/editor-core'
import { describe, expect, it, vi } from 'vitest'

import { createAssetUrls } from './asset-urls'
import { SAMPLE_DOCUMENT } from './test-document'

import type { ObjectUrlApi } from './asset-urls'
import type { AssetUrlLease } from '@tepst/editor-core'
import type { AssetImage, AssetStoreHandle, PlatformApi } from '@tepst/platform'

const STORE: AssetStoreHandle = { id: 'store' }
const PNG: AssetImage = { data: new Uint8Array([1, 2]), type: 'image/png' }

const deferred = <T>() => {
  let resolve!: (value: T) => void
  let reject!: (reason: unknown) => void
  const promise = new Promise<T>((done, fail) => {
    resolve = done
    reject = fail
  })
  return { promise, resolve, reject }
}

/** 解放を待つ（解放は microtask の後に行う） */
const settle = async (): Promise<void> => {
  await Promise.resolve()
  await Promise.resolve()
}

const fixture = (assets: AssetStoreHandle | null = STORE) => {
  const docStore = createDocStore({ document: SAMPLE_DOCUMENT })
  docStore.load(SAMPLE_DOCUMENT, null, assets)
  const readAsset = vi.fn<PlatformApi['readAsset']>().mockResolvedValue(PNG)
  let next = 0
  const blobs = new Map<string, Blob>()
  const live = new Set<string>()
  const objectUrls: ObjectUrlApi = {
    create: vi.fn((blob: Blob) => {
      next += 1
      const url = `blob:test/${String(next)}`
      blobs.set(url, blob)
      live.add(url)
      return url
    }),
    revoke: vi.fn((url: string) => {
      live.delete(url)
    }),
  }
  const urls = createAssetUrls({ readAsset }, docStore, objectUrls)
  return { docStore, readAsset, objectUrls, blobs, live, urls }
}

describe('createAssetUrls', () => {
  it('置き場の画像を、中身で判定した形式の Blob URL にする', async () => {
    const f = fixture()
    const lease = f.urls.acquire('assets/a.png')

    const url = await lease.url
    expect(url).toBe('blob:test/1')
    expect(f.readAsset).toHaveBeenCalledExactlyOnceWith(STORE, 'assets/a.png', 1024)
    const blob = f.blobs.get('blob:test/1')
    expect(blob?.type).toBe('image/png')
    expect(new Uint8Array(await (blob as Blob).arrayBuffer())).toEqual(PNG.data)
  })

  it('同じ画像は、読み込み中の要求も含めて 1 つの URL を共有し、最後の借り手が返したら解放する', async () => {
    const f = fixture()
    const read = deferred<AssetImage>()
    f.readAsset.mockReturnValueOnce(read.promise)

    const first = f.urls.acquire('assets/a.png')
    const second = f.urls.acquire('assets/a.png')
    read.resolve(PNG)
    expect(await first.url).toBe('blob:test/1')
    expect(await second.url).toBe('blob:test/1')
    expect(f.readAsset).toHaveBeenCalledOnce()

    first.release()
    // 2 回返しても、ほかの借り手の分は減らさない
    first.release()
    await settle()
    expect(f.live).toEqual(new Set(['blob:test/1']))
    second.release()
    await settle()
    expect(f.objectUrls.revoke).toHaveBeenCalledExactlyOnceWith('blob:test/1')
    expect(f.live.size).toBe(0)
  })

  it('図が無くなった後に Undo で戻ったら、読み直して新しい URL にする', async () => {
    const f = fixture()
    const lease = f.urls.acquire('assets/a.png')
    await lease.url
    lease.release()
    await settle()

    const restored = f.urls.acquire('assets/a.png')
    expect(await restored.url).toBe('blob:test/2')
    expect(f.readAsset).toHaveBeenCalledTimes(2)
  })

  it('同じ更新の中で返して借り直したら（NodeView の作り直し）、読み直さない', async () => {
    const f = fixture()
    const lease = f.urls.acquire('assets/a.png')
    await lease.url
    lease.release()
    const again = f.urls.acquire('assets/a.png')
    await settle()

    expect(await again.url).toBe('blob:test/1')
    expect(f.readAsset).toHaveBeenCalledOnce()
    expect(f.objectUrls.revoke).not.toHaveBeenCalled()
  })

  it('全員が読み込み中に返したら、読み終えても URL を作らない', async () => {
    const f = fixture()
    const read = deferred<AssetImage>()
    f.readAsset.mockReturnValueOnce(read.promise)
    const lease = f.urls.acquire('assets/a.png')
    lease.release()
    await settle()
    read.resolve(PNG)

    await expect(lease.url).resolves.toBeNull()
    expect(f.objectUrls.create).not.toHaveBeenCalled()
  })

  it('読み終えた直後（URL を作る前）に全員が返したら、URL を作らず、借り直した人は読み直す', async () => {
    const f = fixture()
    const read = deferred<AssetImage>()
    f.readAsset.mockReturnValueOnce(read.promise)
    const lease = f.urls.acquire('assets/a.png')
    // 読み込みの完了で、続きがキューに入る。その後ろに借り直しを、さらに後ろに返したときの解放を積む。
    // 借り直しは、読み込みの続きが結果を捨てた後、解放が動く前に行われる
    read.resolve(PNG)
    let again: AssetUrlLease | undefined
    queueMicrotask(() => {
      again = f.urls.acquire('assets/a.png')
    })
    lease.release()

    await expect(lease.url).resolves.toBeNull()
    // 解放を待つ間に借り直した人は、捨てた結果ではなく読み直した URL を受け取る。後から動く解放も、その URL を解放しない
    expect(again).toBeDefined()
    expect(await again?.url).toBe('blob:test/1')
    // 最初の読み込みの結果からは URL を作らない（作ったのは、読み直した 1 回だけ）
    expect(f.objectUrls.create).toHaveBeenCalledOnce()
    expect(f.readAsset).toHaveBeenCalledTimes(2)
    expect(f.live).toEqual(new Set(['blob:test/1']))
  })

  it('URL を作った後、借り手に渡す前に文書が替わったら、失効した URL を渡さない', async () => {
    const f = fixture()
    const read = deferred<AssetImage>()
    f.readAsset.mockReturnValueOnce(read.promise)
    const lease = f.urls.acquire('assets/a.png')
    // 読み込みの続き（URL を作る）の後ろに、文書の切り替えを積む
    read.resolve(PNG)
    queueMicrotask(() => {
      f.docStore.load(SAMPLE_DOCUMENT, null, { id: 'opened' })
    })

    await expect(lease.url).resolves.toBeNull()
    expect(f.objectUrls.create).toHaveBeenCalledOnce()
    expect(f.live.size).toBe(0)
  })

  it('URL を作った後、借り手に渡す前に破棄したら、失効した URL を渡さない', async () => {
    const f = fixture()
    const read = deferred<AssetImage>()
    f.readAsset.mockReturnValueOnce(read.promise)
    const lease = f.urls.acquire('assets/a.png')
    read.resolve(PNG)
    queueMicrotask(() => {
      f.urls.dispose()
    })

    await expect(lease.url).resolves.toBeNull()
    expect(f.live.size).toBe(0)
  })

  it('同じ画像の借り手の 1 人が読み込み中に返したら、その人には URL を渡さず、ほかの借り手には渡す', async () => {
    const f = fixture()
    const read = deferred<AssetImage>()
    f.readAsset.mockReturnValueOnce(read.promise)
    const returned = f.urls.acquire('assets/a.png')
    const kept = f.urls.acquire('assets/a.png')
    returned.release()
    read.resolve(PNG)

    await expect(returned.url).resolves.toBeNull()
    expect(await kept.url).toBe('blob:test/1')
    expect(f.live).toEqual(new Set(['blob:test/1']))
  })

  it('返した借り手には、読み込みの失敗も届けない', async () => {
    const f = fixture()
    const read = deferred<AssetImage>()
    f.readAsset.mockReturnValueOnce(read.promise)
    const failure = { code: 'ASSET_NOT_FOUND', message: '見つかりません' }
    const returned = f.urls.acquire('assets/a.png')
    const kept = f.urls.acquire('assets/a.png')
    returned.release()
    read.reject(failure)

    await expect(returned.url).resolves.toBeNull()
    await expect(kept.url).rejects.toBe(failure)
  })

  it('文書が替わった後の読み込みの失敗は、前の文書の借り手に届けない', async () => {
    const f = fixture()
    const read = deferred<AssetImage>()
    f.readAsset.mockReturnValueOnce(read.promise)
    const lease = f.urls.acquire('assets/a.png')
    f.docStore.load(SAMPLE_DOCUMENT, null, { id: 'opened' })
    read.reject({ code: 'INTERNAL', message: '覚えのない画像の置き場です' })

    await expect(lease.url).resolves.toBeNull()
  })

  it('全員が返した後の読み込みの失敗も、借り手に届けない', async () => {
    const f = fixture()
    const read = deferred<AssetImage>()
    f.readAsset.mockReturnValueOnce(read.promise)
    const lease = f.urls.acquire('assets/a.png')
    read.reject({ code: 'ASSET_NOT_FOUND', message: '見つかりません' })
    lease.release()

    await expect(lease.url).resolves.toBeNull()
  })

  it('文書が替わったら、前の文書の URL を解放し、読み込み中の結果を捨てる', async () => {
    const f = fixture()
    const shown = f.urls.acquire('assets/a.png')
    await shown.url
    const read = deferred<AssetImage>()
    f.readAsset.mockReturnValueOnce(read.promise)
    const loading = f.urls.acquire('assets/b.png')

    const opened = { id: 'opened' }
    f.docStore.load(SAMPLE_DOCUMENT, null, opened)
    expect(f.objectUrls.revoke).toHaveBeenCalledExactlyOnceWith('blob:test/1')
    read.resolve(PNG)
    await expect(loading.url).resolves.toBeNull()
    expect(f.objectUrls.create).toHaveBeenCalledOnce()

    // 前の文書の借り手が後から返しても、新しい文書の URL には触れない
    const current = f.urls.acquire('assets/a.png')
    expect(await current.url).toBe('blob:test/2')
    expect(f.readAsset).toHaveBeenLastCalledWith(opened, 'assets/a.png', 1024)
    shown.release()
    loading.release()
    await settle()
    expect(f.live).toEqual(new Set(['blob:test/2']))
  })

  it('同じ置き場の文書を読み込み直しても（開き直し・元に戻す）、URL を作り直す', async () => {
    const f = fixture()
    const lease = f.urls.acquire('assets/a.png')
    await lease.url
    f.docStore.load(SAMPLE_DOCUMENT, null, STORE)

    expect(f.live.size).toBe(0)
    expect(await f.urls.acquire('assets/a.png').url).toBe('blob:test/2')
  })

  it('置き場の無い文書では読まず、置き場ができたら読む', async () => {
    const f = fixture(null)
    await expect(f.urls.acquire('assets/a.png').url).resolves.toBeNull()
    expect(f.readAsset).not.toHaveBeenCalled()

    f.docStore.setAssets(STORE)
    expect(await f.urls.acquire('assets/a.png').url).toBe('blob:test/1')
  })

  it('読めなかったら理由で reject し、返した後にまた読む', async () => {
    const f = fixture()
    const failure = { code: 'ASSET_NOT_FOUND', message: '見つかりません' }
    f.readAsset.mockRejectedValueOnce(failure)
    const lease = f.urls.acquire('assets/a.png')
    await expect(lease.url).rejects.toBe(failure)
    lease.release()
    await settle()

    expect(await f.urls.acquire('assets/a.png').url).toBe('blob:test/1')
  })

  it('許した形式でないものは、Blob にせず INTERNAL にする', async () => {
    const f = fixture()
    f.readAsset.mockResolvedValueOnce({ data: new Uint8Array([1]), type: 'text/html' } as unknown as AssetImage)

    await expect(f.urls.acquire('assets/a.png').url).rejects.toMatchObject({ code: 'INTERNAL' })
    expect(f.objectUrls.create).not.toHaveBeenCalled()
  })

  it('破棄したら、すべての URL を解放し、以後は貸さない', async () => {
    const f = fixture()
    await f.urls.acquire('assets/a.png').url
    await f.urls.acquire('assets/b.png').url
    const read = deferred<AssetImage>()
    f.readAsset.mockReturnValueOnce(read.promise)
    const loading = f.urls.acquire('assets/c.png')

    f.urls.dispose()
    expect(f.live.size).toBe(0)
    read.resolve(PNG)
    await expect(loading.url).resolves.toBeNull()
    await expect(f.urls.acquire('assets/a.png').url).resolves.toBeNull()
    expect(f.objectUrls.create).toHaveBeenCalledTimes(2)
    // 破棄の後の文書の読み込みでも、何もしない
    f.docStore.load(SAMPLE_DOCUMENT, null, STORE)
    expect(f.objectUrls.revoke).toHaveBeenCalledTimes(2)
  })
})
