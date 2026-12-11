# Bundled fonts

Only two Latin-only subsets are bundled. Everything else (Korean, Japanese, symbols) uses fonts that
already ship with Windows. Nothing is loaded from the network.

| File                              | Source                                                                                                            | Licence                             | Size    |
| --------------------------------- | ----------------------------------------------------------------------------------------------------------------- | ----------------------------------- | ------- |
| `inter-latin-wght.woff2`          | Inter 4.1 (rsms/inter release), opsz pinned to 14, wght 400-700, Latin + general punctuation + arrows U+2190-2193 | SIL OFL 1.1 (`OFL-Inter.txt`)       | 29.0 KB |
| `noto-serif-jp-latin-wght.woff2`  | Noto Serif JP via @fontsource-variable/noto-serif-jp 5.3.2, Latin slice, wght 200-900                             | SIL OFL 1.1 (`OFL-NotoSerifJP.txt`) | 32.6 KB |
| `noto-serif-jp-arrow-right.woff2` | same package, slice 107, U+2192 only                                                                              | SIL OFL 1.1                         | 1.1 KB  |
| `noto-serif-jp-arrow-left.woff2`  | same package, slice 94, U+2190 only                                                                               | SIL OFL 1.1                         | 1.2 KB  |

Rebuild notes: `scripts/fonts/build-fonts.py`.
