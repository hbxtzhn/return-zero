# Fetch proxy

Standalone stateless GET-only proxy. Return Zero uses the shared stream and redirect helpers.

Deploy with Wrangler:

```bash
cd workers/fetch-proxy && wrangler deploy
```

From the repo root, the original one-liner also works:

```bash
wrangler deploy workers/fetch-proxy/index.js --name rabbithole-fetch-proxy
```

The browser app has no relay setting. The self-hosted server fetches pages through `/api/fetch`. The standalone Worker accepts requests in this form.

```text
https://your-worker.example/?url=https%3A%2F%2Farxiv.org%2Fabs%2F1706.03762
```

## Allowlist Rationale

The proxy exists only for academic-reading sources that often block browser CORS:

- `arxiv.org`, `www.arxiv.org`: canonical arXiv pages and PDFs.
- `ar5iv.labs.arxiv.org`, `ar5iv.org`: HTML renderings of arXiv papers, preferred over PDFs when available.
- `openreview.net`: paper pages commonly used for ML research. Note: OpenReview currently
  fronts requests with a browser-verification challenge, so relayed fetches usually fail
  with an interstitial or 403 — allowlisted in case that changes, but not advertised in
  the app's copy.

It is deliberately not a general web proxy. The handler accepts only GET, strips cookies/auth headers in both directions, caps responses at 25 MB while streaming, passes through only `content-type`, and never logs request or response bodies.
