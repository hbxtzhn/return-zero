// Translate a reader's question into search hints locally. A previous answer
// may suggest an identifier to look up, but is never evidence for its behavior.
const aliases = /** @type {[RegExp, string][]} */ ([
  [/登录|认证|鉴权/, "auth login session"], [/数据库|存储/, "database store schema"],
  [/路由/, "route router"], [/请求|接口/, "request api"], [/渲染/, "render"],
  [/搜索/, "search"], [/缓存/, "cache"], [/重试|重连|再试|退避|失败后|retry|backoff/i, "retry backoff reconnect"],
  [/等多久|间隔|延迟|超时|过期|多久.*失效/, "delay timeout expire ttl settimeout"],
  [/调度|队列|排队/, "schedule queue"], [/保存|持久化|写入/, "save persist write"],
  [/同步/, "sync"], [/刷新/, "refresh"], [/权限/, "permission authorize"], [/删除/, "delete remove"],
]);
const filler = new Set("how what why who where which does this that the and for are can project implementation function code".split(" "));

export function projectTerms(query) {
  const text = query.slice(0, 1200).toLowerCase();
  const words = new Set();
  for (const [pattern, hints] of aliases) {
    if (pattern.test(text)) for (const hint of hints.split(" ")) words.add(hint);
  }
  for (const term of text.match(/[\w$]{3,}|[\p{Script=Han}]{2,}/gu) || []) {
    if (!filler.has(term)) words.add(term);
  }
  return [...words].slice(0, 24);
}

export function projectQuery(context) {
  const question = String(context.question || "").trim().slice(0, 600);
  const selection = String(context.selected_text || "").trim().slice(0, 400);
  const explicit = /项目|仓库|源码|代码|文件|实现|调用|定义|在哪|哪一行|\b(?:project|repo|code|implementation|implemented|calls?|defined)\b/i.test(question);
  if (!explicit && /^(?:什么是|请解释一下|what (?:is|are)\b)|(?:是什么|什么意思|的概念)[？?]?$/i.test(question)) return "";
  const focus = [selection, question].filter(Boolean).join("\n");
  if (!focus || !context.parent_id) return focus;
  const continuation = /它|这里|这个|这段|那个|刚才|接下来|调用|再试|多久|过期|\b(?:it|this|that|next|caller|calls?)\b/i.test(question);
  if (!continuation || (selection && nearIdentifier(selection))) return focus;
  const parent = String(context.parent_markdown || "").slice(0, 8000);
  const near = selection ? parent.indexOf(selection) : -1;
  const excerpt = near < 0 ? parent : parent.slice(Math.max(0, near - 300), near + selection.length + 300);
  const identifiers = new Set();
  for (const match of excerpt.matchAll(/`([\w$]{3,64})(?:\(\))?`|\b([a-zA-Z_$][\w$]{2,63})\s*\(|\b([a-z]+[A-Z][\w$]{1,56})\b/g)) {
    identifiers.add(match[1] || match[2] || match[3]);
    if (identifiers.size === 4) break;
  }
  // Only inherit location hints for continuations. A new subject on a root
  // guide must not inherit every function mentioned in its introduction.
  return [focus, ...identifiers, String(context.parent_question || "").slice(0, 120)].filter(Boolean).join("\n");
}

function nearIdentifier(selection) {
  return /^[a-z_$][\w$]{2,}(?:\(\))?$/i.test(selection);
}
