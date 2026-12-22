# Third-Party Notices

This project was developed after reviewing several open-source browser extensions.
The implementation in this repository is original TypeScript/React code, but the
following MIT-licensed projects informed its architecture, algorithms, and
protocol design. Their license notices are reproduced below.

## yt-subtitle-translate

- Source: https://github.com/guoshihong06/yt-subtitle-translate
- Copyright (c) 2026 Shihong Guo
- License: MIT
- Ideas adopted: MAIN-world interception of `/api/timedtext`, caption
  cleaning/sentence segmentation pipeline, OpenAI-compatible client shape,
  JSON-array translation prompt protocol.

```text
MIT License

Copyright (c) 2026 Shihong Guo

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```

## BringYourSub

- Source: https://github.com/Vartmor/BringYourSub
- Copyright (c) 2025 Muhammed Köseoğlu
- License: MIT
- Ideas adopted: Whisper-compatible transcription fallback for videos without
  captions, whole-context ("context lock") subtitle translation concept.

```text
MIT License

Copyright (c) 2025 Muhammed Köseoğlu

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```

## Projects referenced for comparison only

- bilingualtube (GPL-3.0): https://github.com/rxliuli/bilingualtube — no code copied.
- dual-read: https://github.com/skys-mission/dual-read — no code copied.
- yt-dual-subs (MIT): https://github.com/Gythiro/yt-dual-subs — no code copied.

## Runtime dependencies

Runtime bundles include React and React DOM (MIT). Build/test tooling includes
Vite, CRXJS, TypeScript, and Vitest under their respective licenses.
