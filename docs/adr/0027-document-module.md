# 0027. 笔记与预览合并为 document 模块，一个文件只占一个标签

- 状态：提议
- 日期：2026-12-01

## 背景

note 与 preview 是同一件事的两半。文件模型上笔记就是 `.md` 文件（见开发文档的「文件模型」），预览是同一份文件的其他格式；两边早已共用 `DocumentToolbar`、`DocumentMode`、`DocumentContent`。依赖是单向的：note 引用 preview 的 view，反过来没有。

拆分带来的重复与错位：

- `MarkdownPreview`、源码映射与行内查找写在 preview 里，却只被 note 使用，preview 自己一行都没用；
- 同一份文件按格式落到两种标签 kind（`note:` 或 `preview:`），但布局改名、去重、查重、找「当前文件标签」都把两者当一类；
- 滚动位置与查看模式各有一个 store（`view-memory`、`scroll-memory`）；
- `openInFolder`、窗口聚焦重载、1 MB 截断提示、非文本兜底各写两份；
- `WorkbenchShell` 同时挂 `NoteDraftSourceProvider` 与 `ContentLoaderProvider`，同一件事有两个内容上下文；
- 一个功能要改两侧：行内查找（`e084068`）动了 8 个文件 925 行。

## 决定

1. 合并为 `modules/document`：`main/` 持有笔记导出、Office 转换与 Agent 文档读取运行时，`view/` 持有标签、编辑、渲染、查找与各类查看器，一份 `contract.ts`、一份 `index.ts`。
2. 标签 kind 由 `note`、`preview` 合并为 `document`，一个文件只有一个标签 `document:<key>`；`source:` 引用写作 `document:source:<id>`。
3. 已存布局在 `parseWorkbenchLayout` 里把旧 kind 归一化为 `document:`，读一次即迁移，写回后不再有旧 kind。
4. 内容只留一份模型：一个文档 store 拥有 `DocumentContent`、编辑副本、保存与重载，只读文档只是不写回；宿主关注点（`navigate`、`openLink`、`readHtmlAsset`、来源文档组件）仍经 `app/module.ts` 的端口注入。这也补上 0020 留下的一句「note、preview 的上下文以后改到时换用同一接口」。
5. Agent 文档读取（skill、Python 运行时与 Office 转换）与 GUI 预览继续是两条不相交的路径（开发文档已述），同模块内以 `reader-*`、`office-*` 命名区分。

## 后果

- note 对 `preview/view` 的整模块单向依赖消失；chat 经 `document/view` 取 markdown 渲染与文件缩略图，这是有意的共享。
- `view/` 与 `main/` 保持扁平。依赖 lint 按固定相对深度匹配，实测多一层目录就不再报错，所以分类靠命名而不靠子目录；要分目录得先重写 lint 规则。
- 模块约 6.5k 行，仅次于 chat。GUI 预览与 Agent 文档读取仍住在同一个模块里，边界靠命名维持。
- 表观 UI 不变。唯一可见差异：扩展名未知且文件图标集缺项的文件，标签兜底图标统一为文件图标。
- 布局迁移不可逆：旧版本读到 `document:` 会把整份布局判为无效，只丢布局，不丢文件与草稿。
