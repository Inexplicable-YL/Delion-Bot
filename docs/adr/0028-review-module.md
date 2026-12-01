# 0028. 从 chat 模块拆出 review 模块

- 状态：已接受
- 日期：2026-12-01

## 背景

chat 模块同时装着三件事：会话界面、轮次文件版本与撤销、项目改动审阅（Git 提交与本地时间线）。第三件事早已独立成形——它有 `review:` 标签 kind、自己的差异渲染与查询，ADR [0024](0024-chat-file-versions.md)、[0025](0025-chat-file-versions-git.md)、[0026](0026-chat-local-history.md) 讨论的正是它。

住在 chat 里的代价：

- 契约 51 条 procedure 混在一个 `chat` 域里，其中 20 条属于审阅；通道名说不出它属于哪件功能。
- 审阅的标签由外壳拼装：`TabBar` 认 `review:` 前缀并渲染审阅标签组件，`WorkbenchExplorer` 自己解析审阅目标、决定高亮哪个文件。
- 审阅反向依赖 chat 的内部实现：7 个文件引用 chat 的 IPC 客户端，提交页用 chat 的外壳上下文。
- 界面四十四个文件平铺在 `view/`，与审阅混在同一层。

## 决定

1. 新建 `modules/review`：`contract.ts` 持有 20 条审阅 procedure 与 `fileTimeline`、`projectTimeline` 两个事件；`index.ts` 接管 IPC 与文件监听；`view/` 按 `tab`、`timeline`、`diff` 分组。chat 的契约因此只剩 31 条。
2. 审阅不再依赖 chat：自带 `reviewClient`，用最小接缝 `ReviewHost { open(tab) }` 打开标签，外壳注入工作台端口。依赖方向固定为 chat → review（标签构造、差异卡片、文件行格式）。
3. 标签描述符增加可选的 `label` 与 `wide`：`TabBar` 只按 kind 渲染，不再认识 `review:`。外壳判断「哪个文件该高亮」改调 `reviewedProjectPath`，不再自己解析审阅目标。
4. 契约域名从 `chat` 改为 `review`，查询键同步；标签 id 的格式一个字都不改，已存布局继续有效。
5. chat 的 `view/` 按关注点分目录（`tab`、`composer`、`thread`、`reply`、`session`、`permission`），入口层（`client`、`ChatSource`、`index`）留在根上。
6. 契约的客户端由使用它的模块自己建。`createClient(contract, bridge)` 是纯函数包装，多建一个实例没有代价；把通用客户端挂在 chat 上，会让 settings 与 onboarding 为了调 Agent 而依赖 chat 整个模块。所以每个模块的 `view/client.ts` 只声明自己要调的那几个，`app/module.ts` 不承载运行时——它在主进程侧被引用，没有 DOM。

## 后果

- ADR [0011](0011-module-contracts.md) 的三个出口在全仓保持一致：chat 与 review 各有 `index.ts`、`contract.ts`、`view/index.ts`，标签 kind 与模块一一对应。
- IPC 通道名变化（`chat:projectTimeline` → `review:projectTimeline`）。通道白名单由 `app/contracts.ts` 派生，没有持久化依赖；只有直接写死通道名的地方（测试桩）跟着改。
- 审阅的边界靠接缝维持：它只向外壳要「打开标签」这一件事，其余取数走自己的客户端。外壳不再需要知道审阅有几种目标。
- `view/` 分目录依赖仓库根的架构测试（先解析 specifier 再判断方向），oxlint 的按深度匹配只作为编辑器内的提示。ADR 0027 说 document 的 `view/` 保持扁平，与事实不符，已在那条记录里更正。
- 设置页的 `SectionHeader`/`SettingsGroup` 仍被 chat 借用，`chat/view/session/ArchivedSection` 与 `settings/view/agent/*` 之间仍是循环。那是「设置页工具包」被四个模块共用的问题，不在这里解决。
- 表观 UI 不变：标签、面板、按钮与文案都没有改，审阅标签仍由原来那两个组件渲染。
- 旧版本与本版本读到的 `review:` 标签一致，不需要布局迁移。
