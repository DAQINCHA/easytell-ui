const percent = new Intl.NumberFormat('zh-CN', {style:'percent', maximumFractionDigits:1});

export function quotaTime(timestamp, compact) {
  return new Date(timestamp).toLocaleString('zh-CN', compact
    ? {month:'numeric', day:'numeric', hour:'2-digit', minute:'2-digit'} : undefined);
}

// 比例统一为 0–1，重置时间为毫秒。没有比例时不画进度条。
export function appendQuotaWindow(detail, name, {fraction, amount, disabled, resetsAt}) {
  const compact = Boolean(detail.closest('#sidebarUsageDetails'));
  const line = document.createElement('div');
  line.className = 'usage-detail';
  const label = document.createElement('strong');
  const hasBar = !disabled && Number.isFinite(fraction);
  const remaining = hasBar ? percent.format(fraction) : amount ?? '未知';
  if (compact) {
    line.append(name);
    if (hasBar) {
      const bar = document.createElement('progress');
      bar.max = 100;
      bar.value = fraction * 100;
      bar.setAttribute('aria-hidden', 'true');
      line.append(bar);
    }
  }
  label.textContent = (compact ? '' : name) + (disabled ? '不可用' : (compact ? '' : '剩余 ') + remaining);
  line.append(label);
  if (resetsAt) {
    const time = document.createElement('small');
    time.textContent = quotaTime(resetsAt, compact) + ' 重置';
    line.append(time);
  }
  detail.append(line);
}
