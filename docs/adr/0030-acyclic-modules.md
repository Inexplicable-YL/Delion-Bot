# 0030. 模块依赖无环，由校验守住

- 状态：已接受
- 日期：2026-12-02

## 背景

[0029](0029-dependency-direction.md) 处理完渲染端的环之后，主进程还剩两处双向依赖：`document ⇄ workspace`（Office 导出、文档读取任务、资源准备）与 `workspace ⇄ remotes`（删除连接时清理项目、预检结果里的远端类型）。另外还有几处反向引用靠动态 `import()` 或类型引用维持，图上看不出来，改起来却会撞上初始化顺序。

## 决定

1. 规则：`src/modules` 下任意两个模块之间不得同时存在双向引用，动态 `import()` 与类型引用一并计入。`test/architecture/module-cycles.test.ts` 用强连通分量判定；`pnpm check:deps` 跑整个 `test/architecture`（边界与环），并在 `pnpm check` 里先跑。校验同时断言每个模块都出现在依赖图里，解析失效不会让它空转。
2. 共享的形状下沉 `core/protocol`：`DocumentContent`、`OfficeExportInfo` 进 `files`；`RemoteDirectoryEntry`、`RemotePortsState` 与端口类型进 `remote`。模块之间共享行为，不共享类型定义。
3. 概念归属决定方向。导出链接与进度属于 workspace 的存储，导出动作属于 document 的能力：链接读写搬到 workspace，`exportOfficePdf` 与它的进度事件并入 document 契约；文档读取任务的临时目录随任务搬到 document。`officeZipMime` 这类纯格式常量直接下沉 core。
4. 动作反演，而不是互相 import：删除连接时清理名下项目，改成 remotes 收一个由 workspace 在 `register()` 里提供的清理函数；连接表单要展示的项目列表与删除后的刷新，由外壳以 props 传入。

## 后果

- 模块图成为 DAG，方向固定：workspace 不认识 document，remotes 不认识 workspace，settings 单向依赖 update。
- 反向需求只能走注册表、契约或外壳 props；直接 import 对方会在 `check:deps` 里报出具体环路。
- 类型下沉后 `workspace/contract` 继续 re-export，既有引用不变。
- `remotes` 的清理函数在模块注册阶段注入，未注册时删除连接只删连接本身；测试与冒烟都要走 `register()`，与真实启动一致。
- 表观 UI 不变：连接表单的组件、顺序与文案都没改，只是数据从外壳传入。
