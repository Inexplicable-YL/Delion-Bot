<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="../../assets/DelionBot_black_bg.png">
    <img src="../../assets/DelionBot_white_bg.png" alt="Delion Bot 图标" width="112">
  </picture>
</p>

# Delion Bot

Delion Bot 是一个本地优先的个人 Agent 桌面应用，基于 [Pi](https://github.com/earendil-works/pi) 构建。你可以在同一个工作台里处理文件、管理项目，并使用自己连接的服务。

[English](../../README.md) · 简体中文

[快速开始](#快速开始) · [核心能力](#核心能力) · [从源码运行](#从源码运行) · [参与贡献](../../CONTRIBUTING.md)

## 快速开始

从 [GitHub Releases](https://github.com/Inexplicable-YL/delion-bot/releases) 下载对应平台的安装包。如果还没有安装包，可以[从源码运行](#从源码运行)。

| 平台                        | 安装包           | 状态         |
| --------------------------- | ---------------- | ------------ |
| Windows x64                 | `.exe`           | 主要发布平台 |
| Apple Silicon macOS         | `.dmg` 或 `.zip` | 预览         |
| Intel macOS 和 Linux 桌面端 | 无               | 暂不支持     |

首版使用独立的应用数据目录和工作目录，不导入 Dela 或旧版的数据。请到 GitHub Releases 查看并手动安装更新。

安装或使用前，请阅读[使用条款](../terms.md)和[隐私条款](../privacy.md)。

1. 打开 Delion Bot，在引导中选择模型服务。填入自己的 API Key，也可以接入自建的兼容服务。
2. 新建随聊，或打开本地文件夹作为项目。模型配置可以跳过，之后再到设置中补充。
3. 第一次可以切到「计划模式」试一个只读任务，例如：「读一下 `@README.md`，告诉我如何运行这个项目。先不要改文件。」

## 核心能力

| 场景       | 能做什么                                                                                                                           |
| ---------- | ---------------------------------------------------------------------------------------------------------------------------------- |
| Agent 对话 | 用 `@` 引用文件和会话。可以分支对话、开旁问，或让目标跨多轮继续推进。命令和子 Agent 可以在后台运行。                               |
| 项目工作台 | 编辑 Markdown 和文本，预览文档，查看 Git 改动，使用项目终端。用 `/代码审查`（`/review`）执行只读审查。                             |
| 远程项目   | 通过 SSH 打开 Linux 项目。工具调用和文件浏览在远端进行，对话记录保存在本机。                                                       |
| 工具与扩展 | 导入 Skills，接入 MCP 工具，或通过 Composio、Pipedream 授权使用第三方应用。Agent 可以在一段程序中组合调用多项工具。                |
| 个人事务   | 应用运行时可以按计划投递一次或重复任务。也可以使用自己的 Cloudflare、Netlify、Vercel 或 EdgeOne 账号[发布静态网站](../deploy.md)。 |

## 数据与权限

Delion Bot 将对话和设置存放在本机，不需要 Delion Bot 账号。本地存储不等于离线推理。运行 Agent 时，消息、引用的文件和工具结果等上下文会发到你选择的模型服务。

Agent 可以读取文件、执行命令。受限模式的文件沙箱限制写入，不隔离读取或联网。完全访问模式下，命令使用你的系统账户或 SSH 账户权限。请复核要批准的操作，只连接信任的服务。

数据的具体去向见[隐私条款](../privacy.md)。如发现漏洞，请按[安全策略](../../SECURITY.md)私下报告。

## 从源码运行

使用 [`.node-version`](../../.node-version) 指定的 Node.js、[`package.json`](../../package.json) 指定的 pnpm，以及 Go 1.25.2 或更新版本。在 Windows 上开发时，Agent 的 Bash 工具需要 Git for Windows。

```sh
git clone https://github.com/Inexplicable-YL/delion-bot.git
cd delion-bot
pnpm install --frozen-lockfile
pnpm dev
```

运行 `pnpm check` 执行全量检查。在 Windows x64 或 Apple Silicon macOS 上运行 `pnpm package:dist` 可生成本地安装包，不会发布。环境配置、架构和验证步骤见[开发指南](../DEVELOPMENT.md)。

## 项目文档

- [问题反馈](https://github.com/Inexplicable-YL/delion-bot/issues)、[贡献指南](../../CONTRIBUTING.md)、[功能边界](../what-we-not-do.md)
- [更新记录](../../CHANGELOG.md)、[发布指南](../RELEASE.md)、[架构决策](../adr/README.md)
- [许可证](../../LICENSE)、[第三方声明](../../THIRD_PARTY_NOTICES.md)

## 许可与致谢

Delion Bot 基于 [Dela](https://github.com/Chang-Yo/Dela) 的源码修改，于 2026 年 11 月 20 日成为独立项目。项目代码以 [GPL-3.0-or-later](../../LICENSE) 发布，第三方代码和素材保留原有权利与许可。

感谢 Dela 的作者和贡献者、Delion Bot 的贡献者，以及曾为上游项目提供软件包分发服务的 [FRAMENEO](https://www.frameneo.com/)。
