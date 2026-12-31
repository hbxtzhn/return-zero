# Return Zero development

For installation and MCP client setup, follow [README.md](README.md).
Read [CONTRIBUTING.md](CONTRIBUTING.md) for the module boundaries and validation.

## What this is

A personal knowledge canvas with a browser app, an optional shared server and a local MCP host.
Plain ES modules, a small esbuild-based browser build, and script-driven tests.

- `bin/mcp-server.js` — entry; just imports `src/node/mcp/server.js`
- `src/core/` — host-independent document engine, renderer, artifacts, and
  contracts
- `src/ui/` — browser runtime shared by live pages and frozen snapshots
- `src/node/` — MCP wiring (server name `rabbithole`), filesystem storage,
  sessions, local HTTP/SSE transport, and Node PDF ingestion
- `src/web/` — static BYOK browser host, provider adapters, and IndexedDB store
- `src/core/html/` — shared self-contained shell, tokens, and stylesheet source
- `src/core/html/icons.js` — canonical repository for all product-owned SVG icons and brand marks
- `dist/` — ignored live and frozen UI bundles; built during install and packaging
- `test/` — capability-oriented suites documented in `CONTRIBUTING.md`
- `src/server/` — shared library, access control, model forwarding and local preview

## Run / debug

```bash
npm install
RABBITHOLE_NO_BROWSER=1 node bin/mcp-server.js   # speaks MCP on stdio
npm run build                                    # regenerate package and web bundles
npm test                                         # deterministic default suite
```

MCP storage defaults to `~/.rabbithole/`. For local preview and shared server storage, see `docs/deploy.md`.
Logs go to stderr — stdout is reserved for the MCP protocol; never print to
stdout.

## UI review

Before changing the UI, follow the [design system](docs/design-system.md) and the
[product principles](CONTRIBUTING.md#产品原则). Compare the before and after
states and verify the change in the running app.

If the repository's main checkout has an untracked `AGENTS.local.md`, read and follow it too.

## Conventions

- Use **Return Zero** in product copy. Preserve `rabbithole` in MCP, package and file format identifiers.
- Node ≥ 22, ES modules everywhere.
- The canvas page must stay fully self-contained (one HTML response, no
  external assets) — that constraint is load-bearing for export/snapshots.
- stdout is reserved for MCP protocol messages; application logs go to stderr.
- Preserve old `.rabbithole` files and snapshots according to
  `docs/compatibility.md`; future formats must fail clearly rather than truncate.
- Put every product-owned SVG icon or brand mark in `src/core/html/icons.js` and
  render it with `iconSvg()`. Do not add inline icon geometry to shell, UI, web,
  settings, or website files. Structural/document SVG (for example the canvas
  edge layer or user-authored content) is not an icon and remains at its owning
  trust boundary.
