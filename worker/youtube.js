/**
 * Same-origin proxy for the YouTube Data API v3, run by the Worker in worker/index.js.
 *
 * GET /api/youtube/playlists?id=<playlistId>
 * GET /api/youtube/playlistItems?playlistId=<playlistId>&pageToken=<token>
 *
 * The API keys live only in the YT_API_KEYS secret (comma-separated) and never
 * reach the browser. The proxy only exposes the two calls the app needs, with
 * fixed `part`/`fields`/`maxResults`, so it can't be used as a general YouTube
 * API relay.
 *
 * Environment:
 *   YT_API_KEYS      (secret, required) comma-separated YouTube Data API keys.
 *   ALLOWED_HOSTS    (optional) comma-separated hostnames allowed as Origin /
 *                    Referer, e.g. "playlist-randomizer.com,www.playlist-randomizer.com".
 *                    The host serving the request is always allowed.
 *   YT_REFERER       (optional) Referer sent to Google with each call, e.g.
 *                    "https://playlist-randomizer.com/". Lets the keys keep an
 *                    HTTP-referrer restriction in Google Cloud.
 *   RATE_LIMITER     Workers Rate Limiting binding (configured in wrangler.jsonc).
 *                    When absent a best-effort in-memory limiter is used instead.
 */

const YT_API_BASE = 'https://www.googleapis.com/youtube/v3';

const ENDPOINTS = {
  playlists: {
    required: ['id'],
    optional: [],
    fixed: { part: 'snippet', maxResults: '50', fields: 'items(id,snippet)' },
    ttl: 60 * 60, // playlist metadata rarely changes
  },
  playlistItems: {
    required: ['playlistId'],
    optional: ['pageToken'],
    fixed: {
      part: 'snippet,contentDetails',
      maxResults: '50',
      fields:
        'nextPageToken,items(id,snippet/title,snippet/description,snippet/thumbnails,snippet/channelTitle,snippet/videoOwnerChannelTitle,contentDetails(videoId,startAt,endAt))',
    },
    ttl: 10 * 60,
  },
};

// Playlist ids and page tokens are URL-safe base64-ish strings.
const PARAM_PATTERN = /^[A-Za-z0-9_-]{1,128}$/;

// Reasons for which it makes sense to retry the call with another key.
const ROTATE_REASONS = new Set([
  'quotaExceeded',
  'dailyLimitExceeded',
  'rateLimitExceeded',
  'userRateLimitExceeded',
  'keyInvalid',
  'keyExpired',
  'accessNotConfigured',
  'forbidden',
  'ipRefererBlocked',
]);

const RATE_LIMIT = { limit: 120, periodMs: 60 * 1000 };
const memoryBuckets = new Map();

function json(status, body, extraHeaders = {}) {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      'content-type': 'application/json; charset=utf-8',
      'cache-control': 'no-store',
      ...extraHeaders,
    },
  });
}

function parseList(value) {
  return (value || '')
    .split(',')
    .map(s => s.trim())
    .filter(Boolean);
}

function hostnameOf(value) {
  try {
    return new URL(value).hostname.toLowerCase();
  } catch (e) {
    return null;
  }
}

export function isAllowedOrigin(request, env) {
  const ownHost = new URL(request.url).hostname.toLowerCase();
  const allowed = new Set([
    ownHost,
    ...parseList(env.ALLOWED_HOSTS).map(h => h.toLowerCase()),
  ]);
  const origin = request.headers.get('origin');
  const referer = request.headers.get('referer');
  const host = hostnameOf(origin) || hostnameOf(referer);
  return Boolean(host && allowed.has(host));
}

function memoryLimit(key, now = Date.now()) {
  let bucket = memoryBuckets.get(key);
  if (!bucket || now - bucket.start >= RATE_LIMIT.periodMs) {
    bucket = { start: now, count: 0 };
    memoryBuckets.set(key, bucket);
    // Keep the map from growing without bound inside a long-lived isolate.
    if (memoryBuckets.size > 5000) {
      for (const [k, b] of memoryBuckets) {
        if (now - b.start >= RATE_LIMIT.periodMs) memoryBuckets.delete(k);
      }
    }
  }
  bucket.count += 1;
  return bucket.count <= RATE_LIMIT.limit;
}

async function isWithinRateLimit(request, env) {
  const ip = request.headers.get('cf-connecting-ip') || 'unknown';
  if (env.RATE_LIMITER && typeof env.RATE_LIMITER.limit === 'function') {
    const { success } = await env.RATE_LIMITER.limit({ key: ip });
    return success;
  }
  return memoryLimit(ip);
}

function shuffled(list) {
  const copy = [...list];
  for (let i = copy.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [copy[i], copy[j]] = [copy[j], copy[i]];
  }
  return copy;
}

// True when the error is about the key itself (quota, invalid, restricted),
// i.e. another key might succeed.
async function isKeyProblem(response) {
  if (response.status === 429) return true;
  try {
    const body = await response.clone().json();
    const error = (body && body.error) || {};
    const errors = error.errors || [];
    const reason = errors.length ? errors[0].reason : undefined;
    return ROTATE_REASONS.has(reason) || /api key/i.test(error.message || '');
  } catch (e) {
    return false;
  }
}

async function fetchWithKeyRotation(upstreamParams, endpoint, keys, referer) {
  let last;
  for (const key of shuffled(keys)) {
    const params = new URLSearchParams(upstreamParams);
    params.set('key', key);
    const response = await fetch(`${YT_API_BASE}/${endpoint}?${params}`, {
      headers: referer
        ? { accept: 'application/json', referer }
        : { accept: 'application/json' },
    });
    if (response.ok) return response;
    last = response;
    if (![400, 403, 429].includes(response.status) || !(await isKeyProblem(response))) {
      break;
    }
  }
  return last;
}

async function handleGet(request, env, ctx, endpoint) {
  const config = Object.prototype.hasOwnProperty.call(ENDPOINTS, endpoint)
    ? ENDPOINTS[endpoint]
    : null;

  if (!config) return json(404, { error: 'Unknown endpoint' });

  if (!isAllowedOrigin(request, env)) return json(403, { error: 'Forbidden' });

  const keys = parseList(env.YT_API_KEYS);
  if (!keys.length) return json(500, { error: 'YouTube API keys are not configured' });

  // Build the upstream query from an allow-list only.
  const url = new URL(request.url);
  const upstreamParams = new URLSearchParams(config.fixed);
  for (const name of [...config.required, ...config.optional]) {
    const value = url.searchParams.get(name);
    if (!value) {
      if (config.required.includes(name)) {
        return json(400, { error: `Missing parameter: ${name}` });
      }
      continue;
    }
    if (!PARAM_PATTERN.test(value)) {
      return json(400, { error: `Invalid parameter: ${name}` });
    }
    upstreamParams.set(name, value);
  }
  upstreamParams.sort();

  // Edge cache, keyed on the normalized query (never on the API key).
  const cache = typeof caches !== 'undefined' ? caches.default : null;
  const cacheKey = new Request(`${url.origin}/api/youtube/${endpoint}?${upstreamParams}`);
  if (cache) {
    const cached = await cache.match(cacheKey);
    if (cached) return cached;
  }

  // Cache hits don't count against the rate limit, only calls that cost quota.
  if (!(await isWithinRateLimit(request, env))) {
    return json(429, { error: 'Too many requests' }, { 'retry-after': '60' });
  }

  const upstream = await fetchWithKeyRotation(
    upstreamParams,
    endpoint,
    keys,
    env.YT_REFERER,
  );
  const body = await upstream.text();

  if (!upstream.ok) {
    return new Response(body, {
      status: upstream.status,
      statusText: upstream.statusText,
      headers: {
        'content-type': 'application/json; charset=utf-8',
        'cache-control': 'no-store',
      },
    });
  }

  const response = new Response(body, {
    status: 200,
    headers: {
      'content-type': 'application/json; charset=utf-8',
      'cache-control': `public, max-age=${config.ttl}`,
    },
  });
  if (cache) {
    const put = cache.put(cacheKey, response.clone());
    if (ctx && typeof ctx.waitUntil === 'function') ctx.waitUntil(put);
    else await put;
  }
  return response;
}

export async function handleYoutube(request, env, ctx, endpoint) {
  if (request.method === 'GET' || request.method === 'HEAD') {
    return handleGet(request, env, ctx, endpoint);
  }
  return json(405, { error: 'Method not allowed' }, { allow: 'GET' });
}
