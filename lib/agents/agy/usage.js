import { execFile } from "node:child_process";
import { promisify } from "node:util";

const run = promisify(execFile);

// 只返回官方命令提供的分组、限额和重置时间，不转发原始输出或错误。
export function quotaGroups({status, command}) {
  const groups = command?.data?.groups;
  if (status !== "SUCCESS" || command?.name !== "usage" || !Array.isArray(groups)) {
    throw new Error("额度数据无效");
  }
  return groups.map(group => {
    const windows = [];
    for (const period of ["5h", "weekly"]) {
      const bucket = group.buckets?.find(item => item.window === period);
      if (!bucket) continue;
      const {remaining_fraction:fraction, remaining_amount:amount, reset_time:reset} = bucket;
      const resetsAt = typeof reset === "string" ? Date.parse(reset) : NaN;
      windows.push({
        period, disabled:bucket.disabled === true,
        fraction:Number.isFinite(fraction) ? Math.min(1, Math.max(0, fraction)) : null,
        amount:Number.isFinite(amount) ? amount : null,
        resetsAt:Number.isFinite(resetsAt) ? resetsAt : null,
      });
    }
    return {name:typeof group.name === "string" ? group.name : "", windows};
  });
}

export function createModelQuotaReader(bin, options) {
  let pending;
  async function read() {
    try {
      const {stdout} = await run(bin, ["usage", "--json"], {...options, timeout:30000, maxBuffer:1024 * 1024});
      return {groups:quotaGroups(JSON.parse(stdout)), checkedAt:Date.now()};
    } catch {
      throw new Error("无法读取 Antigravity 额度，请检查 CLI 版本和登录状态");
    }
  }
  // 只合并还在进行的查询，不定时请求、不自动重试。
  return function readModelQuota() {
    pending ??= read().finally(() => { pending = null; });
    return pending;
  };
}
