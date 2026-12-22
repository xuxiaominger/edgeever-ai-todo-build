# EdgeEver Productivity（Super Productivity 模块）

EdgeEver 内置的「效率」工作台把 [Super Productivity](https://github.com/super-productivity/super-productivity)
的完整 Web 应用作为静态子应用挂在同一域名下，并接入 Web、macOS/Windows
桌面端和 Android 端的导航。界面由 Super Productivity 上游本体渲染，没有重写
或重新皮肤化。

## 上游与许可

| 项目 | 值 |
| --- | --- |
| 上游仓库 | `https://github.com/super-productivity/super-productivity` |
| 上游版本 | 20.4.0 |
| 上游提交 | `c81cdef6d4e04045575a14518c70b9aa2e1f5429` |
| 许可 | MIT（见 `apps/web/public/productivity/Super-Productivity-LICENSE.txt`） |
| 构建信息 | `apps/web/public/productivity/EDGEEVER-BUNDLE.json` |

Super Productivity 的完整功能随上游构建一起提供（任务/子任务、项目与标签、
Today/Planner/Schedule、Boards、Pomodoro/Flowtime/倒计时/专注模式、时间统计与
Worklog、习惯、备注与文件、提醒/重复任务、日历集成、Jira/GitHub/GitLab/Gitea/
OpenProject/Linear/ClickUp/Redmine/Nextcloud Deck/Azure DevOps、插件与主题、
SuperSync/Dropbox/WebDAV 同步、导入导出等）。功能开关、设置与快捷键也保持
上游默认值。

## 入口

- **Web / 桌面端**：左侧笔记本导航新增「效率 / Productivity」入口（折叠为图标栏时
  也在图标栏中），打开 `/productivity`。该路由复用 EdgeEver 的登录态校验；登录
  后渲染一个全屏容器，容器内是 `/productivity/index.html` 的 iframe。
  顶部细条是唯一的 EdgeEver 外壳，提供「返回笔记」和刷新；其余区域完全属于
  Super Productivity。
- **Android**：底部导航新增「效率 / Productivity」页签，打开一个全屏 WebView，
  加载 `<实例地址>/productivity/index.html`。WebView 上方是 EdgeEver 风格的
  细标题栏（返回、标题、刷新），下方是未经改动的 Super Productivity 界面。
  同源的 `<实例地址>` 域名内跳转留在 WebView 中；外部链接交给系统浏览器。
- **桌面协议**：桌面包通过 `edgeever-app://app/productivity/index.html` 读取
  `resources/web/productivity/`，与应用其他静态资源共用自定义协议处理器。
  `HashRouter` 下桌面端路由为 `#/productivity`。

## 数据与账号

Super Productivity 是本地优先（local-first）应用，数据保存在浏览器/WebView 的
IndexedDB 中；它**不写入 EdgeEver 的笔记数据库，也不会自动使用 EdgeEver 账号
同步**。跨设备请使用 Super Productivity 自带的同步能力（WebDAV、Dropbox 或
SuperSync，均在设置页内配置）。Web、桌面、Android 各自拥有独立的本地数据。

`/productivity/` 下的静态资源与 EdgeEver 的其他前端静态资源一样可以匿名读取
（不含任何用户数据）；`/productivity` 这个 EdgeEver 路由本身仍要求登录。

## 笔记任务 → Super Productivity（单向桥接）

EdgeEver 笔记里的复选框任务（`- [ ]` / `- [x]`，包括通过 `/ ` 语法、AI 或编辑器
新增的项）会自动同步到效率工作台里名为 **「EdgeEver 笔记」** 的专用项目：

- **方向**：单向，笔记 → Super Productivity。在 Super Productivity 中勾选、修改
  标题或移动任务不会回写笔记；只有笔记中的对应项发生变化时才会覆盖该任务的
  字段。在 Super Productivity 里删除的 `ee_*` 任务，只要笔记里仍有该项，下次
  快照会重新创建；把任务移到其他项目或归档后则由用户控制，不再改动。
- **同步范围**：非删除状态且包含复选框项的笔记。读取的是笔记保存后的最新内容
  （Web/桌面走本地镜像 IndexedDB 或桌面 sidecar `memo.listTodoMemos`；Android
  走 SQLite 本地镜像，首次进入时如镜像为空会先做一次同步）。
- **字段映射**：标题 = 任务文本（去掉字段语法后的正文）；完成状态 = 复选框；
  `[due:: YYYY-MM-DD HH:mm]` 为定时 `dueWithTime`，只有日期的 `[due:: YYYY-MM-DD]`
  为全天 `dueDay`，没有 `due` 时用 `[scheduled::]` 作为日期兜底；
  `[remind::]` 仅在有日期/时间时生效；`[priority:: high/medium/low]`（含中文
  高/中/低）映射为 3/2/1。嵌套的子项也会作为独立顶层任务出现。没有日期的任务
  只出现在「EdgeEver 笔记」项目，不进入 Today。
- **ID 与幂等**：每个任务 ID 为 `ee_<16 位十六进制>_<出现序号>`，由笔记 ID + 归一化
  后的任务标题（不区分大小写、空白规范化）哈希得到，同名任务用序号消歧。重复
  刷新/重开工作台不会产生重复任务；在标题外插入其他任务不影响已有 ID；修改标题
  会删除旧任务并新建一个。删除或勾选笔记里的项会同步删除（放入 Super
  Productivity 的 Recently Deleted）或更新状态。
- **传输**：Web/桌面端由 `ProductivityWorkspacePage` 读取任务快照，通过
  `iframe.contentWindow.postMessage` 发送 `edgeever:productivity:task-snapshot`
  消息（协议版本 1）。Super Productivity 内的注入桥接
  （`scripts/productivity-bridge/productivity-bridge.ts`，构建时拷贝到上游
  `src/app/edgeever/productivity-bridge.ts` 并在 `src/main.ts` 引导完成后调用）
  校验来源、协议与字段后，以单个快照串行应用到 store 和 op-log（因此也会随
  Super Productivity 自己的同步同步到其他设备）。桥接在就绪时广播
  `edgeever:productivity:bridge-ready`；应用完成后回发
  `edgeever:productivity:task-snapshot-applied` 与计数，页面右上角显示同步状态。
- **刷新时机**：iframe 加载桥接就绪、页面可见/窗口获得焦点、其他标签页通过
  `BroadcastChannel("edgeever:mirror")` 通知笔记变更、每 20 秒的兜底刷新，以及
  用户点击刷新按钮。读取失败时保留上次快照（不会把现有任务清空），下次自动
  重试。Android 通过 WebView `onMessage` 接收就绪事件，并用
  `injectJavaScript` 调用桥接的 `window.__edgeeverProductivityBridge.receive`；
  在 App 回到前台及每 15 秒兜底检查本地镜像。
- **仅操作专用项目**：桥接只创建/更新/删除「EdgeEver 笔记」项目中符合 `ee_*`
  ID 格式的任务；用户自己在该项目或其他项目里创建的任务不受影响。用户从
  「EdgeEver 笔记」项目移走后，桥接不再覆盖它。其他 Super Productivity 功能
  （项目、标签、Today/Planner、时间追踪、习惯、插件、主题、同步）保持上游原样。
- **关于已有数据的说明**：任务只存在 Super Productivity 自己的本地/同步数据里，
  EdgeEver 笔记数据库不保存 Super Productivity 的任务状态。

## 可复现构建

上游源码不进本仓库（其数千个 Angular 规格会干扰 EdgeEver 的 `bun test`）。
把 Super Productivity 20.4.0 源码放在仓库外，然后执行：

```bash
node scripts/build-productivity-bundle.mjs --source /path/to/super-productivity
```

脚本会在构建前把 `scripts/productivity-bridge/productivity-bridge.ts` 注入上游
源码并修改 `src/main.ts`（幂等），执行 `npm ci`、`npm run buildFrontend:prodWeb`，
校验产物标题，并用 `validateProductivityBundle` 确认桥接协议标记没有被
tree-shake，随后把 `dist/browser` 复制到 `apps/web/public/productivity`，附带
上游许可证、`EDGEEVER-BUNDLE.json`（含 `edgeeverBridge` 版本、协议与摘要）以及
同步状态所需的界面文案（九种语言）。为控制仓库体积，脚本会删掉上游为生产环境输出的
`*.map` 调试文件（约 33 MB），只保留运行时产物。生成目录不入 Git（其中有
上游打包的公开 OAuth 客户端标识，会被 GitHub 推送保护拦截）；请先运行脚本
或从 CI 资源包解压到 `apps/web/public/productivity`，再运行
`bun run build:web` / `build:desktop`。

`fork-productivity-build.yml` 工作流先 checkout 上游提交 `c81cdef…`，用同一
脚本构建并上传 `edgeever-super-productivity-bundle` 资源包；随后的 web、
Windows、macOS 任务下载该资源包后再打包，产出网站、Windows 安装包与
macOS DMG/ZIP 构件。

相关代码：

- `apps/web/src/lib/productivity-workspace.ts`：路径常量、入口文档判定、URL 解析；
- `apps/web/src/components/ProductivityWorkspacePage.tsx`：Web/桌面端容器；
- `apps/web/src/app/App.tsx`、`apps/web/src/hooks/useWorkspaceRoute.ts`：
  `/productivity` 路由与导航；
- `apps/web/src/components/NotebookPane.tsx`：展开侧栏与折叠图标栏入口；
- `apps/mobile/src/screens/ProductivityScreen.tsx`：Android WebView 容器；
- `apps/mobile/src/screens/WorkspaceScreen.tsx`：移动端底部导航入口；
- `apps/mobile/src/lib/productivity-url.ts`：移动端 URL/同源判断；
- `packages/shared/src/productivity-task-sync.ts`：笔记复选框 → 任务快照的纯函数
  契约（公共，Web/桌面/Android 共用）；
- `scripts/productivity-bridge/productivity-bridge.ts` 与
  `scripts/productivity-bridge/build-productivity-bridge.mjs`：注入 Super
  Productivity 的桥接源码、main.ts 补丁与产物校验；
- `apps/web/src/lib/productivity-task-source.ts`：Web/桌面端读取笔记并构建快照；
- `apps/web/src/lib/local-mirror.ts` 的 `listLocalTodoMemos` 与
  `apps/web/src/lib/repository.ts` 的 `listTodoMemos`：本地镜像/桌面侧边栏的
  任务笔记快速读取（Web 端首次无镜像时触发一次同步）；
- `apps/mobile/src/lib/productivity-task-source.ts` 与
  `apps/mobile/src/lib/productivity-task-bridge.ts`：Android 读取 SQLite 镜像并把
  快照注入 WebView；
- `scripts/ensure-productivity-bundle.mjs`：构建时若缺少资源包则从构建仓库的
  预发布资源下载带桥接的版本。

## Android 笔记提醒通知

Android 端会把笔记里的 `[remind:: ...]` 提醒投递为**系统本地通知**（`expo-notifications`，
无需推送服务、Firebase 或服务端定时任务）：

- **触发条件**：未完成的复选框项带 `[remind:: YYYY-MM-DD[ HH:mm]]`（或中文键 `[提醒::]`），
  且时间在**未来 14 天内**。只有日期时按当地 09:00 提醒；已过期、已完成、已删除笔记、
  超出窗口的提醒都不会预约。
- **重新规划的时机**：每次本地镜像同步完成、App 回到前台、以及笔记保存成功后立即重算；
  预约集合只在内容变化时替换，避免每次同步都重排闹钟。数量上限 64 条，按时间从近到远。
- **系统集成**：`AndroidManifest` 声明 `POST_NOTIFICATIONS` 与 `VIBRATE`；通知渠道
  `edgeever-reminders`（重要性「高」，带声音与震动）由 App 启动时创建；
  `NotificationsService` 监听 `BOOT_COMPLETED` / `QUICKBOOT_POWERON`，手机重启后
  自动恢复已预约的提醒，App 被杀也不影响到点弹出。
- **权限**：Android 13+ 需要用户授予通知权限。未授权时不会预约任何通知（并清除旧闹钟），
  授权后按当前计划重新预约。
- **单向且不影响笔记**：通知只读取笔记内容，不会修改笔记；点击通知可打开对应笔记。

相关代码：`apps/mobile/src/lib/reminder-plan.ts`（纯规划逻辑，含单元测试
`reminder-plan.test.mjs`）与 `apps/mobile/src/lib/reminder-notifications.ts`
（权限、渠道、预约与去重）；接入点为 `apps/mobile/src/hooks/useMobileLocalMirrorSync.ts`
与 `apps/mobile/src/screens/WorkspaceScreen.tsx`。

## 边界与已知限制

- 桌面端打包在 Electron 里的是 Super Productivity 的 **Web 版本**。依赖
  Super Productivity 自己 Electron 主进程的能力（独立托盘/菜单、空闲时间检测、
  全局快捷键、系统登录启动等）在 EdgeEver 嵌壳中不可用；EdgeEver 的权限策略也
  默认拒绝非全屏的浏览器权限申请（例如通知）。
- Android 版本同样是 WebView 承载，因此不含上游 Capacitor 外壳的原生小组件、
  系统通知和工作日程等原生插件能力；它依赖能访问实例网络加载 `/productivity/`。
- 本次按照需求交付 Web、macOS、Windows、Android；iOS 原生客户端（仓库内的
  `apps/ios`）未接入该模块。
- 任务同步是单向的（笔记 → Super Productivity）：在超级生产力里勾选/编辑不会
  回写笔记；不支持在 Super Productivity 里创建任务后反向生成笔记。
- 任务标题/备注只取复选框段落的文本及 `due/scheduled/remind/priority` 字段；
  重复规则（`repeat`）、开始日期（`start`）目前不映射为 Super Productivity 的
  重复任务或开始日期。修改任务标题会重建任务（旧任务进入 Recently Deleted），
  任务内已记录的时间会随之丢失。
- 嵌套清单项会变成独立顶层任务，不保留父子层级。
- 多个浏览器标签页同时打开效率工作台时，后写入的页面会覆盖快照状态；请尽量
  只在一个标签页里编辑同一批笔记任务。

## 回滚

删除 `apps/web/public/productivity/` 后重新构建，即可让 `/productivity` 路由显示
「资源包缺失」提示；再回退本模块的源码提交即可完全移除入口。
需要单独恢复已生成的静态资源时，重新运行
`scripts/build-productivity-bundle.mjs` 即可。

---

## English summary

EdgeEver now ships Super Productivity 20.4.0's complete web app as a static
sub-app at `/productivity/`. The authenticated `/productivity` route embeds it
in an iframe on web/desktop and in a WebView on Android, with one sidebar/bottom
navigation entry and a slim "back to notes / reload" shell strip.

Checklist items in EdgeEver notes (plain `- [ ]` / `- [x]`, items added with the
`/ ` slash syntax, by AI, or in the editor) are pushed one-way into a dedicated
Super Productivity project named "EdgeEver 笔记" (ID `EDGEEVER_NOTES_PROJECT`).
A small bridge injected into the upstream bundle at build time
(`scripts/productivity-bridge/productivity-bridge.ts` + `src/main.ts` patch)
validates a versioned snapshot message from the host iframe/WebView and applies
it idempotently through Super Productivity's own store and op-log:
`[due:: YYYY-MM-DD[ HH:mm]]` (or `[scheduled::]` fallback) maps to due date/time,
`[remind::]` to a reminder when a schedule exists, `[priority:: high|medium|low]`
to 3/2/1, checkbox state to done, nested items become independent top-level
tasks, and deterministic `ee_<hash>_<n>` IDs avoid duplicates across reloads and
snapshot pushes. The host reads checklists from the local mirror (web/desktop
IndexedDB or desktop sidecar `memo.listTodoMemos`, Android SQLite) and triggers
a sync when empty; a failed read keeps the previous tasks instead of clearing
them. Sync is one-way (notes → Super Productivity): ticking or editing a task in
Super Productivity never rewrites the note, and tasks created by hand are never
touched. Repeat/start dates, subtask hierarchy in Super Productivity, and
reverse sync are not implemented. Desktop packaging uses upstream's web mode
(no Super Productivity Electron main-process features), Android does not
include upstream's Capacitor native plugins, and iOS was not part of this
delivery. Super Productivity's own local-first data and sync providers remain
unchanged; the EdgeEver note database does not store Super Productivity task
state. On Android, `[remind:: ...]` fields on unfinished checklist items are delivered as
on-device notifications through expo-notifications (no push service, Firebase or
server cron): reminders inside a 14-day window are scheduled after every mirror
sync, on foreground and right after a note save, the Android channel
`edgeever-reminders` is created on launch, and `NotificationsService` restores
scheduled reminders after a reboot. Past, completed, deleted and out-of-window
reminders are never scheduled; without the notification permission nothing is
scheduled.

The upstream MIT licence and bundle metadata (including the bridge
version/protocol/SHA-256) are shipped alongside the generated assets.
