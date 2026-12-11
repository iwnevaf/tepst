#set page(paper: "a4", flipped: false, margin: (top: 25mm, bottom: 25mm, left: 20mm, right: 20mm), columns: 1)
#set text(font: ((name: "Noto Serif JP", covers: regex("[\u{3000}-\u{30FF}\u{31F0}-\u{33FF}\u{3400}-\u{9FFF}\u{F900}-\u{FAFF}\u{FE30}-\u{FE4F}\u{FF00}-\u{FFEF}\u{20000}-\u{3FFFF}]")), "XITS", "Noto Serif JP"), size: 10.5pt, lang: "en")
#show math.equation: set text(font: ((name: "Noto Serif JP", covers: regex("[\u{3000}-\u{30FF}\u{31F0}-\u{33FF}\u{3400}-\u{9FFF}\u{F900}-\u{FAFF}\u{FE30}-\u{FE4F}\u{FF00}-\u{FFEF}\u{20000}-\u{3FFFF}]")), "XITS Math", "XITS", "Noto Serif JP"))
#set par(leading: 1.0em, justify: true)
#show title: set align(center)
#show title: set par(justify: false)
#set heading(numbering: "1.1")
Warnings do not stop the preview.

#block(stroke: 0.5pt + red, inset: 0.5em, width: 100%)[#raw("a$b")]

$x$\u{20}and\u{20}#box(stroke: 0.5pt + red, inset: (x: 0.2em), outset: (y: 0.2em))[#raw("α a$ b $c")]

#text(font: "Tepst No Such Font")[Fallback font]

