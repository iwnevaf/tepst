// 初版: Claude Code / Opus 5.5 / 2026-12-04 (#493)

/** ドラッグしているものにファイルがあるか。`dragover` の間は `files` が空なので、`types` の `Files` も見る */
const hasFiles = (event: DragEvent): boolean => {
  const data = event.dataTransfer
  return data !== null && (Array.from(data.types).includes('Files') || data.files.length > 0)
}

const handleDragOver = (event: DragEvent): void => {
  // 本文（ProseMirror）は自分で既定の動作を止めて受け取る（画像は図にする。04 §4.6）
  if (!hasFiles(event) || event.defaultPrevented) return
  event.preventDefault()
  // 受け取れないことをカーソルで示す
  if (event.dataTransfer !== null) event.dataTransfer.dropEffect = 'none'
}

const handleDrop = (event: DragEvent): void => {
  if (!hasFiles(event) || event.defaultPrevented) return
  event.preventDefault()
}

/**
 * 本文の外へのファイルのドロップで、画面がファイルへ移動しない（ブラウザ・Electron の既定の動作）ようにする（#493。04 §4.6）。
 * ファイルを含まないドラッグ（入力欄への文字のドロップなど）と、本文が受け取ったドロップには触れない。返り値で外す
 */
export const installFileDropGuard = (target: Document): (() => void) => {
  target.addEventListener('dragover', handleDragOver)
  target.addEventListener('drop', handleDrop)
  return () => {
    target.removeEventListener('dragover', handleDragOver)
    target.removeEventListener('drop', handleDrop)
  }
}
