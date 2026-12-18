<div align="center">

<picture>
  <img src="assets/DelionBot_white_bg.png" alt="Delion Bot" width="160">
</picture>

</div>

---

<div align="center">

**Delion Bot · A local-first personal agent**
</div>

<div align="center">

_The world keeps changing. Delion Bot stays with you._

</div>

---

> [!IMPORTANT]
> 下载、安装或使用 Delion Bot，即视为你已阅读并同意本项目的[使用条款](docs/terms.md)与[隐私条款](docs/privacy.md)。
> 如果你不同意其中部分内容，可以跳过对应服务的配置、不提供该项凭据，从而仅使用其余功能；如果你不同意全部条款，请停止使用并卸载本软件。

Delion Bot 是基于 Pi 的本地优先个人 Agent 工作台。你可以在一个应用里管理项目、处理文件和使用已连接的应用。应用没有自己的账号系统；只有使用相应功能时，才连接你配置的模型或外部应用。

## 功能概览

**所有侧栏功能入口可在 “设置 > 通用 > 导航入口” 中隐藏。**

### 个人事务

- **连接器**：从侧栏底部打开「连接器」，选择 Composio 或 Pipedream 并填入一次凭据，选择应用并完成浏览器授权；两家可分别配置，同一时间只启用一家供 Agent 使用。也可以在聊天中请 Agent 连接 Gmail 等应用。自定义 MCP 在同一页面管理。HTTP 服务提示需要授权时，点击重连在浏览器登录，凭据加密保存在本机。支持动态注册的服务可用此方式，手填 Authorization 时优先使用请求头。
- **自动化任务**：在「资料」下方新建任务，或在对话中请 Agent 创建。可设置一次或重复投递、查看投递记录、暂停和立即运行。应用驻留托盘时继续调度，重启后每项任务最多补投一次。
- **网站**：在对话中请 Agent 把单个页面或前端构建产物发布到你自己的 Cloudflare、Netlify、Vercel 或 EdgeOne 账号。发布前确认文件数、总大小、平台和是否覆盖已有网站，命中疑似密钥时额外提醒。新建网站发布成功后，对话会显示网站卡片，可分享访问链接或预览本地首页。分享时优先使用最近绑定且已生效的自定义域名。「资料 › 网站」按列表或网格显示网站包，点击后跳转到「网站」页的对应网站，可复制链接、更新或删除；「网站」页也有示例和「创建新网站」，点了会打开一个填好请求的新对话。每个网站的「管理」菜单可以接着编辑、更新和打开设置；设置里可以改名、绑定域名、删除，在 Cloudflare、Netlify 和 Vercel 上还能撤销发布和恢复上线。凭据在「设置 › 网站发布」保存，只在主进程使用，不交给模型。Delion Bot 不托管网站，平台的限额、条款与费用以平台为准；中国大陆访问默认域名可能不稳定，建议绑定自定义域名。平台接口与验收状态见 [部署说明](docs/deploy.md)。
- **全局搜索**：搜索项目、会话和设置。

### Agent 功能

Delion Bot Harness 基于 Pi 构建，可以作为一款通用 agent 产品使用，并且 Delion Bot 在 Coding 领域进行了特别加强。

- **程序化工具调用**：Agent 可以用 `run_code` 在 QuickJS 沙箱中组合文件读写、命令、联网查询、会话检索、后台任务管理、Delion 操作和 MCP 工具。程序可以暂存中间数据供后续步骤复用，筛选文本和结构化结果。读取文件或调用连接器得到的图片会按调用顺序自动传给支持视觉的模型，每次程序最多传 6 张，并遵守模型当前的整请求剩余图片额度。过长的返回值会保存在会话的只读输出目录，Agent 可以按需读回。每次子调用仍遵守会话权限和审批，展开回复里的「运行程序」可查看各次调用。可随时停止。在「设置 › 内置能力 › 程序化工具调用（PTC）」中切换模式，新会话或下一次上下文压缩后生效。「保存与复用脚本」默认关闭。关闭 PTC 后，脚本开关保留原有状态，仍可见但无法修改。启用后，Agent 可将跑通的程序存为项目或个人脚本，带参数再次运行。
- **PTC 脚本接口**：每次调用先检查 `result.isError`，成功后读 `result.data`，失败时读 `result.error.code`，结构化结果附带的文本可从 `result.text` 读取。输出被截断或仍有后续分页时，`result.truncation.truncated` 为真。旧脚本需调整。保存的脚本可以静态导入同目录模块，例如 `import {format} from "./format.js"`。
- **切换会话**：切走后任务继续执行，切回来即可看到最新进度。分屏时，所有可见会话都会实时更新。
- **长对话**：向上滚动，点击「查看更早的消息」可分批展开历史。回到底部后，较早的消息会自动收起。复制会话时仍包含完整记录。
- **运行中发送消息**：默认按 Enter 插入当前对话，按 Ctrl+Enter 排队，等当前回答完成后依次发送。在「设置 › 快捷键」可互换这两个按键的操作。排队消息可编辑、直接发送或取消，退出应用后不保留。
- **目标**：用 `/目标 <任务描述>` 让 Agent 在当前会话持续推进并验证结果。输入 `/目标` 查看状态，也可以随时在目标栏编辑、暂停、继续或清除目标。自动续跑会消耗模型额度，每 256 轮需手动继续，重启应用后也需手动继续。
- **代码审查**：用 `/代码审查`（`/review`）让 Agent 只读审查改动。有未提交的改动时审查工作区，否则审查当前分支相对主分支的提交；`/代码审查 <分支> [参照分支]` 审查指定分支，参照分支默认为主分支。审查方式和自定义审查准则在「设置 › 通用 › 代码审查」中调整。
- **第三方接入**：支持导入第三方 skills、接入 MCP 服务器
- **内置 Skills**：Agent 可以读取常见文档。安装文档编辑扩展后，可在资料页创建 Word、PowerPoint 和 Excel 文件，通过悬浮对话编辑。
- **权限**：各权限模式共用命令并使用真实文件路径。随聊分别提供工作目录和交付目录，项目使用实际项目目录。受限模式的命令在会话目录就地运行，写入范围由系统沙箱限制，被拒绝时说明理由可逐次升权；完全访问等价于你的系统账户权限。文件工具隐藏 `.env` 等凭据路径。
- **联网**：提供自定义的 `web_search` 工具接入（如 DeepSeek、Brave、Google，默认关闭，需自备 API KEY）与免费的 `web_fetch` 工具（默认开启）。两者在所有权限模式下均可启用。
- **自动压缩**：按模型输出上限预留空间，最多预留半个窗口。用 `/自动压缩 8k` 提前压缩（最低 1k），用 `/自动压缩 model 模型ID` 指定同一服务商下的压缩模型，`/自动压缩 model auto` 恢复跟随会话。
- **上下文**：用 `@` 引用文件、本地文件夹或同一项目里的其他会话，Agent 按需读取；支持上传附件和选中回复添加评论，旁问可以带着当前上下文临时提问而不进入主对话，也可以从任意一条回复分支出新会话
- **Agent 编排**：主 Agent 可以派出上下文独立、工具相同的子 Agent 并行处理子任务，子会话可在只读标签中查看，可在「设置 › 内置能力」中关闭；也可以读取同一项目内其他会话的对话，比如派子 Agent 总结另一个会话
- **异步执行**：长时间的命令（开发服务器、构建）和子 Agent 可以放到后台运行，结束后结果自动回到会话，Agent 会接着处理；运行中的后台任务显示在输入框工具栏，可随时停止。插入消息会立即显示在对话中，发出后无法撤回。进程中断时未送达的插入消息会在下次打开会话时回到输入框。
- **Remote project**：把远端服务器目录登记为项目，通过 SSH 建立连接后，Delion Bot 上传 helper runtime 维持本机与服务器之间的稳定通道，Agent 的读写与命令直接在服务器上执行，远端目录变化实时同步到文件树，远端文件可在应用内预览与下载
  共享 HOME 的多个节点可以分别建立连接，helper 运行状态按节点保存。
- **会话导出**：会话顶部的「导出会话」可将当前分支保存为 ZIP，内含精简的 `session.jsonl` 聊天记录、图片、上传附件、文件引用和回复评论，可交给其他 Agent 接续工作；工具记录只保留名称、调用标识、时间和成败，省略参数、程序源码、工具输出和工具图片。正文和附件仍可能包含敏感信息，分享前请检查

### 工作台功能

- **归档**：项目与聊天的状态筛选默认选中「已启用」。打开已归档的对话时，可以选择「恢复并打开」。
- **Markdown 笔记编辑**：支持对 `.md` 文件即时渲染编辑，支持数学公式与 mermaid 流程图
- **文件编辑**：任意文本文件都能打开编辑（包括 `.env`、`Makefile`、无后缀日志），按内容而不是扩展名识别；1 MB 以上只读预览
- **Git 改动**：在本地项目的「改动」侧栏查看当前分支和未提交的文件。下方图表显示分支与合并记录，点击提交可查看文件列表和逐文件差异。选择「全部分支」只改变图表范围，工作区仍在原分支上。
- **内置终端**：跟随系统 shell（Windows 优先 PowerShell 7，macOS 为登录 shell），如果是 remote project 则默认为 ssh，默认继承项目目录作为启动路径

## 技术栈

![Electron](https://img.shields.io/badge/Electron-v45-47848F?style=for-the-badge&logo=electron&logoColor=white&labelColor=1F2328)
![React](https://img.shields.io/badge/React-v19-087EA4?style=for-the-badge&logo=react&logoColor=white&labelColor=1F2328)
![TypeScript](https://img.shields.io/badge/TypeScript-v7-3178C6?style=for-the-badge&logo=typescript&logoColor=white&labelColor=1F2328)
![Vite](https://img.shields.io/badge/Vite-v8-646CFF?style=for-the-badge&logo=vite&logoColor=white&labelColor=1F2328)
![Tailwind CSS](https://img.shields.io/badge/Tailwind_CSS-v4-06B6D4?style=for-the-badge&logo=tailwindcss&logoColor=white&labelColor=1F2328)
![Pi](https://img.shields.io/badge/Pi-v1.1-1E293B?style=for-the-badge&logoColor=white&labelColor=1F2328)
![Go](https://img.shields.io/badge/Go-v1.25-00ADD8?style=for-the-badge&logo=go&logoColor=white&labelColor=1F2328)

## 下载安装

首版不配置自动更新。可按下方说明本地构建，或运行 `pnpm package:dist` 生成当前平台的安装包。首版使用独立的应用数据和工作目录，不导入旧数据。

## 本地开发

从 `main` 创建功能分支，并向 `main` 提交 PR。详见 [贡献指南](CONTRIBUTING.md#分支与合并流程)。

推荐使用 [`.node-version`](.node-version) 指定的 Node.js 与 [`package.json`](package.json) 的 `packageManager` 指定的 pnpm，兼容范围见 `engines`（本机可用 `. ./scripts/use-local-tools.ps1` 启用仓库内固定版本）：

本地开发及打包需要 Go 1.25.2 或更高版本来构建文件隔离程序（CI 固定 1.27.2）。工具链放在 `.tools/go` 时，同一个脚本也会把它的 `bin` 前插 `PATH`；否则 `go` 与 `gofmt` 要在 `PATH` 上。

```sh
pnpm install
pnpm dev
```

| 命令                | 用途                                                  |
| ------------------- | ----------------------------------------------------- |
| `pnpm dev`          | 启动开发服务器和窗口，监听主进程/preload 变更         |
| `pnpm build`        | 类型检查与 main/preload/renderer 三入口生产构建       |
| `pnpm test`         | Vitest 单元测试                                       |
| `pnpm smoke`        | Electron 内 SQLite、React 渲染与 preload 隔离冒烟检查 |
| `pnpm package:dist` | 生成 Windows 安装包                                   |

环境搭建细节、冒烟测试与代码组织约定见 [开发文档](docs/DEVELOPMENT.md)；版本与发布流程同样在其中。

## 文档

| 文档                               | 内容                               | 读者           |
| ---------------------------------- | ---------------------------------- | -------------- |
| [开发文档](docs/DEVELOPMENT.md)    | 架构、各子系统约定、构建与发布流程 | 贡献者（先读） |
| [架构决策](docs/adr/README.md)     | 架构决定的背景、内容与后果         | 贡献者         |
| [使用条款](docs/terms.md)          | 软件性质、责任划分与免责范围       | 使用者         |
| [隐私条款](docs/privacy.md)        | 数据存放位置与联网去向             | 使用者         |
| [更新日志](CHANGELOG.md)           | 按版本分节的变更记录               | 贡献者         |
| [贡献指南](CONTRIBUTING.md)        | 环境准备、提交规范与协作方式       | 贡献者         |
| [功能边界](docs/what-we-not-do.md) | 明确不做与需先讨论的功能           | 贡献者         |
| [安全策略](SECURITY.md)            | 漏洞报告渠道、支持范围与安全边界   | 使用者、贡献者 |

## 贡献者

Delion Bot 基于 [Dela](https://github.com/Chang-Yo/Dela) 的源码修改，于 2026-11-20 建立独立项目。感谢原作者、上游贡献者和 Delion Bot 的维护者。

## 许可

本项目以 GNU General Public License v3.0（GPL-3.0-or-later）发布，全文见 [LICENSE](LICENSE)。代码与素材版权归原作者所有。

## 上游赞助鸣谢

您可以前往 “设置 > 关于” 页面为作者提供赞助 🙏

<table>
  <tr>
    <td width="80" align="center" valign="middle">
      <img src="assets/sponsors/FRAMENEO_logo_black.png" width="44" alt="FRAMENEO logo">
    </td>
    <td valign="middle">
      <a href="https://www.frameneo.com/"><strong>FRAMENEO</strong></a><br>
      曾为上游项目的软件包分发提供 CDN 服务。
    </td>
    <td valign="middle">
      <a href="https://www.frameneo.com/">FRAMENEO Website</a>
    </td>
  </tr>
</table>
