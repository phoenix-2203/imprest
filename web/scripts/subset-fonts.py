"""Rebuilds web/public/fonts from the npm font packages: Latin-only woff2, Newsreader pinned to weights 400-600.
Run from web/: python3 scripts/subset-fonts.py  (needs: pip install fonttools brotli)"""
import os
from fontTools import subset
from fontTools.ttLib import TTFont
from fontTools.varLib import instancer

NM = "../node_modules"
LATIN = "U+0020-007E,U+00A0-00FF,U+0131,U+0152-0153,U+02C6,U+02DA,U+02DC,U+2013-2014,U+2018-201E,U+2022,U+2026,U+2032-2033,U+20AC,U+2122,U+2190-2193,U+2212,U+2713,U+2715"
JOBS = [
    (f"{NM}/geist/dist/fonts/geist-sans/Geist-Variable.woff2", "geist.woff2", LATIN, None),
    (f"{NM}/geist/dist/fonts/geist-mono/GeistMono-Variable.woff2", "geist-mono.woff2", LATIN, None),
    (f"{NM}/@fontsource-variable/newsreader/files/newsreader-latin-wght-normal.woff2", "newsreader.woff2", LATIN, (400, 600)),
    (f"{NM}/@fontsource-variable/newsreader/files/newsreader-latin-wght-italic.woff2", "newsreader-italic.woff2", LATIN, (400, 600)),
    # Geist has no naira sign; Newsreader's latin-ext file does, so display amounts keep one face.
    (f"{NM}/@fontsource-variable/newsreader/files/newsreader-latin-ext-wght-normal.woff2", "newsreader-naira.woff2", "U+20A6", (400, 600)),
]
os.makedirs("public/fonts", exist_ok=True)
for src, out, rng, wght in JOBS:
    font = TTFont(src)
    if wght:
        font = instancer.instantiateVariableFont(font, {"wght": wght})
    opts = subset.Options()
    opts.flavor = "woff2"
    opts.layout_features = ["kern", "liga", "calt", "lnum", "tnum", "pnum", "zero", "ss01"]
    sub = subset.Subsetter(opts)
    sub.populate(unicodes=subset.parse_unicodes(rng))
    sub.subset(font)
    subset.save_font(font, f"public/fonts/{out}", opts)
    print(f"{out:28} {os.path.getsize(f'public/fonts/{out}'):>7} bytes")
