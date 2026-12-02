# 0031. 按职责拆分 workspace 模块

- 状态：已接受
- 日期：2026-12-02

## 背景

`src/modules/workspace` 长到 3,769 行，`main/api.ts` 一个文件 760 行，同时承担条目身份、崩溃安全的移动、项目转换、文档读写、远端项目登记与远端浏览。契约里 39 条通道分属六个互不相干的簇，其中三条（`projectBranch`、`projectBranches`、`switchProjectBranch`）没有任何 renderer 调用，实现它的六个 git 函数也只有自己的测试在调。`kind: 'source'` 那一整套（`WorkspaceSource` 注册表、`readSource` 通道、`app` 的 `SourceDefinition` 与四个 `source*` 辅助）同理：没有任何模块注册过来源，`workspaceSource()` 必然抛错。

同一个「工作区状态」有两份实现、两种语义：`getWorkspaceState` 同步递归深扫每个项目目录，给 Agent 的 `list_workspace_entries` 用；`getLocalWorkspaceState` 异步只读一层、沿已存条目向上补祖先，给界面惰性展开用。两者对隐藏文件的处理还不一致。

界面也不在模块里：`modules/workspace/view` 只有 1,019 行（store 加树控件），而真正属于这个功能的界面约 2,750 行住在外壳——文件树、条目对话框、远端项目与端口对话框、远端树 hook。

## 决定

1. **删掉没有调用方的面**：三条 git 分支通道及其实现与测试；`source` 条目类型、`readSource` 通道、`WorkspaceSource` 注册表、`app` 的 `SourceDefinition` 与 `source*` 辅助、`sources` 跳转目标。数据库随之升到 schema 3，迁移时删除残留的 `source_id` 列。
2. **按职责拆开主进程入口**：`entry`（条目身份与查找）、`storage`（根目录与崩溃安全的移动）、`entries`（增删改与导入）、`documents`（文档读写与笔记图片）、`remote-projects`（远端项目登记），`fields`/`user-write` 放共用的小件。
3. **一棵树一个走法**：Agent 的列表与界面共用惰性遍历的实现，删除同步深扫。
4. **工作台词汇进 `core/protocol`**：`TabId`、`TabKind`、`WorkbenchLayout` 与 schema 移到 `core/protocol/workbench.ts`，模块与外壳都从 core 读，`app/module.ts` 不再转出 `TabId`。
5. **文档读写归 `document`**：`read`、`readHtmlAsset`、`saveNote`、`saveNoteImage`、`openResourceFile` 移入 document 契约，下载按钮随文档工具栏进入 document。
6. **远端项目归 `remotes`**：登记、列目录、读文档、下载、打开、上传、端口、监听与 @ 候选十一条通道移入 remotes 契约；`workspace:remoteChange` 变成 `remotes:changed`。远端项目行仍写在 `workspace_entries`，删除连接时由 workspace 注册的清理函数带走名下条目。
7. **通用件进 `src/ui`**：虚拟化树 `Explorer` 与文件类型图标 `file-icon-url` 下沉，`src/ui` 的依赖白名单增加 TanStack Virtual 与 material-icon-theme；工作台布局的类型与常量不再由模块转出。
8. **界面回到模块**：`ProjectFileTree`、`EntryDialogs`、`entry-actions`、`entry-dialog-store`、`library-entries` 进 `workspace/view`；远端树 hook 与端口对话框进 `remotes/view`。外壳只保留 `WorkspaceHost`（保存草稿、搬标签与选择）与远端项目向导的注入点。

## 后果

- `workspace` 只剩条目身份与路径、本地树、项目转换、文档数据、布局持久化与 `delion-resource://` 预览协议；`remotes` 没有出边。模块图仍是 19 条边、零环（`pnpm check:deps`）。
- 通道改名：`workspace:read|readHtmlAsset|saveNote|saveNoteImage|openResourceFile` → `document:*`；`workspace:readRemoteDocument|listRemoteDirectory|downloadRemoteFile|openRemoteFile|uploadRemoteFiles|remotePorts|openRemotePort|closeRemotePort|watchRemoteDirectories|remoteReferences|importRemoteProject` → `remotes:*`。标签 id 格式不变，布局无需迁移。
- 条目操作跨模块的动作反演成接缝：workspace 不再认识 document 的草稿 store，改名与移动时由外壳保存草稿并搬动标签与导航选择。
- 远端项目向导仍在外壳：它要读外壳的「上次浏览目录」偏好并跳转页面，暂时由 `EntryDialogs` 以组件 prop 注入。
- 预览协议的远端文档处理仍留在 `workspace/main/preview.ts`；它与 `document` 渲染共用同一套 `delion-resource://` 处理器，拆分要动协议注册顺序，不在本次范围。
