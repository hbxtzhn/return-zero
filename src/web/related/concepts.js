// Evidence stays local and ephemeral. An alias needs an explicit definition,
// and a concept hop needs both endpoints in the same short statement.
const normalize = value => value.normalize("NFKC").toLowerCase().trim();
const han = /\p{Script=Han}/u;
const relation = /基于|依赖|通过|使用|利用|采用|由.{0,16}实现|底层|调用|封装|演变|演进|对比|类似|相比|不同于|替代|\b(?:uses?|built on|based on|depends on|implemented (?:in|with|using)|calls?|unlike|replaces?|versus)\b/i;
const latin = /[A-Za-z][\w+#-]*(?:\.[A-Za-z][\w+#-]*)*/g;
const generic = new Set("the an and this that for with from using use uses on in of or to is are was as can it via by built based depends implemented call calls unlike replaces versus function const return class var let new type string true false null undefined http https www com src js md html github.com".split(" "));

function concepts(text, heading = false) {
  const result = new Set();
  const add = value => {
    const key = normalize(value);
    if (key.length >= 2 && key.length <= 60 && !generic.has(key)) result.add(key);
  };
  for (const m of text.matchAll(/[`「“]([^`」”\n]{2,60})[`」”]/g)) add(m[1]);
  // Preserve multi-word names such as Event Loop. A lower-case identifier
  // can be a heading or a dependency, but ordinary prose is not a keyword list.
  for (const m of text.matchAll(/\b[A-Z][a-z]+(?: [A-Z][a-z]+){1,3}\b/g)) add(m[0]);
  if (heading) {
    const first = text.trim().match(/^[a-z][\w+#.-]*/i);
    if (first) add(first[0]);
  }
  const dependency = text.match(/\b([\w+#.-]+)\s+(?:uses?|calls?|depends on|is built on|is based on|is implemented (?:using|with))\s+([a-z][\w+#-]*(?:\.[a-z][\w+#-]*)*)/i);
  if (dependency) {
    add(dependency[1]);
    add(dependency[2]);
  }
  for (const name of text.match(latin) || []) {
    if (han.test(text) || /[A-Z._+#-]/.test(name) || text.trim() === name) add(name);
  }
  for (const part of text.split(/(?:基于|通过|使用|依赖|采用|利用|底层|调用|封装|实现|在|的|由|与|和|是|了|[\s\p{P}\p{Script=Latin}\d])+/u)) {
    if (han.test(part) && part.length >= 3 && part.length <= 12) add(part);
  }
  return result;
}

// Indexing and selection-time hints must agree on the same two endpoints.
// A second predicate starts a new claim, even without sentence punctuation.
function* pairs(sentence) {
  const clauses = sentence.split(/[,，;；]|\b(?:while|whereas|but|and)\b|而且|但是|同时|而/iu);
  for (const clause of clauses) {
    const match = relation.exec(clause);
    if (!match) continue;
    const left = clause.slice(0, match.index).replace(/(?:在[^在]{1,24}上|\s+is)\s*$/i, "").trim();
    const right = (match[0].startsWith("由") ? match[0].slice(1, -2) : clause.slice(match.index + match[0].length)).trim();
    if (!left || !right || relation.test(right)) continue;
    const subject = left.match(/\b[A-Z][a-z]+(?: [A-Z][a-z]+){1,3}$|[a-zA-Z][\w+#.-]*$/)?.[0];
    const object = right.match(/^[A-Z][a-z]+(?: [A-Z][a-z]+){1,3}\b|^[a-zA-Z][\w+#-]*(?:\.[a-zA-Z][\w+#-]*)*/)?.[0];
    const a = subject ? [...concepts(subject)][0] : [...concepts(left)].at(-1);
    const b = object ? [...concepts(object)][0] : [...concepts(right)][0];
    if (a && b && a !== b) yield [a, b];
  }
}

export function createConceptIndex() {
  const aliases = new Map(), ambiguous = new Set(), connections = new Map();
  function define(name, alias) {
    const key = normalize(name), value = normalize(alias);
    if (key.length < 2 || value.length < 2 || key === value || ambiguous.has(key)) return;
    if (aliases.has(key) && aliases.get(key) !== value) {
      aliases.delete(key);
      ambiguous.add(key);
    } else aliases.set(key, value);
  }
  // Cache evidence, never resolved aliases or neighbors. A deleted document
  // can remove an ambiguity or a dependency on the next library read.
  function learn(title, markdown, memo = {}) {
    if (!memo.facts) memo.facts = extract(title, markdown);
    const { headings, definitions, edges } = memo.facts;
    for (const [a,b] of definitions) { define(a,b); define(b,a); }
    for (const [a,b] of edges) {
      for (const [key, other] of [[a,b],[b,a]]) {
        if (!connections.has(key)) connections.set(key, new Set());
        const neighbors = connections.get(key);
        if (neighbors.size < 24) neighbors.add(other);
      }
    }
    return headings;
  }
  function extract(title, markdown) {
    const headings = concepts(title, true), definitions = [], edges = [];
    let count = 0;
    const raw = `${title}\n${markdown.slice(0, 32000)}`.replace(/(```|~~~)[\s\S]*?(?:\1|$)/g, " ")
      .replace(/!?\[([^\]\n]*)\]\([^\n)]*\)/g, "$1");
    for (const sentence of raw.split(/[。！？；\n]|\.\s/)) {
      if (sentence.length > 420 || sentence.length < 4) continue;
      for (const match of sentence.matchAll(/([\p{Script=Han}]{2,20})\s*[（(]([a-zA-Z][\w.+#-]*(?: [\w.+#-]+){0,5})[）)]/gu)) {
        const name = match[1].split(/(?:称为|称作|叫做|简称|使用|通过|[的是在和与])/).at(-1);
        definitions.push([name, match[2]]);
      }
      for (const match of sentence.matchAll(/\b([A-Za-z][\w.+#-]*)\s*[（(]([\p{Script=Han}]{2,16})[）)]/gu)) {
        definitions.push([match[1], match[2]]);
      }
      if (!relation.test(sentence) || ++count > 48) continue;
      for (const pair of pairs(sentence)) edges.push(pair);
    }
    return { headings, definitions, edges };
  }
  // A context can disambiguate several otherwise plausible neighbors. Never
  // traverse a chain of guesses, infer a relation type or write a graph edge.
  function neighborsOf(selected, context) {
    const result = new Set();
    for (const key of [selected, aliases.get(selected)]) {
      if (!key) continue;
      for (const term of connections.get(key) || []) result.add(term);
    }
    if (selected && context) {
      for (const statement of context.slice(0, 1200).split(/[。！？；\n]|\.\s/)) {
        if (statement.length > 420 || !normalize(statement).includes(selected) || !relation.test(statement)) continue;
        for (const [a, b] of pairs(statement)) {
          if (selected === a) result.add(b);
          if (selected === b) result.add(a);
        }
      }
    }
    result.delete(selected);
    result.delete(aliases.get(selected));
    return result;
  }
  return { learn, aliases, neighborsOf };
}
