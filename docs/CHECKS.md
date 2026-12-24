# 规则与检查入口

本地提交只检查暂存内容。推送前运行类型检查。CI 执行全量静态检查、覆盖率、系统测试和构建。

| 规则                                                              | 检查入口                                                                                             |
| ----------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------- |
| 提交前格式化，暂存改动无空白错误                                  | [Lefthook](../lefthook.yml)，CI 复核格式和 PR 空白错误                                               |
| TypeScript 类型和异步用法                                         | `pnpm typecheck` 和 [Oxlint](../.oxlintrc.json)                                                      |
| TypeScript 和 JavaScript 注释、React Effects、派生 state          | [ESLint](../eslint.config.ts)                                                                        |
| React Hook 顺序，渲染中读写 ref                                   | [Oxlint](../.oxlintrc.json) 的 Hooks 和 refs 规则                                                    |
| 手写 React memo、渲染期定时器、渲染器模块级可变绑定、`let active` | [源码基线](../scripts/check/verify-source-baseline.ts)。请求计数器和等待渲染的异步路径由代码评审判定 |
| `as unknown`、`as any`、角括号断言和空 catch                      | [源码基线](../scripts/check/verify-source-baseline.ts)，按文件、语法和出现次数登记                   |
| 文件命名、禁止 `.mjs`/`.cjs`/`.cts`、测试目录镜像                 | [文件检查](../scripts/check/check-file-names.ts)                                                     |
| 模块出口、依赖方向和环                                            | [Oxlint](../.oxlintrc.json) 和 `pnpm check:deps`                                                     |
| 设计 token、数据库表归属、内嵌网页                                | `pnpm lint`                                                                                          |
| 本地 Markdown 链接、目标锚点、AGENTS.md 源码目录树                | [文档检查](../scripts/check/check-docs.ts) 和 `pnpm check:docs`                                      |
| 外部文档链接                                                      | 手动运行 [External documentation links](../.github/workflows/documentation-links.yml)                |
| 单测覆盖率与基线变动                                              | `pnpm test:coverage` 和 [CI 基线检查](../scripts/check/verify-baseline-changes.ts)                   |
| 模型可见的系统提示词、工具 schema 和命令帮助                      | [计划模式会话快照](../test/core/agent/model-visible.test.ts)                                         |

编辑范围、架构取舍、测试质量、变更说明和提交主题由代码评审负责。给新增机械规则指定脚本入口，并接入对应的 CI 步骤。

LinkedIn 的这条署名链接对自动请求返回 999，外链任务跳过该地址。

## 更新基线与快照

- 移除已有源码违规后运行 `pnpm baseline:prune`，提交减少的条目。CI 对照 Git 基点按文件限制允许总次数；标识符更名可以迁移指纹，总次数不得增长。
- 增加测试后，在装有 Go 的 Windows 环境运行 `pnpm baseline:coverage`。覆盖率命令先构建 `scopedfs`，再运行单测。CI 对照 Git 基点拒绝降低下限。
- 有意改变模型输出时，运行 `pnpm exec vitest run test/core/agent/model-visible.test.ts -u` 并审阅测试旁边的 `*.expected.*`。测试用本地替身应答模型请求。
