# Data and protocol contracts

Return Zero uses one canonical representation at every persistence
boundary. Inputs must match the current representation; the codebase does not
carry format-upgrade paths.

## Persisted holes

Filesystem and IndexedDB records use `schema_version: 2`. The runtime authority
is `src/core/schema.js`:

- `toPersistedHole` creates the canonical record written by either store.
- `parsePersistedHole` clones and validates untrusted records and normalizes the
  documented PDF selection rectangle.
- `validatePersistedHole` enforces the current document and node shape.

Missing, null, or unsupported schema versions are rejected. A version greater
than the current version fails with the explicit update-to-open message before
the record is mutated.

Persisted nodes contain Markdown source, base-URL provenance, origin metadata,
layout and read state, timestamps, and an `extensions` object. Rendered HTML is
derived and is never persisted.

Return Zero reads previous `extensions.sketch` notes as ordinary Markdown with an `asset:` PNG. Editing text preserves the extension bag. The vector editor has been retired. Portable backups retain the original JSON. Snapshots retain referenced images and omit the private drawing extension. No migration, redraw or external fetch is needed.

### Markdown dialect

Return Zero uses GFM with one deliberate ambiguity removed: strikethrough
requires double tildes (`~~deleted~~`). Single tildes remain literal so common
approximation notation such as `~77%`, `~zero`, and `~1,000` cannot pair across
an arbitrary span and silently render intervening prose as deleted. Escaped
tildes and tildes inside code retain their normal Markdown behavior.

This rule belongs to the shared renderer and therefore applies identically to
live canvases, browser documents, Node rendering, and newly generated frozen
snapshots. Markdown source is not rewritten.

## Portable files and snapshots

Portable `.rabbithole` files use this envelope:

```json
{
  "format": "rabbithole",
  "format_version": 1,
  "hole": { "schema_version": 2 },
  "assets": {}
}
```

Imports validate the envelope, size caps, asset names and bytes, and the current
hole schema before writing anything. Identity collisions receive a fresh hole
ID. Partial imports are removed if asset persistence fails.

Snapshot HTML is self-contained and carries the same portable envelope in one
inert `application/vnd.rabbithole+json` script element. Snapshot projection:

- includes only referenced assets;
- removes personal extension data while keeping visible layout state, including docked placement;
- includes the shareable canvas view;
- contains no credentials, settings, live transport, or external assets.
- embeds the pinned Mermaid runtime only when a node contains a Mermaid fence,
  preserving offline diagram rendering without changing the portable payload.

The frozen client derives hydration exclusively from that portable payload.

## Browser storage

Browser documents live in the `rabbithole-browser` IndexedDB database. The
current stores are `holes`, `hole-summaries`, `assets`, `staging`, and `meta`.
Whimsical `hole_id` values are device-local URL locators, not network share
tokens.

Preferences use `rh-web-settings`. Remembered provider keys use the
`rh-web-api-keys` map; session-only keys remain in memory. Credentials and
preferences are separate from document storage and are excluded from portable
files, snapshots, MCP hydration, and stored holes.

## MCP surface

The server exposes `open_rabbithole`, `answer_branch`, `read_rabbithole`,
`send_to_rabbithole`, and `list_rabbitholes`; when AI images are enabled in
settings, it also exposes `generate_image`. Tool inputs are validated and capped
before filesystem or session mutation. The browser transport uses the event vocabulary in
`src/core/contracts/engine.d.ts`; the agent loop receives branch requests,
conversion requests, and terminal session status. Branch requests carry a
compact tree-and-note map, add full note deltas, and include an undelivered
lineage thread when needed; saved pending asks remain ordinary branch requests.

The `delegated` flag is live coordination state: `true` records external ownership and `false` reclaims it; it never enters persisted holes, portable files, or snapshots.
Terminal `session_closed` reasons are `done`, `server_error`, `agent_exited`, `superseded` (the same hole was opened again), and `session_closed`.

stdout is reserved for MCP protocol messages. Application logs always go to
stderr.

## Server HTTP API

The server adds `<meta name="rh-host" content="server">` to the page so the browser selects server mode at startup.

JSON unless noted. Public server admin requests carry `Authorization: Bearer <credential>`.

| Method and path | Access | Purpose |
| --- | --- | --- |
| `GET /api/status` | public | Returns mode, `version` (build commit or `dev`), unlock state, model names and readiness. Only an authorized request receives `usage` with `used`, `limit` and `resets_at`. |
| `POST /api/unlock` `{ key }` | public | `204` for the initial key, `200` with `{ token }` after password setup, `401` for a wrong credential, `429` while throttled. |
| `PUT /api/admin/password` `{ password }` | admin | Change the password and return a fresh `{ token }`. Disabled in local preview. |
| `GET /api/holes` | public | Document summaries. |
| `GET /api/library` | public | Every document in one response for the graph and search, with an `ETag` (`304` when unchanged). |
| `GET /api/holes/:id` | public | One document. |
| `PUT /api/holes/:id` | admin | Save. Send the `updated_at` you loaded in `X-Rabbithole-Base-Revision` (empty for a new document). A mismatch returns `409` and nothing is written. Returns the new `updated_at`. |
| `DELETE /api/holes/:id` | admin | Delete a document and its assets. Supply `X-Rabbithole-Base-Revision` to reject changes since backup with `409`. |
| `PUT /api/holes/:id/view` `{ view_state }` | admin | Save the reading position only. |
| `GET /api/holes/:id/assets` | public | Asset names, or an array of `{ name, version, width?, height? }` with `?versions=1`. Pixel dimensions are included when known for PNG, JPEG (after EXIF orientation), GIF and WebP. |
| `GET /api/holes/:id/assets/:name` | public | Asset bytes with an ETag. A matching `If-None-Match` returns 304. A current `?v=<version>` allows private immutable caching for one year; otherwise revalidate. |
| `PUT` / `DELETE /api/holes/:id/assets/:name` | admin | Raw body upload (images 20 MB, PDF 100 MB) / delete. |
| `POST /api/staging` | admin | Start a PDF import staging area: `{ ingest_id }`. |
| `PUT /api/staging/:ingest/:name` | admin | Stage an asset (raw body). |
| `POST /api/staging/:ingest/adopt` `{ hole_id }` | admin | Move staged assets onto a document. |
| `DELETE /api/staging/:ingest` | admin | Discard a staging area. |
| `GET /api/fetch?url=` | admin | Fetch a web page, image, or PDF for import. Any public http(s) address; the host is resolved and loopback, private, link-local, CGNAT and cloud-metadata addresses are refused (`403`), on every redirect too. At most 5 redirects, 20 s, 25 MB (100 MB for PDF). Sends a browser-like `User-Agent` and `Accept-Language: zh-CN,zh;q=0.9,en;q=0.8`. Answers with the bytes, the upstream `Content-Type`, and the final address in `X-Rabbithole-Final-Url`. A non-2xx upstream answer becomes `502` with the site's status in `X-Rabbithole-Upstream-Status`. |
| `GET /api/admin/llm-config` | admin | Redacted active server model configuration, including source, URL, model names, readiness, and a masked key suffix. |
| `PUT /api/admin/llm-config` | admin | Validate and save a web override. `verify: true` probes before writing. The plaintext key is never returned. |
| `DELETE /api/admin/llm-config` | admin | Delete the web override and immediately return to environment fallback. |
| `POST /api/admin/llm-config/test` | admin | Validate and probe a candidate at its `/models` endpoint without persisting it. |
| `POST /api/llm/chat/completions` | admin | OpenAI-compatible pass-through to the active server model configuration. Only the active chat or transcription model is accepted. Every accepted call counts toward the daily cap. The admin key never reaches the provider and the provider key never reaches the browser. |

## Security and resource limits

Markdown source is authoritative. Live and frozen rendering share the same
sanitizing renderer, reject unsafe URLs, and keep imported HTML inert. Portable
imports enforce file, payload, node, asset-count, per-asset, and aggregate-byte
caps before decoding expensive data.

The contract suites covering these boundaries are:

- `test/contracts/data-boundaries.test.mjs`
- `test/contracts/artifact-roundtrip.test.mjs`
- `test/contracts/compatibility-security.test.mjs`
- `test/contracts/filesystem-store.test.mjs`
- `test/contracts/indexeddb-store.test.mjs`
- `test/contracts/mcp-markdown-wire.test.mjs`
- `test/e2e/cross-host-journey.test.mjs`

## Changing a format

Until Return Zero makes a public backward-compatibility promise, a format change
should update the canonical schema, producers, consumers, fixtures, and docs in
one change. Do not add speculative upgrade code. Keep future-version refusal so
newer data can never be reconstructed lossily by an older binary.
