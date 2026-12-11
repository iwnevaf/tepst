// 初版: Claude Code / Opus 5.5 / 2026-12-10 (#611)
// scripts/gen-icons.ts のテスト。pnpm test:scripts で実行する

import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'

import {
  encodeIco,
  iconSvgForSize,
  ICON_UNIT,
  rightmostInBand,
  MIN_STROKE_PX,
  outputs,
  minStrokeUnits,
  parsePolyline,
  readMarkSource,
  parseStem,
  smallSizeParts,
} from './gen-icons.ts'

const iconSvg = readFileSync(join(import.meta.dirname, '..', 'resources', 'branding', 'tepst-icon.svg'), 'utf8')
const source = readMarkSource(iconSvg)
const THICK_STEM_WIDTH = 5

/** 正本の SVG から、id の要素の属性を読む */
const sourceAttribute = (svg: string, id: string, name: string): string =>
  new RegExp(`<[a-z]+ id="${id}"[^>]* ${name}="([^"]*)"`).exec(svg)?.[1] ?? ''

void test('正本の空白は 07 §4.7 の値（中 5.98・下 6.66）', () => {
  assert.equal(Math.round(source.gapMid * 100) / 100, 5.98)
  assert.equal(Math.round(source.gapLow * 100) / 100, 6.66)
  assert.equal(source.lowBottom, 89.36)
})

void test('正本の縦棒の形と、T の横画の中心（07 §4.7 の 18.52）を読み取る', () => {
  assert.deepEqual(source.thinStem, { top: 18.5, bottom: 86, leftTop: 34, leftBottom: 35.8, right: 36.2 })
  assert.deepEqual(source.stem, { top: 17.5, bottom: 86, leftTop: 26, leftBottom: 26.6, right: 31 })
  assert.equal(source.tBarCenterY, 18.52)
})

void test('太さを変えない大きいサイズでは、正本の SVG と同じ形になる', () => {
  const parts = smallSizeParts(source, 0.1)
  for (const [id, bar] of [
    ['e-bar-mid', parts.barMid],
    ['e-bar-low', parts.barLow],
  ] as const) {
    assert.equal(bar.x.toFixed(2), sourceAttribute(iconSvg, id, 'x'))
    assert.equal(bar.y.toFixed(2), sourceAttribute(iconSvg, id, 'y'))
    assert.equal(String(parts.thin), sourceAttribute(iconSvg, id, 'height'))
  }
  for (const [id, d] of [
    ['pilcrow-thin-stem', parts.thinStem],
    ['pilcrow-stem', parts.stem],
  ] as const) {
    assert.deepEqual(parsePolyline(d), parsePolyline(sourceAttribute(iconSvg, id, 'd')), id)
  }
})

void test('正本の縦棒・横棒を変えると、生成する SVG にも反映される', () => {
  const changed = iconSvg
    .replace('d="M26 17.5H31V86H26.6Z"', 'd="M25 17.5H31V86H27Z"')
    .replace('d="M34 18.5H36.2V86H35.8Z"', 'd="M34.5 18.5H36.5V86H36Z"')
  assert.notEqual(changed, iconSvg)
  const generated = iconSvgForSize(changed, 1024)
  assert.deepEqual(parsePolyline(sourceAttribute(generated, 'pilcrow-stem', 'd')), [
    [25, 17.5],
    [31, 17.5],
    [31, 86],
    [27, 86],
  ])
  assert.deepEqual(parsePolyline(sourceAttribute(generated, 'pilcrow-thin-stem', 'd')), [
    [34.5, 18.5],
    [36.5, 18.5],
    [36.5, 86],
    [36, 86],
  ])
})

void test('正本の部品が想定の形でなければ、生成せずに例外にする', () => {
  // 縦棒が曲線
  assert.throws(() =>
    readMarkSource(iconSvg.replace('d="M26 17.5H31V86H26.6Z"', 'd="M26 17.5C31 17.5 31 86 26.6 86Z"')),
  )
  // 縦棒の右が縦でない
  assert.throws(() => parseStem('M26 17.5L31 17.5L32 86L26.6 86Z', 'pilcrow-stem'))
  // 要素の種類が違う（path を rect に書き換えた）
  assert.throws(() =>
    readMarkSource(
      iconSvg.replace(
        '<path id="pilcrow-thin-stem" d="M34 18.5H36.2V86H35.8Z"/>',
        '<rect id="pilcrow-thin-stem" x="34" y="18.5" width="2.2" height="67.5"/>',
      ),
    ),
  )
  // 要素が無い
  assert.throws(() => readMarkSource(iconSvg.replace('id="pilcrow-stem"', 'id="pilcrow-stem-x"')))
  // 中の横棒の位置が T の横画と合わない
  assert.throws(() => readMarkSource(iconSvg.replace('y="52.29"', 'y="51.29"')))
})

void test('E の横棒: 下端を揃え、中の横棒の中心は規則の位置、空白は太くした後の高さで測る', () => {
  for (const size of [16, 24, 32, 48, 64]) {
    const minUnits = minStrokeUnits(size)
    const parts = smallSizeParts(source, minUnits)
    assert.ok(parts.thin * size * ICON_UNIT >= MIN_STROKE_PX - 1e-9, `${String(size)}px の横棒`)
    assert.ok(Math.abs(parts.barLow.y + parts.thin - 89.36) < 1e-9)
    const midCenter = parts.barMid.y + parts.thin / 2
    const lowCenter = parts.barLow.y + parts.thin / 2
    assert.ok(Math.abs(midCenter - (source.tBarCenterY + lowCenter) / 2) < 1e-9)
    const gapLow = parts.barLow.x - rightmostInBand(source.integral, parts.barLow.y, parts.barLow.y + parts.thin)
    assert.ok(Math.abs(gapLow - source.gapLow) < 1e-9)
  }
})

/** d（M・L・H・V だけ）から、x の最小・最大を返す */
const xRange = (d: string): [number, number] => {
  const xs = [...d.matchAll(/[ML](-?[\d.]+) -?[\d.]+|H(-?[\d.]+)/g)].map((match) => Number(match[1] ?? match[2]))
  return [Math.min(...xs), Math.max(...xs)]
}

/** 細い縦棒の d（M・L だけ）の点の列。左上・右上・（折れ目）・右下・左下の順 */
const stemPoints = (d: string): number[][] =>
  [...d.matchAll(/(-?[\d.]+) (-?[\d.]+)/g)].map((match) => [Number(match[1]), Number(match[2])])

void test('細い縦棒は右へ、太い縦棒は左へ太くし、細い縦棒は太い縦棒の正本の幅を超えない', () => {
  for (const size of [16, 32, 48, 64, 128]) {
    const minUnits = minStrokeUnits(size)
    const parts = smallSizeParts(source, minUnits)
    const points = stemPoints(parts.thinStem)
    const [topLeft, topRight, bottomLeft, bottomRight] = [points[0], points[1], points.at(-1), points.at(-2)]
    assert.deepEqual(topLeft, [34, 18.5])
    assert.deepEqual(bottomLeft, [35.8, 86])
    assert.ok((topRight?.[0] ?? 0) - 34 <= THICK_STEM_WIDTH + 1e-9)
    assert.ok((bottomRight?.[0] ?? 0) - 35.8 <= THICK_STEM_WIDTH + 1e-9)
    const [stemLeft, stemRight] = xRange(parts.stem)
    assert.equal(stemRight, 31)
    assert.ok(stemRight - stemLeft >= Math.min(5, minUnits) - 0.01)
  }
})

void test('細い縦棒は 38px 以上で、どの高さでも 1.25px 以上（最も細い下端で測る）', () => {
  for (const size of [38, 48, 64, 87, 128, 256, 512]) {
    const parts = smallSizeParts(source, minStrokeUnits(size))
    const points = stemPoints(parts.thinStem)
    const bottomWidth = (points.at(-2)?.[0] ?? 0) - (points.at(-1)?.[0] ?? 0)
    assert.ok(bottomWidth * size * ICON_UNIT >= MIN_STROKE_PX - 0.01, `${String(size)}px: ${String(bottomWidth)}`)
  }
})

void test('parsePolyline は直線だけの閉じた path を読み、曲線・相対座標を拒む', () => {
  assert.throws(() => parsePolyline('M0 0C1 1 2 2 3 3Z'))
  assert.throws(() => parsePolyline('M0 0l1 2Z'))
  assert.throws(() => parsePolyline('M0 0L1 2'))
  assert.deepEqual(parsePolyline('M26 17.5H31V86H26.6Z'), [
    [26, 17.5],
    [31, 17.5],
    [31, 86],
    [26.6, 86],
  ])
  assert.deepEqual(parsePolyline('M0 0 L1 2 L3 4Z'), [
    [0, 0],
    [1, 2],
    [3, 4],
  ])
})

void test('encodeIco は PNG をそのまま並べ、256px の幅を 0 と書く', () => {
  const ico = encodeIco([
    { size: 16, png: Buffer.from('aa') },
    { size: 256, png: Buffer.from('bbb') },
  ])
  assert.equal(ico.readUInt16LE(4), 2)
  assert.equal(ico.readUInt8(6), 16)
  assert.equal(ico.readUInt8(6 + 16), 0)
  assert.equal(ico.readUInt32LE(6 + 12), 6 + 32)
  assert.equal(ico.subarray(6 + 32).toString(), 'aabbb')
})

void test('Git に入れた生成物は、正本から作り直したものと一致する（ずれたら pnpm gen:icons）', () => {
  const root = join(import.meta.dirname, '..')
  const wordmarkSvg = readFileSync(join(root, 'resources', 'branding', 'tepst-wordmark.svg'), 'utf8')
  const stale = outputs(iconSvg, wordmarkSvg)
    .filter((output) => !readFileSync(join(root, output.path)).equals(output.build()))
    .map((output) => output.path)
  assert.deepEqual(stale, [])
})
