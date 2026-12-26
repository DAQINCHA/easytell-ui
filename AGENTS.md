# EasyTell UI 项目约定

## 文件归属

每个文件只有一个归属。先看是否专属于某个 Agent，再看谁使用它，最后按功能选择目录。新文件优先放入已有分类。确实出现新功能边界时，再建目录并更新本页。目录和模块名用小写英文，多个单词用短横线连接。不要建 `misc/`、`other/`、`utils/` 等杂项目录。

| 位置 | 允许放置的内容 |
| --- | --- |
| 项目根目录 | `server.js`、`package.json`、`AGENTS.md`、`README.md`、`LICENSE`、`.gitignore` 和本机部署配置。其余文档放 `docs/`，维护脚本放 `scripts/`，运行数据只放 `data/` 或配置的私有位置 |
| `lib/` | 只在本层放 `application.js`，负责连接各模块和处理网页请求。其余服务端代码按下表分组 |
| `public/` | 唯一网页静态目录。本层只放 `index.html`、`manifest.webmanifest`、`sw.js` 和 `agents/`、`app/`、`shared/`、`assets/` 四个子目录。离线脚本在根路径服务整个站点 |
| `public/app/` | 本层只有主页面入口 `main.js` 和登录入口 `login.js`。公共网页功能按下表分组 |
| `public/shared/` | 只收录前后端都实际使用、可公开的共用逻辑，例如消息、错误、媒体地址和附件路径处理。不得读取服务端文件、凭据或浏览器页面状态 |
| `public/assets/` | 图片等静态资源。网站图标和安装图标统一放 `icons/` |
| `shells/swift/` | Mac 客户端的 `Info.plist` 和 `build.sh`。原生代码放 `sources/`，仅由客户端注入的脚本和样式放 `resources/`。`build/` 只放本机构建产物，不提交 |

## 公共功能放在哪里

| 职责 | 服务端 `lib/` | 网页 `public/app/` |
| --- | --- | --- |
| 配置、旧数据路径保护、备份范围 | `config/` | — |
| 登录、密码、请求权限 | `security/` | `login.js` |
| 连接、消息协议、事件和状态同步 | `connection/` | `connection/` |
| 会话、分组、搜索、历史、归档和导出 | `threads/` | `threads/` |
| 团队授权和团队工作区 | `team/` | `workspace/` |
| 目录、工作区和文件访问 | `workspace/` | `workspace/` |
| 图片、视频、附件 | `media/` 处理媒体，`workspace/` 处理文件访问 | `media/` |
| 输入框、模型、草稿、快捷指令、待发队列 | `threads/` 管理任务队列 | `composer/` |
| 消息展示、审批卡片、Markdown、代码高亮 | — | `messages/` |
| 公共界面、图标绘制、面板、通知、动效和文案 | — | `ui/` |
| 公共样式、皮肤 | — | `styles/` |

## Agent 专属代码

1. 目录名使用登记编号 `codex`、`pi`、`agy`。前后端的 `agents/` 本层都只放 `registry.js` 和按编号命名的子目录。文件名只写用途，例如 `lib/agents/pi/history.js`。
2. 后端统一从 `lib/agents/<id>/index.js` 进入，在[后端登记表](lib/agents/registry.js)明确写出模块路径，按启用名单加载。配置和请求参数不得拼成模块路径。
3. 网页专属脚本、样式和资源放在 `public/agents/<id>/`，在[前端登记表](public/agents/registry.js)按能力加载。同一功能的脚本和样式放在一起并使用相同主文件名。只用公共界面的 Agent 不建空目录。
4. 禁止跨 Agent 引用。公共业务代码按能力调用功能，不直接导入专属实现，也不按 Agent 名称分支。多个 Agent 需要同一功能时，将共用部分提到对应公共目录。同一 Agent 两端共用的可公开逻辑留在该 Agent 的网页目录。服务端实现不得放入 `public/`。
5. 移除一个 Agent 时，只动运行登记、启用名单及其专属目录。保留原编号、浏览器存储前缀、下表的长期声明和全部历史数据。按[移除与接回](docs/operations.md#移除与接回)在隔离环境操作，不得在常驻目录删模块做验证。

### 登记表分两部分

| 登记表 | 可随入口撤下 | 撤下后仍须保留 |
| --- | --- | --- |
| [后端](lib/agents/registry.js) | `engines` 中的加载项 | `agentData` 中的私有目录、子进程环境过滤、原生库和网页备份范围，以及历史登录、端口、模板和请求字段规则 |
| [网页](public/agents/registry.js) | `loaders` 中的专属功能 | 可公开的旧附件归属、错误码、内部注记和导出时须遮掉的本地引用格式 |

- 两张登记表只能按需加载专属模块。长期声明必须在专属目录缺失时也能独立读取。网页登记表同时供服务端读取，不得访问页面、凭据或本机配置。
- 两个 `agents/` 以外只放公共实现。公共模块按能力和声明处理数据，不写具体 Agent 的编号、专属格式、目录名或样式前缀。例如引用解析随功能加载，导出始终遮掉所有已登记格式的本地路径。[目录保护](lib/config/agent-compatibility.js)和[备份](lib/config/web-data.js)统一执行后端声明。
- 所有 Agent 共用的 Mac 客户端网页接口集中在 [ui/desktop.js](public/app/ui/desktop.js)。与 [Mac 客户端](shells/swift/) 约定的字段名和事件名保持原样，不能用它们判断当前 Agent。客户端只管理设备、窗口、通知和本机服务，Agent 选择仍由网页和服务端负责。

## 调整路径时

- 一次更新所有引用，移除废弃的代码入口、转发和别名，不用软链接或重定向保留旧代码路径。历史数据、登录和权限兼容规则继续保留。
- 核对静态导入、动态加载、命令行扩展、备份入口、登录前资源、缓存版本、样式顺序和安装图标。同步更新[接入说明](README.md)、[维护指南](docs/operations.md)和相关文档链接。
- 运行一次 `npm run check` 检查语法，再从登记表实际加载受影响的入口。网页路径有变更时，通过原有页面核对登录、主界面和 Agent 切换。无需新增测试文件。
- 常驻服务直接读取 `public/`。前后端联动变更先在独立目录验收，经明确同意后，等任务、待审批和队列清空，再整套切换并重启。不要擅自推送。
