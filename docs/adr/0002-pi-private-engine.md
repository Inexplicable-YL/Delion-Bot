# 0002. Pi 是 Core 的私有引擎

- 状态：已接受
- 日期：2026-12-06

## 背景

Delion Bot 对 Pi 的定制很深。多数 Pi 扩展依赖终端界面，在 GUI 中无法完整支持；Pi 的类型一旦进入协议，Pi 升级就会牵动界面。

## 决定

- Pi 只在 `core` 内部使用。Pi 的类型不得出现在 `core/protocol`。
- 四个 Pi 包各有明确职责：`pi-ai` 与 `pi-agent-core` 跟随上游；`pi-coding-agent` 锁定版本，Delion Bot 可以覆盖或接管其中部分实现；`pi-mcp` 提供 MCP 传输与 OAuth。
- 移除 Pi Packages：扩展、提示词模板、主题、包安装、npm 运行时、扩展 UI 桥，以及入门向导中的相关卡片。会话的资源加载器不加载 `.pi/extensions`、`.pi/prompts` 和主题。可复用的提示词改写为 Delion Bot 自己的斜杠命令。
- 模型厂商交给 Pi 目录：只凭 API Key 就能接入的厂商作为内置厂商；协议、地址、兼容参数与思考档位随目录。其余服务一律作为自定义 OpenAI 兼容服务接入。目录在后台从 pi.dev 刷新。
- 用户项目中的 `.pi/` 与 `~/.pi/agent` 属于用户和 Pi CLI，Delion Bot 不改动。

## 后果

- Pi 升级只影响 `core`；客户端只看到 Delion Bot 自己的视图模型。
- 第三方不能再往 Agent 循环里挂代码钩子，只能经 Skills 或 MCP 扩展。
- 已有厂商的新模型无需升级 Pi；新增厂商或新协议仍要升级 `pi-ai`。
- 目录里没有的厂商只能按自定义服务接入。
