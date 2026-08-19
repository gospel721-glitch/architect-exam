// B2 私有文件代理：/media/* -> B2 私有下载（带 token 缓存与自动刷新）
const B2_KEY_ID = '2e101dfd1baa';
const B2_APP_KEY = '005325bf6ef7d31024715d205c9cab5189f556ca54';
const B2_DOWNLOAD = 'https://f005.backblazeb2.com/file/architect-exam-media/';

let cachedToken = null;
let cachedAt = 0;
let tokenPromise = null;

async function getToken() {
  const now = Date.now();
  if (cachedToken && now - cachedAt < 20 * 3600 * 1000) return cachedToken;
  if (tokenPromise) return tokenPromise;
  tokenPromise = (async () => {
    const basic = btoa(B2_KEY_ID + ':' + B2_APP_KEY);
    const resp = await fetch('https://api.backblazeb2.com/b2api/v3/b2_authorize_account', {
      headers: { 'Authorization': 'Basic ' + basic, 'Accept': 'application/json' },
    });
    const data = await resp.json();
    cachedToken = data.authorizationToken;
    cachedAt = Date.now();
    return cachedToken;
  })();
  try {
    return await tokenPromise;
  } finally {
    tokenPromise = null;
  }
}

// Pages 传入的 path 段可能是已 URL 编码的，直接 encodeURI 会双重编码(%25)导致 B2 404。
// 幂等处理：先解码一次再编码一次；已是明文则解码失败时回退。
function toB2Path(p) {
  let decoded = p;
  try { decoded = decodeURIComponent(p); } catch (e) { /* 已是明文，无需解码 */ }
  return encodeURI(decoded).replace(/%2F/g, '/');
}

export async function onRequest(context) {
  const path = (context.params.path || []).join('/');
  if (!path) return new Response('Not Found', { status: 404 });

  const token = await getToken();
  const headers = { 'Authorization': token };
  const range = context.request.headers.get('Range');
  if (range) headers['Range'] = range;

  const b2Url = B2_DOWNLOAD + toB2Path(path);
  const upstream = await fetch(b2Url, { headers });

  if (upstream.status === 401 || upstream.status === 403) {
    // token 失效，强制刷新一次重试
    cachedToken = null;
    const token2 = await getToken();
    const retry = await fetch(b2Url, { headers: { 'Authorization': token2, ...(range ? { Range: range } : {}) } });
    return new Response(retry.body, {
      status: retry.status,
      headers: buildHeaders(retry, range),
    });
  }

  return new Response(upstream.body, {
    status: upstream.status,
    headers: buildHeaders(upstream, range),
  });
}

function buildHeaders(upstream, range) {
  const h = new Headers();
  const ct = upstream.headers.get('Content-Type');
  h.set('Content-Type', ct || 'application/octet-stream');
  const cl = upstream.headers.get('Content-Length');
  if (cl) h.set('Content-Length', cl);
  const cr = upstream.headers.get('Content-Range');
  if (cr) h.set('Content-Range', cr);
  h.set('Accept-Ranges', 'bytes');
  // 成功响应长缓存（视频/PDF 提速）；错误响应不缓存，避免 CDN 缓存 404 后修复不生效
  if (upstream.status >= 200 && upstream.status < 400) {
    h.set('Cache-Control', 'public, max-age=86400');
  } else {
    h.set('Cache-Control', 'no-store');
  }
  h.set('Access-Control-Allow-Origin', '*');
  return h;
}
