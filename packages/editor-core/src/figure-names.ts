// 初版: Claude Code / Opus 5.5 / 2026-12-04 (#493)
//
// 図のノードの名前。tiptap-figure.ts と tiptap-clipboard.ts の両方が使う（tiptap-figure.ts は tiptap-clipboard.ts を読むので、
// 名前だけをここに置いて循環を避ける）

/** 図のノードの名前（AST の `type` と同じ） */
export const FIGURE = 'figure'

/** 図のキャプションのノードの名前。AST のブロックではない（図の `caption` に当たる） */
export const FIGURE_CAPTION = 'figureCaption'
