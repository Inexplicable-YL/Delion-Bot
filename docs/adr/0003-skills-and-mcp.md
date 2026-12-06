# 0003. 外置能力只支持 Agent Skills 与 MCP

- 状态：已接受
- 日期：2026-12-06

## 背景

移除 Pi Packages 后，第三方能力需要一个稳定的接入方式。Agent Skills 与 MCP 都是跨产品的标准，用户为它们制作的内容在其它 Agent 中同样可用。

## 决定

- 第三方能力只经 Agent Skills 与 MCP 接入。
- MCP 支持 stdio 与 Streamable HTTP，不支持旧版 HTTP+SSE。MCP 凭据经系统凭据加密保存。
- 项目级 Skill 只认社区约定的 `.agents/skills`，本机与远程项目一致。`.pi/skills` 属于 Pi CLI，不读取。
- 内置 Skill 的开关同时决定 Agent 能调用哪些 `delion` 命令域；侧栏入口的显隐不影响命令。
- Delion Bot 自己的项目树命令与 `read_resource` 属于基本能力，不受 Skill 开关控制。
- Skill 说明不增加权限。

## 后果

- 用户放在其它 Agent 中的 Skill 与 MCP 配置可以直接复用。
- 只支持旧版 SSE 的 MCP 服务器无法使用。
- 停用 Skill 后，它的说明与对应命令一起从帮助、执行与系统提示中消失。
