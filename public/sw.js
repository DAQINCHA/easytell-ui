// Only replace failed page navigations. Never store authenticated HTML, API
// responses, attachments or conversations in the worker.
self.addEventListener('activate', event => event.waitUntil(self.clients.claim()));
self.addEventListener('fetch', event => {
  const request = event.request;
  if (request.method !== 'GET' || request.mode !== 'navigate') return;
  const url = new URL(request.url);
  if (url.origin !== self.location.origin || !['/', '/index.html'].includes(url.pathname)) return;
  event.respondWith(fetch(request).catch(() => new Response(offlinePage, {
    headers:{'Content-Type':'text/html; charset=utf-8', 'Cache-Control':'no-store'}
  })));
});

const offlinePage = `<!doctype html>
<html lang="zh-CN"><head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>连接中断 · EasyTell UI</title>
<style>
  :root { color-scheme:light dark; font:15px/1.6 system-ui,sans-serif }
  body { display:grid; place-items:center; min-height:100vh; min-height:100dvh; margin:0 }
  main { padding:24px; text-align:center }
  h1 { font-size:21px; margin:0 }
  p { opacity:.8; margin:8px 0 22px }
  button { border:0; border-radius:12px; padding:10px 24px; font:inherit; background:CanvasText; color:Canvas; cursor:pointer }
</style></head>
<body><main>
  <h1>暂时无法连接 EasyTell UI</h1>
  <p>请检查网络。恢复联网后会自动重试。</p>
  <button type="button">重新连接</button>
</main>
<script>
  function retry() { location.reload() }
  document.querySelector('button').onclick = retry;
  window.addEventListener('online', retry, {once:true});
</script></body></html>`;
