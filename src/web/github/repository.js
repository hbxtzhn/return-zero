import { readResponseBytes } from "../ingest/url.js";

// Keep only the last immutable public revision in this tab. Cache completed
// reads, never promises tied to a previous request's cancellation signal.
let recent;
const FILE_LIMIT = 512 * 1024;
const SHA = /^[0-9a-f]{40}$/i;
const BINARY = /\.(?:png|jpe?g|gif|ico|webp|svg|mp4|mov|mp3|woff2?|ttf|pdf|zip|gz|jar|exe|wasm|bin|map|lock|min\.[cm]?js)$/i;
export const encodedPath = (path) => path.split("/").map((s) => encodeURIComponent(s).replaceAll("(", "%28").replaceAll(")", "%29")).join("/");

function eligible(file) {
  return file.type === "blob" && file.mode !== "120000" && file.size <= FILE_LIMIT && file.size > 0 &&
    !BINARY.test(file.path) && !/(^|\/)(?:\.\.?|node_modules|vendor|dist|package-lock.json)(\/|$)|[\x00-\x1f\\]/.test(file.path);
}

async function download(url, capBytes, serverFetch, signal, githubHeader = false) {
  const timeout = AbortSignal.timeout(githubHeader ? 3500 : 20000);
  const requestSignal = signal ? AbortSignal.any([signal, timeout]) : timeout;
  try {
    let bytes;
    if (serverFetch) {
      ({ bytes } = await serverFetch(new URL(url), { capBytes, signal: requestSignal, githubHeader }));
    } else {
      const response = await fetch(url, { credentials: "omit", referrerPolicy: "no-referrer", signal: requestSignal,
        ...(githubHeader ? { headers: { Range: "bytes=0-2047" } } : {}) });
      if (!response.ok) throw Object.assign(new Error(), { status: response.status });
      bytes = await readResponseBytes(response, capBytes);
    }
    // A header can end in the middle of a multi-byte UTF-8 sequence.
    const text = new TextDecoder("utf-8", { fatal: true }).decode(bytes, { stream: githubHeader });
    if (text.includes("\0")) throw new Error("二进制文件");
    return text;
  } catch (error) {
    signal?.throwIfAborted();
    const status = error.upstreamStatus || error.status;
    const message = status === 403 || status === 429 ? "GitHub 限制了本次访问，请稍后重试。"
      : status === 404 || status === 409 || status === 422 ? "未找到可读取的公开仓库、分支或文件。"
      : timeout.aborted ? "读取 GitHub 超时，请重试。" : `无法读取 GitHub 内容。${error.message || ""}`;
    throw Object.assign(new Error(message), { status });
  }
}

/** Resolve a moving ref only once. All subsequent reads (including follow-ups) use the pinned SHA. */
export async function openRepository(input, { serverFetch = null, signal = null } = {}) {
  const { repo, parts = [], commit = "" } = input;
  if (!/^[\w-]+\/[\w.-]+$/.test(repo) || /\/\.{1,2}$/.test(repo) || (commit && !SHA.test(commit))) throw new Error("无效的仓库或版本。");
  const api = `https://api.github.com/repos/${repo}`;
  const json = async (path) => JSON.parse(await download(api + path, 24 * 1024 * 1024, serverFetch, signal));
  let sha = commit;
  let path = "";
  if (!sha) {
    // A blob URL can name a branch containing slashes. Bound the number of ref probes.
    for (let n = parts.length ? 1 : 0; n <= Math.min(5, Math.max(0, parts.length - 1)); n++) {
      const ref = parts.slice(0, n).join("/");
      try {
        sha = SHA.test(ref) ? ref : (await json(`/commits?per_page=1${ref ? `&sha=${encodeURIComponent(ref)}` : ""}`))[0]?.sha;
        path = parts.slice(n).join("/");
        break;
      } catch (error) {
        if (![404, 422].includes(error.status) || n + 1 >= parts.length) throw error;
      }
    }
  }
  if (!SHA.test(sha)) throw new Error("未找到可读取的 GitHub 版本。");
  signal?.throwIfAborted();
  const key = `${serverFetch ? "server" : "direct"}/${repo}/${sha}`;
  let cache = recent;
  if (cache?.key !== key) {
    const tree = await json(`/git/trees/${sha}?recursive=1`);
    cache = { key, paths: tree.tree.filter(eligible).map(entry => entry.path), truncated: !!tree.truncated,
      files: new Map(), headers: new Map() };
    recent = cache;
  }
  const { paths, files, headers, truncated } = cache;
  const available = new Set(paths);
  if (path && !available.has(path)) throw new Error("未找到该文件，或它超出可读取范围（512 KB 以内的文本文件）。");
  if (!paths.length) throw new Error("当前版本没有可读取的文本文件。");
  return {
    repo, commit: sha, path, paths, truncated,
    cached: name => files.get(name),
    async header(name, probeSignal) {
      if (!available.has(name)) return "";
      if (files.has(name)) return files.get(name).slice(0, 100).join("\n").slice(0, 2048);
      if (!headers.has(name)) {
        const url = `https://raw.githubusercontent.com/${repo}/${sha}/${encodedPath(name)}`;
        const text = await download(url, 2048, serverFetch, probeSignal, true);
        if (headers.size >= 48) headers.delete(headers.keys().next().value);
        headers.set(name, text);
      }
      return headers.get(name);
    },
    async read(name) {
      signal?.throwIfAborted();
      if (files.has(name)) return files.get(name);
      if (!available.has(name)) throw new Error("文件不在当前版本的可读目录中。");
      const url = `https://raw.githubusercontent.com/${repo}/${sha}/${encodedPath(name)}`;
      const text = await download(url, FILE_LIMIT, serverFetch, signal);
      const lines = text.replace(/\r\n?/g, "\n").replace(/\n$/, "").split("\n");
      if (files.size >= 12) files.delete(files.keys().next().value);
      files.set(name, lines);
      return lines;
    },
  };
}
