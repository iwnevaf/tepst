#set page(paper: "a4", flipped: false, margin: (top: 20mm, bottom: 20mm, left: 22mm, right: 22mm), columns: 1)
#set text(font: ((name: "Noto Serif JP", covers: regex("[\u{3000}-\u{30FF}\u{31F0}-\u{33FF}\u{3400}-\u{9FFF}\u{F900}-\u{FAFF}\u{FE30}-\u{FE4F}\u{FF00}-\u{FFEF}\u{20000}-\u{3FFFF}]")), "XITS", "Noto Serif JP"), size: 10.5pt, lang: "ja")
#show math.equation: set text(font: ((name: "Noto Serif JP", covers: regex("[\u{3000}-\u{30FF}\u{31F0}-\u{33FF}\u{3400}-\u{9FFF}\u{F900}-\u{FAFF}\u{FE30}-\u{FE4F}\u{FF00}-\u{FFEF}\u{20000}-\u{3FFFF}]")), "XITS Math", "XITS", "Noto Serif JP"))
#set par(leading: 0.65em, justify: true)
#show title: set align(center)
#show title: set par(justify: false)
#set heading(numbering: "1.")
#title[振り子の長さと周期を調べる実験レポート]

#heading(level: 1)[目的]

振り子の長さ$L$を変え，1往復にかかる時間（周期$T$）がどう変わるかを調べる．

#heading(level: 1)[測定方法]

糸，おもり，スタンド，定規，ストップウォッチを使う．振り子の長さは，支点からおもりの中心までとする．

#figure(image("assets/898dfe6729a5f9c0e7a9444dd57653f364ac895dcca7578bddb295fd9e3da09d.svg", width: 62%), caption: [振り子の長さ$L$の測り方（模式図）])

#enum[糸の長さを調整し，支点からおもりの中心までの距離を測る．][糸が鉛直線から5度ほど傾く位置までおもりを引き，押さずに放す．][おもりが最下点を同じ向きに通るたびに数え，最初の通過から10往復分の時間を測る．長さを変えて繰り返す．]

#heading(level: 1)[結果]

次の表は例示データである．10往復の時間を10で割り，1往復の周期を求めた．

#align(center, block(align(start, table(columns: 3, table.header([#set text(weight: "bold")
長さ（m）], [#set text(weight: "bold")
10往復の時間（s）], [#set text(weight: "bold")
周期（s）]), [0.25], [10.1], [1.01], [0.50], [14.2], [1.42], [1.00], [20.0], [2.00]))))

#heading(level: 1)[考察]

振れ角が小さいとき，周期は長さと重力加速度$g$を使って近似できる．$ T approx 2 pi sqrt(L / g) $

この式では，長さを4倍にすると周期は2倍になる．表でも，最も短い条件から最も長い条件に変えると，周期は1.01秒から2.00秒になり，ほぼ2倍だった．手動計時のばらつきを確かめるには，各条件で数回測り，平均と測定値の範囲を記録する．
