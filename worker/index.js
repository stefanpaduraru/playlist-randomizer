import { handleYoutube } from './youtube';

const YOUTUBE_ROUTE = /^\/api\/youtube\/([A-Za-z]+)\/?$/;

export default {
  async fetch(request, env, ctx) {
    const { pathname } = new URL(request.url);
    const match = pathname.match(YOUTUBE_ROUTE);
    if (match) {
      return handleYoutube(request, env, ctx, match[1]);
    }
    if (pathname.startsWith('/api/')) {
      return new Response(JSON.stringify({ error: 'Not found' }), {
        status: 404,
        headers: { 'content-type': 'application/json; charset=utf-8' },
      });
    }
    // Everything else is the React app (static assets with SPA fallback).
    return env.ASSETS.fetch(request);
  },
};
