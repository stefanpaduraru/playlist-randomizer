# playlist-randomizer
A small React app that makes use of Redux, React Router and Material UI

Motivation: Youtube is not consistent with the way it randomizes large playlists (especially when casting to a device), so I built this small app that fetches info about a given public playlist and enables the user to randomize it, and play it or cast it. All the data is being stored in local storage, so whenever you come back to the app, all your previous loaded playlists will be there. 

A demo is available at http://www.playlist-randomizer.com/ (please be a little patient with the initial load, it's being hosted for free on Heroku and the app is dormant when not in use)

## Backend: YouTube API proxy

The site runs as a Cloudflare Worker with static assets (`wrangler.jsonc`). The React
build in `build/` is served as static files, and the Worker in `worker/` only handles
`/api/*`. The browser never sees a YouTube API key. It calls the same-origin endpoint
`/api/youtube/*`, and the Worker adds a key server-side and forwards the call to the
YouTube Data API v3.

What it does:

- **Only two calls are exposed**: `GET /api/youtube/playlists?id=…` and
  `GET /api/youtube/playlistItems?playlistId=…&pageToken=…`. `part`, `fields` and
  `maxResults` are fixed on the server, and parameters are validated, so the endpoint
  can't be used as a general-purpose YouTube API relay.
- **Key rotation**: keys come from the `YT_API_KEYS` secret (comma-separated). Each call
  starts from a random key and moves on to the next one if a key is out of quota, invalid
  or rate limited.
- **Edge caching**: successful responses are cached at the edge (playlist info for 1 hour,
  playlist items for 10 minutes), so repeated loads of the same playlist cost no quota.
  The Cache API only works on a custom domain, not on `*.workers.dev`.
- **Origin / Referer check**: requests must come from the site itself or a host listed in
  `ALLOWED_HOSTS`. This stops casual hot-linking from other sites, but a script can fake
  these headers, so it is not real authentication.
- **Rate limit**: 120 uncached calls per minute per IP, through the `RATE_LIMITER`
  [rate limiting binding](https://developers.cloudflare.com/workers/runtime-apis/bindings/rate-limit/)
  in `wrangler.jsonc` (a best-effort in-memory limit is used if the binding is missing).
  For an extra free layer, add a WAF rate limiting rule in the Cloudflare dashboard
  (Security → WAF → Rate limiting rules), for example: URI path starts with
  `/api/youtube/`, 100 requests per 10 seconds per IP, block.

### Configuration

Set these on the `playlist-randomizer` Worker (Workers & Pages → playlist-randomizer →
Settings → Variables and Secrets), or with wrangler:

| Name | Type | Value |
| --- | --- | --- |
| `YT_API_KEYS` | Secret | Comma-separated YouTube Data API v3 keys, e.g. `key1,key2,key3` |
| `ALLOWED_HOSTS` | Variable (optional) | `playlist-randomizer.com,www.playlist-randomizer.com`. The host serving the request is always allowed. |

```sh
npx wrangler secret put YT_API_KEYS
```

`keep_vars` is set in `wrangler.jsonc`, so variables added in the dashboard survive
deploys. Secrets always survive deploys.

`REACT_APP_API_KEY` is no longer used: remove it from the build variables.
`REACT_APP_API_URL` is optional and defaults to `/api/youtube`; remove it too unless it
points at the new endpoint.

**Google Cloud key restrictions**: the Worker sends `Referer: $YT_REFERER`
(`https://playlist-randomizer.com/`, set in `wrangler.jsonc`) with every call, so each key
can be restricted to *HTTP referrers* `https://playlist-randomizer.com/*` and to the
*YouTube Data API v3*. For local dev with such keys, set `YT_REFERER` to the same value in
`.dev.vars`.

Quota is per Google Cloud **project** (10,000 units/day by default), not per key. Several
keys only add quota if each one is in a different project.

### Deploying

With Workers Builds (Git integration), use build command `npm run build` and deploy
command `npx wrangler deploy`. To deploy by hand: `npm run deploy`.

### Local development

1. Copy `.dev.vars.example` to `.dev.vars` and put your keys in it (it is git-ignored).
2. Build the app and run the Worker:

   ```sh
   npm run build
   npm run worker:dev   # wrangler dev on http://localhost:8788
   ```

3. For hot reload, keep `npm run worker:dev` running and run `npm start` in a second
   terminal. The CRA dev server (port 3000) forwards `/api/*` to port 8788 through the
   `proxy` setting in `package.json`.

The Dockerfile only serves the static build, so it has no `/api/youtube` backend.
