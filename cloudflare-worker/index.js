// Only forward the public share service's allowlisted routes. The local Replay
// management server is never available through this binding.
export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const permitted = /^\/(?:s|api\/shared|video)\/[A-Za-z0-9_-]{43}$/.test(url.pathname)
      || /^\/guide\/[A-Za-z0-9_-]{43}\/\d{3}\.(?:jpg|webp)$/.test(url.pathname)
      || /^\/(?:assets\/[A-Za-z0-9_.-]+|icons\/[a-z0-9-]+\.svg|favicon\.(?:svg|ico))$/.test(url.pathname);
    if ((request.method !== 'GET' && request.method !== 'HEAD') || !permitted) {
      return new Response('Not found', {status: 404});
    }
    const upstream = new URL(url.pathname + url.search, 'http://127.0.0.1:4179');
    try {
      return await env.REPLAY_ORIGIN.fetch(new Request(upstream, request));
    } catch {
      return new Response('Replay sedang tidak terhubung.', {status: 503, headers: {'Cache-Control': 'no-store'}});
    }
  },
};
