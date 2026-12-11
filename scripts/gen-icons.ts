// 初版: Claude Code / Opus 5.5 / 2026-12-10 (#611)
// 正本の SVG（resources/branding/）から、各アプリのアイコン・favicon・ソーシャルプレビューを作る（07 §4.7）。
// 使い方:
//   pnpm gen:icons           生成物を書き出す
//   pnpm gen:icons --check   生成物が正本から作り直したものと一致するかを確かめる（書き出さない）
// 小さいサイズでは、細い画（pilcrow-thin-stem・e-bar-mid・e-bar-low）と太い縦棒（pilcrow-stem）の太さを
// サイズごとに変えた SVG を作ってから PNG にする（07 §4.7 の「小さいサイズ」）。
// 終了コード: 0 = 成功（--check では一致）、1 = 一致しない・生成できない、2 = 使い方の誤り。

import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join, relative } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

import { Resvg } from '@resvg/resvg-js'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')
const BRANDING = join(ROOT, 'resources', 'branding')

/** アイコンでマークに掛ける倍率（tepst-icon.svg の scale(0.66)）。N px のアイコンでは、マークの 1 単位が N × ICON_UNIT px */
export const ICON_UNIT = 0.0066
/** 画の太さの下限（px） */
export const MIN_STROKE_PX = 1.25
/** T の横画が横向きに進むところ（07 §4.7） */
const T_BAR_RANGE = [25, 71] as const
/** 正本の中の横棒から逆算した T の横画の中心と、T の横画の形から測った中心の差の許容（マークの単位） */
const T_BAR_CENTER_TOLERANCE = 0.1

// ---- 幾何 ----

type Point = readonly [number, number]

/**
 * 直線だけの閉じた path（絶対座標の M・L・H・V と、最後の Z）を点の列にする。
 * 曲線（C など）・相対座標・閉じていない path は例外にする
 */
export const parsePolyline = (d: string): Point[] => {
  const trimmed = d.trim()
  if (!/^M[\d\s.LHV-]+Z$/.test(trimmed)) throw new Error(`直線だけの閉じた path ではない: ${trimmed.slice(0, 40)}`)
  const points: Point[] = []
  let current: Point = [0, 0]
  for (const [, command, args] of trimmed.slice(0, -1).matchAll(/([MLHV])([^MLHV]*)/g)) {
    const numbers = (args?.match(/-?\d+(?:\.\d+)?/g) ?? []).map(Number)
    const arity = command === 'M' || command === 'L' ? 2 : 1
    if (numbers.length === 0 || numbers.length % arity !== 0) throw new Error(`${command ?? ''} の引数の数が合わない`)
    for (let index = 0; index < numbers.length; index += arity) {
      const a = numbers[index] ?? 0
      const b = numbers[index + 1] ?? 0
      if (command === 'H') current = [a, current[1]]
      else if (command === 'V') current = [current[0], a]
      else current = [a, b]
      points.push(current)
    }
  }
  return points
}

/** ¶ の縦棒の形。上辺・下辺は水平、右辺は縦線、左辺は斜めでもよい（正本の形） */
export interface Stem {
  readonly top: number
  readonly bottom: number
  readonly leftTop: number
  readonly leftBottom: number
  readonly right: number
}

/** 縦棒の path を読む。左上・右上・右下・左下の 4 点で、上の形でなければ例外 */
export const parseStem = (d: string, id: string): Stem => {
  const points = parsePolyline(d)
  const [topLeft, topRight, bottomRight, bottomLeft] = points
  if (
    points.length !== 4 ||
    topLeft === undefined ||
    topRight === undefined ||
    bottomRight === undefined ||
    bottomLeft === undefined ||
    topLeft[1] !== topRight[1] ||
    bottomLeft[1] !== bottomRight[1] ||
    topRight[0] !== bottomRight[0] ||
    topLeft[1] >= bottomLeft[1] ||
    topLeft[0] >= topRight[0] ||
    bottomLeft[0] >= bottomRight[0]
  ) {
    throw new Error(`${id} が想定の形（左上・右上・右下・左下の 4 点。上下は水平、右は縦）ではない: ${d}`)
  }
  return {
    top: topLeft[1],
    bottom: bottomLeft[1],
    leftTop: topLeft[0],
    leftBottom: bottomLeft[0],
    right: topRight[0],
  }
}

/** 縦棒の上端の幅 */
const topWidthOf = (stem: Stem): number => stem.right - stem.leftTop

/** 閉じた折れ線を x の縦線で切ったときの、y の最小と最大の中点（その x に輪郭が無ければ undefined） */
const centerAtX = (polygon: readonly Point[], x: number): number | undefined => {
  const ys: number[] = []
  for (const [index, [ax, ay]] of polygon.entries()) {
    const [bx, by] = polygon[(index + 1) % polygon.length] ?? [ax, ay]
    if ((ax <= x && x < bx) || (bx <= x && x < ax)) ys.push(ay + ((by - ay) * (x - ax)) / (bx - ax))
  }
  return ys.length === 0 ? undefined : (Math.min(...ys) + Math.max(...ys)) / 2
}

/** T の横画の、横向きに進むところ（x 25〜71）の中心線の y の平均。0.1 刻みで測る */
export const tBarCenterY = (tBar: readonly Point[]): number => {
  let sum = 0
  let count = 0
  for (let step = 0; T_BAR_RANGE[0] + step * 0.1 <= T_BAR_RANGE[1] + 1e-9; step += 1) {
    const center = centerAtX(tBar, T_BAR_RANGE[0] + step * 0.1)
    if (center === undefined) throw new Error('T の横画が x 25〜71 で途切れている')
    sum += center
    count += 1
  }
  return sum / count
}

/** 閉じた折れ線の輪郭のうち、y が [y0, y1] の範囲にある部分の x の最大（右の輪郭） */
export const rightmostInBand = (polygon: readonly Point[], y0: number, y1: number): number => {
  let max = Number.NEGATIVE_INFINITY
  for (const [index, [ax, ay]] of polygon.entries()) {
    const [bx, by] = polygon[(index + 1) % polygon.length] ?? [ax, ay]
    const low = Math.max(Math.min(ay, by), y0)
    const high = Math.min(Math.max(ay, by), y1)
    if (low > high) continue
    // 線分を帯の中に切り詰めた両端の x
    for (const y of [low, high]) {
      const x = ay === by ? Math.max(ax, bx) : ax + ((bx - ax) * (y - ay)) / (by - ay)
      max = Math.max(max, x)
    }
  }
  if (max === Number.NEGATIVE_INFINITY) throw new Error(`y ${String(y0)}〜${String(y1)} に輪郭が無い`)
  return max
}

/** N px のアイコンで 1.25px になる、マークの単位での太さ */
export const minStrokeUnits = (sizePx: number): number => MIN_STROKE_PX / (sizePx * ICON_UNIT)

/** 小さいサイズの版で変える部品の形 */
export interface SmallSizeParts {
  /** E の横棒の高さ */
  readonly thin: number
  readonly barMid: { readonly x: number; readonly y: number }
  readonly barLow: { readonly x: number; readonly y: number }
  /** pilcrow-thin-stem の d */
  readonly thinStem: string
  /** pilcrow-stem の d */
  readonly stem: string
}

/** 正本から読み取る値（縦棒の形・横棒とインテグラルの空白など） */
export interface MarkSource {
  readonly integral: readonly Point[]
  readonly thinStem: Stem
  readonly stem: Stem
  /** E の横棒の高さ（正本では 2.2。2 本で同じ） */
  readonly barHeight: number
  /**
   * T の横画が横向きに進むところの中心線の y の平均（07 §4.7 の 18.52）。正本の中の横棒と下の横棒の位置から
   * 逆算する（中の横棒の中心 = (この値 + 下の横棒の中心) / 2）。T の横画の形から測った値とずれていれば例外にする
   */
  readonly tBarCenterY: number
  /** 中の横棒・下の横棒の、インテグラルの右の輪郭からの空白（正本の値） */
  readonly gapMid: number
  readonly gapLow: number
  /** 下の横棒の下端（インテグラルの下端） */
  readonly lowBottom: number
}

const round = (value: number): number => Math.round(value * 100) / 100
const fmt = (value: number): string => String(round(value))
/** 点の列を M・L の閉じた path にする */
const pathOf = (points: readonly Point[]): string =>
  `${points.map(([x, y], index) => `${index === 0 ? 'M' : 'L'}${fmt(x)} ${fmt(y)}`).join('')}Z`

/**
 * 画の太さの下限 `minUnits`（マークの単位）での部品の形を作る（07 §4.7）。
 * - E の横棒: 高さを max(2.2, `minUnits`) にする。下の横棒は下端を揃えて上へ、中の横棒は中心の規則のまま上下へ太くする。
 *   x は、太くした後の高さの範囲でインテグラルの右の輪郭から、正本と同じ空白をとる。
 * - pilcrow-thin-stem: 左端（太い縦棒の側）を動かさず、右へ太くする。どの高さでも幅を min(`minUnits`, 5) 以上・
 *   上端を max(正本の上端の幅 2.2, min(`minUnits`, 5)) 以上にする。5 は太い縦棒の正本の上端の幅で、これを超えて太くしない
 *   （インテグラル・太い縦棒との空白を残す）。2.2・5 などの値は、正本の SVG から読む。
 * - pilcrow-stem: 右端（細い縦棒の側）を動かさず、左（椀の側）へ太くする。幅を `minUnits` 以上にする。
 */
export const smallSizeParts = (source: MarkSource, minUnits: number): SmallSizeParts => {
  const thin = Math.max(source.barHeight, minUnits)
  const stemMin = Math.min(minUnits, topWidthOf(source.stem))
  const lowY = source.lowBottom - thin
  const lowCenter = source.lowBottom - thin / 2
  const midY = (source.tBarCenterY + lowCenter) / 2 - thin / 2
  const barMid = { x: rightmostInBand(source.integral, midY, midY + thin) + source.gapMid, y: midY }
  const barLow = { x: rightmostInBand(source.integral, lowY, lowY + thin) + source.gapLow, y: lowY }

  // 細い縦棒: 正本では左端が斜線、右端が縦線。右端を max(正本の右端, 左端 + 幅の下限) にする。
  // 正本で最も細いのは、インテグラルの手前（y 80）の約 0.56 なので、太さはどの高さでも測る
  const { top, bottom, leftTop, leftBottom, right: rightX } = source.thinStem
  const topWidth = Math.max(topWidthOf(source.thinStem), stemMin)
  const rightTopX = Math.max(rightX, leftTop + topWidth)
  const rightBottomX = Math.max(rightX, leftBottom + stemMin)
  const right: Point[] = [[rightTopX, top]]
  // 右端が縦線と斜線（左端 + 下限）に分かれるところ
  const slope = (leftBottom - leftTop) / (bottom - top)
  const kinkY = slope === 0 ? Number.NaN : top + (rightX - stemMin - leftTop) / slope
  if (rightTopX === rightX && rightBottomX > rightX && kinkY > top && kinkY < bottom) right.push([rightX, kinkY])
  right.push([rightBottomX, bottom])
  const thinStem = pathOf([[leftTop, top], ...right, [leftBottom, bottom]])

  // 太い縦棒: 左端を min(正本, 右端 − 下限) にする
  const { stem: thick } = source
  const stem = pathOf([
    [Math.min(thick.leftTop, thick.right - minUnits), thick.top],
    [thick.right, thick.top],
    [thick.right, thick.bottom],
    [Math.min(thick.leftBottom, thick.right - minUnits), thick.bottom],
  ])

  return { thin, barMid, barLow, thinStem, stem }
}

// ---- 正本の読み取りと書き換え ----

/** 部品の id と、正本で使っている要素の名前。違う要素に書き換えたら、ここと置き換えの処理を直す */
const ELEMENT_TAGS = {
  'pilcrow-stem': 'path',
  'pilcrow-thin-stem': 'path',
  't-bar': 'path',
  integral: 'path',
  'e-bar-mid': 'rect',
  'e-bar-low': 'rect',
} as const

/** id で要素を 1 つ探す。ちょうど 1 つでない・要素の名前が想定と違うときは例外 */
const findElement = (svg: string, id: keyof typeof ELEMENT_TAGS): string => {
  const matches = svg.match(new RegExp(`<[a-z]+ id="${id}"[^>]*/>`, 'g')) ?? []
  const [element] = matches
  if (matches.length !== 1 || element === undefined) throw new Error(`id="${id}" の要素が 1 つではない`)
  if (!element.startsWith(`<${ELEMENT_TAGS[id]} `)) throw new Error(`id="${id}" が <${ELEMENT_TAGS[id]}> ではない`)
  return element
}

const attribute = (element: string, name: string): string => {
  const value = new RegExp(` ${name}="([^"]*)"`).exec(element)?.[1]
  if (value === undefined) throw new Error(`${element.slice(0, 40)}… に ${name} が無い`)
  return value
}

/** 正本の SVG から、空白などの値を読み取る */
export const readMarkSource = (svg: string): MarkSource => {
  const integral = parsePolyline(attribute(findElement(svg, 'integral'), 'd'))
  const bar = (id: 'e-bar-mid' | 'e-bar-low'): { x: number; y: number; height: number } => {
    const element = findElement(svg, id)
    return {
      x: Number(attribute(element, 'x')),
      y: Number(attribute(element, 'y')),
      height: Number(attribute(element, 'height')),
    }
  }
  const mid = bar('e-bar-mid')
  const low = bar('e-bar-low')
  if (mid.height !== low.height) throw new Error('E の 2 本の横棒の高さが違う')
  const lowCenter = low.y + low.height / 2
  const tBarCenter = round(2 * (mid.y + mid.height / 2) - lowCenter)
  const measured = tBarCenterY(parsePolyline(attribute(findElement(svg, 't-bar'), 'd')))
  if (Math.abs(tBarCenter - measured) > T_BAR_CENTER_TOLERANCE) {
    throw new Error(
      `中の横棒の位置が規則に合わない（横棒から逆算した T の横画の中心 ${String(tBarCenter)}、T の横画の形から測った値 ${measured.toFixed(2)}）`,
    )
  }
  return {
    integral,
    thinStem: parseStem(attribute(findElement(svg, 'pilcrow-thin-stem'), 'd'), 'pilcrow-thin-stem'),
    stem: parseStem(attribute(findElement(svg, 'pilcrow-stem'), 'd'), 'pilcrow-stem'),
    tBarCenterY: tBarCenter,
    barHeight: low.height,
    gapMid: mid.x - rightmostInBand(integral, mid.y, mid.y + mid.height),
    gapLow: low.x - rightmostInBand(integral, low.y, low.y + low.height),
    lowBottom: round(low.y + low.height),
  }
}

const replaceElement = (svg: string, id: keyof typeof ELEMENT_TAGS, update: (element: string) => string): string => {
  const element = findElement(svg, id)
  return svg.replace(element, update(element))
}

/** 属性を書き換える。属性が無ければ例外（置き換えが黙って抜けないように） */
const setAttribute = (element: string, name: string, value: string): string => {
  const pattern = new RegExp(` ${name}="[^"]*"`)
  if (!pattern.test(element)) throw new Error(`${element.slice(0, 40)}… に ${name} が無い`)
  return element.replace(pattern, ` ${name}="${value}"`)
}

/** 正本の SVG の部品を、`smallSizeParts` の形に置き換える */
export const applyParts = (svg: string, parts: SmallSizeParts): string => {
  let result = svg
  result = replaceElement(result, 'pilcrow-thin-stem', (element) => setAttribute(element, 'd', parts.thinStem))
  result = replaceElement(result, 'pilcrow-stem', (element) => setAttribute(element, 'd', parts.stem))
  for (const [id, bar] of [
    ['e-bar-mid', parts.barMid],
    ['e-bar-low', parts.barLow],
  ] as const) {
    result = replaceElement(result, id, (element) =>
      setAttribute(
        setAttribute(setAttribute(element, 'x', bar.x.toFixed(2)), 'y', bar.y.toFixed(2)),
        'height',
        fmt(parts.thin),
      ),
    )
  }
  return result
}

/** N px で描くためのアイコンの SVG（`smallSizeParts` の規則で、画を 1.25px に近づける） */
export const iconSvgForSize = (iconSvg: string, sizePx: number): string =>
  applyParts(iconSvg, smallSizeParts(readMarkSource(iconSvg), minStrokeUnits(sizePx)))

// ---- 画像の形式 ----

const renderPng = (svg: string, width: number, background?: string): Buffer =>
  new Resvg(svg, {
    fitTo: { mode: 'width', value: width },
    ...(background === undefined ? {} : { background }),
  })
    .render()
    .asPng()

/** PNG の画像を並べた ICO を作る（Windows Vista 以降は、各サイズを PNG のまま持てる） */
export const encodeIco = (images: readonly { size: number; png: Buffer }[]): Buffer => {
  const header = Buffer.alloc(6)
  header.writeUInt16LE(0, 0)
  header.writeUInt16LE(1, 2)
  header.writeUInt16LE(images.length, 4)
  const entries: Buffer[] = []
  let offset = 6 + 16 * images.length
  for (const { size, png } of images) {
    const entry = Buffer.alloc(16)
    entry.writeUInt8(size >= 256 ? 0 : size, 0)
    entry.writeUInt8(size >= 256 ? 0 : size, 1)
    entry.writeUInt8(0, 2)
    entry.writeUInt8(0, 3)
    entry.writeUInt16LE(1, 4)
    entry.writeUInt16LE(32, 6)
    entry.writeUInt32LE(png.length, 8)
    entry.writeUInt32LE(offset, 12)
    offset += png.length
    entries.push(entry)
  }
  return Buffer.concat([header, ...entries, ...images.map(({ png }) => png)])
}

/** macOS の ICNS で、PNG を持てる種類とその画素数（将来の macOS 版。02 §7） */
const ICNS_TYPES = [
  ['icp4', 16],
  ['icp5', 32],
  ['ic11', 32],
  ['icp6', 64],
  ['ic12', 64],
  ['ic07', 128],
  ['ic08', 256],
  ['ic13', 256],
  ['ic09', 512],
  ['ic14', 512],
  ['ic10', 1024],
] as const

/** PNG の画像を並べた ICNS を作る */
export const encodeIcns = (pngOfSize: (size: number) => Buffer): Buffer => {
  const chunks = ICNS_TYPES.map(([type, size]) => {
    const png = pngOfSize(size)
    const head = Buffer.alloc(8)
    head.write(type, 0, 'ascii')
    head.writeUInt32BE(png.length + 8, 4)
    return Buffer.concat([head, png])
  })
  const body = Buffer.concat(chunks)
  const head = Buffer.alloc(8)
  head.write('icns', 0, 'ascii')
  head.writeUInt32BE(body.length + 8, 4)
  return Buffer.concat([head, body])
}

// ---- 生成物 ----

/** 生成物 1 つ。`path` はリポジトリのルートからの位置 */
interface Output {
  readonly path: string
  readonly build: () => Buffer
}

/** 生成物の SVG の先頭の注釈（正本の初版の行）を、生成物であることを示す注釈に置き換える */
export const markAsGenerated = (svg: string): string => {
  const note = '<!-- 生成物。正本は resources/branding/tepst-icon.svg で、pnpm gen:icons で作り直す（手で直さない） -->'
  if (!/^<!--[^]*?-->/.test(svg))
    return `${note}
${svg}`
  return svg.replace(/^<!--[^]*?-->/, note)
}

/** 生成物の一覧を作る。サイズごとの PNG は同じものを何度も描かないように覚えておく */
export const outputs = (iconSvg: string, wordmarkSvg: string): Output[] => {
  const cache = new Map<number, Buffer>()
  const icon = (size: number): Buffer => {
    let png = cache.get(size)
    if (png === undefined) {
      png = renderPng(iconSvgForSize(iconSvg, size), size)
      cache.set(size, png)
    }
    return png
  }
  const png = (path: string, size: number): Output => ({ path, build: () => icon(size) })
  const ico = (path: string, sizes: readonly number[]): Output => ({
    path,
    build: () => encodeIco(sizes.map((size) => ({ size, png: icon(size) }))),
  })

  const tauri = 'apps/tauri/src-tauri/icons'
  const electron = 'apps/electron/build/icons'
  const web = 'apps/web/public'
  return [
    // Tauri（Windows 版）。tauri.conf.json の bundle.icon が指す。ICNS は将来の macOS 版のため（02 §7）
    ico(`${tauri}/icon.ico`, [16, 20, 24, 32, 40, 48, 64, 256]),
    png(`${tauri}/32x32.png`, 32),
    png(`${tauri}/128x128.png`, 128),
    png(`${tauri}/128x128@2x.png`, 256),
    png(`${tauri}/icon.png`, 512),
    { path: `${tauri}/icon.icns`, build: () => encodeIcns(icon) },
    // Electron（Linux 版）。electron-builder の linux.icon が指すディレクトリ。名前は <幅>x<高さ>.png
    ...[16, 24, 32, 48, 64, 128, 256, 512, 1024].map((size) =>
      png(`${electron}/${String(size)}x${String(size)}.png`, size),
    ),
    // Web 版。favicon.svg はタブの 16 CSS px（高解像度の画面では 32px）で見るので、32px の版にする
    { path: `${web}/favicon.svg`, build: () => Buffer.from(markAsGenerated(iconSvgForSize(iconSvg, 32))) },
    ico(`${web}/favicon.ico`, [16, 32, 48]),
    // iOS は透過を黒で埋めてから角丸の四角に切り抜くので、白地にする（円の外が黒い角にならないように）
    { path: `${web}/apple-touch-icon.png`, build: () => renderPng(iconSvgForSize(iconSvg, 180), 180, '#ffffff') },
    // ソーシャルプレビュー（GitHub のリポジトリの設定で使う。1280×640）
    { path: 'resources/branding/social-preview.png', build: () => socialPreview(wordmarkSvg) },
  ]
}

/** ワードマークを白地の中央に置いた 1280×640 の画像。ワードマークの高さを画像の 45% にする */
export const socialPreview = (wordmarkSvg: string): Buffer => {
  const viewBox = /viewBox="([^"]+)"/.exec(wordmarkSvg)?.[1]?.split(/\s+/).map(Number)
  const [minX, minY, width, height] = viewBox ?? []
  if (minX === undefined || minY === undefined || width === undefined || height === undefined) {
    throw new Error('ワードマークの viewBox が読めない')
  }
  const canvasWidth = 1280
  const canvasHeight = 640
  const scale = (canvasHeight * 0.45) / height
  const x = (canvasWidth - width * scale) / 2 - minX * scale
  const y = (canvasHeight - height * scale) / 2 - minY * scale
  const inner = wordmarkSvg
    .replace(/<!--[\s\S]*?-->\s*/g, '')
    .replace(/^<svg[^>]*>/m, '')
    .replace(/<\/svg>\s*$/, '')
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${String(canvasWidth)}" height="${String(canvasHeight)}" viewBox="0 0 ${String(canvasWidth)} ${String(canvasHeight)}"><rect width="100%" height="100%" fill="#ffffff"/><g transform="translate(${x.toFixed(2)} ${y.toFixed(2)}) scale(${scale.toFixed(4)})">${inner}</g></svg>`
  return renderPng(svg, canvasWidth)
}

const main = (args: readonly string[]): number => {
  const unknown = args.filter((arg) => arg !== '--check')
  if (unknown.length > 0) {
    console.error(`使い方: pnpm gen:icons [--check]（知らない引数: ${unknown.join(' ')}）`)
    return 2
  }
  const isCheck = args.includes('--check')
  const iconSvg = readFileSync(join(BRANDING, 'tepst-icon.svg'), 'utf8')
  const wordmarkSvg = readFileSync(join(BRANDING, 'tepst-wordmark.svg'), 'utf8')
  const stale: string[] = []
  for (const output of outputs(iconSvg, wordmarkSvg)) {
    const path = join(ROOT, output.path)
    const data = output.build()
    if (isCheck) {
      let current: Buffer | undefined
      try {
        current = readFileSync(path)
      } catch {
        current = undefined
      }
      if (current === undefined || !current.equals(data)) stale.push(output.path)
      continue
    }
    mkdirSync(dirname(path), { recursive: true })
    writeFileSync(path, data)
    console.log(`書き出した: ${relative(ROOT, path).replaceAll('\\', '/')}`)
  }
  if (stale.length > 0) {
    console.error(
      `正本から作り直したものと一致しない（pnpm gen:icons で作り直す）:\n${stale.map((path) => `  ${path}`).join('\n')}`,
    )
    return 1
  }
  if (isCheck) console.log('生成物は正本と一致している')
  return 0
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  try {
    process.exitCode = main(process.argv.slice(2))
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error))
    process.exitCode = 1
  }
}
