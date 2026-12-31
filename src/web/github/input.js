// A browser cannot open the pasted path. Use it only to offer a folder picker.
export function isFolderPath(value) {
  const text = value.trim().replace(/^"(.*)"$/, "$1");
  if (/[\r\n?*<>|？]/.test(text)) return false;
  return /^(?:(?:file:\/\/\/)?[a-z]:[\\/]|file:\/\/\/|\\\\[^\\]+\\|~\/|\.{1,2}[\\/])[^:]*$/i.test(text)
    || /^\/(?!\/)[^\s]+\//.test(text);
}

// Only repository roots and blob links opt into GitHub source reading.
export function githubInput(value) {
  const match = /^https?:\/\/(?:www\.)?github\.com\/([\w-]+\/[\w.-]+?)(?:\.git)?(?:\/blob\/([^\s?#]+)|\/)?(?:\?[^\s#]*)?(?:#([^\s]*))?(?:\s+([\s\S]+))?$/i.exec(value.trim());
  if (!match || /\/(?:\.|\.\.)$/.test(match[1])) return null;
  const [, repo, blob = "", hash = "", question = ""] = match;
  const range = /^L(\d+)(?:-L?(\d+))?$/.exec(hash);
  try {
    const parts = blob ? blob.split("/").map(decodeURIComponent) : [];
    if (blob && (parts.length < 2 || parts.some((part) => !part || /[\\/\x00-\x1f]/.test(part) || part === ".." || part === "."))) return null;
    return { repo, parts, question: question.trim(), start: Number(range?.[1] || 0), end: Number(range?.[2] || range?.[1] || 0) };
  } catch { return null; }
}
