# 0029. 跨模块依赖按「动作或渲染」区分，渲染端不再有环

- 状态：已接受
- 日期：2026-12-01

## 背景

把每条 import 解析到真实文件后实测，模块图有两处环：渲染端一个六模块环（chat、connectors、document、review、settings、update），主进程一个三模块环（document、workspace、remotes）。契约层没有环。

成因分两类，解法也不同：

- **视图件被互相借用**：设置页的页头与分组、MCP 面板，谁都能拿；
- **为了一个动作而依赖对方整个模块**：文档编辑器往 chat 的草稿 store 里写评论，设置页为了调 agent、llm、capabilities 三个客户端而依赖 chat。

## 决定

判据：一条跨模块边上传的是「渲染或数据」就保留，是「动作」就反演成接缝或下沉到中立位置。

1. 设置页骨架（页头、分组、分组标题、设置行）下沉 `src/ui`。它们是 `Card` 加 token 的纯展示件，被 chat、connectors、remotes、update 四个模块借去拼页面。
2. 文档编辑器把「选中文字发到对话」交给外壳：`DocumentHost` 增加 `quoteToChat`，由外壳接到 chat 的 `appendChatComment`。document 不再知道 chat 存在。
3. 契约的客户端由使用方自建。chat 不再代管 agent、llm、capabilities 的客户端；bridge 的两行守卫在每个模块的 `view/client.ts` 里各写一次，与既有写法一致。
4. MCP 面板连同表单与状态推导归还 connectors：它只被 connectors 的页面渲染，原先只是借住在 settings。

## 后果

- 渲染端模块环消除：剩下唯一的反向边是 settings 读 chat 的契约（自定义指令编辑），这是规则允许的 IPC 方式，且不构成环。chat 只剩出边。
- 主进程仍有两个环：`document ⇄ workspace ⇄ remotes` 与 `settings ⇄ update`。前者要动 core 的格式函数与 `registerResourceResolver`、`HostPorts`；后者要动 `app/module.ts` 的设置分区扩展点。两者都不在本次范围。
- 客户端按模块各建一份，`bridge` 的守卫随之重复两行。这是有意的取舍：用两行重复换掉一个模块环，比新造一个只有出口的模块或让 `app/module.ts` 变成运行时单例都便宜。
- 判据不适用于渲染型共享：chat 用 connectors 的图标与目录查询、review 渲染 document 的差异、document 用 workspace 的路径与 store，这些都继续直接引用，不改成注入。
- 表观 UI 不变：设置页与连接器页的组件、顺序与文案都没有改，只是换了所在模块。
