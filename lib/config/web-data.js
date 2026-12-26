import { realpathSync } from "node:fs";
import { join } from "node:path";
import { codexHome, piSessionRoot } from "./agent-compatibility.js";

// 网页数据的收录声明独立于运行模块。停用或撤掉入口时保留其声明，
// 使旧工作区的归属索引、附件和历史记录仍可备份和恢复。
export const copyTypes = {
  templates:"共享模板", library:"会话归属和分组", import:"导入记录",
  upload:"上传附件", sessionIndex:"网页索引", localSession:"网页会话",
};

// 对象声明目录，函数匹配动态名称，字符串标记文件类型。
const attachment = () => "upload";
const workspace = {
  "webui-library.json":"library",
  "webui-import.json":"import",
  uploads:id => /^attachment-[a-z0-9]{6}$/i.test(id) && attachment,
};
const agent = {
  ...workspace,
  "login.json":"credential",
  "team-access.json":"legacyTeam",
  team:{workspaces:id => /^[a-f0-9]{64}$/.test(id) && workspace},
};

export const webData = {
  "login.json":"credential",
  "team-access.json":"team",
  "templates.json":"templates",
  codex:agent,
  agy:{...agent, "webui-sessions.json":"sessionIndex"},
  pi:{
    ...agent,
    index:file => /^.+\.json$/.test(file) && "sessionIndex",
    sessions:file => /^.+\.jsonl$/.test(file) && "localSession",
  },
};

// 自定义的原生库可能误指向网页会话目录。不能只按文件扩展名区分两者。
export function nativeSessionRoots() {
  const home = codexHome();
  return [join(home, "sessions"), join(home, "archived_sessions"), piSessionRoot()].map(path => {
    try { return realpathSync(path); }
    catch (error) {
      if (error.code === "ENOENT") return path;
      throw error;
    }
  });
}
