# playlist-randomizer
A small React app that makes use of Redux, React Router and Material UI

Motivation: Youtube is not consistent with the way it randomizes large playlists (especially when casting to a device), so I built this small app that fetches info about a given public playlist and enables the user to randomize it, and play it or cast it. All the data is being stored in local storage, so whenever you come back to the app, all your previous loaded playlists will be there. 

A demo is available at http://www.playlist-randomizer.com/ (please be a little patient with the initial load, it's being hosted for free on Heroku and the app is dormant when not in use)

## Backend: YouTube API proxy

The browser never sees a YouTube API key. The app calls its own same-origin endpoint,
`/api/youtube/*`, which is a [Cloudflare Pages Function](https://developers.cloudflare.com/pages/functions/)
in `functions/api/youtube/[endpoint].js`. The function adds a key server-side and forwards
the call to the YouTube Data API v3.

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
  The Cache API only works on a custom domain, not on `*.pages.dev`.
- **Origin / Referer check**: requests must come from the site itself or a host listed in
  `ALLOWED_HOSTS`. This stops casual hot-linking from other sites, but a script can fake
  these headers, so it is not real authentication.
- **Rate limit**: 120 uncached calls per minute per IP. If a `RATE_LIMITER`
  [rate limiting binding](https://developers.cloudflare.com/workers/runtime-apis/bindings/rate-limit/)
  is configured it is used; otherwise a best-effort in-memory limit per Cloudflare isolate
  applies. For a stronger, free limit, also add a WAF rate limiting rule in the Cloudflare
  dashboard (Security → WAF → Rate limiting rules; the free plan includes one rule), for
  example: URI path starts with `/api/youtube/`, 100 requests per 10 seconds per IP, block.

### Configuration

Set these in the Cloudflare dashboard (Workers & Pages → your project → Settings →
Variables and Secrets), for both Production and Preview, or with wrangler:

| Name | Type | Value |
| --- | --- | --- |
| `YT_API_KEYS` | Secret | Comma-separated YouTube Data API v3 keys, e.g. `key1,key2,key3` |
| `ALLOWED_HOSTS` | Variable (optional) | `playlist-randomizer.com,www.playlist-randomizer.com`. The host serving the request is always allowed, so preview deployments work without it. |

```sh
npx wrangler pages secret put YT_API_KEYS --project-name <your-pages-project>
```

`REACT_APP_API_KEY` is no longer used: remove it from the Pages build environment.
`REACT_APP_API_URL` is optional and defaults to `/api/youtube`; remove it too unless it
points at the new endpoint.

**Google Cloud key restrictions**: the keys are now called from Cloudflare's servers, which
send no browser Referer and have no fixed IP. If a key has an *HTTP referrer* restriction,
change it to *None* under "Application restrictions" and keep the *API restriction* set to
"YouTube Data API v3" only. The key is no longer public, so that is safe.

### Local development

1. Copy `.dev.vars.example` to `.dev.vars` and put your keys in it (it is git-ignored).
2. Build the app and serve it together with the functions:

   ```sh
   npm run build
   npm run functions:dev   # wrangler pages dev on http://localhost:8788
   ```

3. For hot reload, keep `npm run functions:dev` running and run `npm start` in a second
   terminal. The CRA dev server (port 3000) forwards `/api/*` to port 8788 through the
   `proxy` setting in `package.json`.

The Dockerfile only serves the static build, so it has no `/api/youtube` backend. Deploy
through Cloudflare Pages (build command `npm run build`, output directory `build`).
