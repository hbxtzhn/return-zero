# Third-party notices

## Ionicons

Selected SVG geometry is derived from Ionicons 5.5.4 and compiled into
Return Zero's self-contained browser assets.

The MIT License (MIT)

Copyright (c) 2015-present Ionic (http://ionic.io/)

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in
all copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN
THE SOFTWARE.

## Acorn and Babel parser

The web repository reader loads [Acorn](https://github.com/acornjs/acorn) 8.18.0
for JavaScript and [@babel/parser](https://github.com/babel/babel/tree/main/packages/babel-parser)
7.29.20 for TypeScript and JSX on demand. Parsing does not execute repository code.

MIT License

Acorn copyright (C) 2012-2022 by various contributors (see AUTHORS)

Babel parser copyright (C) 2012-2014 by various contributors (see AUTHORS)

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in
all copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN
THE SOFTWARE.

## Web reading fonts

The web app includes WOFF2 subsets under the SIL Open Font License 1.1.
`tools/reading-fonts.py` splits the original fonts by character coverage
and renames each derivative. The full copyright and license notices are in
`web/fonts/` and are copied into the web build. `tools/menu-font.py` builds
`controls.woff2` (ReturnZero-controls) from the same Chill Round Gothic subset
for Chinese interface labels, under `web/fonts/round-OFL.txt`.

| Source | Version | License file |
| --- | --- | --- |
| [LXGW WenKai Screen](https://github.com/lxgw/LxgwWenKai-Screen) | 1.530 | [book-OFL.txt](web/fonts/book-OFL.txt) |
| [Zhuque Fangsong](https://github.com/TrionesType/zhuque) | 0.212 | [print-OFL.txt](web/fonts/print-OFL.txt) |
| [Chill Round Gothic Regular](https://github.com/Warren2060/ChillRoundGothic) | 3.750 | [round-OFL.txt](web/fonts/round-OFL.txt) |
| [Yozai Medium](https://github.com/lxgw/yozai-font) | 0.868 | [hand-OFL.txt](web/fonts/hand-OFL.txt) |

The web app supports locally installed or user-imported [OPPO Sans](https://www.coloros.com/article/A00000074/)
by OPPO Guangdong Mobile Telecommunications Corp., Ltd. and uses [MiSans](https://hyperos.mi.com/font/zh/download/)
by Xiaomi Inc. when selected and available locally. Both remain subject to
their vendors' terms. Neither font is distributed with this software.

## Readability

Mozilla's Readability 0.6.0 (`@mozilla/readability`) is bundled into the web
app's workspace runtime, where it extracts the article from an imported web
page.

Copyright (c) 2010 Arc90 Inc

Licensed under the Apache License, Version 2.0 (the "License");
you may not use this file except in compliance with the License.
You may obtain a copy of the License at

   http://www.apache.org/licenses/LICENSE-2.0

Unless required by applicable law or agreed to in writing, software
distributed under the License is distributed on an "AS IS" BASIS,
WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
See the License for the specific language governing permissions and
limitations under the License.
