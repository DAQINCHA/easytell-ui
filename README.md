<img src="public/assets/icons/easytell-192.png" align="right" width="84" height="84" alt="EasyTell">

# EasyTell UI

**EasyTell — A simple Web UI for AI agents.**

用 EasyTell UI，你可以在电脑或手机的浏览器里选择项目、切换 AI Agent、查看改动。Agent 在运行服务的电脑上读写文件、执行命令。

你可以在终端里开始一条对话，稍后用手机继续聊。切换 Agent 时，原来的任务会在后台继续运行。你也可以通过独立的团队入口共享指定的项目目录。

[快速开始](#快速开始) · [Mac 客户端](#mac-客户端) · [日常使用](#日常使用) · [团队空间](#团队空间) · [数据与备份](#数据与备份) · [配置与开发](#配置与开发) · [运行维护指南](docs/operations.md)

## 快速开始

**已有访问地址？** 在浏览器打开，按提示登录，直接[开始第一条对话](#开始第一条对话)。已有服务时，请勿用同一份数据重复启动。

### 在自己的电脑上启动

当前支持 **Codex**、**Pi** 和 **Antigravity**。准备好 Node.js 24 或更高版本，确认要使用的 Agent 能在终端里正常对话。EasyTell UI 无需安装 npm 依赖，也无需构建。

下载代码后，在 `easytell-ui` 目录运行以下命令，保持终端打开。

```sh
node server.js
```

在本机浏览器打开 [http://127.0.0.1:8899/](http://127.0.0.1:8899/)。默认启用 Codex 和 Pi，仅限本机访问。直接打开这个管理员地址无需密码。

- **只用一个 Agent** 时，设置 `EASYTELL_AGENT=codex`、`pi` 或 `agy` 后启动。
- **加上 Antigravity** 时，先用运行服务的账号在终端通过 `agy login` 登录，再运行 `EASYTELL_AGENT=codex,pi,agy node server.js`。网页通过官方 `agy acp` 连接，无需填写或复制 Google 凭据。
- **用手机或其他电脑访问** 时，先按[运行维护指南](docs/operations.md#在新机器上安装)设置管理员密码，再开放局域网或 Tailscale 地址。普通 HTTP 本身不加密传输。

### 开始第一条对话

1. 如果有多个 Agent 可用，点右上角的 Agent 名称切换。手机上先点右上角的「⋯」，再点当前 Agent 名称。
2. 点侧栏的「新对话」或手机顶部的「＋」。点输入框下方的项目名，选择已有项目或「选择新工作区」。团队成员从侧栏「团队空间」选择工作区。
3. 用默认模型试试下面这句话。按 Enter 或点发送箭头，换行用 Shift+Enter。

> 请先读一下这个项目的说明，告诉我它有什么用途、从哪里开始看。请不要修改文件。

如果要接着终端里的对话聊，等当前任务结束、退出该对话后，在个人网页里选择对应的 Agent，从侧栏搜索并打开原对话。避免在两端同时向同一条对话发消息。

## Mac 客户端

在装有 Xcode 或 Command Line Tools 的 Mac 上，从仓库根目录运行下面两条命令。构建脚本使用系统自带的 Swift 和 WebKit，生成适用于本机架构、最低支持 macOS 13 的应用。

```sh
./shells/swift/build.sh
open shells/swift/build/EasyTell.app
```

- **已有服务器** 时，选「连接远程设备」，填入平时使用的 EasyTell 服务地址和端口，登录后在右上角切换 Agent。Mac 可以只保留 `EasyTell.app`，无需安装 Node.js 或 Agent。只连接可信设备，密码在登录页输入。
- **使用这台 Mac** 会先连接本机已有的 EasyTell 服务，默认地址为 `http://127.0.0.1:8899/`。端口空闲时，客户端用本机 Node.js 24 或更高版本启动项目里的 `server.js`。请保留完整仓库，装好要使用的 Agent 并登录。移走应用后可在「设备 → 指定本机项目目录」选择仓库。

从旧版升级时，请重新构建一次应用。登录后，点击左侧栏 EasyTell 右边的设备名即可切换设备。侧栏收起时可用 Mac 菜单栏的「设备」菜单。只使用浏览器时无需构建客户端。

按 ⇧⌘N 添加远程设备，⌘1 至 ⌘9 切换设备，也可以在「设备」菜单另开窗口。关闭最后一个窗口会退出客户端，**由客户端启动的本机服务也会停止，可能中断任务**。远程服务和独立启动的本机服务继续运行。更多设置见[客户端维护](docs/operations.md#mac-客户端)。

## 日常使用

| 想做什么 | 怎么操作 |
| --- | --- |
| 引用项目文件 | 输入 `@` 和文件名搜索工作区。要从当前设备上传文件，点输入框旁的「＋」 |
| 补充要求 | 任务运行时可以排队发送，也可以点「立即插入」。待发消息可撤回输入框 |
| 跟进后台任务 | 管理员点 Agent 名称（手机上在右上角「⋯」里），查看各个 Agent 的运行状态、队列和待处理事项。点任务可回到对应对话 |
| 查看已完成的回复 | 侧栏绿点表示任务已完成、回复还没看。打开会话或切回正在显示回复的窗口后，绿点消失。服务重启会清除未读标记 |
| 查看 CLI 更新 | 每次打开左下角「工具与设置」，Codex 读取本机查新记录，Pi 向 `pi.dev` 查询，Antigravity 读取官方更新清单。版本号旁的橙点表示有新版，悬停可查看新版号。网页不会自动升级 |
| 查看 Antigravity 额度 | 管理员手动打开「工具与设置」时，网页通过官方 [`agy usage --json`](https://antigravity.google/docs/cli/commands/usage/) 查询一次。菜单优先显示当前模型组的 5 小时和每周剩余额度，点「详情」查看全部分组和已提供的重置时间。详情复用本次结果，任务结束、重连和后台等待都不会刷新 |
| 找回对话 | 在侧栏搜索标题、正文和归档。打开「工具与设置 → 已归档」可恢复对话 |
| 复用指令 | 在「工具与设置 → 任务模板」保存常用提示词和快捷命令。在输入框输入 `/` 查看可用命令 |
| 分享对话 | 在对话的「…」菜单导出 Markdown 或离线网页。只导出当前分支的可见对话，附件原件和工具输出不打包 |

**同一入口只需登录一次。** 各个 Agent 共用任务模板和同一浏览器地址下的外观设置，各自保留对话、个人工作区、收藏、草稿、模型和通知偏好。切换 Agent 不会转移对话内容。

### 当前支持的 Agent

- **Codex** 支持 `/plan` 只读计划、操作审批、子任务和改动审阅。输入 `/side` 可带着主对话的上下文临时追问。**关闭面板会清空旁聊**，重要结论请先复制到主对话。
- **Pi** 支持原生命令、技能和扩展交互。可以在「历史版本和分支」里切回旧回复，在「工具与设置 → 用量与缓存」查看当前分支的用量。部分终端专属界面需要回到 Pi 终端使用。
- **Antigravity** 使用原生会话。模型和思考强度分开选，只显示 `agy models` 实际列出的档位。无独立档位的模型显示「自动」。网页支持队列、审批卡片、导出和手动改名，不会额外调用模型生成标题。

Codex 和 Pi 都能在回复后另开分支。编辑或重试时，Codex 会另开会话，Pi 在同一会话中保留多个版本。**切换分支不会撤销已经写入项目的改动。**

在 Pi 侧栏点会话的「… → 删除」并确认，会永久删除这条会话和其中的全部历史版本，保留另开的分支会话和上传附件。个人会话与终端共用记录，请先在终端退出该会话。删除团队会话会影响所有成员。只想从侧栏收起时可选「归档」。

Antigravity 的「归档」只在 EasyTell 内生效，可从「工具与设置 → 已归档」恢复。**「删除」会影响官方终端**。两次确认后，网页使用完整会话编号调用 [`agy conversations clean`](https://antigravity.google/docs/cli/conversations/)，永久删除原始会话、子会话和压缩前备份。仍被占用时请先退出该会话。团队会话的删除会影响所有成员。

<details>
<summary>标题、附件和文件改动</summary>

- 自动命名和重新生成标题都会额外调用模型。Codex 根据首次提问生成标题，Pi 在首轮成功后生成。电脑上点标题旁的按钮，手机上点右上角「⋯ → 重新生成标题」。也可在侧栏手动改名。
- 上传单个文件的上限为 25 MiB。Pi 每次最多发送 6 张图片，每张不超过 8 MiB，合计不超过 32 MiB。普通附件通过保存后的路径交给 Agent。上传失败时点附件重试，刷新前请等上传完成。
- Pi 管理员可在「工具与设置 → 上传文件」清理超过 24 小时且没有记录引用的个人附件。清理会检查会话分支、索引和本机可见草稿，其他设备或标签页的草稿可能无法查到。团队附件单独保存。
- Codex 可在允许的仓库内审阅、撤销和重新应用改动。Pi 的文件摘要只统计成功的 `edit` 和 `write` 操作，终端命令间接修改的文件可能不会列出。

</details>

### 手机、通知和断网

- 在对话左侧向右滑打开侧栏，向左滑关闭。浏览器里从离屏幕边缘约一指处起滑，避免触发系统返回。Safari 可用「分享 → 添加到主屏幕」。
- 在「工具与设置 → 任务通知」开启提醒。请至少保留一个页面打开，全部关闭后没有离线推送。普通 HTTP 地址可用页内横幅。
- 断网时可以继续写草稿，联网后页面会自动重连。草稿需要手动发送，中断的任务也不会自动重发。通过 HTTPS 或本机地址启用离线页后，可在断网时重新打开重连入口，历史和 Agent 仍需联网访问。

## 团队空间

**仅向可信成员开放。** 成员共用一个团队身份、服务端的 Agent 配置和额度。同一工作区的成员都能查看和编辑团队对话。网页限制了能浏览的目录，但 Pi 和完全访问模式的 Codex 执行命令时仍可能访问工作区外的文件。

1. 管理员打开「工具与设置 → 团队管理」，设置独立的团队密码，勾选允许使用的 Agent。
2. 在「团队工作区」添加至少一个可用目录。每个目录只需添加一次，所有获准的 Agent 共用名单和默认工作区。
3. 开启团队访问，把面板显示的**团队地址**发给成员。团队入口默认关闭，开启后使用端口 `8900`，即使在本机也要登录。

切换 Agent 后仍在同一个工作区。项目文件和任务模板共用，对话、分组和上传记录按 Agent 分开。模板由管理员编辑。团队成员用侧栏切换工作区，输入框下方的文件夹只用来整理对话。

修改团队密码会让全部成员重新登录。撤销某个 Agent 的授权会尝试停止它的团队任务并清空待发队列，已有对话和工作区保留。

## 数据与备份

下表使用默认路径。`~` 指运行服务的系统账号的主目录，`data/` 指 EasyTell UI 的数据目录。

| 数据 | 保存位置 |
| --- | --- |
| Codex 个人和团队对话 | 共用原生库 `~/.codex/sessions/`，归档在 `~/.codex/archived_sessions/`。网页按团队归属记录区分，原生终端可能看到两类对话 |
| Pi 个人对话 | `~/.pi/agent/sessions/`，按工作区存放，与终端共用 |
| Pi 团队对话 | `data/pi/sessions/`，与个人对话分目录保存。网页归档状态、附件引用等在 `data/pi/index/` |
| Antigravity 个人和团队对话 | 正文由 `agy` 保管，网页改名、归档和未正常结束的轮次状态存放在 `data/agy/webui-sessions.json` |
| 个人上传 | `data/<agent>/uploads/` |
| 团队归属和上传 | `data/<agent>/team/workspaces/<ID>/` 下的 `webui-library.json` 和 `uploads/` |
| 网页设置 | 管理员登录凭据、共用模板和团队设置的默认路径分别是 `data/login.json`、`data/templates.json`、`data/team-access.json` |
| 草稿和外观 | 保存在当前浏览器，换设备、地址或端口后可能看不到原来的设置和草稿 |

**只备份网页数据无法恢复全部对话。** 运行 `npm run backup -- plan` 可预览备份范围，不会写入文件。网页备份包含 Pi 团队对话、索引、分组、模板和上传附件。Codex 和 Antigravity 原生会话、Pi 个人会话和项目文件需要另行备份。

即使移除了团队工作区，也要保留它的归属记录。丢失这些记录可能让团队的 Codex 或 Antigravity 对话出现在个人列表。具体操作见[备份与恢复](docs/operations.md#备份与恢复)。

## 配置与开发

常驻运行、网络访问、权限核对和版本回退见[运行维护指南](docs/operations.md)。停止服务会中断任务，重启后不会自动重放待发队列。

<details>
<summary>启动选项和环境变量</summary>

已有配置可继续使用 `BATON_` 前缀。同一项同时设置时，优先使用 `EASYTELL_`。启用名单中的空项、重复项和未知编号会阻止启动。调整顺序前请核对端口。切换启用组合不会授予团队新权限，也不会清除已停用入口的团队授权。

| 变量 | 用途 |
| --- | --- |
| `EASYTELL_AGENT` | 默认 `both` 固定启用 Codex 和 Pi。可选 `codex`、`pi`、`agy`，多项用逗号分隔，例如 `pi,agy` 优先打开 Pi |
| `EASYTELL_AGY_BIN` | Antigravity CLI 可执行文件路径，默认用 `PATH` 中的 `agy` |
| `EASYTELL_PORT`、`EASYTELL_TEAM_PORT` | 管理员和团队入口端口。默认分别为 `8899` 和 `8900`，单个 Agent 的团队端口默认是管理员端口加一 |
| `EASYTELL_HOST` | 单个监听地址，默认 `127.0.0.1` |
| `EASYTELL_LISTEN` | 优先于 `EASYTELL_HOST`。保留本机入口，另填服务器 IPv4 地址和允许来源的网段前缀，如 `192.168.1.20/24`。多项用逗号分隔 |
| `EASYTELL_PASSWORD` | 通过受保护的进程环境预设管理员密码，优先于密码文件，不会自动写入文件 |
| `EASYTELL_SETUP_HOST` | 指定允许首次设置密码的服务端监听地址。能访问该入口的人都有机会先设置密码 |
| `EASYTELL_CODEX_BIN`、`EASYTELL_PI_BIN` | 指定 CLI 路径，默认从 `PATH` 查找 `codex`、`pi` |
| `EASYTELL_CWD` | 初始工作区，默认是本项目。可用 `EASYTELL_CODEX_CWD`、`EASYTELL_PI_CWD` 分别设置 |
| `EASYTELL_WORKSPACE_ROOTS` | 在主目录和初始工作区之外允许浏览的目录，用冒号分隔，相对路径从项目根目录算起。项目位于 `services/` 下时，默认附加该目录 |
| `EASYTELL_CODEX_WORKSPACE_ROOTS`、`EASYTELL_PI_WORKSPACE_ROOTS` | 分别覆盖两个 Agent 的附加目录。团队仍需单独授权 |
| `EASYTELL_REVIEW_ROOT` | 管理员可撤销和重新应用 Codex 改动的仓库范围，默认取初始工作区。团队使用当前共享工作区 |
| `EASYTELL_PROJECTLESS` | 设为 `true` 时允许不选项目开始，必须同时设置 `EASYTELL_REVIEW_ROOT` |
| `EASYTELL_DATA_DIR` | 网页数据目录，默认是项目下的 `data/`。请使用独立目录，避开 `public/` |
| `CODEX_HOME` | Codex 原生库和配置目录，默认 `~/.codex/` |
| `PI_CODING_AGENT_DIR`、`PI_CODING_AGENT_SESSION_DIR` | 前者指定 Pi 配置目录，后者直接指定个人会话目录并优先使用。与终端保持一致，避免指向团队目录 |
| `EASYTELL_PI_AUTO_TITLE` | 设为 `0` 停用 Pi 自动命名，仍可手动生成。兼容 `PI_AUTO_TITLE` |
| `EASYTELL_PI_TITLE_MODEL` | 用 `供应商/模型` 指定 Pi 标题模型，兼容 `PI_TITLE_MODEL`。命名进程关闭工具和扩展 |

</details>

<details>
<summary>项目结构和接入新 Agent</summary>

[server.js](server.js) 根据每个请求的 `agent` 参数选择后端，各标签页可以同时使用不同的 Agent。Codex 通过一个 App Server 管理多条对话，Pi 按活跃会话启动进程，空闲后自动回收。

| 要修改的内容 | 代码位置 |
| --- | --- |
| 服务端接口 | [lib/application.js](lib/application.js) 统一处理请求，配置、连接、权限、团队、会话、工作区和媒体各有独立目录 |
| 公共网页 | [public/app/](public/app/) 按功能分组，[main.js](public/app/main.js) 和 [login.js](public/app/login.js) 分别负责主页面和登录页。图标等静态资源放在 [public/assets/](public/assets/) |
| Mac 客户端 | [shells/swift/](shells/swift/) 管理窗口、设备和系统通知。由客户端加载[专属脚本和样式](shells/swift/resources/)，网页版可独立运行 |
| 前后端共用的代码 | [public/shared/](public/shared/) 存放两端都需要的消息、错误和路径处理逻辑，只放可以公开给浏览器的代码 |
| 单个 Agent 的功能 | 后端放在 [lib/agents/](lib/agents/) 下，专属界面和样式放在 [public/agents/](public/agents/) 下，子目录使用相同的 Agent 编号 |

**接入新 Agent**

1. 遵守[项目目录约定](AGENTS.md)。在 `lib/agents/<id>/index.js` 编写入口，声明功能清单 `capabilities` 和创建函数 `create`。在[后端登记表](lib/agents/registry.js)登记唯一的 `id`、显示名 `name` 和加载路径。可参考 [Codex](lib/agents/codex/index.js)、[Pi](lib/agents/pi/index.js) 或 [Antigravity](lib/agents/agy/index.js)。默认打开启用名单中首个可用的入口。新 Agent 需要管理员单独授权给团队。
2. 提供 `status`、`connect`、`close`、`request`、`sendRaw`。用 `onStatus` 报告连接变化，断开时用 `onDisconnect` 暂停队列。`request(method, params, team)` 要区分个人和团队，处理模型、会话、历史翻页、发送和停止。
3. 用 `onMessage` 上报事件。保持会话、轮次和消息 ID 稳定，确认请求带上 `id` 并通过 `sendRaw` 回答。可选的 `live` 提供实时快照，`group` 负责项目分组。
4. 只声明已经实现的能力。专属界面放在 `public/agents/<id>/`，按能力在[前端登记表](public/agents/registry.js)登记。只使用公共界面时无需创建该目录。多个 Agent 共用的功能放到公共模块。浏览器存储前缀不得重复，接回时沿用原编号和前缀。
5. 在[后端登记表](lib/agents/registry.js)的 `agentData` 按编号登记私有目录、原生会话库和额外的网页数据，只有共用文件时可填空对象。[备份工具](lib/config/web-data.js)会自动加上共用收录范围。可公开的旧附件路径和消息脱敏格式放在[网页登记表](public/agents/registry.js)。撤下入口时保留这些声明和全部历史数据，见[移除与接回](docs/operations.md#移除与接回)。
6. 对照[消息协议](lib/connection/agent-protocol.js)和[网页调用权限](lib/security/server-security.js)核对接口。运行 `npm run check` 检查语法，再从登记表实际加载新入口。

</details>

## 许可

[MIT 许可](LICENSE) · [第三方图标声明](docs/third-party-notices.md)
