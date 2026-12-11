// 初版: Claude Code / Sonnet 5.5 / 2026-12-11 (#567)
//
// 公開する見本の文書（publish/media/sample.tepst）の中身。数式（インライン・別行・句読点）・表・図・見出しを 1 つの文書で見せる。
// 図も含めて自作で、`capture.spec.ts` がここから `.tepst` を作る。`id` は固定の値から作り、作り直しても変わらないようにする。

// eslint-disable-next-line import-x/no-relative-packages -- 製品と同じ規則の id を作る
import { blockIdFromParts } from '../../packages/editor-core/src/block-id'

// eslint-disable-next-line import-x/no-relative-packages -- 文書を製品の AST の型で検査する
import type { BlockNode } from '../../packages/platform/src/generated/BlockNode'
// eslint-disable-next-line import-x/no-relative-packages -- 同上
import type { InlineNode } from '../../packages/platform/src/generated/InlineNode'
// eslint-disable-next-line import-x/no-relative-packages -- 同上
import type { TepstDocument } from '../../packages/platform/src/generated/TepstDocument'

const CREATED_AT = '2026-12-11T00:00:00Z'

/** 重力加速度と初速（表の値の計算にも使う） */
const GRAVITY = 9.8
const SPEED = 20
const ANGLES = [15, 30, 45, 60, 75] as const

const radians = (degrees: number): number => (degrees * Math.PI) / 180

/** 図の SVG。仰角ごとの軌道を、空気抵抗の無い放物線で描く。座標は 1 m を 14 px にする */
export const trajectorySvg = (): string => {
  const scale = 14
  const origin = { x: 40, y: 250 }
  const colors = ['#5b3fa0', '#c0392b', '#1d7a5f']
  const paths = [30, 45, 60].map((degrees, index) => {
    const angle = radians(degrees)
    const flight = (2 * SPEED * Math.sin(angle)) / GRAVITY
    const points = Array.from({ length: 61 }, (_value, step) => {
      const time = (flight * step) / 60
      const x = origin.x + SPEED * Math.cos(angle) * time * scale
      const y = origin.y - (SPEED * Math.sin(angle) * time - (GRAVITY * time * time) / 2) * scale
      return `${x.toFixed(1)},${y.toFixed(1)}`
    })
    const color = colors[index] ?? '#000'
    const apexTime = flight / 2
    const apexX = origin.x + SPEED * Math.cos(angle) * apexTime * scale
    const apexY = origin.y - ((SPEED * Math.sin(angle)) ** 2 / (2 * GRAVITY)) * scale
    return `<polyline fill="none" stroke="${color}" stroke-width="3" points="${points.join(' ')}"/>
<text x="${apexX.toFixed(1)}" y="${(apexY - 10).toFixed(1)}" fill="${color}" text-anchor="middle">${String(degrees)}°</text>`
  })
  return `<svg xmlns="http://www.w3.org/2000/svg" width="660" height="290" viewBox="0 0 660 290" font-family="XITS" font-size="20">
<rect width="660" height="290" fill="#fff"/>
<path d="M ${String(origin.x)} 20 V ${String(origin.y)} H 645" fill="none" stroke="#444" stroke-width="2"/>
<text x="645" y="278" text-anchor="end" font-style="italic">x</text>
<text x="18" y="32" font-style="italic">y</text>
${paths.join('\n')}
</svg>`
}

/** 見本の文書。`figure` は図の画像のアセット名（`assets/…`） */
export const sampleDocument = (defaults: TepstDocument, figure: string): TepstDocument => {
  let count = 0
  const id = (): string => {
    count += 1
    return blockIdFromParts(Date.parse(CREATED_AT) + count, new Uint8Array([0, 0, 0, 0, 0, count]))
  }
  const text = (value: string): InlineNode => ({ type: 'text', text: value })
  const math = (src: string): InlineNode => ({ type: 'math', id: id(), syntax: 'typst', src })
  const display = (src: string): InlineNode => ({ type: 'math', id: id(), syntax: 'typst', src, display: true })
  const paragraph = (...children: InlineNode[]): BlockNode => ({ type: 'paragraph', id: id(), children })
  const heading = (value: string): BlockNode => ({ type: 'heading', id: id(), level: 1, children: [text(value)] })
  const row = (...cells: InlineNode[][]) => ({
    id: id(),
    cells: cells.map((children) => ({ id: id(), children: [paragraph(...children)] })),
  })

  const body: BlockNode[] = [
    { type: 'title', id: id(), children: [text('斜方投射の到達距離')] },
    heading('はじめに'),
    paragraph(
      text('水平な地面から，初速 '),
      math('v_0'),
      text('，仰角 '),
      math('theta'),
      text(' で投げた物体の運動を考える．空気抵抗は無いものとし，重力加速度を '),
      math('g'),
      text(' とする．'),
    ),
    heading('運動の式'),
    paragraph(
      text('時刻 '),
      math('t'),
      text(' における位置 '),
      math('(x, y)'),
      text(' は，次のように表される．'),
      display('x = v_0 t cos theta, quad y = v_0 t sin theta - 1/2 g t^2'),
      text('.地面に落ちるのは '),
      math('y = 0'),
      text(' となるときなので，滞空時間 '),
      math('T'),
      text(' と到達距離 '),
      math('R'),
      text(' は'),
      display('T = (2 v_0 sin theta) / g, quad R = v_0 T cos theta = (v_0^2 sin 2 theta) / g'),
      text('.したがって，到達距離は '),
      math('theta = 45 degree'),
      text(' のとき最も大きくなる．'),
    ),
    { type: 'figure', id: id(), asset: figure, width: '60%', caption: [text('仰角ごとの軌道')] },
    heading('仰角と到達距離'),
    paragraph(
      text('初速を '),
      math(`v_0 = ${String(SPEED)} "m/s"`),
      text('，重力加速度を '),
      math(`g = ${String(GRAVITY)} med "m/s"^2`),
      text(' としたときの値を次の表に示す．'),
    ),
    {
      type: 'table',
      id: id(),
      headerRows: 1,
      rows: [
        row(
          [text('仰角 '), math('theta')],
          [text('滞空時間 '), math('T'), text(' / s')],
          [text('到達距離 '), math('R'), text(' / m')],
        ),
        ...ANGLES.map((degrees) => {
          const angle = radians(degrees)
          return row(
            [math(`${String(degrees)} degree`)],
            [text(((2 * SPEED * Math.sin(angle)) / GRAVITY).toFixed(2))],
            [text(((SPEED ** 2 * Math.sin(2 * angle)) / GRAVITY).toFixed(1))],
          )
        }),
      ],
    },
    paragraph(
      text('表のとおり，仰角の和が '),
      math('90 degree'),
      text(' となる 2 つの投げ方は，滞空時間が違っても，同じ到達距離になる．'),
    ),
  ]

  return {
    ...defaults,
    meta: {
      ...defaults.meta,
      docId: '5a1d0c7e9b3f4e2a8c6d1f0b7a2e4c91',
      title: '斜方投射の到達距離',
      createdAt: CREATED_AT,
      updatedAt: CREATED_AT,
      generator: 'tepst/1.0.0-alpha.1',
    },
    settings: {
      ...defaults.settings,
      text: { ...defaults.settings.text, firstLineIndent: '1em' },
      heading: { numbering: '1.' },
    },
    body,
  }
}
