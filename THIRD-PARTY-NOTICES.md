# Third-party notices

Ollys Desk is built on **Code - OSS**, the open-source project behind Visual Studio Code
(<https://github.com/microsoft/vscode>), which Microsoft publishes under the MIT licence.

This repository does not contain the VS Code source. It contains:

- `core.patch`, a patch against that source. A patch quotes the lines around each change, so it holds small
  portions of Microsoft's code.
- Ollys Desk's own files (`extension/`, `core-files/`, the scripts and the demo), under the MIT licence in
  [LICENSE](LICENSE).

`Get-VSCode.ps1` downloads the VS Code source from Microsoft's repository to your machine. That copy comes
with its own `LICENSE.txt` and `ThirdPartyNotices.txt`, which cover VS Code and everything it bundles.

## Code - OSS (Visual Studio Code open source)

```
MIT License

Copyright (c) 2015 - present Microsoft Corporation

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

## Trademarks

"Visual Studio Code", "VS Code" and the Visual Studio Code logo are trademarks of Microsoft Corporation. The
MIT licence does not grant rights to them. Ollys Desk is a separate product with its own name and icon. It is
not affiliated with, sponsored by or endorsed by Microsoft, and it is not Visual Studio Code.

## Extensions

This repository contains no extensions other than Ollys Desk's own. It names others, which your machine
downloads from [Open VSX](https://open-vsx.org) under each extension's own licence:

- **Built in at build time** (listed in `core.patch`, all MIT at the pinned versions): EditorConfig, Prettier,
  ESLint, Red Hat YAML, markdownlint, Rainbow CSV, REST Client, Jinja HTML, Tailwind CSS, Vitest.
- **Offered at first launch, installed only if you say yes** (`extension/media/default-extensions.json`): each
  under its own licence. Most are MIT. **Google Cloud Data** (`googlecloudtools.datacloud`) is under Google's
  own terms, and **GitLens** has parts under its own separate licence.
- **Offered separately:** **Claude Code** (`anthropic.claude-code`) is proprietary software of Anthropic PBC
  and is subject to Anthropic's terms.

Microsoft's Visual Studio Marketplace is not used: its terms limit it to Microsoft's own products.
