// 初版: Codex / GPT-6.2 Sol / 2026-11-19 (#283)

export const toTextareaSource = (src: string): string => src.replaceAll(/\r\n?/g, '\n')

const toSourceOffset = (src: string, textareaOffset: number): number => {
  let offset = textareaOffset
  for (const match of src.matchAll(/\r\n/g)) {
    if (match.index >= offset) {
      break
    }
    offset += 1
  }
  return offset
}

export const replaceTextareaSelection = (src: string, start: number, end: number, inserted: string): string =>
  src.slice(0, toSourceOffset(src, start)) + inserted + src.slice(toSourceOffset(src, end))

const countLineEndings = (text: string): number => text.match(/\n/g)?.length ?? 0

export interface TextareaEdit {
  readonly start: number
  readonly end: number
  readonly inputType: string
}

const getEditBounds = (previous: string, text: string, edit: TextareaEdit | undefined) => {
  let start = edit?.start ?? 0
  let end = edit?.end ?? 0
  const removed = previous.length - text.length
  if (edit !== undefined && start === end && removed > 0 && edit.inputType.startsWith('delete')) {
    if (edit.inputType.endsWith('Backward')) {
      start -= removed
    } else if (edit.inputType.endsWith('Forward')) {
      end += removed
    }
  }
  const suffixLength = previous.length - end
  if (
    edit !== undefined &&
    start >= 0 &&
    end <= previous.length &&
    start + suffixLength <= text.length &&
    text.startsWith(previous.slice(0, start)) &&
    text.endsWith(previous.slice(end))
  ) {
    return { start, suffixLength }
  }

  // 編集範囲が取れない場合は、共通の先頭と末尾から推定する
  const sharedLength = Math.min(previous.length, text.length)
  start = 0
  while (start < sharedLength && previous[start] === text[start]) {
    start += 1
  }
  let suffix = 0
  while (start + suffix < sharedLength && previous[previous.length - 1 - suffix] === text[text.length - 1 - suffix]) {
    suffix += 1
  }
  return { start, suffixLength: suffix }
}

/** textarea の値では LF にそろうため、編集で変わらなかった位置の改行を元に戻す */
export const preserveSourceLineEndings = (previous: string, text: string, edit?: TextareaEdit): string => {
  if (!previous.includes('\r')) {
    return text
  }
  const normalized = toTextareaSource(previous)
  if (normalized === text) {
    return previous
  }
  const endings = previous.match(/\r\n?|\n/g) ?? []
  const { start, suffixLength } = getEditBounds(normalized, text, edit)
  const prefixCount = countLineEndings(text.slice(0, start))
  const suffixStartOffset = text.length - suffixLength
  const suffixCount = countLineEndings(text.slice(suffixStartOffset))
  const middleCount = countLineEndings(text.slice(start, suffixStartOffset))
  const suffixStart = endings.length - suffixCount
  const defaultEnding = endings[prefixCount - 1] ?? endings[prefixCount] ?? '\n'

  // 置き換えた範囲でも既存の改行を順に使い、新しく増えた分は直前か直後の形式にそろえる
  let index = 0
  return text.replaceAll('\n', () => {
    const position = index
    index += 1
    if (position >= prefixCount + middleCount) {
      return endings[suffixStart + position - prefixCount - middleCount] ?? defaultEnding
    }
    return (position < suffixStart ? endings[position] : undefined) ?? defaultEnding
  })
}
