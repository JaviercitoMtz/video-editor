# Subtitle fonts

The six original Google Fonts TTFs retain their internal names for legacy
exports. The `ve-*.ttf` files provide the static weights used by new text in
Chromium line measurement, JASSUB preview and FFmpeg export. Each static face
has a unique internal name so libass selects it directly. The included
`OFL-*.txt` files contain the licenses.

`npm run prepare-fonts` can restore a missing original file. To regenerate the
static fonts and size table, install Python FontTools and run
`python scripts/generate-font-metrics.py <Poppins-Bold.ttf path>` with the
[upstream Poppins Bold TTF](https://github.com/google/fonts/blob/main/ofl/poppins/Poppins-Bold.ttf).
