#set page(paper: "a4", flipped: false, margin: (top: 25mm, bottom: 25mm, left: 20mm, right: 20mm), columns: 1)
#set text(font: ((name: "Noto Serif JP", covers: regex("[\u{3000}-\u{30FF}\u{31F0}-\u{33FF}\u{3400}-\u{9FFF}\u{F900}-\u{FAFF}\u{FE30}-\u{FE4F}\u{FF00}-\u{FFEF}\u{20000}-\u{3FFFF}]")), "XITS", "Noto Serif JP"), size: 10.5pt, lang: "ja")
#show math.equation: set text(font: ((name: "Noto Serif JP", covers: regex("[\u{3000}-\u{30FF}\u{31F0}-\u{33FF}\u{3400}-\u{9FFF}\u{F900}-\u{FAFF}\u{FE30}-\u{FE4F}\u{FF00}-\u{FFEF}\u{20000}-\u{3FFFF}]")), "XITS Math", "XITS", "Noto Serif JP"))
#set par(leading: 1.0em, justify: true)
#show title: set align(center)
#show title: set par(justify: false)
#set heading(numbering: "1.1")
#heading(level: 1)[同梱フォントでの組版]

和文は Noto Serif JP、欧文は XITS で組む。#strong[太字の和文]と#emph[Italic]、等幅の\u{20}#raw("code()")。数式は XITS Math で、式の中の和文も和文フォントで組む:\u{20}$"速度" = (Delta x) / (Delta t)$。

$ sum_(k=1)^n k = (n(n+1)) / 2 $
