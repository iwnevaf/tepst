// 初版: Codex / GPT-6.2 Sol / 2026-11-20 (#298)

type ButtonIcon = string | string[]

// Vuetify の同梱 SVG と、同じ 24×24 の範囲に描いた単色の SVG を使う。
export const BUTTON_ICONS = {
  close: '$close',
  check: '$complete',
  palette: '$search',
  preview: ['M3 4h18v16H3zm2 2v12h6V6zm8 0v12h6V6z'],
  recent: '$clock',
  bold: [
    'M6 4h7a4.5 4.5 0 0 1 3.1 7.8A4.5 4.5 0 0 1 13.5 20H6zm3 3v3.5h4a1.75 1.75 0 0 0 0-3.5zm0 6.5V17h4.5a1.75 1.75 0 0 0 0-3.5z',
  ],
  italic: ['M10 4h9v2h-3.4l-4.7 12H14v2H5v-2h3.4l4.7-12H10z'],
  underline: ['M6 4h2v7a4 4 0 0 0 8 0V4h2v7a6 6 0 0 1-12 0zM5 19h14v2H5z'],
  strike: [
    'M12 4c-3.1 0-5.5 1.5-5.5 4 0 .8.2 1.4.6 2h2.7c-.8-.4-1.3-.9-1.3-1.9C8.5 6.8 9.8 6 12 6c1.9 0 3.2.8 3.6 2h2.1C17.3 5.5 15.2 4 12 4zm3.4 10c.4.4.6.9.6 1.4 0 1.6-1.4 2.6-3.8 2.6-2.2 0-3.7-.9-4.1-2.5H6C6.4 18.3 8.7 20 12.2 20c3.4 0 5.8-1.8 5.8-4.5 0-.5-.1-1-.3-1.5zM3 11h18v2H3z',
  ],
  code: ['m8 6 1.4 1.4L4.8 12l4.6 4.6L8 18l-6-6zm8 0 6 6-6 6-1.4-1.4 4.6-4.6-4.6-4.6z'],
  undo: ['M8 4v4h6a6 6 0 0 1 0 12h-3v-2h3a4 4 0 0 0 0-8H8v4l-5-5z'],
  redo: ['M16 4v4h-6a6 6 0 0 0 0 12h3v-2h-3a4 4 0 0 1 0-8h6v4l5-5z'],
  paragraph: ['M3 5h11v2h-4.5v12h-2V7H3zm13 0h5v2h-5zm-3 6h8v2h-8zm0 6h6v2h-6z'],
  editingMarks: ['M10 4h9v2h-2v14h-2V6h-2v14h-2v-8h-1a4 4 0 0 1 0-8z'],
  title: ['M4 3h16v2H4zm3 5h10v3h-3.5v7h-3v-7H7zM4 20h16v2H4z'],
  heading1: ['M3 5h2v6h6V5h2v14h-2v-6H5v6H3zM17 13l2-2h2v8h-2v-6l-1 1z'],
  heading2: ['M3 5h2v6h6V5h2v14h-2v-6H5v6H3zM16 11h5v4l-3 1.5v1h3V19h-5v-3.5l3-1.5v-1.5h-3z'],
  heading3: ['M3 5h2v6h6V5h2v14h-2v-6H5v6H3zM16 11h5v8h-5v-1.5h3.5v-1.75H17v-1.5h2.5V12.5H16z'],
  codeBlock: ['M3 3h18v18H3zm2 2v14h14V5zm4 3 1.4 1.4L7.8 12l2.6 2.6L9 16l-4-4zm6 0 4 4-4 4-1.4-1.4 2.6-2.6-2.6-2.6z'],
  inlineMath: ['M2 11h4v2H2zm16 0h4v2h-4zM8 8h2.5l1.5 2.4L13.5 8H16l-2.8 4 2.8 4h-2.5L12 13.6 10.5 16H8l2.8-4z'],
  displayMath: ['M6 4h12v2H9.5l5 6-5 6H18v2H6v-2l5-6-5-6z'],
  rawTypst: [
    'M8 4H6a3 3 0 0 0-3 3v2c0 1.1-.9 2-2 2v2c1.1 0 2 .9 2 2v2a3 3 0 0 0 3 3h2v-2H6a1 1 0 0 1-1-1v-2c0-1.2-.5-2.3-1.4-3A4 4 0 0 0 5 9V7a1 1 0 0 1 1-1h2zm8 0v2h2a1 1 0 0 1 1 1v2c0 1.2.5 2.3 1.4 3a4 4 0 0 0-1.4 3v2a1 1 0 0 1-1 1h-2v2h2a3 3 0 0 0 3-3v-2c0-1.1.9-2 2-2v-2c-1.1 0-2-.9-2-2V7a3 3 0 0 0-3-3zM8 8h8v2h-3v6h-2v-6H8z',
  ],
  bulletList: ['M3 5h2v2H3zm4 0h14v2H7zM3 11h2v2H3zm4 0h14v2H7zM3 17h2v2H3zm4 0h14v2H7z'],
  orderedList: [
    'M3 3h2v5H4V4H3zm0 7h3v3H4v1h2v1H3v-3h2v-1H3zm0 7h3v5H3v-1h2v-1H4v-1h1v-1H3zm5-12h13v2H8zm0 6h13v2H8zm0 6h13v2H8z',
  ],
  alignLeft: ['M3 4h18v2H3zm0 5h12v2H3zm0 5h18v2H3zm0 5h12v2H3z'],
  alignCenter: ['M3 4h18v2H3zm3 5h12v2H6zm-3 5h18v2H3zm3 5h12v2H6z'],
  alignRight: ['M3 4h18v2H3zm6 5h12v2H9zm-6 5h18v2H3zm6 5h12v2H9z'],
  alignJustify: ['M3 4h18v2H3zm0 5h18v2H3zm0 5h18v2H3zm0 5h18v2H3z'],
  link: ['M8 7h4v2H8a3 3 0 1 0 0 6h4v2H8A5 5 0 0 1 8 7zm4 0h4a5 5 0 1 1 0 10h-4v-2h4a3 3 0 1 0 0-6h-4zM8 11h8v2H8z'],
  pageBreak: ['M5 3h10l4 4v3h-2V8h-4V5H7v5H5zm0 11h2v5h10v-5h2v7H5zM2 11h4v2H2zm8 0h4v2h-4zm8 0h4v2h-4z'],
  appSettings: [
    'M19.43 12.98a7.3 7.3 0 0 0 0-1.96l2.11-1.65-2-3.46-2.49 1a7.5 7.5 0 0 0-1.7-.98L15 3h-6l-.35 2.93c-.61.25-1.18.58-1.7.98l-2.49-1-2 3.46 2.11 1.65a7.3 7.3 0 0 0 0 1.96l-2.11 1.65 2 3.46 2.49-1c.52.4 1.09.73 1.7.98L9 21h6l.35-2.93c.61-.25 1.18-.58 1.7-.98l2.49 1 2-3.46-2.11-1.65zM12 15.5a3.5 3.5 0 1 1 0-7 3.5 3.5 0 0 1 0 7z',
  ],
  newFile: ['M5 2h9l5 5v5h-2V8h-4V4H7v16h5v2H5zm11 13h2v3h3v2h-3v3h-2v-3h-3v-2h3z'],
  openFile: ['M3 5h7l2 2h8v3H8l-3 7V7H3zm5 7h14l-3 7H5z'],
  save: ['M4 3h14l3 3v15H3V3zm1 2v14h2v-6h10v6h2V7l-2-2v5H7V5zm4 0v3h6V5zm0 10v4h6v-4z'],
  saveAs: ['M3 3h14l3 3v5h-2V7l-2-2v5H6V5H5v14h2v-6h7v2H9v4h4v2H3zm5 2v3h6V5zm7 13 5-5 2 2-5 5-3 1z'],
  exportPdf: [
    'M3 3h5v5H4.5v3H3zm1.5 1.5v2h2v-2zM9.5 3h3l2 2v4l-2 2h-3zM11 4.5v5h1l1-1v-3l-1-1zM16 3h5v1.5h-3.5v2H20V8h-2.5v3H16zM11 13h2v5l2-2 1.4 1.4-4.4 4.4-4.4-4.4L9 16l2 2z',
  ],
  // 山と太陽の風景（画像の挿入）
  image: ['M3 4h18v16H3zm2 2v12h14V6zm1 11 4-5 3 3.5 2-2.5 3 4zm9.5-10a1.75 1.75 0 1 1 0 3.5 1.75 1.75 0 0 1 0-3.5z'],
  table: ['M3 4h18v16H3zM5 6v3h6V6zm8 0v3h6V6zM5 11v3h6v-3zm8 0v3h6v-3zM5 16v2h6v-2zm8 0v2h6v-2z'],
  discard: ['M9 3h6v2h6v2H3V5h6zm-3 6h2v10h8V9h2v12H6zm4 0h1v8h-1zm3 0h1v8h-1z'],
} satisfies Record<string, ButtonIcon>
