# EasyTell UI 项目约定

## Agent 代码放在哪里

新增、修改或移除 Agent 时，遵守以下五条规则。目录名使用登记的编号，如 `codex`、`pi`、`agy`。

1. **专属代码放回各自目录。** 后端用 `lib/agents/<id>/`，网页脚本、样式和专属资源用 `public/agents/<id>/`。服务端代码不得放进 `public/`。两个 `agents/` 根目录只放各自的登记文件和 Agent 子目录。
2. **文件名只写用途。** 例如 Pi 的历史记录放在 `lib/agents/pi/history.js`，文件名不再加 `pi-` 前缀。
3. **后端统一从 `index.js` 进入。** 在 [后端登记表](lib/agents/registry.js) 明确登记 `./<id>/index.js`，按启用名单加载。网页专属功能在 [前端登记表](public/agents/index.js) 按能力加载。配置和请求参数不能拼成模块路径。
4. **禁止跨 Agent 引用。** 需要复用时，先把共用部分提到 `lib/` 或 `public/` 的公共模块。公共业务代码通过能力声明调用功能，不直接导入某个 Agent 的实现，也不按名称分支。登录、权限、队列、消息协议、数据保护和备份规则保持独立。
5. **按需建目录。** 没有专属界面就不建前端空目录。旧路径只允许保留已有的兼容转发，不放业务逻辑，新代码不得依赖这些入口。

## 兼容与移除

- 旧网页仍可使用 `public/codex-icons.js`、`public/codex-surfaces.js`、`public/js/review.js`、`public/js/side-chat.js` 和 `public/js/uploads.js`。前者只转发公共图标，其余入口的归属见 [移除与接回](OPERATIONS.md#移除与接回)。
- 取消登记并移除对应的前后端目录后，其余 Agent 应能独立运行，无需修改公共业务代码。保留 `lib/agent-compatibility.js`、`lib/web-data.js`、原编号、浏览器存储前缀和所有历史数据。不能为了验证而在常驻目录删除模块。
- 调整路径时同时检查动态加载、命令行扩展和旧网页入口，更新 [接入说明](README.md) 和 [维护指南](OPERATIONS.md)。运行一次 `npm run check` 检查语法，再从登记表实际加载受影响的入口。语法检查无法发现所有路径错误。
