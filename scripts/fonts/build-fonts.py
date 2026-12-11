# Reference only: how public/fonts/*.woff2 were produced (run in a throwaway venv with fonttools + brotli).
# Inter: official release https://github.com/rsms/inter v4.1 (InterVariable.ttf). Noto Serif JP: @fontsource-variable/noto-serif-jp 5.3.2.
import subprocess, sys, shutil
from fontTools.ttLib import TTFont
from fontTools.varLib import instancer
from fontTools import subset

LATIN = "U+0020-007E,U+00A0-00FF,U+0131,U+0152-0153,U+02BB-02BC,U+02C6,U+02DA,U+02DC,U+2000-206F,U+20AC,U+2122,U+2190-2193,U+2212,U+2215"
def sub(src, dst, unicodes, keep_layout=True):
    opts = subset.Options()
    opts.flavor = 'woff2'
    opts.layout_features = ['kern','liga','calt','ccmp','locl','mark','mkmk','tnum','case'] if keep_layout else []
    opts.name_IDs = [0,1,2,3,4,5,6,13,14]   # keep copyright/licence name records
    opts.notdef_outline = True
    opts.hinting = False
    f = TTFont(src)
    s = subset.Subsetter(opts)
    s.populate(unicodes=subset.parse_unicodes(unicodes))
    s.subset(f)
    f.flavor = 'woff2'
    f.save(dst)

# Inter: pin opsz, keep wght 400-700
f = TTFont('inter-src/InterVariable.ttf')
f = instancer.instantiateVariableFont(f, {'opsz': 14, 'wght': (400, 700)})
f.save('out/inter-tmp.ttf')
sub('out/inter-tmp.ttf', 'out/inter-latin-wght.woff2', LATIN)

# Noto Serif JP: latin slice as shipped, plus single-glyph arrow files from the slices that hold them
base = 'pk/x-fontsource-variable-noto-serif-jp-5.3.2/package/files/'
shutil.copy(base + 'noto-serif-jp-latin-wght-normal.woff2', 'out/noto-serif-jp-latin-wght.woff2')
sub(base + 'noto-serif-jp-107-wght-normal.woff2', 'out/noto-serif-jp-arrow-right.woff2', 'U+2192', keep_layout=False)
sub(base + 'noto-serif-jp-94-wght-normal.woff2', 'out/noto-serif-jp-arrow-left.woff2', 'U+2190', keep_layout=False)
