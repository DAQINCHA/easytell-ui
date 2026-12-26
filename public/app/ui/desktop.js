// 这些名字来自已安装的 Mac 客户端。它在所有入口注入相同的窗口和通知接口。
export const desktopLayout = Boolean(window.webkit?.messageHandlers?.shellLayout);
export const nativeNotifications = window.Notification?.codexShell === true;

export function watchNotificationPermission(sync) {
  if (nativeNotifications) window.addEventListener('codex-shell-permission', sync);
}

export function initDesktopLayout() {
  if (desktopLayout) {
    document.documentElement.classList.add('mac-shell');
    document.querySelector('#sidebar').prepend(document.querySelector('.sidebar-product'));
  }
  // 标题宽度变化后让客户端重新测量按钮。窗口脚本在页面载入后才注入。
  const titleLayout = new ResizeObserver(() => {
    if (window.__codexShell) window.dispatchEvent(new Event('resize'));
  });
  titleLayout.observe(document.querySelector('#threadTitle'));
  titleLayout.observe(document.querySelector('#regenerateTitle'));
}
