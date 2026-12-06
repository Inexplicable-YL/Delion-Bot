# 0011. 模块契约与宿主端口

- 状态：已接受
- 日期：2026-12-06

## 背景

v2 的一个 IPC 调用要在四处手写同一个通道名：主进程注册、preload 转发、共享类型、renderer 调用。名字写错不会编译失败，只会在运行时被拒绝。core 还直接 import Electron，无法脱离 Electron 做类型检查与测试。

## 决定

- 每个模块在 `contract.ts` 中用 `defineContract` 声明通道与入参的 zod schema。主进程用 `implement` 实现，入参先经 schema 校验；renderer 用 `createClient` 调用。返回值由主进程生成，只承载类型。
- 模块有三个出口：`index.ts` 是主进程侧，`contract.ts` 是两端共享的契约与类型，`view/index.ts` 是界面侧。
- 契约通信只经 preload 的 `bridge.invoke` 与 `bridge.subscribe`，只放行 `app/contracts.ts` 中登记的契约；主进程只注册 `app/modules.ts` 中列出的模块。两份清单由测试保证一致。preload 的其它 API 不转发契约。
- 一个使用方、多个提供方时，由使用方在 `index.ts` 中开注册口，提供方在启动时注册。注册表只在启动时写入。
- `core` 不 import Electron。路径、凭据、通知、窗口广播、图片编解码、系统对话框、网络、数据库连接、主窗口句柄与项目查询都经 `src/core/ports.ts` 的 `HostPorts`。Electron 实现在宿主侧，启动时注入；测试注入测试端口。
- 模块的 `main/` 可以直接使用 Electron 的窗口、对话框、协议与更新器；访问数据库、存储目录与主窗口时走 `HostPorts`。
- 宿主打开数据库并完成迁移，通过 `HostPorts.database()` 交给 core 一个连接。core 只读写自己的表与设置键；会话索引是 `sessions`。项目查询经 `HostPorts.projects`：按 id 查、列本地项目、取远程项目的连接目标；项目怎么建、怎么删、怎么存归 workspace。
- 随包资源与路径（helper、远端 rg、OpenSSH、scopedfs、bash）都由 `Paths` 提供；core 不判断自己是否已打包。

## 后果

- 通道名只写一次，改名或改参数由编译器找出所有调用方。
- preload 打包了契约中的 zod，体积增加。
- 新增模块要在两份清单中各加一行；漏登时测试失败。
- 新增宿主能力必须先进入 `HostPorts`，不能在 core 里直接 import Electron。
- 直接加载 main 模块的脚本必须显式注入端口，否则拿到“宿主端口尚未注入”的报错。
- 想给会话加字段，在 core 的 schema 迁移里加一步；core 不能改别人的表。
