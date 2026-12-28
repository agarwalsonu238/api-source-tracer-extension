# API Source Tracer

A Manifest V3 Chrome extension for local development. Turn on **Inspect Mode**, hover any
text in your running app, and see where that text came from:

```
file   src/components/OrderCard.tsx:42
api    GET /api/delivery/estimate
key    data.estimated_delivery
text   "Tomorrow, 9:00 AM"
```

If the text is a static string literal, the tooltip says **HARDCODED TEXT** instead of an endpoint.

Built for the case where APIs get wired into components quickly (often with an AI assistant)
and nobody remembers two weeks later which endpoint and which JSON key feed a given label.

## Status

Phases 1, 2 and 3 are implemented.

- **The extension works standalone.** Endpoint + JSON key path lookup needs no changes to your app.
- **Without the build plugin you still get the component.** On a React dev build the tracer reads
  the fiber's owner chain and shows `HostCard ‹ HostList ‹ SearchClient` — no changes to your app
  at all. React 19.0 removed `_debugSource`, so there is no file:line to read from the page.
- **Exact `file:line` needs the dev-only build plugin** in
  [`babel-plugin/`](babel-plugin/README.md), which stamps `data-src` / `data-expr` onto JSX in
  development builds only.

## Install (unpacked)

1. Open `chrome://extensions/`
2. Enable **Developer mode** (top right)
3. **Load unpacked** → select this folder (the one containing `manifest.json`)

## Use

1. Open your app on `http://localhost:<port>` or `http://127.0.0.1:<port>`
2. Click the extension icon → flip **Inspect Mode** to ON
3. Reload the page if it was already open (the tracer hooks `fetch` at `document_start`)
4. Hover any text

| | |
| --- | --- |
| `Alt+Shift+I` | toggle Inspect Mode without opening the popup |
| `Esc` | exit Inspect Mode |
| `Alt`+click | copy `file:line` (or `METHOD /endpoint -> key.path` when there is no `data-src`) |
| `Alt`+`Shift`+click | open the file in VS Code — set **Project root** in Options first |

The toolbar badge reads **ON** while Inspect Mode is active. If another extension already owns
`Alt+Shift+I`, rebind it at `chrome://extensions/shortcuts`.

For the `file` row and hardcoded detection, also wire
[`babel-plugin/`](babel-plugin/README.md) into your app's dev build (one config block).

The popup shows how many values have been indexed on the active tab, which is the quickest way
to tell whether the tracer is running and whether your app has fetched anything yet.

## How it works

| File | World | Job |
| --- | --- | --- |
| `page-tracer.js` | `MAIN`, `document_start` | Wraps `window.fetch` and `XMLHttpRequest`, indexes SSR/RSC payloads, flattens every value into `value -> { method, endpoint, keyPath }`, answers lookups |
| `content.js` | `ISOLATED`, `document_idle` | Highlight box + tooltip, reads `data-src` / `data-expr`, queries the page world via `window.postMessage` |
| `popup/` | — | ON/OFF toggle in `chrome.storage.local`, index stats |
| `background.js` | service worker | `Alt+Shift+I` command, toolbar badge, registers the scripts on approved extra origins |
| `options/` | — | Extra dev origins (with permission prompts) and the project root for VS Code links |
| `babel-plugin/` | build time | Dev-only JSX transform adding `data-src="file.tsx:line"` and `data-expr` (or `"HARDCODED"`) |

**Nothing leaves the browser.** The index lives in page memory, is rebuilt on every reload, and
no network requests are made by the extension.

### Matching strategy

Hovered text is matched against the index in this order, stopping at the first hit:

1. exact string
2. case-insensitive
3. numeric (`"₹1,240.00"` → `1240`)
4. partial containment, only when the shorter string is at least ~1/3 of the longer one

When `data-expr` is present, candidates are ranked by how many trailing path segments they share
with the expression — so `orderData.meta.status` picks `meta.status` over `data.status` when the
page shows `"Active"` in both places. Up to 4 matches are kept; the tooltip shows the best one
and a count of the rest.

### Server-rendered data (Next.js, Remix, Nuxt)

Server Components, `getServerSideProps` and server-side React Query prefetches never touch
`window.fetch` — their data is embedded in the document instead. The tracer reads it from:

- `self.__next_f` — the Next.js App Router flight stream, hooked at `document_start`
- `?_rsc=` responses (`text/x-component`) from client-side navigations
- any `<script type="application/json">` island, which covers Pages Router `__NEXT_DATA__`

Flight payloads are not safely line-oriented — a single row can be 60 KB, contain raw newlines
inside string values, and carry content (`08:00 PM – …`) that looks exactly like a row prefix. So
the tracer ignores the stream format and scans for balanced JSON objects, repairing unescaped
control characters before parsing and skipping past each object it parses.

When the payload is a dehydrated React Query cache, the endpoint shown is the **query key**, which
identifies the data far better than "the page's RSC payload" would:

```
api  SSR  ["hosts",{"q":"","location":"",…}]
key  data.pages[0].items[0].name
```

### What is never indexed

Credential-shaped data is dropped before it reaches the index:

- **By key**, matched per word, so `apiKey`, `api_key`, `AUTH_TOKEN` and
  `user.credentials.password` are all caught while `author`, `monkey` and `keyboard` are not.
  A match skips the **whole subtree**, so `credentials.email` goes with it.
  Words: password, secret, token, jwt, bearer, auth, credential, key, signature, session,
  cookie, otp, cvv, pin, ssn, passport, aadhaar, salt, hash.
- **By shape**, for anything that is a secret whatever the field is called: JWTs
  (`eyJ…`) and opaque blobs of 40+ characters with no spaces.

So a hovered token shows "no API match" rather than naming the endpoint it came from.

### Safety for the host app

- the original `fetch` promise and response body are returned untouched; indexing reads a `clone()`
- `XMLHttpRequest.open`/`send` are wrapped but always delegate to the native methods; the response
  is read from a passive `load` listener, so axios keeps its own handlers and timing
- every hook is wrapped in `try/catch`; non-JSON, malformed and binary responses are skipped
- the overlay lives in a closed shadow root with `pointer-events: none`, so it never steals clicks
- index caps: 8k values per map, 6 sources per value, depth 12, 500 array items, 300 chars per value

## Other dev hosts

`localhost` and `127.0.0.1` work out of the box. For a staging host or a LAN IP, open **Options**,
add the host, and approve Chrome's permission prompt — the service worker then registers the same
two content scripts there via `chrome.scripting`. Removing the host (or revoking the permission in
`chrome://extensions`) unregisters them again.

Chrome match patterns have no concept of ports, so `http://192.168.1.5:3000` is stored as
`http://192.168.1.5/*` and covers every port on that host.

## Known limitations

- **Server-rendered values are indexed, but they are labelled by query, not by endpoint.** The
  browser never saw the HTTP call, so the tooltip shows `SSR` and the React Query key (or the page
  path) instead of `GET /api/…`. Values computed into display strings on the server (a formatted
  date built in a Server Component, say) still will not match, because the raw value never reaches
  the browser in that form.
- **Lookups are same-page `postMessage`.** Other scripts on the page could observe them. That is
  fine for a dev tool on localhost; do not install this on a production profile you use for work
  accounts, and only add dev hosts you trust under Options.
- **Streaming and non-JSON responses are skipped** — SSE, `text/event-stream`, protobuf, blobs.
- GraphQL responses index fine, but every operation shares the `/graphql` endpoint.

## Roadmap

- ~~**Phase 2** — dev-only build transform for file paths and hardcoded detection.~~ Done, see
  [`babel-plugin/`](babel-plugin/README.md) (Vite, Babel, and a Next.js webpack loader that keeps SWC).
- ~~**Phase 3** — XHR/axios support, keyboard shortcut, Alt+Click actions, custom dev domains.~~ Done.
- **Next** — Chrome Web Store (Unlisted) submission: screenshots, a privacy policy stating that all
  interception stays in local browser memory, and a single-purpose description. See section 5 of the
  implementation plan.

## Sharing with the team

```bash
zip -r api-source-tracer.zip . -x '*.git*' 'tools/*' 'babel-plugin/*'
```

Teammates install it with the three steps under [Install](#install-unpacked). For a Chrome Web
Store (Unlisted) release, see section 5 of the implementation plan — the icons here are already
the required 16/48/128 PNGs.

Permissions requested: `storage` (the toggle and settings), `activeTab` (popup stats),
`scripting` (registering the tracer on dev hosts you approve). Host access beyond `localhost` and
`127.0.0.1` is optional and granted per host, by you, at the moment you add it.

`tools/generate-icons.py` regenerates those PNGs, and `babel-plugin/` is installed into your app,
not into Chrome — neither belongs in the extension zip.
