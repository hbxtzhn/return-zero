"""Build the small Chinese control face from the bundled OFL reading font.

Run python tools/menu-font.py after changing control labels. Unlisted glyphs
and user-authored text can still fall back to the host's UI font.
"""
from pathlib import Path
from fontTools import subset
from fontTools.ttLib import TTFont

root = Path(__file__).resolve().parents[1]
fonts = root / 'web/fonts'
web = root / 'src/web'
labels = [web / name for name in (
    'settings/messages.js', 'settings/host-messages.js', 'settings/interface.js',
    'recap-dialog.js', 'related/panel.js', 'related/suggestions.js',
    'related/references.js', 'related/answer-panel.js', 'branch-document.js',
    'reading-blocks.js', 'reading-outline.js',
    'learning-trail.js', 'github/guide-panel.js', 'github/source-navigation.js',
    'github/source-reader.js', 'learning.js',
)]
font = TTFont(fonts / 'round.woff2', recalcTimestamp=False)
points = {ord(c) for path in labels for c in path.read_text(encoding='utf-8') if ord(c) >= 0x3000}
options = subset.Options()
options.name_IDs = ['*']
options.name_languages = ['*']
sub = subset.Subsetter(options=options)
sub.populate(unicodes=points)
sub.subset(font)
name = 'ReturnZero-controls'
for record in font['name'].names:
    if record.nameID in (1, 3, 4, 6, 16, 18, 21, 25):
        record.string = name.encode(record.getEncoding())
if 'CFF ' in font:
    cff = font['CFF '].cff
    cff.fontNames[0] = name
    cff.topDictIndex[0].FullName = name
    cff.topDictIndex[0].FamilyName = name
font.save(fonts / 'controls.woff2')
