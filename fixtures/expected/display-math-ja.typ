#set page(paper: "a4", flipped: false, margin: (top: 25mm, bottom: 25mm, left: 20mm, right: 20mm), columns: 1)
#set text(font: ((name: "Noto Serif JP", covers: regex("[\u{3000}-\u{30FF}\u{31F0}-\u{33FF}\u{3400}-\u{9FFF}\u{F900}-\u{FAFF}\u{FE30}-\u{FE4F}\u{FF00}-\u{FFEF}\u{20000}-\u{3FFFF}]")), "XITS", "Noto Serif JP"), size: 10.5pt, lang: "ja")
#show math.equation: set text(font: ((name: "Noto Serif JP", covers: regex("[\u{3000}-\u{30FF}\u{31F0}-\u{33FF}\u{3400}-\u{9FFF}\u{F900}-\u{FAFF}\u{FE30}-\u{FE4F}\u{FF00}-\u{FFEF}\u{20000}-\u{3FFFF}]")), "XITS Math", "XITS", "Noto Serif JP"))
#set par(leading: 1.0em, justify: true)
#show title: set align(center)
#show title: set par(justify: false)
#set heading(numbering: "1.1")
#let tepst-par(body) = { h(1em); body }
#heading(level: 1)[段落の中の別行数式]

#tepst-par[見出しの直後の段落は字下げする。和は$ sum_(k=1)^n k = (n(n+1)) / 2, $ここで n は正の整数である。式の後の続きは字下げしない。]

#tepst-par[新しい段落は字下げする。LaTeX の式でも句読点を式の内側に移す:$ integral_(0)^(1) x^(2) thin d x = 1/3。 $]

$ e^(i pi) + 1 = 0 $別行数式で始まる段落は字下げしない。
