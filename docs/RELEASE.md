# 发布指南

本文面向维护者。首版目标版本是 `1.0.0`，以 [`package.json`](../package.json) 为准。发布包含 Windows x64 安装包与 Apple Silicon macOS 预览包。首版不配置应用内自动更新，也不迁移旧数据。

## 准备发布提交

- 用 [开发指南](DEVELOPMENT.md) 中的工具链，在干净的工作区运行 `pnpm install --frozen-lockfile`、`pnpm check` 和 `pnpm smoke`。
- 从用户角度整理 [更新记录](../CHANGELOG.md) 的「未发布」条目。确定发布内容与日期后，将首版条目放入 `## 1.0.0 - YYYY-MM-DD`。保留「未发布」标题用于后续变更。
- 核对 [使用条款](terms.md)、[隐私条款](privacy.md)、[许可证](../LICENSE) 和 [第三方声明](../THIRD_PARTY_NOTICES.md)。确认发布包所用素材的分发授权，并为需要提供源码的组件备好对应版本的源码。
- 确认 [GitHub 私密漏洞报告](https://github.com/Inexplicable-YL/delion-bot/security/advisories/new) 已启用。核对 `macos-release` 环境中的 Developer ID 证书及 Apple 公证凭据；所需 secret 名见 [发布工作流](../.github/workflows/release.yml)。
- 合并发布提交到 `main`。在该提交的 `CI required` 检查通过后，由维护者创建并推送与包版本一致的标签（例如 `v1.0.0`）。

## 验收草稿与安装包

[发布工作流](../.github/workflows/release.yml) 从标签指定的提交重建远程 helper 和两平台安装包。两个平台都通过构建和打包冒烟后，工作流才上传到 GitHub Release 草稿。工作流不会公开草稿。

- 下载草稿中的安装包和校验文件。确认 `source-commit-*` 里的提交就是标签指向的提交，并核对 `SHA256SUMS-*` 中列出的 SHA-256。校验值能检查下载文件是否一致，不能替代发布者签名。
- Windows：用干净的 Windows x64 环境安装 `.exe`。确认首次启动、退出和卸载，记录 SmartScreen 的实际提示。常规发布未配置 Authenticode 签名；单独的 SignPath 测试签名不适用于发布包。
- macOS：用 Apple Silicon 实机从下载的 `.dmg` 安装并启动应用，也检查 `.zip` 解包后的应用。确认签名、公证和 Gatekeeper 首次启动，不要用跳过系统检查的方法代替验收。
- 在两个平台用测试数据完成引导、配置模型并发出一次请求。检查受限命令、文件预览、终端以及关闭和重新打开应用。使用授权的 Linux 测试主机验收 SSH 项目，不用真实用户数据。
- 检查全新安装不会读取 Dela 的数据，应用内不会提供自动更新。在验收记录中区分实际安装测试、打包冒烟与未测试的系统或服务。

## 公开发布

验收通过后，检查草稿正文、两平台附件、校验值和源码链接，再由维护者手动发布。带预发布后缀的标签作为预发布，不设为最新正式版。

如果构建成功但草稿不完整，只删除草稿，不删除或移动标签，再重跑同一标签的工作流。改动源码后必须通过检查并使用新的发布提交。已经公开的版本不覆盖安装包，改动后升版再发。
