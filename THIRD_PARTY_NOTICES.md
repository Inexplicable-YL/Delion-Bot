# Third-party notices

Delion Bot is based on [Dela](https://github.com/Chang-Yo/Dela). The project code is distributed under [GPL-3.0-or-later](LICENSE). Third-party components retain their own licenses.

| Component                                 | Source and license                                                                                                                                                         |
| ----------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Pi agent and model runtime                | [Pi](https://github.com/earendil-works/pi), [MIT](LICENSES/pi.txt)                                                                                                         |
| Design tokens and icons                   | [beautiful-ui](LICENSES/beautiful-ui.txt) and [Heroicons](LICENSES/heroicons.txt) (MIT)                                                                                    |
| Agent prompts and review behavior         | [OpenAI Codex](LICENSES/codex.txt) (Apache-2.0), [DeepSeek Harness](LICENSES/deepseek-harness.txt) and [MiniMax Code](LICENSES/minimax-code.txt) (MIT)                     |
| Fonts                                     | [Inter](LICENSES/inter.txt) (SIL Open Font License 1.1)                                                                                                                    |
| Screenshots and program execution         | [modern-screenshot](LICENSES/modern-screenshot.txt) (MIT), [QuickJS and its bindings](LICENSES/quickjs-emscripten.txt) (MIT)                                               |
| Go runtime in the helper and file sandbox | [Go](https://github.com/golang/go), [BSD-3-Clause](LICENSES/go.txt)                                                                                                        |
| Search tools                              | [ripgrep and fd](vendor/bin/README.md), including the copy of ripgrep sent to Linux SSH hosts                                                                              |
| Windows SSH client                        | [Win32-OpenSSH and LibreSSL](vendor/openssh/README.md)                                                                                                                     |
| Windows Bash and Git                      | [MinGit](https://github.com/git-for-windows/git/releases/tag/v2.56.0.windows.2). The package includes the upstream license in `resources/mingit`.                          |
| Spreadsheet library                       | [SheetJS Community Edition](https://docs.sheetjs.com/docs/getting-started/installation/nodejs/), Apache-2.0. The checked-in archive in `vendor/xlsx` includes its license. |

Installers include the project license and checked-in notices in `resources/notices` (`Contents/Resources/notices` on macOS). The Vite bundles include generated `BUNDLE_LICENSES.md` files. Electron includes licenses for Electron and Chromium. The packaged search and SSH tools keep their notices next to the binaries.

The repository history contains [Italianno](LICENSES/italianno.txt), a font under the SIL Open Font License 1.1 that current installers do not use.

See [`pnpm-lock.yaml`](pnpm-lock.yaml) for exact JavaScript dependency versions. The tagged source and build instructions are available from [GitHub Releases](https://github.com/Inexplicable-YL/delion-bot/releases).
