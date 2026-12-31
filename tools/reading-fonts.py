"""Regenerate the optional web-only reading faces with fontTools[woff].

Usage: python tools/reading-fonts.py DIRECTORY
Supply the upstream files listed below and their licenses as <project>.ofl.
See THIRD_PARTY_NOTICES.md for upstream projects and versions. Normal builds
copy the resulting assets and do not require Python or network access.
"""
from pathlib import Path
import sys
from fontTools import subset
from fontTools.ttLib import TTFont

SOURCE = Path(sys.argv[1])
OUT = Path(__file__).resolve().parents[1] / 'web/fonts'
OUT.mkdir(exist_ok=True)
FACES = {
    'book': ('LxgwWenKai-Screen', 'LXGWWenKaiScreen.ttf'),
    'print': ('zhuque', 'ZhuqueFangsong-Regular.ttf'),
    'round': ('ChillRoundGothic', 'ChillRoundGothic_Regular.otf'),
    'hand': ('yozai-font', 'Yozai-Medium.ttf'),
}
# GB 2312 plus punctuation, Latin, kana and symbols. Keep the remaining
# supported characters in a separate fallback face for uncommon text.
common = set(range(0x3400)) | set(range(0xfe00, 0x10000))
for row in range(0xb0, 0xf8):
    for col in range(0xa1, 0xff):
        common.update(map(ord, bytes([row, col]).decode('gb2312', errors='ignore')))

for key, (project, filename) in FACES.items():
    license_text = (SOURCE / (project + '.ofl')).read_text(encoding='utf-8-sig')
    assert 'SIL OPEN FONT LICENSE Version 1.1' in license_text
    (OUT / (key + '-OFL.txt')).write_text('\n'.join(line.rstrip() for line in license_text.splitlines()).strip()+'\n', encoding='utf-8', newline='\n')
    for extra in [False, True]:
        name = key + ('-extra' if extra else '')
        font = TTFont(SOURCE / filename, recalcTimestamp=False)
        points = set(font.getBestCmap())
        opts = subset.Options()
        opts.name_IDs = ['*']
        opts.name_languages = ['*']
        sub = subset.Subsetter(options=opts)
        sub.populate(unicodes=points-common if extra else points & common)
        sub.subset(font)
        # Use distinct names for derivatives, preserving copyrights and OFL.
        family = 'ReturnZero-' + name
        table = font['name']
        for record in list(table.names):
            if record.nameID in (1, 3, 4, 6, 16, 18, 21, 25):
                record.string = family.encode(record.getEncoding())
        if 'CFF ' in font:
            cff = font['CFF '].cff
            cff.fontNames[0] = family
            cff.topDictIndex[0].FullName = family
            cff.topDictIndex[0].FamilyName = family
        font.flavor = 'woff2'
        font.save(OUT / (name + '.woff2'))
        print(name, len(font.getBestCmap()), flush=True)
