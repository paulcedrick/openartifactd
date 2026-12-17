import markdownit from "markdown-it";
import type { MarkdownIt, StateCore, Token } from "markdown-it";
import footnote from "markdown-it-footnote";
import hljs from "highlight.js/lib/common";

/**
 * Markdown artifacts (kind "markdown"): the .md file is stored exactly as published, and turned into a reading page
 * only when a browser opens it (app.tsx, serveContent). Agents downloading the file get the bytes they sent.
 */

export const isMarkdownPath = (path: string) => /\.(md|markdown)$/i.test(path);

/** The .md file a markdown artifact opens on: README.md or index.md at the top, else the shortest path. */
export function markdownEntry(paths: string[]): string | undefined {
  const md = paths.filter(isMarkdownPath);
  return md.find((p) => /^(readme|index)\.(md|markdown)$/i.test(p)) ?? md.sort((a, b) => a.length - b.length || a.localeCompare(b))[0];
}

export type FrontMatter = { data: [string, string][]; body: string };

/** A `---` block at the very top, read as simple `key: value` lines. Anything fancier stays as text in its value. */
export function frontMatter(md: string): FrontMatter {
  const m = /^\uFEFF?---[ \t]*\r?\n([\s\S]*?)\r?\n(?:---|\.\.\.)[ \t]*(?:\r?\n|$)/.exec(md);
  if (!m) return { data: [], body: md };
  const data: [string, string][] = [];
  for (const line of m[1]!.split(/\r?\n/)) {
    const kv = /^([A-Za-z0-9_][\w .-]{0,60}):\s*(.*)$/.exec(line);
    if (kv) data.push([kv[1]!.trim(), unquote(kv[2]!.trim())]);
    else if (data.length && line.trim()) data[data.length - 1]![1] += (data[data.length - 1]![1] ? " " : "") + line.trim().replace(/^-\s*/, "");
  }
  // Not front matter after all (a horizontal rule above some text): leave the file as it is.
  if (!data.length) return { data: [], body: md };
  return { data, body: md.slice(m[0].length) };
}
const unquote = (s: string) => (/^(["']).*\1$/.test(s) ? s.slice(1, -1) : s);
const field = (fm: FrontMatter, k: string) => fm.data.find(([key]) => key.toLowerCase() === k)?.[1]?.trim() || undefined;

/** The title: front matter's `title`, else the first level-1 heading, else nothing (the caller falls back to the file name). */
export function markdownTitle(md: string): string | undefined {
  const fm = frontMatter(md);
  const t = field(fm, "title");
  if (t) return t.slice(0, 200);
  const toks = mdi.parse(fm.body, {});
  const h1 = toks.findIndex((t: Token) => t.type === "heading_open" && t.tag === "h1");
  return h1 < 0 ? undefined : plain(toks[h1 + 1]!).slice(0, 200) || undefined;
}

/** Front matter's `description`, for the index cards' teaser (else the caller uses the first words). */
export function markdownDescription(md: string): string | undefined {
  const fm = frontMatter(md);
  return field(fm, "description") ?? field(fm, "summary");
}

// ---------- rendering ----------

const ALERTS: Record<string, string> = { note: "Note", tip: "Tip", important: "Important", warning: "Warning", caution: "Caution" };

const mdi: MarkdownIt = markdownit({
  // Same trust as an HTML page: the content host serves it sandboxed, on its own origin.
  html: true,
  linkify: true,
  highlight(code, lang) {
    const l = lang.toLowerCase();
    if (l && hljs.getLanguage(l)) {
      try {
        return `<pre class="code" data-lang="${esc(l)}"><code class="hljs language-${esc(l)}">${hljs.highlight(code, { language: l, ignoreIllegals: true }).value}</code></pre>`;
      } catch {}
    }
    return "";
  },
}).use(footnote);

// Fenced ```mermaid blocks become diagrams in the browser (the page loads the library only when it has one).
const fence = mdi.renderer.rules.fence!;
mdi.renderer.rules.fence = (tokens, idx, opts, env, self) => {
  const t = tokens[idx]!;
  if (t.info.trim().toLowerCase() === "mermaid") {
    if (env) (env as RenderEnv).mermaid = true;
    return `<pre class="mermaid">${esc(t.content)}</pre>\n`;
  }
  return fence(tokens, idx, opts, env, self);
};

// Headings get ids (for links and the contents list); task lists get checkboxes; > [!NOTE] blockquotes become callouts.
function oaRule(state: StateCore) {
  const env = state.env as RenderEnv;
  const used = new Map<string, number>();
  const toks = state.tokens;
  for (let i = 0; i < toks.length; i++) {
    const t = toks[i]!;
    if (t.type === "heading_open") {
      const text = plain(toks[i + 1]!);
      const base = slug(text) || "section";
      const n = used.get(base) ?? 0;
      used.set(base, n + 1);
      const id = n ? `${base}-${n}` : base;
      t.attrSet("id", id);
      (env.headings ??= []).push({ level: Number(t.tag.slice(1)), text, id });
    } else if (t.type === "list_item_open") {
      const inline = toks[i + 2];
      const first = inline?.type === "inline" ? inline.children?.[0] : undefined;
      const m = first?.type === "text" ? /^\[([ xX])\][ \t]+/.exec(first.content) : null;
      if (m && inline) {
        first!.content = first!.content.slice(m[0].length);
        inline.content = inline.content.slice(m[0].length);
        const box = new state.Token("html_inline", "", 0);
        box.content = `<input type="checkbox" disabled${m[1] === " " ? "" : " checked"}> `;
        inline.children!.unshift(box);
        t.attrJoin("class", "task");
      }
    } else if (t.type === "blockquote_open" && toks[i + 1]?.type === "paragraph_open") {
      const inline = toks[i + 2]!;
      const m = /^\[!(note|tip|important|warning|caution)\][ \t]*(?:\n|$)/i.exec(inline.content);
      if (!m) continue;
      const kind = m[1]!.toLowerCase();
      t.attrJoin("class", `alert alert-${kind}`);
      inline.content = inline.content.slice(m[0].length);
      // The marker is the first text child, up to the soft break after it.
      const kids = inline.children ?? [];
      const mk = kids.findIndex((k) => k.type === "text" && /^\[!/.test(k.content));
      if (mk >= 0) kids.splice(mk, kids[mk + 1]?.type === "softbreak" ? 2 : 1);
      const title = new state.Token("html_inline", "", 0);
      title.content = `<span class="alert-title">${ALERTS[kind]}</span>`;
      // An empty first paragraph (the marker alone on its line) keeps just the title.
      kids.unshift(title);
    }
  }
}
mdi.core.ruler.push("oa_markdown", oaRule);

/**
 * Markdown shown inside the app itself (project memory): raw HTML stays text, so nothing an agent wrote runs on the
 * app's own origin. Links to javascript: and the like are dropped, as markdown-it does by default.
 */
const inApp: MarkdownIt = markdownit({ html: false, linkify: true }).use(footnote);
inApp.core.ruler.push("oa_markdown", oaRule);

/** A Markdown file's body (front matter left out) as HTML that is safe to put into the app's own pages. */
export function markdownInApp(md: string): string {
  return inApp.render(frontMatter(md).body, {});
}

type RenderEnv = { headings?: { level: number; text: string; id: string }[]; mermaid?: boolean };

/** The article's HTML alone: for search text and the teaser on index cards. */
export function markdownArticle(md: string): { html: string; env: RenderEnv } {
  const env: RenderEnv = {};
  const html = mdi.render(frontMatter(md).body, env);
  return { html, env };
}

/** The reading page a browser gets for a markdown artifact's file. */
export function renderMarkdownPage(md: string, opts: { title: string }): string {
  const fm = frontMatter(md);
  const { html, env } = markdownArticle(md);
  const heads = (env.headings ?? []).filter((h) => h.level === 2 || h.level === 3);
  const toc = heads.length >= 3;
  const props = fm.data.filter(([k]) => k.toLowerCase() !== "title");
  const meta = props.length
    ? `<dl class="md-props">${props.map(([k, v]) => `<dt>${esc(k)}</dt><dd>${esc(v)}</dd>`).join("")}</dl>\n`
    : "";
  // A title in the front matter and none in the text: show it as the page's heading.
  const fmTitle = field(fm, "title");
  const h1 = fmTitle && !(env.headings ?? []).some((h) => h.level === 1) ? `<h1>${esc(fmTitle)}</h1>\n` : "";
  const nav = toc
    ? `<nav class="md-toc" aria-label="On this page"><p>On this page</p><ol>${heads
        .map((h) => `<li class="l${h.level}"><a href="#${esc(h.id)}">${esc(h.text)}</a></li>`)
        .join("")}</ol></nav>`
    : "";
  return (
    `<!doctype html>\n<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">` +
    `<meta name="color-scheme" content="light dark"><title>${esc(opts.title)}</title>\n<style>${CSS}</style></head>\n` +
    `<body><div class="md-wrap${toc ? " has-toc" : ""}">${nav}<article class="md-body">\n${h1}${meta}${html}</article></div>\n` +
    `<script>${JS}</script>` +
    (env.mermaid ? `\n<script src="/_md/mermaid.js" onload="oaMermaid()"></script>` : "") +
    `\n</body></html>\n`
  );
}

/** The fonts the reading page asks the content host for (/_md/<name>), from the app's own @fontsource packages. */
export const MD_FONTS: Record<string, string> = {
  "plex-sans-400.woff2": "@fontsource/ibm-plex-sans/files/ibm-plex-sans-latin-400-normal.woff2",
  "plex-sans-400i.woff2": "@fontsource/ibm-plex-sans/files/ibm-plex-sans-latin-400-italic.woff2",
  "plex-sans-600.woff2": "@fontsource/ibm-plex-sans/files/ibm-plex-sans-latin-600-normal.woff2",
  "plex-mono-400.woff2": "@fontsource/ibm-plex-mono/files/ibm-plex-mono-latin-400-normal.woff2",
};

// ---------- helpers ----------

function plain(inline: Token): string {
  return (inline.children ?? [])
    .map((c) => (c.type === "text" || c.type === "code_inline" ? c.content : c.type === "image" ? plain(c) : ""))
    .join("")
    .trim();
}

function slug(s: string): string {
  return s
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^\p{L}\p{N}\s-]/gu, "")
    .trim()
    .replace(/\s+/g, "-")
    .slice(0, 80);
}

const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

// ---------- the page's look (Pine) and its few lines of script ----------

const CSS = `
@font-face{font-family:"IBM Plex Sans";font-weight:400;font-style:normal;font-display:swap;src:url(/_md/plex-sans-400.woff2) format("woff2")}
@font-face{font-family:"IBM Plex Sans";font-weight:400;font-style:italic;font-display:swap;src:url(/_md/plex-sans-400i.woff2) format("woff2")}
@font-face{font-family:"IBM Plex Sans";font-weight:600 700;font-style:normal;font-display:swap;src:url(/_md/plex-sans-600.woff2) format("woff2")}
@font-face{font-family:"IBM Plex Mono";font-weight:400;font-style:normal;font-display:swap;src:url(/_md/plex-mono-400.woff2) format("woff2")}
:root{--bg:#fff;--ink:#101a16;--muted:#5d6c65;--line:#dfe6e2;--well:#f3f6f4;--accent:#0b5d55;--accent-soft:#e6f2ef;--code:#f3f6f4;
--note:#2563eb;--tip:#15803d;--important:#7c3aed;--warning:#b45309;--caution:#c0392b;color-scheme:light}
:root.dark{--bg:#111a18;--ink:#e6eeea;--muted:#8b9b94;--line:#20302b;--well:#0f1715;--accent:#3fbfae;--accent-soft:#16302b;--code:#0c1311;
--note:#60a5fa;--tip:#4ade80;--important:#a78bfa;--warning:#fbbf24;--caution:#f2736a;color-scheme:dark}
@media (prefers-color-scheme:dark){:root:not(.light){--bg:#111a18;--ink:#e6eeea;--muted:#8b9b94;--line:#20302b;--well:#0f1715;--accent:#3fbfae;--accent-soft:#16302b;--code:#0c1311;
--note:#60a5fa;--tip:#4ade80;--important:#a78bfa;--warning:#fbbf24;--caution:#f2736a;color-scheme:dark}}
*{box-sizing:border-box}
html{-webkit-text-size-adjust:100%;scroll-padding-top:24px}
body{margin:0;background:var(--bg);color:var(--ink);font:16px/1.7 "IBM Plex Sans",ui-sans-serif,system-ui,sans-serif;-webkit-font-smoothing:antialiased}
.md-wrap{max-width:760px;margin:0 auto;padding:56px 28px 30vh}
.md-wrap.has-toc{max-width:1060px;display:grid;grid-template-columns:minmax(0,760px) 220px;gap:56px;justify-content:center}
.md-wrap.has-toc .md-body{grid-row:1;grid-column:1}
.md-toc{grid-column:2;position:sticky;top:56px;align-self:start;max-height:calc(100vh - 80px);overflow:auto;font-size:13px;line-height:1.45}
.md-toc p{margin:0 0 10px;font-size:11.5px;font-weight:600;letter-spacing:.06em;text-transform:uppercase;color:var(--muted)}
.md-toc ol{list-style:none;margin:0;padding:0;border-left:1px solid var(--line)}
.md-toc li{margin:0}
.md-toc a{display:block;padding:4px 0 4px 12px;margin-left:-1px;border-left:2px solid transparent;color:var(--muted);text-decoration:none}
.md-toc li.l3 a{padding-left:24px}
.md-toc a:hover{color:var(--ink)}
.md-toc a.on{color:var(--accent);border-left-color:var(--accent);font-weight:600}
@media (max-width:1000px){.md-wrap.has-toc{display:block;max-width:760px}.md-toc{display:none}}
@media (max-width:600px){.md-wrap{padding:28px 18px 30vh}body{font-size:15.5px}}
.md-body>:first-child{margin-top:0}
h1,h2,h3,h4,h5,h6{font-weight:600;line-height:1.25;margin:2em 0 .6em;letter-spacing:-.01em;position:relative}
h1{font-size:2.05em;margin-top:0;letter-spacing:-.02em}
h2{font-size:1.45em;padding-bottom:.35em;border-bottom:1px solid var(--line)}
h3{font-size:1.2em}h4{font-size:1.05em}h5,h6{font-size:.95em;color:var(--muted)}
h1:hover .anchor,h2:hover .anchor,h3:hover .anchor,h4:hover .anchor{opacity:1}
.anchor{position:absolute;left:-1.1em;padding-right:.3em;color:var(--muted);text-decoration:none;opacity:0;font-weight:400}
p,ul,ol,dl,table,pre,blockquote,.alert,figure{margin:0 0 1.1em}
a{color:var(--accent);text-underline-offset:3px;text-decoration-thickness:1px}
a:hover{text-decoration-thickness:2px}
strong{font-weight:600}
ul,ol{padding-left:1.6em}
li{margin:.25em 0}li>p{margin:.4em 0}
li::marker{color:var(--muted)}
li.task{list-style:none;margin-left:-1.4em}
li.task input{appearance:none;-webkit-appearance:none;margin:0 .55em 0 0;vertical-align:-2px;width:15px;height:15px;border:1.5px solid var(--muted);border-radius:4px;background:var(--bg)}
li.task input:checked{border-color:var(--accent);background:var(--accent) url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 16 16' fill='none' stroke='white' stroke-width='2.4' stroke-linecap='round' stroke-linejoin='round'%3E%3Cpath d='M3.5 8.5l3 3 6-7'/%3E%3C/svg%3E") center/12px no-repeat}
li.task:has(input:checked){color:var(--muted)}
hr{border:0;border-top:1px solid var(--line);margin:2.2em 0}
img{max-width:100%;height:auto;border-radius:6px}
blockquote{margin-left:0;padding:.1em 1.1em;border-left:3px solid var(--line);color:var(--muted)}
blockquote>:last-child{margin-bottom:0}
.alert{padding:.75em 1em;border:1px solid var(--line);border-left:3px solid var(--c);border-radius:6px;background:var(--well);color:var(--ink)}
.alert>:last-child{margin-bottom:0}
.alert-title{display:block;font-weight:600;color:var(--c);font-size:.9em;margin-bottom:.15em}
.alert-note{--c:var(--note)}.alert-tip{--c:var(--tip)}.alert-important{--c:var(--important)}.alert-warning{--c:var(--warning)}.alert-caution{--c:var(--caution)}
code,kbd,pre{font-family:"IBM Plex Mono",ui-monospace,SFMono-Regular,Menlo,monospace;font-size:.88em}
:not(pre)>code{background:var(--code);border:1px solid var(--line);border-radius:4px;padding:.1em .35em}
kbd{border:1px solid var(--line);border-bottom-width:2px;border-radius:4px;padding:.05em .4em;background:var(--well)}
pre{background:var(--code);border:1px solid var(--line);border-radius:8px;padding:14px 16px;overflow:auto;line-height:1.55;font-size:.85em;position:relative}
pre code{font-size:inherit;background:none;border:0;padding:0}
pre.code[data-lang]{padding-top:28px}
pre.code[data-lang]::before{content:attr(data-lang);position:absolute;top:7px;left:16px;font-size:11px;color:var(--muted);letter-spacing:.04em}
pre.mermaid{background:none;border:0;padding:0;text-align:center;font-family:inherit;overflow-x:auto}
pre.mermaid.wide{border:1px solid var(--line);border-radius:8px;padding:14px;text-align:left}
pre.mermaid:not([data-processed]){white-space:pre-wrap;background:var(--code);border:1px solid var(--line);padding:14px 16px;text-align:left;font-family:"IBM Plex Mono",monospace;color:var(--muted)}
table{border-collapse:collapse;display:block;overflow:auto;max-width:100%;font-size:.94em;font-variant-numeric:tabular-nums}
th,td{border:1px solid var(--line);padding:7px 12px;text-align:left;vertical-align:top}
th{background:var(--well);font-weight:600}
tr:nth-child(2n) td{background:color-mix(in srgb,var(--well) 55%,transparent)}
.md-props{display:grid;grid-template-columns:max-content 1fr;gap:4px 18px;font-size:13.5px;padding:12px 14px;border:1px solid var(--line);border-radius:8px;background:var(--well);margin:0 0 2em}
.md-props dt{color:var(--muted)}.md-props dd{margin:0;overflow-wrap:anywhere}
.footnotes{font-size:.9em;color:var(--muted)}
.footnotes-sep{margin-top:3em}
sup.footnote-ref a{text-decoration:none}
.hljs-comment,.hljs-quote{color:#6b7c74;font-style:italic}
.hljs-keyword,.hljs-selector-tag,.hljs-literal,.hljs-built_in,.hljs-type{color:#0b5d55}
.hljs-string,.hljs-regexp,.hljs-addition,.hljs-attribute,.hljs-template-tag{color:#9a4b12}
.hljs-number,.hljs-symbol,.hljs-bullet,.hljs-variable,.hljs-template-variable{color:#7c3aed}
.hljs-title,.hljs-section,.hljs-name,.hljs-selector-id,.hljs-selector-class{color:#1d4ed8}
.hljs-attr,.hljs-property,.hljs-params,.hljs-meta{color:#0f766e}
.hljs-deletion{color:#c0392b}.hljs-emphasis{font-style:italic}.hljs-strong{font-weight:600}
:root.dark .hljs-keyword,:root.dark .hljs-selector-tag,:root.dark .hljs-literal,:root.dark .hljs-built_in,:root.dark .hljs-type{color:#3fbfae}
:root.dark .hljs-string,:root.dark .hljs-regexp,:root.dark .hljs-addition,:root.dark .hljs-attribute,:root.dark .hljs-template-tag{color:#f0b37e}
:root.dark .hljs-number,:root.dark .hljs-symbol,:root.dark .hljs-bullet,:root.dark .hljs-variable,:root.dark .hljs-template-variable{color:#c4a5ff}
:root.dark .hljs-title,:root.dark .hljs-section,:root.dark .hljs-name,:root.dark .hljs-selector-id,:root.dark .hljs-selector-class{color:#8ab4ff}
:root.dark .hljs-attr,:root.dark .hljs-property,:root.dark .hljs-params,:root.dark .hljs-meta{color:#7dd3c4}
@media (prefers-color-scheme:dark){
:root:not(.light) .hljs-keyword,:root:not(.light) .hljs-selector-tag,:root:not(.light) .hljs-literal,:root:not(.light) .hljs-built_in,:root:not(.light) .hljs-type{color:#3fbfae}
:root:not(.light) .hljs-string,:root:not(.light) .hljs-regexp,:root:not(.light) .hljs-addition,:root:not(.light) .hljs-attribute,:root:not(.light) .hljs-template-tag{color:#f0b37e}
:root:not(.light) .hljs-number,:root:not(.light) .hljs-symbol,:root:not(.light) .hljs-bullet,:root:not(.light) .hljs-variable,:root:not(.light) .hljs-template-variable{color:#c4a5ff}
:root:not(.light) .hljs-title,:root:not(.light) .hljs-section,:root:not(.light) .hljs-name,:root:not(.light) .hljs-selector-id,:root:not(.light) .hljs-selector-class{color:#8ab4ff}
:root:not(.light) .hljs-attr,:root:not(.light) .hljs-property,:root:not(.light) .hljs-params,:root:not(.light) .hljs-meta{color:#7dd3c4}}
@media print{.md-toc{display:none}.md-wrap,.md-wrap.has-toc{display:block;padding:0;max-width:none}pre{white-space:pre-wrap}}
`.replace(/\n/g, "");

const JS = `
(function(){
  var root=document.documentElement;
  function dark(){return root.classList.contains("dark")||(!root.classList.contains("light")&&matchMedia("(prefers-color-scheme: dark)").matches)}
  // The viewer tells the page which theme the app is in; opened on its own, the page follows the system.
  addEventListener("message",function(e){var d=e.data;if(!d||d.type!=="oa-theme"||e.source!==parent)return;
    root.classList.toggle("dark",d.theme==="dark");root.classList.toggle("light",d.theme==="light");if(window.oaMermaid&&window.mermaid)oaMermaid(true)});
  if(parent!==window)parent.postMessage({type:"oa-md-ready"},"*");
  document.querySelectorAll(".md-body h1[id],.md-body h2[id],.md-body h3[id],.md-body h4[id]").forEach(function(h){
    var a=document.createElement("a");a.className="anchor";a.href="#"+h.id;a.setAttribute("aria-hidden","true");a.textContent="#";h.prepend(a)});
  var links=[].slice.call(document.querySelectorAll(".md-toc a"));
  if(links.length&&"IntersectionObserver" in window){
    var heads=links.map(function(a){return document.getElementById(decodeURIComponent(a.hash.slice(1)))}),seen={};
    var io=new IntersectionObserver(function(es){es.forEach(function(e){seen[e.target.id]=e.isIntersecting});
      var on=heads.findIndex(function(h){return h&&seen[h.id]});if(on<0)return;
      links.forEach(function(a,i){a.classList.toggle("on",i===on)})},{rootMargin:"0px 0px -60% 0px"});
    heads.forEach(function(h){h&&io.observe(h)})}
  window.oaMermaid=function(again){
    var m=window.mermaid;if(!m)return;
    var els=document.querySelectorAll("pre.mermaid");
    els.forEach(function(el){if(!el.dataset.src)el.dataset.src=el.textContent;if(again){el.removeAttribute("data-processed");el.textContent=el.dataset.src}});
    var d=dark();
    m.initialize({startOnLoad:false,securityLevel:"strict",theme:"base",fontFamily:"IBM Plex Sans, system-ui, sans-serif",
      themeVariables:d?{darkMode:true,background:"#111a18",primaryColor:"#16302b",primaryBorderColor:"#3fbfae",primaryTextColor:"#e6eeea",lineColor:"#8b9b94",secondaryColor:"#17221f",tertiaryColor:"#0f1715",textColor:"#e6eeea",fontSize:"15px"}
        :{background:"#ffffff",primaryColor:"#e6f2ef",primaryBorderColor:"#0b5d55",primaryTextColor:"#101a16",lineColor:"#5d6c65",secondaryColor:"#eff3f1",tertiaryColor:"#f3f6f4",textColor:"#101a16",fontSize:"15px"}});
    // A wide diagram squeezed into the column gets unreadably small: show it at its own size and let it scroll.
    m.run({nodes:els}).then(function(){els.forEach(function(el){var svg=el.querySelector("svg");if(!svg||!svg.viewBox||!svg.viewBox.baseVal)return;
      var w=svg.viewBox.baseVal.width;if(w>el.clientWidth*1.15){svg.style.maxWidth="none";svg.setAttribute("width",String(Math.min(w,el.clientWidth*1.8)));el.classList.add("wide")}})}).catch(function(){})};
})();
`.trim();
