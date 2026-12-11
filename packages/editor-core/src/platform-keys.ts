// 初版: Claude Code / Opus 5.5 / 2026-12-02 (#522)
//
// OS によって変わるキーの割り当て。macOS・iOS では、Tiptap の既定の Keymap（`@tiptap/core`）が削除のキーに別名を足す。
// 自前で Backspace・Delete を扱うキーマップは、同じ別名にも同じ処理を割り当てる。割り当てないと、別名のキーが自前の規則を通らず、
// Tiptap の既定の `joinBackward`・`joinForward` に直接届く（#522）。

/** macOS・iOS で、Tiptap の既定の Keymap が足す Backspace の別名（`@tiptap/core` の Keymap の `macKeymap`） */
export const MAC_BACKSPACE_KEYS: readonly string[] = ['Ctrl-h', 'Alt-Backspace']

/** macOS・iOS で、Tiptap の既定の Keymap が足す Delete の別名（`@tiptap/core` の Keymap の `macKeymap`） */
export const MAC_DELETE_KEYS: readonly string[] = ['Ctrl-d', 'Ctrl-Alt-Backspace', 'Alt-Delete', 'Alt-d']

/**
 * 削除の別名のうち、macOS の既定では文字の入力になるキー。Option+D は `∂` などを打つが、ProseMirror は修飾キー付きの ASCII でない
 * 文字を `keyCode` からの名前（`Alt-d`）にも当てるので、束縛すると文字の入力も届く（PR #526 のレビュー）
 */
const MAC_TEXT_INPUT_DELETE_KEYS: readonly string[] = ['Alt-d']

/** Tiptap が macOS の別名を使う環境か（`@tiptap/core` の `isMacOS`・`isiOS` と同じ判定） */
export const isApplePlatform = (): boolean =>
  typeof navigator !== 'undefined' &&
  (/Mac/u.test(navigator.platform) ||
    /^iP(?:ad|hone|od)(?: Simulator)?$/u.test(navigator.platform) ||
    (navigator.userAgent.includes('Mac') && 'ontouchend' in globalThis.document))

/**
 * macOS・iOS なら、削除のキーの別名に `backspace`・`forwardDelete` を割り当てた組を返す。ほかの OS では空にする（Tiptap と同じく、
 * キーマップを作るときに判定する）。`shouldIncludeTextInputKeys` が `false` なら、既定では文字の入力になる別名（`MAC_TEXT_INPUT_DELETE_KEYS`）を
 * 除く。ブラウザの既定の削除を止めるためだけのキーマップは、文字の入力を止めないよう除く
 */
export const macDeleteKeyAliases = (
  backspace: () => boolean,
  forwardDelete: () => boolean,
  { shouldIncludeTextInputKeys = true }: { readonly shouldIncludeTextInputKeys?: boolean } = {},
): [string, () => boolean][] =>
  isApplePlatform()
    ? [
        ...MAC_BACKSPACE_KEYS.map((key): [string, () => boolean] => [key, backspace]),
        ...MAC_DELETE_KEYS.filter((key) => shouldIncludeTextInputKeys || !MAC_TEXT_INPUT_DELETE_KEYS.includes(key)).map(
          (key): [string, () => boolean] => [key, forwardDelete],
        ),
      ]
    : []
