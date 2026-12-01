# TREK for Dopame OS

把 [TREK](https://github.com/liketrek/TREK)（自托管、多人实时协作的旅行规划工具）迁移成 Dopame OS 应用：前端（React）、后端（NestJS）和数据库（SQLite）全部打包进应用里，在 Dopame OS 上独立运行，不连远程服务器。

## 原项目
- 地址：https://github.com/liketrek/TREK
- 版本：`v5.2.2`（提交 `a4446f16b`），以 git 子模块固定在 `upstream/`
- 许可证：AGPL-3.0（见 `LICENSE`）。本仓库的改动同样按 AGPL-3.0 公开。

## 仓库结构
```
upstream/            原项目（git 子模块，固定在 v5.2.2，不直接修改）
patches/             对原项目的改动，一个补丁一件事，构建时打上
shims/better-sqlite3 better-sqlite3 的 API，底层换成 bun:sqlite
src/server.ts        Dopame 后端入口：拉起 TREK 服务端、接好套接字和数据目录
src/page/            页面里的 Dopame 适配：启动画面、外部链接交给系统打开
scripts/build.ts     构建脚本（acdev build 通过 package.json 的 build 调用）
scripts/trek-smoke.ts  核心功能接口冒烟测试
acde.config.jsonc    应用配置
```

构建流程（`scripts/build.ts`）：复制 `upstream/` → 打上 `patches/` → `bun install` 并依次构建 shared、server、client → 用生产依赖组装 `dist/`。`dist/` 根目录是前端页面（`index.html` 是入口），`dist/trek/` 是服务端代码和它的 `node_modules`。`upstream/` 和 `patches/` 没变时直接复用上次的构建结果；要强制重建，用 `bun run build:clean`。CI 检出时不带子模块，所以构建脚本会自己拉取子模块，拉取失败再下载 v5.2.2 的源码包。

## 改了什么
| 补丁 / 适配 | 改了什么 | 为什么 |
|---|---|---|
| `patches/0001-data-root-from-env.patch` | 数据目录根路径改为可由 `TREK_DATA_ROOT` 指定 | 原来写死在安装目录下的 `data/`、`uploads/`；Dopame 上安装目录只读，数据必须写进 `$ACDE_APP_DATA` |
| `patches/0002-orm-use-compiled-migrations.patch` | MikroORM 配置加 `preferTs: false` | Bun 能直接跑 TS，MikroORM 因此去 `src/db/migrations` 找迁移；包里没有源码，结果一个迁移都不跑，启动时报 `no such table` |
| `patches/0003-in-page-confirm-dialogs.patch` | 7 处 `confirm()` 换成页面内的确认对话框（`client/src/utils/pageConfirm.ts`，带 `role="alertdialog"`） | Dopame 上 `confirm()` 恒为 false，删除文件、清空回收站、清空已勾选的行李等操作会直接被取消 |
| `patches/0004-persistent-session-cookie.patch` | 不勾「Remember me」时登录 cookie 也带过期时间（由 `TREK_NO_SESSION_COOKIES` 开启） | 应用的网页视图在重新加载页面时会丢掉没有过期时间的会话 cookie，原来刷新一次就被登出 |
| `patches/0005-raster-fallback-osm-de.patch` | 栅格底图的后备瓦片源改为 tile.openstreetmap.de（TREK 自带的预设之一） | tile.openstreetmap.org 对这个网页视图的请求只返回“Access blocked”图片，整张地图都是 403 提示 |
| `patches/0006-name-unlabelled-controls.patch` | 核心流程里 6 个没有名字的控件补上 `aria-label`：登录页的显示密码按钮（加 `aria-pressed`）、首页汇率换算的两个金额框、新建行程的“天数”输入框、预订对话框的两个时间选择按钮（加 `aria-expanded`）。文字都用 TREK 已有的翻译键，所有语言都有 | 总管 AI 和读屏软件靠元素的名字和角色来操作界面 |
| `src/page/dopame-bridge.js`（构建时放在页面最前面） | `window.open` 和 `target=_blank` 的外部链接（http/https/mailto/tel）通过 `acde:open` 交给系统浏览器或邮件应用打开；应用内的链接在当前窗口打开 | 运行时没有浏览器窗口：`window.open()` 恒返回 null，TREK 里约 20 处“在新窗口打开”原本都没反应 |
| `src/page/dopame-bridge.js` | TREK 的入口模块推迟到 `/api/health` 有响应时才加载；在那之前显示“Starting TREK…”启动画面（`role=status`） | 服务端没就绪时，页面会先报连不上服务器 |
| `shims/better-sqlite3` | 在 bun:sqlite 上实现 better-sqlite3 的接口（prepare/run/all/get/iterate/pluck/raw/pragma/transaction/serialize/backup…），构建时替换原包 | Bun 加载不了 better-sqlite3 这种 V8 接口的原生扩展 |
| `src/server.ts` | 用 Bun 子进程运行编译好的服务端，并把运行时的 `acde-listen.js` 预加载传给子进程 | 不传的话，子进程会开真实的 TCP 端口，页面连不上 `3000.sock` |
| `src/server.ts` | 设置 `COOKIE_SECURE=false`、`APP_URL=http://acde.local` | 页面来源是 http://acde.local，没有 TLS；带 Secure 标记的登录 cookie 存不住 |
| `scripts/build.ts` | 前端产物放进应用的网页目录，不再由后端返回 | 运行时只执行应用包里的 JS 模块，后端返回的模块会被拒绝 |
| `scripts/build.ts` | 去掉 Service Worker 注册和预压缩副本 | Dopame 没有 Service Worker；`.br`/`.gz` 只给 TREK 自己的静态服务器用 |
| `scripts/build.ts` | `@trek/shared` 以实体目录放进 `node_modules`，不用工作区符号链接 | acdev build 会把符号链接改写成构建机上的绝对路径，换一台机器就断 |

## 服务
- 随包带的：只有 SQLite。用 bun:sqlite（Bun 内置），数据库文件是 `$ACDE_APP_DATA/data/travel.db`，进程内访问，不开端口。
- TREK 服务端由后端入口作为子进程拉起，监听 `3000`，被运行时改写成 `$ACDE_APP_SOCKETS/3000.sock`。页面用同源的 `/api/*`、`/ws` 访问它。
- 现场安装的：无。

## 核心功能怎么验
首次启动时服务端要初始化数据库（348 个迁移，本机几秒）。服务端没就绪之前，页面显示“Starting TREK…”启动画面，就绪后自动进入 TREK，不用手动刷新。

1. **注册登录**：首次打开 → 登录页 → 注册账号（用户名、邮箱、密码）→ 用这个账号登录 → 进入 `/dashboard`，右上角显示用户名。
2. **新建行程并按天添加地点**：Dashboard →「New Trip」→ 填标题（如 Kyoto Spring）和天数，点「Create New Trip」，行程卡片出现 → 打开行程 → 添加地点（离线时用列表视图，地图底图要联网）→ 把地点拖进第 1 天，第 1 天下出现这个地点。
3. **记录预算和一条预订**：行程内打开「Budget」→ 添加一条支出（如 Hotel 320 EUR），合计更新 → 打开「Reservations」→ 添加一条预订（如酒店），列表里出现。
4. **两个窗口同时编辑行程**：再开一个窗口打开同一个行程（两个窗口共用登录）→ 在窗口 A 添加地点或预算 → 窗口 B 不用刷新就出现改动（走 `/ws` 的 WebSocket 实时推送）。

以上 4 条已在 acdev 运行时 0.1.3 里通过界面逐条操作验证；第 4 条用第二个客户端经应用套接字修改数据，模拟另一个窗口。

接口级冒烟测试（在 Bun 上直接跑后端）：`bun scripts/trek-smoke.ts http://localhost:<端口>`，覆盖上面 4 条，包括 WebSocket 收到 `assignment:created`、`budget:created`、`reservation:created` 事件。

## 新功能
- （进行中）

## 总管
- 总管能操作：TREK 的界面本来就有完整的语义：按钮、对话框、输入框都有名字（例如 `dialog "Create New Trip"`、`button "New Trip"`）。补丁 0006 把核心流程里剩下的 6 个没名字的控件也补上了。在运行时里逐屏检查（登录、首页、新建行程、行程规划、添加地点、费用、添加支出、预订、新建预订），已经没有没名字的按钮或输入框。新加的确认对话框用 `role="alertdialog"`，启动画面用 `role="status"`。
- 总管能调用：（等调用接口上线后声明 actions）

## AI 工具
- Claude Code（Claude）：分析原项目、编写补丁、兼容层、构建脚本和本文档，并在 acdev 运行时里验证。
