# 0001. 模块化单体与依赖方向

- 状态：已接受
- 日期：2026-12-06

## 背景

v2 按进程划分目录（main、preload、shared、renderer），一个功能被拆成四份，改动范围无法从功能预测。Delion Bot 是单用户桌面应用，响应时间主要取决于模型，可伸缩性与弹性不是优化目标。

## 决定

- 单一部署单元，内部按职责分四层：`core`（Agent 内核与协议，只依赖 Pi 和 Node；`core/protocol` 的外部依赖只有 zod）、`ui`（Design System，零业务依赖）、`modules`（功能模块）、`app`（Electron 入口、工作台外壳、模块清单）。
- 一个模块就是一个功能目录，固定出口：`index.ts`（主进程侧）、`contract.ts`（两端共享）、`view/index.ts`（界面侧）。`main/`、`view/`、`data/` 是实现，不是出口。
- 依赖只向下：`core` 不依赖 `ui`、`modules`、`app`；`ui` 只依赖 react（含 react-dom）、radix、cva、Heroicons、TanStack Virtual、图标主题与样式工具，不依赖 `core`、`modules`、`app`；模块只依赖 `core`、`ui`、`app/module.ts`、其它模块的出口与第三方库；`app` 可以依赖所有层。
- 模块之间只能经对方的 `index.ts`、`contract.ts` 或 `view/index.ts` 引用。`view/` 引用 `core` 时只能引用 `core/protocol`；不能引用本模块或其它模块的 `main/`、`data/`。主进程侧不能引用 `view/`。
- 任意两个模块之间不得双向引用。动态 `import()` 与纯类型引用一并计入。`pnpm check:deps` 用强连通分量检查整张图。
- `core` 不认识具体业务。命令域、资源解析器、文档读取器等能力由模块在启动时显式注册；不自动扫描。
- 跨模块共享的词汇（id、路径约定、工作台类型）放在 `core/protocol`。模块之间共享行为，不共享类型定义。
- 模块与契约各有一份显式清单（`app/modules.ts`、`app/contracts.ts`）。漏登等于该功能不存在。

## 后果

- 改动范围可以从功能目录预测；一个功能对应一个目录。
- `core` 可以脱离 Electron 和界面单独做类型检查与测试。
- 新增模块要在两份清单各加一行；漏登会在测试或启动时暴露。
- 注册表让“某个命令在哪里注册”不再一眼可见，显式清单是对这一点的补偿。
- 不拆分进程，也不引入微服务。
