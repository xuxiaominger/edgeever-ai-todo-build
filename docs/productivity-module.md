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

## 可复现构建

上游源码不进本仓库（其数千个 Angular 规格会干扰 EdgeEver 的 `bun test`）。
把 Super Productivity 20.4.0 源码放在仓库外，然后执行：

```bash
node scripts/build-productivity-bundle.mjs --source /path/to/super-productivity
```

脚本会执行 `npm ci`、`npm run buildFrontend:prodWeb`，校验产物标题，再把
`dist/browser` 复制到 `apps/web/public/productivity`，并附带上游许可证和
`EDGEEVER-BUNDLE.json`。为控制仓库体积，脚本会删掉上游为生产环境输出的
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
- `apps/mobile/src/lib/productivity-url.ts`：移动端 URL/同源判断。

## 边界与已知限制

- 桌面端打包在 Electron 里的是 Super Productivity 的 **Web 版本**。依赖
  Super Productivity 自己 Electron 主进程的能力（独立托盘/菜单、空闲时间检测、
  全局快捷键、系统登录启动等）在 EdgeEver 嵌壳中不可用；EdgeEver 的权限策略也
  默认拒绝非全屏的浏览器权限申请（例如通知）。
- Android 版本同样是 WebView 承载，因此不含上游 Capacitor 外壳的原生小组件、
  系统通知和工作日程等原生插件能力；它依赖能访问实例网络加载 `/productivity/`。
- 本次按照需求交付 Web、macOS、Windows、Android；iOS 原生客户端（仓库内的
  `apps/ios`）未接入该模块。
- 任务数据与 EdgeEver 笔记/AI 功能是并列的两个数据域，互不联动。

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
navigation entry and a slim "back to notes / reload" shell strip. Task data
remains Super Productivity's own local-first data and sync providers; it is not
merged into EdgeEver's note database. Desktop packaging uses upstream's web
mode (no Super Productivity Electron main-process features), Android does not
include upstream's Capacitor native plugins, and iOS was not part of this
delivery. The upstream MIT licence and bundle metadata are shipped alongside
the generated assets.
