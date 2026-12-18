<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="assets/DelionBot_black_bg.png">
    <img src="assets/DelionBot_white_bg.png" alt="Delion Bot logo" width="112">
  </picture>
</p>

# Delion Bot

A local-first personal agent for your desktop. Work with the files, projects, and services you choose, from one workspace powered by [Pi](https://github.com/earendil-works/pi).

English · [简体中文](docs/i18n/README.zh-CN.md)

[Get started](#get-started) · [Capabilities](#capabilities) · [Build from source](#build-from-source) · [Contributing (中文)](CONTRIBUTING.md)

## Get started

Download your installer from [GitHub Releases](https://github.com/Inexplicable-YL/delion-bot/releases). If installers are not available yet, [build from source](#build-from-source).

| Platform                      | Package          | Status                 |
| ----------------------------- | ---------------- | ---------------------- |
| Windows x64                   | `.exe`           | Primary release target |
| Apple Silicon macOS           | `.dmg` or `.zip` | Preview                |
| Intel macOS and Linux desktop | None             | Not supported          |

The first release uses separate data and workspace directories. It does not import data from Dela or earlier versions. Check GitHub Releases for updates and install them manually.

Read the [terms of use (中文)](docs/terms.md) and [privacy terms (中文)](docs/privacy.md) before installing or using Delion Bot.

1. Open Delion Bot and select a model provider in the setup wizard. Enter your own API key, or use a compatible endpoint that you run.
2. Start a chat or open a local folder as a project. You can skip the model step and set it up later.
3. Start in Plan mode for a read-only task. For example: “Read `@README.md` and explain how to run this project. Do not change any files.”

## Capabilities

| Area                   | What you can do                                                                                                                                                                           |
| ---------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Agent sessions         | Reference files and sessions with `@`. Branch a chat, ask a side question, or let a goal continue across turns. Run commands and delegate tasks to subagents in the background.           |
| Project workspace      | Edit Markdown and text files, preview documents, inspect Git changes, and use a project terminal. Run `/review` for read-only code review.                                                |
| Remote projects        | Open a Linux project over SSH. Browse its files and run tools on the remote host while Delion Bot keeps the chat history on your desktop.                                                 |
| Tools and integrations | Add Skills (reusable instructions), connect tools through Model Context Protocol (MCP), or authorize apps through Composio or Pipedream. The agent can combine tool calls in one program. |
| Personal tasks         | Schedule one-time or recurring requests while the app runs. Use your own hosting account to [publish static sites (中文)](docs/deploy.md) on Cloudflare, Netlify, Vercel, or EdgeOne.     |

## Data and permissions

Delion Bot stores chats and settings on your device and has no Delion Bot account. Local storage does not mean offline inference. Your model provider receives the context that the agent needs, such as messages, selected files, and tool results.

The agent can read files and run commands. The file sandbox limits writes in restricted modes but does not isolate reads or network access. Full Access runs commands with the permissions of your operating system or SSH account. Review actions before you approve them, and only connect services that you trust.

The [privacy terms (中文)](docs/privacy.md) describe the data sent to each service. To report a security problem privately, follow the [security policy (中文)](SECURITY.md).

## Build from source

Use the Node.js version in [`.node-version`](.node-version), the pnpm version in [`package.json`](package.json), and Go 1.25.2 or later. On Windows, install Git for Windows to use the agent’s Bash tool in development.

```sh
git clone https://github.com/Inexplicable-YL/delion-bot.git
cd delion-bot
pnpm install --frozen-lockfile
pnpm dev
```

Run `pnpm check` for the full project checks. Run `pnpm package:dist` on Windows x64 or Apple Silicon macOS to build local installers without publishing them. See the [development guide (中文)](docs/DEVELOPMENT.md) for the toolchain, architecture, and verification steps.

## Project links

- [Issue tracker](https://github.com/Inexplicable-YL/delion-bot/issues), [contribution guide (中文)](CONTRIBUTING.md), and [project scope (中文)](docs/what-we-not-do.md)
- [Changelog (中文)](CHANGELOG.md), [release guide (中文)](docs/RELEASE.md), and [architecture decisions (中文)](docs/adr/README.md)
- [License](LICENSE) and [third-party notices](THIRD_PARTY_NOTICES.md)

## License and credits

Delion Bot is based on [Dela](https://github.com/Chang-Yo/Dela) and started as a separate project on November 20, 2026. The project code is under [GPL-3.0-or-later](LICENSE). Third-party code and assets retain their original rights and licenses.

Thanks to the Dela authors and contributors, the Delion Bot contributors, and [FRAMENEO](https://www.frameneo.com/) for providing package delivery to the upstream project.
