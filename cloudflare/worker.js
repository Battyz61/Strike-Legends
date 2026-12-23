export { RoomRelay } from './room-relay.js';
import { handleAi, jsonResponse } from './ai-info.js';

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    const match = url.pathname.match(/^\/api\/room-relay\/(\d{6})$/);
    if (match) {
      const origin = request.headers.get('Origin');
      if (origin && origin !== url.origin) return new Response('Forbidden', {status:403});
      const stub = env.ROOM_RELAY.get(env.ROOM_RELAY.idFromName(match[1]));
      return stub.fetch(request);
    }

    // Preserve the raw query, including repeated keys and encoded invite values.
    if (url.pathname === '/legacy' || url.pathname === '/legacy/') {
      url.pathname = '/';
      return Response.redirect(url.href, 301);
    }

    // The current game still builds as legacy.html. Resolve its clean asset
    // internally, also supporting older menus and active sessions on /legacy.html.
    if (url.pathname === '/oyun' || url.pathname === '/legacy.html') {
      url.pathname = '/legacy';
      return env.ASSETS.fetch(new Request(url.href, request));
    }

    if (url.pathname === '/api/ai-info') {
      if (request.method !== 'POST') return jsonResponse({ error: 'Method not allowed' }, 405);
      return handleAi(request, env, ctx);
    }

    return env.ASSETS.fetch(request);
  }
};
