// 初版: Claude Code / Opus 5.5 / 2026-12-02 (#490)

/**
 * 図の画像を表示する URL の借り方（04 §2.1。#490）。
 *
 * editor-core は URL の作り方（Blob URL・独自スキーム・粗い画像など）を知らない。図の NodeView は、
 * 画像を表示している間だけ URL を借り、外すときに返す。同じ画像を表示する図は、1 つの URL を共有する。
 */
export interface AssetUrlLease {
  /**
   * 画像の URL。文書が替わった・返した後に読み終えた・置き場の無い文書のときは `null`。
   * 読めなかったときは、その理由（`{ code, message }`）で reject する
   */
  readonly url: Promise<string | null>
  /** 返す。最後の借り手が返したら、URL を解放する。2 回目からは何もしない */
  readonly release: () => void
}

/** 図の画像の URL を貸す。`id` は図が指す `assets/<ファイル名>` */
export interface AssetUrlSource {
  readonly acquire: (id: string) => AssetUrlLease
}
