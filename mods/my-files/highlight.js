// A small JS/TS highlighter that imitates VS Code's One Dark Pro Darker.
// It is lexical with a few lookahead heuristics (no type information), so it is close, not identical.

export const ONE_DARK = {
  text: "#abb2bf", keyword: "#c678dd", string: "#98c379", comment: "#7f848e", number: "#d19a66",
  literal: "#d19a66", func: "#61afef", type: "#e5c07b", variable: "#e06c75", property: "#e06c75",
  punct: "#abb2bf", operator: "#56b6c2", regex: "#56b6c2", escape: "#56b6c2",
};

export const JS_EXTS = new Set(["js", "jsx", "mjs", "cjs", "ts", "tsx", "mts", "cts"]);

const KEYWORDS = new Set(("import export from as default class extends implements interface type enum const let var " +
  "function return if else for while do switch case break continue new async await try catch finally throw " +
  "typeof instanceof in of private public protected readonly static abstract declare get set yield void delete " +
  "keyof namespace module satisfies infer is asserts override accessor super this").split(" "));
const LITERALS = new Set(["true", "false", "null", "undefined", "NaN", "Infinity"]);
const PRIMITIVES = new Set(["string", "number", "boolean", "any", "unknown", "never", "void", "object", "symbol", "bigint"]);
const OPERATORS = ["===", "!==", "**=", "...", "=>", "==", "!=", "<=", ">=", "&&", "||", "??", "?.", "++", "--", "+=", "-=", "*=", "/=", "%=", "&=", "|=", "^=", "**", "<<", ">>"];

const isIdStart = c => /[A-Za-z_$\u00C0-\uFFFF]/.test(c);
const isId = c => /[A-Za-z0-9_$\u00C0-\uFFFF]/.test(c);

const FN_DECL = /(?:^|[^\w$.])function\s*\*?\s*([A-Za-z_$][\w$]*)|(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*(?::[^=;]+)?=\s*(?:async\s+)?(?:function\b|(?:<[^>]*>\s*)?\([^()]*(?:\([^()]*\)[^()]*)*\)\s*(?::[^=;{]+)?=>|[A-Za-z_$][\w$]*\s*=>)/g;

/** Names declared as functions in `src` (function declarations and arrow/function constants). */
export function declaredFunctions(src, onlyExported = false) {
  const out = new Set();
  for (const m of src.matchAll(FN_DECL)) {
    const name = m[1] ?? m[2];
    if (!name) continue;
    if (onlyExported) {
      const lineStart = src.lastIndexOf("\n", m.index) + 1;
      if (!/^\s*export\b/.test(src.slice(lineStart, m.index + m[0].length))) continue;
    }
    out.add(name);
  }
  return out;
}

/** Lowercase names imported with `import { a, b as c } from "spec"`: [{ local, imported, spec }]. */
export function importedNames(src) {
  const out = [];
  for (const m of src.matchAll(/import\s+(?:type\s+)?(?:[\w$]+\s*,\s*)?\{([^}]*)\}\s*from\s*["']([^"']+)["']/g)) {
    for (const part of m[1].split(",")) {
      const [imported, local = imported] = part.trim().replace(/^type\s+/, "").split(/\s+as\s+/).map(x => x.trim());
      if (imported && /^[a-z_$]/.test(local)) out.push({ local, imported, spec: m[2] });
    }
  }
  return out;
}

/** Returns one array of [text, color] runs per line. `fns`: names known to hold functions. */
export function highlight(src, C = ONE_DARK, fns = new Set()) {
  src = src.replace(/\r\n?/g, "\n").replace(/\t/g, "  ");
  const runs = [];
  const push = (text, color) => { if (text) runs.push([text, color]); };
  let i = 0, prev = null; // prev: last significant token {kind, text}
  let generics = 0;       // open type-argument brackets
  let inImport = false;    // inside `import ... from` (VS Code leaves imported names red there)
  const n = src.length;
  const nextNonSpace = j => { while (j < n && (src[j] === " " || src[j] === "\n")) j++; return j; };
  const regexAllowed = () => !prev || (prev.kind === "punct" && !/[)\]}]/.test(prev.text)) || prev.kind === "op" || (prev.kind === "kw" && !["this", "super"].includes(prev.text));

  while (i < n) {
    const c = src[i];
    // whitespace
    if (c === " " || c === "\n") { let j = i; while (j < n && (src[j] === " " || src[j] === "\n")) j++; push(src.slice(i, j), C.text); i = j; continue; }
    // comments
    if (c === "/" && src[i + 1] === "/") { let j = src.indexOf("\n", i); if (j < 0) j = n; push(src.slice(i, j), C.comment); i = j; continue; }
    if (c === "/" && src[i + 1] === "*") { let j = src.indexOf("*/", i + 2); j = j < 0 ? n : j + 2; push(src.slice(i, j), C.comment); i = j; continue; }
    // strings
    if (c === '"' || c === "'") {
      let j = i + 1;
      while (j < n && src[j] !== c && src[j] !== "\n") j += src[j] === "\\" ? 2 : 1;
      j = Math.min(n, j + 1); push(src.slice(i, j), C.string); i = j; prev = { kind: "str", text: "" }; continue;
    }
    if (c === "`") {
      // Angular inline `template:` / `styles:` (standalone components): colored as HTML / CSS, as VS Code
      // does with the Angular extension. Only when the literal has no ${} and is a value of those keys.
      const before = src.slice(Math.max(0, i - 200), i);
      const embedded = /\btemplate\s*:\s*$/.test(before) ? "html"
        : /\bstyles?\s*:\s*(\[\s*(`[^`]*`\s*,\s*)*)?$/.test(before) ? "css" : null;
      if (embedded) {
        let j = i + 1;
        while (j < n && src[j] !== "`") j += src[j] === "\\" ? 2 : 1;
        const inner = src.slice(i + 1, Math.min(j, n));
        if (!inner.includes("${")) {
          push("`", C.string);
          for (const r of embedded === "html" ? htmlRuns(inner, C, fns) : cssRuns(inner, C)) push(r[0], r[1]);
          if (j < n) push("`", C.string);
          i = Math.min(n, j + 1); prev = { kind: "str", text: "" }; continue;
        }
      }
      let j = i + 1, start = i;
      while (j < n && src[j] !== "`") {
        if (src[j] === "\\") { j += 2; continue; }
        if (src[j] === "$" && src[j + 1] === "{") {
          push(src.slice(start, j), C.string); push("${", C.keyword);
          let depth = 1, k = j + 2;
          while (k < n && depth) { if (src[k] === "{") depth++; else if (src[k] === "}") depth--; if (depth) k++; }
          for (const [t, col] of highlight(src.slice(j + 2, k), C).flatMap((line, li, all) => li < all.length - 1 ? [...line, ["\n", C.text]] : line)) push(t, col);
          push("}", C.keyword); j = k + 1; start = j; continue;
        }
        j++;
      }
      j = Math.min(n, j + 1); push(src.slice(start, j), C.string); i = j; prev = { kind: "str", text: "" }; continue;
    }
    // regex literal
    if (c === "/" && regexAllowed()) {
      let j = i + 1, cls = false, ok = false;
      while (j < n && src[j] !== "\n") {
        if (src[j] === "\\") { j += 2; continue; }
        if (src[j] === "[") cls = true; else if (src[j] === "]") cls = false;
        else if (src[j] === "/" && !cls) { ok = true; break; }
        j++;
      }
      if (ok) { j++; while (j < n && /[a-z]/.test(src[j])) j++; push(src.slice(i, j), C.regex); i = j; prev = { kind: "str", text: "" }; continue; }
    }
    // numbers
    if (/[0-9]/.test(c) || (c === "." && /[0-9]/.test(src[i + 1] ?? ""))) {
      const m = /^(0[xXbBoO][0-9a-fA-F_]+n?|[0-9][0-9_]*\.?[0-9_]*(?:[eE][+-]?[0-9]+)?n?|\.[0-9]+(?:[eE][+-]?[0-9]+)?)/.exec(src.slice(i, i + 64));
      const len = m ? m[0].length : 1; push(src.slice(i, i + len), C.number); i += len; prev = { kind: "num", text: "" }; continue;
    }
    // decorator
    if (c === "@" && isIdStart(src[i + 1] ?? "")) {
      push("@", C.text); i++;
      let j = i; while (j < n && isId(src[j])) j++;
      const name = src.slice(i, j); push(name, /^[A-Z]/.test(name) ? C.type : C.func); i = j; prev = { kind: "id", text: name }; continue;
    }
    // identifiers
    if (isIdStart(c) || c === "#") {
      let j = i + 1; while (j < n && isId(src[j])) j++;
      const word = src.slice(i, j), after = src[nextNonSpace(j)], afterMember = prev?.kind === "punct" && (prev.text === "." || prev.text === "?.");
      let color;
      if (!afterMember && word === "import") inImport = true;
      else if (!afterMember && word === "from") inImport = false;
      const value = after === ":" && src[nextNonSpace(j) + 1] !== ":" ? /^[A-Za-z_$][\w$]*/.exec(src.slice(nextNonSpace(nextNonSpace(j) + 1))) : null;
      if (!afterMember && KEYWORDS.has(word)) color = word === "this" || word === "super" ? (C.this ?? C.type) : C.keyword; // yellow, like One Dark Pro in VS Code
      else if (!afterMember && LITERALS.has(word)) color = C.literal;
      else if (inImport) color = C.variable;                                  // VS Code paints every imported name red
      else if (after === "(" || (after === "=" && src[nextNonSpace(j) + 1] === ">" ) || (src[j] === "<" && /^[a-z]/.test(word) && !afterMember && /[A-Za-z_$]/.test(src[j + 1] ?? ""))) color = /^[A-Z]/.test(word) && prev?.text === "new" ? C.type : C.func;
      else if (!inImport && !afterMember && fns.has(word)) color = C.func;          // function references
      else if (value && fns.has(value[0]) && !/^[A-Z]/.test(word)) color = C.func; // key holding a function (useFactory: fn)
      else if (!afterMember && PRIMITIVES.has(word) && prev && (prev.text === ":" || prev.text === "<" || prev.text === "|" || prev.text === "&" || prev.text === ",")) color = C.type;
      else if (/^[A-Z][A-Z0-9_]*$/.test(word) && word.length > 1) color = C.type; // CONSTANTS
      else if (/^[A-Z]/.test(word)) color = C.type;                            // Classes, types
      else color = C.variable;                                                // keys, members, variables
      push(word, color); i = j; prev = { kind: KEYWORDS.has(word) && !afterMember ? "kw" : "id", text: word }; continue;
    }
    // type arguments: Record<string, Foo<T>> (VS Code draws these brackets as punctuation)
    if (c === "<" && prev?.kind === "id" && isId(src[i - 1] ?? "") && /[A-Za-z_$({\[<'"]/.test(src[nextNonSpace(i + 1)] ?? "")) {
      generics++; push(c, C.punct); i++; prev = { kind: "punct", text: c }; continue;
    }
    if (c === ">" && generics > 0 && src[i + 1] !== "=") { generics--; push(c, C.punct); i++; prev = { kind: "punct", text: ")" }; continue; }
    if (generics > 0 && (c === ";" || c === "{" || c === "\n" || c === "=")) generics = 0;
    // operators and punctuation
    const op = OPERATORS.find(o => src.startsWith(o, i));
    if (op) {
      push(op, op === "=>" ? C.keyword : op === "..." || op === "?." ? C.punct : C.operator);
      i += op.length; prev = { kind: op === "?." ? "punct" : "op", text: op }; continue;
    }
    if ("=+-*/%<>!&|^~?:".includes(c)) {
      push(c, c === ":" || c === "?" ? C.punct : C.operator); i++; prev = { kind: c === ":" ? "punct" : "op", text: c }; continue;
    }
    if (c === ";") inImport = false;
    push(c, C.punct); i++; prev = { kind: "punct", text: c };
  }

  // Split runs into lines.
  const lines = [[]];
  for (const [text, color] of runs) {
    const parts = text.split("\n");
    parts.forEach((part, k) => { if (k) lines.push([]); if (part) lines[lines.length - 1].push([part, color]); });
  }
  return lines;
}

// ======================================================================================
// CSS / SCSS / LESS and HTML (Angular templates), with One Dark Pro's VS Code colors.

export const CSS_EXTS = new Set(["css", "scss", "sass", "less"]);
export const HTML_EXTS = new Set(["html", "htm", "xhtml", "svg", "xml", "vue", "svelte"]);

const toLines = runs => {
  const lines = [[]];
  for (const [text, color] of runs) text.split("\n").forEach((part, k) => { if (k) lines.push([]); if (part) lines[lines.length - 1].push([part, color]); });
  return lines;
};
const flat = lines => lines.flatMap((line, k) => k < lines.length - 1 ? [...line, ["\n", null]] : line);
const jsRuns = (src, C, fns) => flat(highlight(src, C, fns)).map(([t, c]) => [t, c ?? C.text]);
// Angular template expressions: the name after a single "|" is a pipe, which VS Code paints as a function.
const ngRuns = (src, C, fns) => {
  const runs = jsRuns(src, C, fns);
  let pipe = false;
  for (const r of runs) {
    if (r[0] === "|") { pipe = true; continue; }
    if (!r[0].trim()) continue;
    if (pipe && /^[A-Za-z_$][\w$]*$/.test(r[0])) r[1] = C.func;
    pipe = false;
  }
  return runs;
};

// Extra roles, taken from the base palette so derived themes work too.
const roles = C => ({ tag: C.variable, attr: C.number, cls: C.number, id: C.func, pseudo: C.escape ?? C.operator,
  unit: C.variable, value: C.literal, cssFunc: C.escape ?? C.operator, at: C.keyword, svar: C.variable, entity: C.variable });

export function cssRuns(src, C) {
  const R = roles(C), runs = [], n = src.length;
  const push = (t, c) => { if (t) runs.push([t, c]); };
  // Shared token helpers.
  const comment = i => {
    if (src[i] === "/" && src[i + 1] === "*") { let j = src.indexOf("*/", i + 2); j = j < 0 ? n : j + 2; push(src.slice(i, j), C.comment); return j; }
    if (src[i] === "/" && src[i + 1] === "/" && src[i - 1] !== ":") { let j = src.indexOf("\n", i); if (j < 0) j = n; push(src.slice(i, j), C.comment); return j; }
    return -1;
  };
  const string = i => { const q = src[i]; let j = i + 1; while (j < n && src[j] !== q && src[j] !== "\n") j += src[j] === "\\" ? 2 : 1; j = Math.min(n, j + 1); push(src.slice(i, j), C.string); return j; };
  const interp = i => { // #{...}
    push("#{", C.keyword); let d = 1, j = i + 2; while (j < n && d) { if (src[j] === "{") d++; else if (src[j] === "}") d--; if (d) j++; }
    value(i + 2, j); push("}", C.keyword); return j + 1;
  };
  const ident = (i, re = /[\w-]/) => { let j = i; while (j < n && re.test(src[j])) j++; return j; };

  // Value tokens (after a property's colon, in at-rule arguments, in parentheses).
  function value(i, end) {
    let prevWord = null;
    while (i < end) {
      const c = src[i];
      let j;
      if (c === " " || c === "\n" || c === "\t") { j = i; while (j < end && /\s/.test(src[j])) j++; push(src.slice(i, j), C.text); i = j; continue; }
      if ((j = comment(i)) >= 0) { i = j; continue; }
      if (c === '"' || c === "'") { i = string(i); continue; }
      if (c === "#" && src[i + 1] === "{") { i = interp(i); continue; }
      if (c === "#" && /[0-9a-fA-F]/.test(src[i + 1] ?? "")) { j = ident(i + 1, /[0-9a-fA-F]/); push(src.slice(i, j), C.literal); i = j; continue; }
      if (c === "$" || (c === "@" && /[\w-]/.test(src[i + 1] ?? ""))) { j = ident(i + 1); push(src.slice(i, j), R.svar); i = j; continue; }
      if (c === "-" && src[i + 1] === "-") { j = ident(i); push(src.slice(i, j), R.svar); i = j; continue; }
      if (/[0-9]/.test(c) || ((c === "." || c === "-" || c === "+") && /[0-9.]/.test(src[i + 1] ?? "") && !/[\w)]/.test(src[i - 1] ?? ""))) {
        j = i + 1; while (j < end && /[0-9.]/.test(src[j])) j++;
        if (/[eE]/.test(src[j] ?? "") && /[0-9]/.test(src[j + 1] ?? "")) { j++; while (j < end && /[0-9]/.test(src[j])) j++; }
        push(src.slice(i, j), C.number);
        const u = ident(j, /[a-zA-Z%]/); push(src.slice(j, u), R.unit); i = u; continue;
      }
      if (c === "!") { j = ident(i + 1, /[a-z]/); push(src.slice(i, j), C.keyword); i = j; continue; }
      if (/[A-Za-z_]/.test(c) || (c === "-" && /[A-Za-z_]/.test(src[i + 1] ?? ""))) {
        j = ident(i, /[\w.-]/);
        let word = src.slice(i, j);
        if (src[j] === "(") { push(word, R.cssFunc); i = j; continue; }       // rgba(, var(, map.get(
        if (src[j] === ":" && !word.includes(".")) { push(word, C.text); i = j; continue; } // (max-width: ...)
        if (word.includes(".")) { j = i + word.indexOf("."); word = src.slice(i, j); }
        const was = prevWord; prevWord = word;
        push(word, ["and", "or", "not", "only", "from", "through", "in", "if", "else", "as", "with", "show", "hide"].includes(word) ? C.keyword : was === "as" ? R.svar : R.value);
        i = j; continue;
      }
      push(c, c === ":" || c === "," || c === ";" || /[(){}[\]]/.test(c) ? C.punct : C.operator); i++;
    }
  }

  // Selector tokens (before an opening brace).
  function selector(i, end) {
    while (i < end) {
      const c = src[i];
      let j;
      if (/\s/.test(c)) { j = i; while (j < end && /\s/.test(src[j])) j++; push(src.slice(i, j), C.text); i = j; continue; }
      if ((j = comment(i)) >= 0) { i = j; continue; }
      if (c === "#" && src[i + 1] === "{") { i = interp(i); continue; }
      if (c === "." || c === "%") { j = ident(i + 1); push(src.slice(i, j), R.cls); i = j; continue; }
      if (c === "#") { j = ident(i + 1); push(src.slice(i, j), R.id); i = j; continue; }
      if (c === "&") { j = ident(i + 1); push(src.slice(i, j), R.tag); i = j; continue; }
      if (c === ":") { j = i + 1; if (src[j] === ":") j++; j = ident(j); push(src.slice(i, j), R.pseudo); i = j; continue; }
      if (c === "[") { // [attr="value"]
        push("[", C.punct); j = ident(i + 1); push(src.slice(i + 1, j), R.attr); i = j;
        while (i < end && src[i] !== "]") { if (src[i] === '"' || src[i] === "'") i = string(i); else { push(src[i], C.operator); i++; } }
        if (src[i] === "]") { push("]", C.punct); i++; } continue;
      }
      if (c === "(") { let d = 1; j = i + 1; while (j < end && d) { if (src[j] === "(") d++; else if (src[j] === ")") d--; if (d) j++; } push("(", C.punct); selector(i + 1, j); if (j < end) push(")", C.punct); i = j + 1; continue; }
      if (/[A-Za-z_*]/.test(c)) { j = c === "*" ? i + 1 : ident(i); push(src.slice(i, j), R.tag); i = j; continue; }
      if (/[0-9]/.test(c)) { j = ident(i, /[0-9.%]/); push(src.slice(i, j), C.number); i = j; continue; } // keyframe stops
      push(c, c === "," ? C.punct : C.keyword); i++;                         // combinators > + ~
    }
  }

  function atRule(i, end) { // @include name(args); @media (...) ; @use "x" as y
    let j = ident(i + 1); const kw = src.slice(i + 1, j);
    push(src.slice(i, j), R.at); i = j;
    if (["include", "mixin", "function", "extend"].includes(kw)) {
      while (i < end && /\s/.test(src[i])) { push(src[i], C.text); i++; }
      if (kw === "extend") return selector(i, end);
      j = ident(i, /[\w.-]/); push(src.slice(i, j), C.func); i = j;
    }
    value(i, end);
  }

  // Splits into statements: a prelude ends at "{", a declaration at ";" or "}".
  let i = 0;
  while (i < n) {
    const c = src[i];
    let j;
    if (/\s/.test(c)) { j = i; while (j < n && /\s/.test(src[j])) j++; push(src.slice(i, j), C.text); i = j; continue; }
    if ((j = comment(i)) >= 0) { i = j; continue; }
    if (c === "{" || c === "}" || c === ";") { push(c, C.punct); i++; continue; }
    // find the end of this statement
    let k = i, depth = 0, term = null;
    while (k < n) {
      const d = src[k];
      if (d === '"' || d === "'") { const q = d; k++; while (k < n && src[k] !== q && src[k] !== "\n") k += src[k] === "\\" ? 2 : 1; k++; continue; }
      if (d === "/" && src[k + 1] === "*") { const e = src.indexOf("*/", k + 2); k = e < 0 ? n : e + 2; continue; }
      if (d === "/" && src[k + 1] === "/" && src[k - 1] !== ":") { const e = src.indexOf("\n", k); k = e < 0 ? n : e; continue; }
      if (d === "#" && src[k + 1] === "{") { let dd = 1; k += 2; while (k < n && dd) { if (src[k] === "{") dd++; else if (src[k] === "}") dd--; k++; } continue; }
      if (d === "(") depth++; else if (d === ")") depth--;
      else if (depth <= 0 && (d === "{" || d === ";" || d === "}")) { term = d; break; }
      k++;
    }
    if (c === "@") atRule(i, k);
    else if (term === "{") selector(i, k);
    else {
      // property: value
      let colon = -1, d = 0;
      for (let m = i; m < k; m++) { if (src[m] === "(") d++; else if (src[m] === ")") d--; else if (src[m] === "#" && src[m + 1] === "{") { while (m < k && src[m] !== "}") m++; } else if (src[m] === ":" && d === 0) { colon = m; break; } }
      if (colon < 0) value(i, k);
      else {
        const name = src.slice(i, colon);
        const lead = /^\s*/.exec(name)[0].length;
        if (/^[$@]|^--/.test(name.trim())) push(name, R.svar);
        else if (name.includes("#{")) selector(i, colon);
        else push(name, C.text);                                    // property names: #abb2bf
        push(":", C.punct); value(colon + 1, k);
        void lead;
      }
    }
    i = k;
  }
  return runs;
}

const VOID = new Set(["area", "base", "br", "col", "embed", "hr", "img", "input", "link", "meta", "source", "track", "wbr"]);

export function htmlRuns(src, C, fns) {
  const R = roles(C), runs = [], n = src.length;
  const push = (t, c) => { if (t) runs.push([t, c]); };
  const embed = list => { for (const r of list) runs.push(r); };
  let i = 0;
  while (i < n) {
    const c = src[i];
    let j;
    if (src.startsWith("<!--", i)) { j = src.indexOf("-->", i + 4); j = j < 0 ? n : j + 3; push(src.slice(i, j), C.comment); i = j; continue; }
    if (c === "<" && src[i + 1] === "!") { j = src.indexOf(">", i); j = j < 0 ? n : j + 1; push(src.slice(i, j), C.keyword); i = j; continue; }
    if (c === "<" && (/[A-Za-z]/.test(src[i + 1] ?? "") || (src[i + 1] === "/" && /[A-Za-z]/.test(src[i + 2] ?? "")))) {
      const closing = src[i + 1] === "/";
      push(closing ? "</" : "<", C.punct); i += closing ? 2 : 1;
      j = i; while (j < n && /[\w:.-]/.test(src[j])) j++;
      const tag = src.slice(i, j).toLowerCase(); push(src.slice(i, j), R.tag); i = j;
      // attributes
      while (i < n && src[i] !== ">" && !(src[i] === "/" && src[i + 1] === ">")) {
        if (/\s/.test(src[i])) { j = i; while (j < n && /\s/.test(src[j])) j++; push(src.slice(i, j), C.text); i = j; continue; }
        j = i; while (j < n && !/[\s=>]/.test(src[j]) && !(src[j] === "/" && src[j + 1] === ">")) j++;
        if (j === i) { push(src[i], C.punct); i++; continue; }
        const name = src.slice(i, j); push(name, R.attr); i = j;
        let k = i; while (k < n && /\s/.test(src[k])) k++;
        if (src[k] !== "=") continue;
        push(src.slice(i, k), C.text); push("=", C.punct); i = k + 1;
        while (i < n && /\s/.test(src[i])) { push(src[i], C.text); i++; }
        const q = src[i];
        const bound = /^[[(*]|^bind-|^on-|^let-/.test(name) || name === "@" ;
        if (q === '"' || q === "'") {
          let e = src.indexOf(q, i + 1); if (e < 0) e = n;
          push(q, C.string);
          const inner = src.slice(i + 1, e);
          if (bound) embed(ngRuns(inner, C, fns));
          else if (inner.includes("{{")) embed(htmlRuns(inner, C, fns).map(([t, col]) => [t, col === C.text ? C.string : col]));
          else push(inner, C.string);
          if (e < n) push(q, C.string);
          i = e + 1;
        } else { j = i; while (j < n && !/[\s>]/.test(src[j])) j++; push(src.slice(i, j), C.string); i = j; }
      }
      if (src[i] === "/") { push("/>", C.punct); i += 2; } else if (src[i] === ">") { push(">", C.punct); i++; }
      // raw text elements
      if (!closing && (tag === "script" || tag === "style")) {
        let e = src.toLowerCase().indexOf(`</${tag}`, i); if (e < 0) e = n;
        embed(tag === "script" ? jsRuns(src.slice(i, e), C, fns) : cssRuns(src.slice(i, e), C)); i = e;
      }
      void VOID; continue;
    }
    if (c === "{" && src[i + 1] === "{") { // Angular / Vue interpolation
      let e = src.indexOf("}}", i + 2); if (e < 0) e = n;
      push("{{", C.punct); embed(ngRuns(src.slice(i + 2, e), C, fns)); if (e < n) push("}}", C.punct); i = e + 2; continue;
    }
    if (c === "@" && /[a-z]/.test(src[i + 1] ?? "") && (i === 0 || /[\s}>]/.test(src[i - 1]))) { // Angular control flow
      j = i + 1; while (j < n && /[a-z]/.test(src[j])) j++;
      push(src.slice(i, j), C.keyword); i = j;
      let k = i; while (k < n && src[k] === " ") k++;
      if (src.slice(i, k + 2) === src.slice(i, k) + "if" && src[k] === "i") { push(src.slice(i, k), C.text); push("if", C.keyword); i = k + 2; k = i; while (k < n && src[k] === " ") k++; }
      if (src[k] === "(") {
        let d = 1, e = k + 1; while (e < n && d) { if (src[e] === "(") d++; else if (src[e] === ")") d--; if (d) e++; }
        push(src.slice(i, k), C.text); push("(", C.punct); embed(ngRuns(src.slice(k + 1, e), C, fns)); if (e < n) push(")", C.punct); i = e + 1;
      }
      continue;
    }
    if (c === "&") { const m = /^&(#?\w+);/.exec(src.slice(i, i + 12)); if (m) { push(m[0], R.entity); i += m[0].length; continue; } }
    j = i + 1; while (j < n && !"<{@&".includes(src[j])) j++;
    push(src.slice(i, j), C.text); i = j;
  }
  return runs;
}

export const JSON_EXTS = new Set(["json", "jsonc", "json5", "webmanifest", "map", "babelrc", "eslintrc", "prettierrc"]);

// JSON / JSONC: keys red, string values green, numbers orange, true/false/null cyan (One Dark Pro).
export function jsonRuns(src, C) {
  const runs = [], n = src.length;
  const push = (t, c) => { if (t) runs.push([t, c]); };
  let i = 0;
  while (i < n) {
    const c = src[i];
    let j;
    if (/\s/.test(c)) { j = i; while (j < n && /\s/.test(src[j])) j++; push(src.slice(i, j), C.text); i = j; continue; }
    if (c === "/" && src[i + 1] === "/") { j = src.indexOf("\n", i); if (j < 0) j = n; push(src.slice(i, j), C.comment); i = j; continue; }
    if (c === "/" && src[i + 1] === "*") { j = src.indexOf("*/", i + 2); j = j < 0 ? n : j + 2; push(src.slice(i, j), C.comment); i = j; continue; }
    if (c === '"' || c === "'") {
      j = i + 1; while (j < n && src[j] !== c && src[j] !== "\n") j += src[j] === "\\" ? 2 : 1; j = Math.min(n, j + 1);
      let k = j; while (k < n && /\s/.test(src[k])) k++;
      push(src.slice(i, j), src[k] === ":" ? C.variable : C.string); i = j; continue;   // a key is followed by ":"
    }
    if (/[-0-9.]/.test(c)) { const m = /^-?(?:0[xX][0-9a-fA-F]+|[0-9]*\.?[0-9]+(?:[eE][+-]?[0-9]+)?)/.exec(src.slice(i, i + 64)); if (m && m[0]) { push(m[0], C.number); i += m[0].length; continue; } }
    if (/[A-Za-z_$]/.test(c)) {
      j = i; while (j < n && /[\w$]/.test(src[j])) j++;
      const w = src.slice(i, j); let k = j; while (k < n && /\s/.test(src[k])) k++;
      push(w, src[k] === ":" ? C.variable : ["true", "false", "null"].includes(w) ? (C.escape ?? C.operator) : (C.literal)); i = j; continue; // JSON5 bare keys
    }
    push(c, C.punct); i++;
  }
  return runs;
}

export const MD_EXTS = new Set(["md", "markdown", "mdx", "mdown", "mkd"]);
const FENCE_LANG = { js: "js", javascript: "js", jsx: "jsx", ts: "ts", typescript: "ts", tsx: "tsx", json: "json", jsonc: "jsonc",
  css: "css", scss: "scss", less: "less", html: "html", xml: "xml", svg: "svg", angular: "html", vue: "vue",
  sh: "sh", bash: "sh", shell: "sh", zsh: "sh", console: "sh", py: "py", python: "py", go: "go", rust: "rs", rs: "rs", java: "java",
  kotlin: "kt", c: "c", cpp: "cpp", "c++": "cpp", cs: "cs", csharp: "cs", php: "php", ruby: "rb", rb: "rb", swift: "swift", lua: "lua",
  sql: "sql", yaml: "yaml", yml: "yaml", toml: "toml", ini: "ini", dockerfile: "docker", docker: "docker", makefile: "make", http: "rest", md: "md", markdown: "md" };

// Markdown with One Dark Pro's colors; fenced code uses the matching highlighter when there is one.
export function mdRuns(src, C, fns) {
  const runs = [];
  const push = (t, c) => { if (t) runs.push([t, c]); };
  const P = { heading: C.variable, bold: C.number, italic: C.keyword, code: C.string, codePunct: C.type, list: C.type,
    quote: "#5c6370", linkText: C.func, linkUrl: C.keyword, linkPunct: C.variable, rule: C.punct };

  // Inline spans inside one line of text.
  function inline(text, base) {
    let i = 0;
    const n = text.length;
    let plain = "";
    const flush = () => { push(plain, base); plain = ""; };
    while (i < n) {
      const c = text[i];
      if (c === "\\" && i + 1 < n) { plain += text.slice(i, i + 2); i += 2; continue; }
      if (c === "`") {
        let ticks = 1; while (text[i + ticks] === "`") ticks++;
        const fence = "`".repeat(ticks), e = text.indexOf(fence, i + ticks);
        if (e > 0) { flush(); push(fence, P.codePunct); push(text.slice(i + ticks, e), P.code); push(fence, P.codePunct); i = e + ticks; continue; }
      }
      if ((c === "*" || c === "_") && text[i + 1] === c) {
        const e = text.indexOf(c + c, i + 2);
        if (e > i + 2) { flush(); push(text.slice(i, e + 2), P.bold); i = e + 2; continue; }
      }
      if ((c === "*" || c === "_") && text[i + 1] !== c && text[i + 1] !== " " && (c === "*" || !/\w/.test(text[i - 1] ?? ""))) {
        const e = text.indexOf(c, i + 1);
        if (e > i + 1 && text[e - 1] !== " " && text[e + 1] !== c) { flush(); push(text.slice(i, e + 1), P.italic); i = e + 1; continue; }
      }
      if (c === "~" && text[i + 1] === "~") { const e = text.indexOf("~~", i + 2); if (e > 0) { flush(); push(text.slice(i, e + 2), C.comment); i = e + 2; continue; } }
      if (c === "[" || (c === "!" && text[i + 1] === "[")) {
        const open = c === "!" ? i + 1 : i;
        const close = text.indexOf("]", open + 1);
        if (close > 0 && (text[close + 1] === "(" || text[close + 1] === "[")) {
          const endCh = text[close + 1] === "(" ? ")" : "]", end = text.indexOf(endCh, close + 2);
          if (end > 0) {
            flush();
            if (c === "!") push("!", P.linkPunct);
            push("[", P.linkPunct); inline(text.slice(open + 1, close), P.linkText); push("]", P.linkPunct);
            push(text[close + 1], P.linkPunct); push(text.slice(close + 2, end), P.linkUrl); push(endCh, P.linkPunct);
            i = end + 1; continue;
          }
        }
      }
      if (c === "<") {
        const m = /^<(https?:\/\/[^>\s]+|[^@\s>]+@[^>\s]+)>/.exec(text.slice(i));
        if (m) { flush(); push("<", P.linkPunct); push(m[1], P.linkUrl); push(">", P.linkPunct); i += m[0].length; continue; }
        const tag = /^<\/?[A-Za-z][^>]*>/.exec(text.slice(i));
        if (tag) { flush(); for (const r of htmlRuns(tag[0], C, fns)) runs.push(r); i += tag[0].length; continue; }
      }
      const url = /^https?:\/\/[^\s)>\]]+/.exec(text.slice(i));
      if (url && !/\w/.test(text[i - 1] ?? "")) { flush(); push(url[0], P.linkUrl); i += url[0].length; continue; }
      plain += c; i++;
    }
    flush();
  }

  const lines = src.split("\n");
  let fence = null, fenceLang = null, fenceBuf = [];
  lines.forEach((line, li) => {
    if (li) push("\n", C.text);
    // fenced code
    const f = /^(\s*)(`{3,}|~{3,})\s*([\w+#.-]*)(.*)$/.exec(line);
    if (fence) {
      if (f && f[2][0] === fence[0] && f[2].length >= fence.length && !f[3] && !f[4].trim()) {
        const lang = FENCE_LANG[fenceLang?.toLowerCase()];
        const body = fenceBuf.join("\n");
        const hl = lang ? highlightFile(body, lang, C, fns) : null;
        // Body lines were held back (with their line breaks); emit them now, then this line's break.
        runs.pop();
        if (fenceBuf.length) {
          push("\n", C.text);
          if (hl) hl.forEach((l, k) => { if (k) push("\n", C.text); for (const r of l) runs.push(r); });
          else push(body, C.text);
        }
        push("\n", C.text);
        push(f[1], C.text); push(f[2], P.codePunct); fence = null; fenceBuf = [];
      } else { fenceBuf.push(line); runs.pop(); }
      return;
    }
    if (f && !(f[2][0] === "`" && f[4].includes("`"))) {
      push(f[1], C.text); push(f[2], P.codePunct); push(f[3], C.type); push(f[4], C.text);
      fence = f[2]; fenceLang = f[3]; fenceBuf = []; return;
    }
    let m;
    if ((m = /^(\s{0,3})(#{1,6})(\s.*|$)/.exec(line))) { push(m[1], C.text); push(m[2], P.heading); push(m[3], P.heading); return; }
    if (/^\s{0,3}([-*_])(\s*\1){2,}\s*$/.test(line)) { push(line, P.rule); return; }
    if (/^\s{0,3}(=+|-+)\s*$/.test(line) && li > 0 && lines[li - 1].trim()) { push(line, P.heading); return; }
    if ((m = /^(\s*)(>+)(.*)$/.exec(line))) { push(m[1], C.text); push(m[2], P.quote); inline(m[3], P.quote); return; }
    if ((m = /^(\s*)([-*+]|\d+[.)])(\s+)(\[[ xX]\]\s)?(.*)$/.exec(line))) {
      push(m[1], C.text); push(m[2], P.list); push(m[3], C.text); if (m[4]) push(m[4], C.keyword); inline(m[5], C.text); return;
    }
    if (/^\s*\|/.test(line)) { // table row
      line.split(/(\|)/).forEach(part => part === "|" ? push(part, C.punct) : /^\s*:?-{2,}:?\s*$/.test(part) ? push(part, C.punct) : inline(part, C.text));
      return;
    }
    if ((m = /^(\s*)(<\/?[A-Za-z!].*)$/.exec(line))) { push(m[1], C.text); for (const r of htmlRuns(m[2], C, fns)) runs.push(r); return; }
    inline(line, C.text);
  });
  // An unclosed fence: show its body as code.
  if (fence && fenceBuf.length) { push("\n", C.text); push(fenceBuf.join("\n"), C.text); }
  return runs;
}

/** Highlights by file extension; null when the language isn't supported. */
export function highlightFile(src, ext, C = ONE_DARK, fns = new Set()) {
  ext = String(ext).toLowerCase();
  if (JS_EXTS.has(ext)) return highlight(src, C, fns);
  const text = src.replace(/\r\n?/g, "\n").replace(/\t/g, "  ");
  if (CSS_EXTS.has(ext)) return toLines(cssRuns(text, C));
  if (HTML_EXTS.has(ext)) return toLines(htmlRuns(text, C, fns));
  if (JSON_EXTS.has(ext)) return toLines(jsonRuns(text, C));
  if (MD_EXTS.has(ext)) return toLines(mdRuns(text, C, fns));
  return highlightMore(text, EXT_LANG[ext] ?? ext, C);
}
export const supported = () => true;   // every text file: unknown formats show as plain text, like VS Code

// ======================================================================================
// More languages, with One Dark Pro's VS Code colors, and a plain-text fallback for the rest.

const words = s => new Set(s.split(/\s+/).filter(Boolean));

// A generic lexer for code: comments, strings, numbers, keywords, constants, types, calls.
function codeRuns(src, C, L) {
  const runs = [], n = src.length;
  const push = (t, c) => { if (t) runs.push([t, c]); };
  const kw = w => L.ci ? L.keywords.has(w.toLowerCase()) : L.keywords.has(w);
  let i = 0, prev = "";
  while (i < n) {
    const c = src[i];
    let j;
    if (c === " " || c === "\n" || c === "\t") { j = i; while (j < n && (src[j] === " " || src[j] === "\n" || src[j] === "\t")) j++; push(src.slice(i, j), C.text); i = j; continue; }
    let hit = false;
    for (const lc of L.line ?? []) if (src.startsWith(lc, i) && !(lc === "#" && L.hashNeedsSpace && i > 0 && !/\s/.test(src[i - 1]))) {
      j = src.indexOf("\n", i); if (j < 0) j = n; push(src.slice(i, j), C.comment); i = j; hit = true; break;
    }
    if (hit) continue;
    for (const [a, b] of L.block ?? []) if (src.startsWith(a, i)) { j = src.indexOf(b, i + a.length); j = j < 0 ? n : j + b.length; push(src.slice(i, j), C.comment); i = j; hit = true; break; }
    if (hit) continue;
    // strings (triple quotes first)
    const q3 = L.triple && (src.startsWith('"""', i) || src.startsWith("'''", i)) ? src.slice(i, i + 3) : null;
    if (q3) { j = src.indexOf(q3, i + 3); j = j < 0 ? n : j + 3; push(src.slice(i, j), C.string); i = j; prev = "str"; continue; }
    if ((L.strings ?? ['"', "'"]).includes(c)) {
      j = i + 1;
      const raw = c === "`" || L.multilineStrings;
      while (j < n && src[j] !== c && (raw || src[j] !== "\n")) {
        if (src[j] === "\\" && c !== "'" + (L.rawSingle ? "" : "x")) { j += 2; continue; }
        if (L.vars && src[j] === "$" && c === '"') break;              // shell: "$var" inside a string
        j++;
      }
      if (L.vars && src[j] === "$" && c === '"') {
        // shell double-quoted string with variables
        let k = i + 1; push('"', C.string);
        while (k < n && src[k] !== '"') {
          if (src[k] === "\\") { push(src.slice(k, k + 2), C.escape ?? C.string); k += 2; continue; }
          if (src[k] === "$") { const m = /^\$(\{[^}]*\}|\([^)]*\)|[\w@#?$!*-])/.exec(src.slice(k)); if (m) { push(m[0], C.variable); k += m[0].length; continue; } }
          let e = k; while (e < n && !'"\\$'.includes(src[e])) e++; push(src.slice(k, Math.max(e, k + 1)), C.string); k = Math.max(e, k + 1);
        }
        if (k < n) push('"', C.string); i = k + 1; prev = "str"; continue;
      }
      j = Math.min(n, j + 1); push(src.slice(i, j), C.string); i = j; prev = "str"; continue;
    }
    if (L.macros && c === "%" && (src[i + 1] === "{" || /[A-Za-z_]/.test(src[i + 1] ?? ""))) {
      const m = /^%(\{[^}]*\}|\w+)/.exec(src.slice(i, i + 200)); push(m[0], C.type); i += m[0].length; continue;
    }
    if (L.vars && c === "$") { const m = /^\$(\{[^}]*\}|\(\(?[^)]*\)?\)|[\w@#?$!*-]+)/.exec(src.slice(i, i + 200)); if (m) { push(m[0], C.variable); i += m[0].length; continue; } }
    if (L.varPrefix && c === L.varPrefix && /[A-Za-z_]/.test(src[i + 1] ?? "")) { j = i + 1; while (j < n && /\w/.test(src[j])) j++; push(src.slice(i, j), C.variable); i = j; continue; }
    if (L.decorator && c === "@" && /[A-Za-z_]/.test(src[i + 1] ?? "")) { j = i + 1; while (j < n && /[\w.]/.test(src[j])) j++; push(src.slice(i, j), C.func); i = j; continue; }
    if (/[0-9]/.test(c) || (c === "." && /[0-9]/.test(src[i + 1] ?? ""))) {
      const m = /^(0[xXbBoO][0-9a-fA-F_]+|[0-9][0-9_]*\.?[0-9_]*(?:[eE][+-]?[0-9]+)?)[a-zA-Z]*/.exec(src.slice(i, i + 64));
      const len = m ? m[0].length : 1; push(src.slice(i, i + len), C.number); i += len; prev = "num"; continue;
    }
    if (/[A-Za-z_\u00C0-\uFFFF]/.test(c) || (L.idChars && L.idChars.includes(c))) {
      j = i + 1; while (j < n && /[\w\u00C0-\uFFFF]/.test(src[j]) || (j < n && L.idChars && L.idChars.includes(src[j]))) j++;
      if (L.bang && src[j] === "!") j++;                              // rust macros
      const w = src.slice(i, j);
      let k = j; while (k < n && (src[k] === " " || src[k] === "\t")) k++;
      let col;
      if (prev === "def") col = C.func;
      else if (prev === "class") col = C.type;
      else if (kw(w)) col = C.keyword;
      else if (L.constants?.has(L.ci ? w.toLowerCase() : w)) col = C.literal;
      else if (L.self?.has(w)) col = C.type;
      else if (L.builtins?.has(w)) col = C.escape ?? C.operator;
      else if (L.types?.has(w)) col = C.type;
      else if (src[k] === "(" || (L.bang && w.endsWith("!"))) col = C.func;
      else if (L.vars && src[j] === "=" && /^[A-Za-z_]\w*$/.test(w) && (prev === "op" || prev === "" || prev === "kw" || /(^|[\s;])$/.test(src.slice(Math.max(0, i - 1), i)))) col = C.variable; // NAME=value
      else if (L.capTypes && /^[A-Z][a-z0-9]/.test(w)) col = C.type;
      else if (L.capTypes && /^[A-Z][A-Z0-9_]+$/.test(w)) col = C.literal;
      else if (prev === "." && L.members) col = C.variable;
      else col = L.plain ?? C.text;
      push(w, col);
      prev = L.defWords?.has(w) ? "def" : L.classWords?.has(w) ? "class" : "id"; i = j; continue;
    }
    push(c, /[(){}[\],;.:]/.test(c) ? C.punct : C.operator); prev = c === "." ? "." : "op"; i++;
  }
  return runs;
}

const LANGS = {
  py: { line: ["#"], triple: true, decorator: true, capTypes: true,
    keywords: words("and as assert async await break class continue def del elif else except finally for from global if import in is lambda nonlocal not or pass raise return try while with yield match case"),
    constants: words("None True False NotImplemented Ellipsis __name__ __file__"), self: words("self cls"),
    builtins: words("print len range open int str float list dict set tuple bool type isinstance super enumerate zip map filter sorted min max sum abs any all repr input iter next getattr setattr hasattr"),
    defWords: words("def"), classWords: words("class") },
  go: { line: ["//"], block: [["/*", "*/"]], strings: ['"', "'", "`"], capTypes: false, members: true,
    keywords: words("break case chan const continue default defer else fallthrough for func go goto if import interface map package range return select struct switch type var"),
    constants: words("true false nil iota"), types: words("int int8 int16 int32 int64 uint uint8 uint16 uint32 uint64 uintptr float32 float64 complex64 complex128 string bool byte rune error any"),
    builtins: words("append cap close copy delete len make new panic print println recover"), defWords: words("func"), classWords: words("type") },
  rs: { line: ["//"], block: [["/*", "*/"]], strings: ['"'], capTypes: true, bang: true, members: true,
    keywords: words("as async await break const continue crate dyn else enum extern fn for if impl in let loop match mod move mut pub ref return self Self static struct super trait type unsafe use where while"),
    constants: words("true false None Some Ok Err"), types: words("i8 i16 i32 i64 i128 isize u8 u16 u32 u64 u128 usize f32 f64 bool char str String Vec Option Result Box"),
    defWords: words("fn"), classWords: words("struct enum trait") },
  java: { line: ["//"], block: [["/*", "*/"]], capTypes: true, decorator: true, members: true,
    keywords: words("abstract assert break case catch class const continue default do else enum extends final finally for goto if implements import instanceof interface native new package private protected public return static strictfp super switch synchronized this throw throws transient try volatile while var record yield fun val when object companion data sealed override open internal lateinit suspend init is in out by"),
    constants: words("true false null"), types: words("int long short byte char boolean float double void String Integer Long Boolean Double Object Unit Any Int"),
    classWords: words("class interface enum record object") },
  c: { line: ["//"], block: [["/*", "*/"]], capTypes: true, members: true, idChars: "#",
    keywords: words("#include #define #ifdef #ifndef #endif #if #else #elif #pragma #undef auto break case catch class const constexpr continue default delete do else enum explicit extern for friend goto if inline namespace new noexcept operator private protected public register return sizeof static struct switch template this throw try typedef typename union using virtual volatile while override final"),
    constants: words("true false NULL nullptr"), types: words("int long short char float double void bool unsigned signed size_t auto std string vector map uint8_t uint16_t uint32_t uint64_t int8_t int16_t int32_t int64_t"),
    classWords: words("class struct enum") },
  cs: { line: ["//"], block: [["/*", "*/"]], capTypes: true, members: true,
    keywords: words("abstract as async await base break case catch checked class const continue default delegate do else enum event explicit extern finally fixed for foreach goto if implicit in interface internal is lock namespace new operator out override params private protected public readonly ref return sealed sizeof stackalloc static struct switch this throw try typeof unchecked unsafe using var virtual volatile while get set init record yield"),
    constants: words("true false null"), types: words("int long short byte char bool float double decimal void string object dynamic"), classWords: words("class interface enum struct record") },
  php: { line: ["//", "#"], block: [["/*", "*/"]], capTypes: true, varPrefix: "$", members: true,
    keywords: words("abstract and array as break callable case catch class clone const continue declare default do echo else elseif empty enddeclare endfor endforeach endif endswitch endwhile extends final finally fn for foreach function global goto if implements include include_once instanceof insteadof interface isset list match namespace new or print private protected public readonly require require_once return static switch throw trait try unset use var while yield"),
    constants: words("true false null TRUE FALSE NULL"), defWords: words("function"), classWords: words("class interface trait enum") },
  rb: { line: ["#"], capTypes: true, varPrefix: "@", members: true,
    keywords: words("alias and begin break case class def defined? do else elsif end ensure for if in module next not or redo rescue retry return self super then undef unless until when while yield require require_relative attr_accessor attr_reader attr_writer private protected public"),
    constants: words("true false nil"), defWords: words("def"), classWords: words("class module") },
  swift: { line: ["//"], block: [["/*", "*/"]], capTypes: true, decorator: true, members: true,
    keywords: words("associatedtype class deinit enum extension fileprivate func import init inout internal let open operator private protocol public rethrows static struct subscript typealias var break case continue default defer do else fallthrough for guard if in repeat return switch where while as catch is rethrows super self Self throw throws try async await some any"),
    constants: words("true false nil"), defWords: words("func"), classWords: words("class struct enum protocol extension") },
  lua: { line: ["--"], block: [["--[[", "]]"]], members: true,
    keywords: words("and break do else elseif end for function goto if in local not or repeat return then until while"),
    constants: words("true false nil"), builtins: words("print pairs ipairs require type tostring tonumber setmetatable getmetatable error pcall table string math os io"), defWords: words("function") },
  sql: { line: ["--", "#"], block: [["/*", "*/"]], ci: true,
    keywords: words("select from where and or not insert into values update set delete create alter drop table index view database schema primary key foreign references join left right inner outer full cross on group by order having limit offset as distinct union all exists in is like between case when then else end begin commit rollback transaction grant revoke with returning default unique check constraint if replace truncate desc asc"),
    constants: words("null true false"), types: words("int integer bigint smallint text varchar char boolean bool date timestamp timestamptz numeric decimal float real serial uuid json jsonb") },
  sh: { line: ["#"], hashNeedsSpace: true, vars: true, strings: ['"', "'"], rawSingle: true,
    keywords: words("if then else elif fi for while until do done case esac in function select time return break continue"),
    builtins: words("echo cd export set unset exit source read printf test local declare eval exec shift trap alias type command builtin readonly let wait kill pwd true false umask getopts"),
    constants: words(""), idChars: "-" },
};
LANGS.kt = LANGS.java; LANGS.cpp = LANGS.c; LANGS.ps1 = LANGS.sh;

// YAML: keys red, values green, numbers/booleans orange, comments grey.
function yamlRuns(src, C) {
  const runs = []; const push = (t, c) => { if (t) runs.push([t, c]); };
  let block = -1; // indentation of a "|" / ">" block scalar's key, while inside it
  src.split("\n").forEach((line, li) => {
    if (li) push("\n", C.text);
    const indent = /^\s*/.exec(line)[0].length;
    if (block >= 0) { if (!line.trim() || indent > block) { push(line, C.string); return; } block = -1; }
    if (/^\s*#/.test(line)) { push(line, C.comment); return; }
    if (/^(---|\.\.\.)\s*$/.test(line)) { push(line, C.punct); return; }
    let rest = line, m;
    if ((m = /^(\s*)((?:-\s+)*)/.exec(rest))) { push(m[1], C.text); push(m[2], C.punct); rest = rest.slice(m[0].length); }
    if ((m = /^("(?:[^"\\]|\\.)*"|'[^']*'|[^\s#'"{[][^#]*?)(\s*)(:)(?=\s|$)/.exec(rest))) {
      push(m[1], C.variable); push(m[2], C.text); push(":", C.punct); rest = rest.slice(m[0].length);
    }
    // value
    const cm = /(^|\s)#/.exec(rest); let comment = "";
    if (cm && !/^\s*["']/.test(rest)) { comment = rest.slice(cm.index + cm[1].length); rest = rest.slice(0, cm.index + cm[1].length); }
    const v = rest.trim(), lead = /^\s*/.exec(rest)[0], tail = rest.slice(lead.length + v.length);
    push(lead, C.text);
    if (/^[|>][-+0-9]*$/.test(v)) { push(v, C.keyword); block = indent + (line.slice(indent).startsWith("-") ? 0 : 0); }
    else if (/^(true|false|yes|no|on|off|null|~|True|False|Null|NULL)$/.test(v)) push(v, C.literal);
    else if (/^[-+]?(\d[\d_]*(\.\d+)?([eE][-+]?\d+)?|0x[0-9a-fA-F]+|\.inf|\.nan)$/.test(v)) push(v, C.number);
    else if (/^[&*][\w-]+/.test(v)) { const a = /^[&*][\w-]+/.exec(v)[0]; push(a, C.type); push(v.slice(a.length), C.string); }
    else if (/^!/.test(v)) { const t = /^!\S*/.exec(v)[0]; push(t, C.keyword); push(v.slice(t.length), C.string); }
    else if (/^[[{]/.test(v)) for (const r of jsonRuns(v, C)) runs.push(r[1] === C.variable ? [r[0], C.variable] : r);
    else push(v, C.string);
    push(tail, C.text); push(comment, C.comment);
  });
  return runs;
}

// TOML / INI / .editorconfig / .npmrc / .env / properties.
function iniRuns(src, C, toml) {
  const runs = []; const push = (t, c) => { if (t) runs.push([t, c]); };
  src.split("\n").forEach((line, li) => {
    if (li) push("\n", C.text);
    let m;
    if (/^\s*[#;]/.test(line)) { push(line, C.comment); return; }
    if ((m = /^(\s*)(\[\[?)([^\]]*)(\]\]?)(.*)$/.exec(line))) { push(m[1], C.text); push(m[2], C.punct); push(m[3], toml ? C.variable : C.func); push(m[4], C.punct); push(m[5], C.comment); return; }
    if ((m = /^(\s*)(export\s+)?([^=:\s]+(?:\s*\.\s*[^=:\s]+)*)(\s*)([=:])(.*)$/.exec(line))) {
      push(m[1], C.text); push(m[2], C.keyword); push(m[3], C.variable); push(m[4], C.text); push(m[5], C.punct);
      if (toml) { for (const r of jsonRuns(m[6], C)) runs.push(r[1] === C.variable || r[1] === C.literal ? [r[0], /^\s*(true|false)\s*$/.test(r[0]) ? C.literal : /^\d{4}-\d\d/.test(r[0]) ? C.number : r[1] === C.variable ? C.string : C.literal] : r); }
      else push(m[6], C.string);
      return;
    }
    push(line, C.text);
  });
  return runs;
}

// .gitignore and friends: comments grey, "!" negations purple.
function ignoreRuns(src, C) {
  return src.split("\n").flatMap((line, li) => {
    const out = li ? [["\n", C.text]] : [];
    if (/^\s*#/.test(line)) out.push([line, C.comment]);
    else if (line.startsWith("!")) out.push(["!", C.keyword], [line.slice(1), C.text]);
    else if (line) out.push([line, C.text]);
    return out;
  });
}

// Dockerfile: instructions blue (keyword.other.special-method), the rest as shell.
function dockerRuns(src, C) {
  const runs = [];
  let cont = false;
  src.split("\n").forEach((line, li) => {
    if (li) runs.push(["\n", C.text]);
    const m = /^(\s*)([A-Za-z]+)(\s.*|$)/.exec(line);
    if (!cont && /^\s*#/.test(line)) runs.push([line, C.comment]);
    else if (!cont && m && /^(FROM|RUN|CMD|LABEL|MAINTAINER|EXPOSE|ENV|ADD|COPY|ENTRYPOINT|VOLUME|USER|WORKDIR|ARG|ONBUILD|STOPSIGNAL|HEALTHCHECK|SHELL)$/i.test(m[2])) {
      runs.push([m[1], C.text], [m[2], C.func]);
      for (const r of codeRuns(m[3], C, { ...LANGS.sh, keywords: new Set([...LANGS.sh.keywords, "AS", "as"]) })) runs.push(r);
    } else for (const r of codeRuns(line, C, LANGS.sh)) runs.push(r);
    cont = /\\\s*$/.test(line);
  });
  return runs;
}

// Makefile: targets blue, $(VARS) red, recipes as shell.
function makeRuns(src, C) {
  const runs = [];
  src.split("\n").forEach((line, li) => {
    if (li) runs.push(["\n", C.text]);
    let m;
    if (/^\s*#/.test(line)) runs.push([line, C.comment]);
    else if (line.startsWith("\t")) for (const r of codeRuns(line, C, LANGS.sh)) runs.push(r);
    else if ((m = /^([\w.%/ -]+?)(\s*)(::?)(?!=)(.*)$/.exec(line))) { runs.push([m[1], C.func], [m[2], C.text], [m[3], C.punct]); for (const r of codeRuns(m[4], C, LANGS.sh)) runs.push(r); }
    else if ((m = /^(\s*)([\w.]+)(\s*)([:+?!]?=)(.*)$/.exec(line))) { runs.push([m[1], C.text], [m[2], C.variable], [m[3], C.text], [m[4], C.operator]); for (const r of codeRuns(m[5], C, LANGS.sh)) runs.push(r); }
    else for (const r of codeRuns(line, C, LANGS.sh)) runs.push(r);
  });
  return runs;
}

// "Key: value" files (Debian control, RPM .spec headers); RPM %sections and %{macros}.
function headerRuns(src, C, spec) {
  const runs = [];
  src.split("\n").forEach((line, li) => {
    if (li) runs.push(["\n", C.text]);
    let m;
    if (/^\s*#/.test(line)) runs.push([line, C.comment]);
    else if (spec && (m = /^(%\w+)(.*)$/.exec(line))) { runs.push([m[1], C.keyword]); macros(m[2]); }
    else if ((m = /^([A-Za-z][\w-]*(?:\([\w-]+\))?)(:)(.*)$/.exec(line))) { runs.push([m[1], C.variable], [m[2], C.punct]); macros(m[3]); }
    else if (spec) for (const r of codeRuns(line, C, { ...LANGS.sh, macros: true })) runs.push(r);
    else macros(line);
  });
  function macros(text) { for (const part of text.split(/(%\{[^}]*\}|%\w+)/)) if (part) runs.push([part, /^%/.test(part) ? C.type : C.text]); }
  return runs;
}

// REST client files (.rest / .http): methods purple, headers red/green, JSON bodies.
function restRuns(src, C) {
  const runs = [];
  let body = false;
  src.split("\n").forEach((line, li) => {
    if (li) runs.push(["\n", C.text]);
    let m;
    if (/^\s*(#|\/\/)/.test(line)) { runs.push([line, C.comment]); if (/^###/.test(line)) body = false; return; }
    if ((m = /^(GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS|TRACE|CONNECT)(\s+)(\S+)(.*)$/.exec(line))) { runs.push([m[1], C.keyword], [m[2], C.text], [m[3], C.func], [m[4], C.text]); body = false; return; }
    if ((m = /^(@[\w-]+)(\s*=\s*)(.*)$/.exec(line))) { runs.push([m[1], C.variable], [m[2], C.punct], [m[3], C.string]); return; }
    if (!body && (m = /^([\w-]+)(:)(.*)$/.exec(line))) { runs.push([m[1], C.variable], [m[2], C.punct], [m[3], C.string]); return; }
    if (!line.trim()) { body = true; return; }
    for (const r of jsonRuns(line, C)) runs.push(r);
  });
  return runs;
}

const EXT_LANG = {
  py: "py", pyw: "py", pyi: "py", go: "go", rs: "rs", java: "java", kt: "kt", kts: "kt", scala: "java", groovy: "java", gradle: "java",
  c: "c", h: "c", cc: "cpp", cpp: "cpp", cxx: "cpp", hpp: "cpp", hh: "cpp", m: "c", mm: "cpp", cs: "cs", php: "php", rb: "rb", rake: "rb", gemspec: "rb",
  swift: "swift", lua: "lua", sql: "sql", psql: "sql", sh: "sh", bash: "sh", zsh: "sh", fish: "sh", ksh: "sh", ps1: "sh", bats: "sh",
  yml: "yaml", yaml: "yaml", toml: "toml", ini: "ini", cfg: "ini", conf: "ini", properties: "ini", env: "ini", editorconfig: "ini", npmrc: "ini",
  yarnrc: "ini", gitconfig: "ini", gitattributes: "ignore", gitignore: "ignore", dockerignore: "ignore", prettierignore: "ignore", eslintignore: "ignore",
  npmignore: "ignore", gitmodules: "ini", nvmrc: "text", spec: "spec", rest: "rest", http: "rest", mk: "make", dockerfile: "docker",
  prettierrc: "json", babelrc: "json", eslintrc: "json", stylelintrc: "json", jshintrc: "json", swcrc: "json", lock: "json",
  vue: "html", svelte: "html", astro: "html", xml: "html", xsl: "html", plist: "html", csproj: "html",
};
const NAME_LANG = { dockerfile: "docker", containerfile: "docker", makefile: "make", gnumakefile: "make", control: "control",
  gemfile: "rb", rakefile: "rb", podfile: "rb", vagrantfile: "rb", jenkinsfile: "java", ".env": "ini", ".bashrc": "sh", ".zshrc": "sh", ".profile": "sh" };

/** The language key for a file, from its name and (for scripts without an extension) its first line. */
export function langOf(path, text = "") {
  const name = String(path).split(/[\\/]/).pop(), lower = name.toLowerCase();
  if (NAME_LANG[lower]) return NAME_LANG[lower];
  if (/^dockerfile\./.test(lower) || /\.dockerfile$/.test(lower)) return "docker";
  if (/^\.env(\.|$)/.test(lower)) return "ini";
  const dot = lower.lastIndexOf(".");
  const ext = dot >= 0 ? lower.slice(dot + 1) : "";
  if (JS_EXTS.has(ext) || CSS_EXTS.has(ext) || HTML_EXTS.has(ext) || JSON_EXTS.has(ext) || MD_EXTS.has(ext)) return ext;
  if (EXT_LANG[ext]) return EXT_LANG[ext];
  const first = text.slice(0, 200).split("\n")[0];
  if (/^#!.*\b(ba|z|k|da|fi)?sh\b/.test(first)) return "sh";
  if (/^#!.*\bpython/.test(first)) return "py";
  if (/^#!.*\b(node|deno|bun)\b/.test(first)) return "js";
  if (/^#!.*\bruby/.test(first)) return "rb";
  if (/-template$/.test(lower) && /^\s*(#|set -e|if |\w+=)/m.test(text.slice(0, 400))) return "sh";
  return "text";
}

/** Highlights more languages; plain text for anything else. */
export function highlightMore(text, lang, C) {
  if (LANGS[lang]) return toLines(codeRuns(text, C, LANGS[lang]));
  switch (lang) {
    case "yaml": return toLines(yamlRuns(text, C));
    case "toml": return toLines(iniRuns(text, C, true));
    case "ini": return toLines(iniRuns(text, C, false));
    case "ignore": return toLines(ignoreRuns(text, C));
    case "docker": return toLines(dockerRuns(text, C));
    case "make": return toLines(makeRuns(text, C));
    case "spec": return toLines(headerRuns(text, C, true));
    case "control": return toLines(headerRuns(text, C, false));
    case "rest": return toLines(restRuns(text, C));
  }
  return text.split("\n").map(l => l ? [[l, C.text]] : []);
}
