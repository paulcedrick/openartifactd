// What the content host adds to a deck when a browser opens it: the built-in theme (two looks, ten layouts) and a
// small runtime that lays the slides on a 1920x1080 stage, draws bar charts from data tables, adds footers, and
// talks to the viewer around it with postMessage. The viewer (app origin) owns the slide number and the keys;
// opened on its own, the deck moves with the arrow keys too. Agents downloading the file get it as stored.

import { TEXT_BLOCKS } from "./decks.ts";

// Every theme rule sits in :where(), so the deck's own CSS wins without fighting specificity. Only the stage
// geometry and which slide shows are !important: a deck's CSS can't break presenting.
const S = ":where(section[data-id])";

export const DECK_CSS = `
:root, [data-theme="paper"] {
  --d-bg: #ffffff; --d-ink: #15171b; --d-muted: #5a616c; --d-line: #e1e4e8; --d-surface: #f4f5f6;
  --d-accent: #0f766e; --d-accent-ink: #ffffff; --d-soft: #e3f3f0;
  --d-font: system-ui, -apple-system, "Segoe UI", Roboto, Helvetica, Arial, sans-serif;
  --d-mono: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
  --d-letterbox: #d9dcdf;
}
[data-theme="ink"] {
  --d-bg: #121417; --d-ink: #eef0f3; --d-muted: #a2a9b4; --d-line: #2c3139; --d-surface: #1b1e23;
  --d-accent: #4fd1bf; --d-accent-ink: #0c1615; --d-soft: #163330; --d-letterbox: #000000;
}
:where(*, *::before, *::after) { box-sizing: border-box; }
:where(html, body) { margin: 0; }
:where(body) { font-family: var(--d-font); -webkit-font-smoothing: antialiased; }
${S} { padding: 112px 136px 128px; display: flex; flex-direction: column; background: var(--d-bg); color: var(--d-ink); font-family: var(--d-font); }
:where(aside.notes) { display: none !important; }
${S} :where(h1) { font-size: 124px; line-height: 1.04; font-weight: 700; letter-spacing: -0.02em; margin: 0 0 36px; max-width: 1500px; }
${S} :where(h2) { font-size: 76px; line-height: 1.08; font-weight: 700; letter-spacing: -0.01em; margin: 0 0 56px; max-width: 1560px; }
${S} :where(h3) { font-size: 46px; line-height: 1.2; font-weight: 650; margin: 0 0 24px; }
${S} :where(p, li, td, th, figcaption, blockquote) { font-size: 40px; line-height: 1.45; }
${S} :where(p) { margin: 0 0 24px; max-width: 1400px; }
${S} :where(a) { color: var(--d-accent); }
${S} :where(code, pre) { font-family: var(--d-mono); }
${S} :where(pre) { font-size: 30px; line-height: 1.5; background: var(--d-surface); border: 2px solid var(--d-line); border-radius: 20px; padding: 36px 44px; margin: 0; overflow: hidden; white-space: pre-wrap; }
${S} :where(blockquote) { margin: 0; padding-left: 48px; border-left: 8px solid var(--d-accent); font-size: 52px; }
${S} :where(img, svg, video) { max-width: 100%; }
${S} :where(.muted) { color: var(--d-muted); }
:where(.deck-foot) { position: absolute; left: 136px; right: 136px; bottom: 44px; display: flex; justify-content: space-between; gap: 40px; font-size: 26px; color: var(--d-muted); font-variant-numeric: tabular-nums; font-family: var(--d-font); }
:where(.deck-foot span:first-child) { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }

:where(section[data-layout="title"]) { justify-content: center; background: var(--d-soft); }
:where(section[data-layout="title"]) :where(.sub) { font-size: 48px; color: var(--d-muted); max-width: 1300px; }
:where(section[data-layout="title"]) :where(.by) { position: absolute; left: 136px; bottom: 96px; font-size: 32px; color: var(--d-muted); margin: 0; }
:where(section[data-layout="section"]) { justify-content: center; background: var(--d-accent); color: var(--d-accent-ink); }
:where(section[data-layout="section"]) :where(h2) { font-size: 120px; margin-bottom: 28px; }
:where(section[data-layout="section"]) :where(p) { font-size: 44px; opacity: 0.85; }
:where(section[data-layout="statement"]) { justify-content: center; }
:where(section[data-layout="statement"]) :where(.big) { font-size: 320px; line-height: 0.9; font-weight: 750; letter-spacing: -0.04em; color: var(--d-accent); margin: 0 0 40px; font-variant-numeric: tabular-nums; }
:where(section[data-layout="statement"]) :where(p) { font-size: 52px; max-width: 1300px; }
:where(section[data-layout="statement"]) :where(.src) { font-size: 28px; color: var(--d-muted); }
${S} :where(ul) { list-style: none; padding: 0; margin: 0; max-width: 1500px; }
${S} :where(ul > li) { position: relative; padding-left: 64px; margin: 0 0 30px; }
${S} :where(ul > li)::before { content: ""; position: absolute; left: 4px; top: 22px; width: 18px; height: 18px; border-radius: 4px; background: var(--d-accent); }
${S} :where(li strong) { font-weight: 650; }
${S} :where(.cols) { display: grid; grid-template-columns: 1fr 1fr; gap: 96px; min-height: 0; }
${S} :where(.cols > div) { background: var(--d-surface); border: 2px solid var(--d-line); border-radius: 24px; padding: 56px 60px; }
${S} :where(.cols li) { font-size: 36px; margin-bottom: 22px; padding-left: 52px; }
${S} :where(.cols li)::before { top: 18px; width: 16px; height: 16px; }
${S} :where(figure) { margin: 0; flex: 1; min-height: 0; display: flex; flex-direction: column; }
${S} :where(figure .plot) { flex: 1; min-height: 0; }
${S} :where(figure .plot svg) { width: 100%; height: 100%; display: block; }
${S} :where(figure table.data) { display: none; }
${S} :where(figcaption) { font-size: 28px; color: var(--d-muted); margin-top: 20px; }
${S} :where(.art) { flex: 1; min-height: 0; display: flex; align-items: center; justify-content: center; }
${S} :where(.art svg, .art img) { width: 100%; height: 100%; object-fit: contain; }
${S} :where(table.grid) { border-collapse: collapse; width: 100%; max-width: 1650px; }
${S} :where(table.grid th) { text-align: left; font-size: 30px; font-weight: 600; color: var(--d-muted); padding: 0 24px 18px 0; border-bottom: 3px solid var(--d-line); }
${S} :where(table.grid td) { font-size: 36px; padding: 22px 24px 22px 0; border-bottom: 2px solid var(--d-line); vertical-align: top; }
${S} :where(table.grid td.yes) { color: var(--d-accent); font-weight: 650; }
${S} :where(ol.steps) { list-style: none; padding: 0; margin: 40px 0 0; display: grid; grid-auto-flow: column; grid-auto-columns: 1fr; gap: 64px; counter-reset: s; }
${S} :where(ol.steps > li) { counter-increment: s; position: relative; padding-top: 128px; font-size: 34px; line-height: 1.4; color: var(--d-muted); }
${S} :where(ol.steps > li)::before { content: counter(s); position: absolute; left: 0; top: 0; width: 88px; height: 88px; border-radius: 50%; background: var(--d-accent); color: var(--d-accent-ink); font-size: 44px; font-weight: 700; display: grid; place-items: center; }
${S} :where(ol.steps > li)::after { content: ""; position: absolute; left: 104px; right: -48px; top: 43px; height: 3px; background: var(--d-line); }
${S} :where(ol.steps > li:last-child)::after { display: none; }
${S} :where(ol.steps b) { display: block; color: var(--d-ink); font-size: 44px; margin-bottom: 14px; }
:where(section[data-layout="closing"]) { justify-content: center; align-items: flex-start; }
:where(section[data-layout="closing"]) :where(h2) { font-size: 104px; }
${S} :where(.pill) { display: inline-block; font-size: 34px; padding: 14px 32px; border-radius: 999px; border: 3px solid var(--d-accent); color: var(--d-accent); font-weight: 600; margin-right: 20px; }

html.deck-editing [data-deck-edit] { cursor: text; outline: 3px dashed transparent; outline-offset: 10px; border-radius: 6px; transition: outline-color 0.12s; }
html.deck-editing [data-deck-edit]:hover { outline-color: color-mix(in srgb, currentColor 40%, transparent); }
html.deck-editing [data-deck-edit]:focus { outline: 4px solid color-mix(in srgb, currentColor 75%, transparent); }
html.deck-editing [data-deck-edit]:empty::after { content: "Type here"; color: var(--d-muted); opacity: 0.6; }

html.deck-run { -webkit-print-color-adjust: exact; print-color-adjust: exact; }
html.deck-run section[data-id] { position: absolute !important; left: 0 !important; top: 0 !important; width: 1920px !important; height: 1080px !important; margin: 0 !important; overflow: hidden !important; }
@media screen {
  html.deck-run:not(.deck-all), html.deck-run:not(.deck-all) body { height: 100%; overflow: hidden; background: var(--d-letterbox); }
  html.deck-run #deck-stage { position: absolute; left: 0; top: 0; width: 1920px; height: 1080px; transform-origin: 0 0; }
  html.deck-run:not(.deck-all) section[data-id]:not(.deck-on) { display: none !important; }
  html.deck-all, html.deck-all body { background: var(--d-letterbox); }
  html.deck-all #deck-stage { position: static; width: auto; height: auto; transform: none; padding: 8px; display: flex; flex-direction: column; gap: 8px; }
  html.deck-all .deck-wrap { position: relative; overflow: hidden; border-radius: 6px; cursor: pointer; }
  html.deck-all .deck-wrap section[data-id] { transform-origin: 0 0; }
  html.deck-all .deck-pn { position: absolute; right: 6px; bottom: 4px; padding: 2px 5px; border-radius: 4px; background: var(--d-surface); font: 11px/1 var(--d-font); color: var(--d-muted); }
  html.deck-all .deck-note { font: 14px/1.45 var(--d-font); color: var(--d-ink); background: var(--d-surface); border: 1px solid var(--d-line); border-radius: 6px; padding: 8px 10px; margin: -2px 0 6px; white-space: pre-wrap; }
}
@media print {
  @page { size: 1920px 1080px; margin: 0; }
  html.deck-run, html.deck-run body { height: auto !important; overflow: visible !important; background: none !important; }
  html.deck-run #deck-stage { position: static !important; transform: none !important; width: 1920px !important; padding: 0 !important; display: block !important; }
  html.deck-run .deck-wrap { height: auto !important; overflow: visible !important; border-radius: 0 !important; }
  html.deck-run .deck-pn, html.deck-run .deck-note { display: none !important; }
  html.deck-run section[data-id] { position: relative !important; transform: none !important; break-after: page; page-break-after: always; }
  html.deck-run section[data-id]:last-of-type { break-after: auto; page-break-after: auto; }
}
`.trim();

// Plain ES2017, no imports: it runs inside the deck's own page, sealed or not.
export const DECK_JS = `
(function () {
  "use strict";
  var qs = new URLSearchParams(location.search);
  var root = document.documentElement;
  var slides = Array.prototype.slice.call(document.querySelectorAll("body > section"));
  if (!slides.length) return;
  var embedded = window.parent !== window;
  var all = qs.has("all"), thumb = qs.has("thumb");
  var count = slides.length;
  var n = Math.max(1, Math.min(count, parseInt(qs.get("slide") || "1", 10) || 1));
  root.classList.add("deck-run");
  if (all) root.classList.add("deck-all");

  var stage = document.createElement("div");
  stage.id = "deck-stage";
  document.body.insertBefore(stage, slides[0]);

  var title = document.title;
  slides.forEach(function (s, i) {
    var layout = s.getAttribute("data-layout") || "";
    var off = root.getAttribute("data-footer") === "off" || s.getAttribute("data-footer") === "off";
    if (!off && layout !== "title" && layout !== "section") {
      var f = document.createElement("footer");
      f.className = "deck-foot";
      var a = document.createElement("span"); a.textContent = title;
      var b = document.createElement("span"); b.textContent = (i + 1) + " / " + count;
      f.appendChild(a); f.appendChild(b); s.appendChild(f);
    }
  });

  // Bar charts from the slide's data table: <figure data-chart="bar"><table class="data"> rows of th label, td value.
  var NS = "http://www.w3.org/2000/svg";
  function el(name, attrs, text) {
    var e = document.createElementNS(NS, name);
    for (var k in attrs) e.setAttribute(k, attrs[k]);
    if (text !== undefined) e.textContent = text;
    return e;
  }
  slides.forEach(function (s) {
    s.querySelectorAll('figure[data-chart="bar"]').forEach(function (fig) {
      var rows = Array.prototype.slice.call(fig.querySelectorAll("table.data tr")).map(function (tr) {
        var th = tr.querySelector("th"), td = tr.querySelector("td");
        return th && td ? { label: th.textContent.trim(), value: parseFloat(td.textContent.replace(/[^0-9.\\-]/g, "")) || 0, text: td.textContent.trim() } : null;
      }).filter(Boolean);
      if (!rows.length) return;
      var plot = fig.querySelector(".plot");
      if (!plot) { plot = document.createElement("div"); plot.className = "plot"; fig.insertBefore(plot, fig.querySelector("figcaption")); }
      var W = 1640, H = 560, top = 60, bottom = 70, gap = Math.max(12, 280 / rows.length);
      var max = Math.max.apply(null, rows.map(function (r) { return r.value; }).concat([0])) || 1;
      var bw = (W - gap * (rows.length - 1)) / rows.length;
      var svg = el("svg", { viewBox: "0 0 " + W + " " + H, role: "img", "aria-label": rows.map(function (r) { return r.label + ": " + r.text; }).join(", ") });
      svg.appendChild(el("line", { x1: 0, x2: W, y1: H - bottom, y2: H - bottom, stroke: "var(--d-line)", "stroke-width": 3 }));
      rows.forEach(function (r, i) {
        var h = Math.max(0, (H - top - bottom) * (r.value / max));
        var x = i * (bw + gap), y = H - bottom - h;
        svg.appendChild(el("rect", { x: x, y: y, width: bw, height: h, rx: 8, fill: r.value === max ? "var(--d-accent)" : "var(--d-line)" }));
        svg.appendChild(el("text", { x: x + bw / 2, y: y - 16, "text-anchor": "middle", "font-size": 38, "font-weight": 700, fill: "var(--d-ink)" }, r.text));
        svg.appendChild(el("text", { x: x + bw / 2, y: H - 20, "text-anchor": "middle", "font-size": 32, fill: "var(--d-muted)" }, r.label));
      });
      plot.appendChild(svg);
    });
  });

  function metaOf(s) {
    var h = s.querySelector("h1, h2");
    var notes = Array.prototype.slice.call(s.querySelectorAll("aside.notes")).map(function (x) { return x.textContent.trim(); }).join("\\n\\n");
    var text = (s.getAttribute("data-title") || (h ? h.textContent : "") || s.textContent.replace(notes, "")).replace(/\\s+/g, " ").trim();
    return { id: s.getAttribute("data-id") || "", title: text.slice(0, 120) || "Slide", notes: notes, layout: s.getAttribute("data-layout") || "free" };
  }
  var meta = slides.map(metaOf);

  function send(msg) { if (embedded) { msg.deck = 1; window.parent.postMessage(msg, "*"); } }

  if (all) {
    // Reading on a phone: every slide stacked and scaled to the width, notes under each.
    slides.forEach(function (s, i) {
      var wrap = document.createElement("div"); wrap.className = "deck-wrap";
      wrap.appendChild(s);
      // Slides without a footer (title, section, or footers off) get their number here; the rest already show it.
      if (!s.querySelector(".deck-foot")) {
        var pn = document.createElement("span"); pn.className = "deck-pn"; pn.textContent = (i + 1) + " / " + count;
        wrap.appendChild(pn);
      }
      stage.appendChild(wrap);
      if (meta[i].notes && qs.has("notes")) {
        var nt = document.createElement("div"); nt.className = "deck-note"; nt.textContent = meta[i].notes;
        stage.appendChild(nt);
      }
      wrap.addEventListener("click", function () { send({ type: "open", n: i + 1 }); });
    });
    var fitAll = function () {
      var k = (stage.clientWidth - 16) / 1920;
      stage.querySelectorAll(".deck-wrap").forEach(function (w) {
        w.style.height = Math.round(1080 * k) + "px";
        w.querySelector("section").style.transform = "scale(" + k + ")";
      });
    };
    addEventListener("resize", fitAll); fitAll();
  } else {
    slides.forEach(function (s) { stage.appendChild(s); });
    var fit = function () {
      var k = Math.min(innerWidth / 1920, innerHeight / 1080);
      stage.style.transform = "translate(" + (innerWidth - 1920 * k) / 2 + "px," + (innerHeight - 1080 * k) / 2 + "px) scale(" + k + ")";
    };
    addEventListener("resize", fit); fit();
  }

  function show(k) {
    // Text being typed on the slide that goes away is saved first.
    if (editing && document.activeElement && document.activeElement.hasAttribute("data-deck-edit")) document.activeElement.blur();
    n = Math.max(1, Math.min(count, k));
    slides.forEach(function (s, i) { s.classList.toggle("deck-on", i === n - 1); });
    send({ type: "at", n: n });
  }

  // Slides whose content runs past the bottom of the stage.
  function overflow() {
    if (all) return [];
    return slides.map(function (s, i) {
      var was = s.classList.contains("deck-on");
      s.classList.add("deck-on");
      var over = s.scrollHeight > 1084 || s.scrollWidth > 1924;
      if (!was) s.classList.remove("deck-on");
      return over ? i + 1 : 0;
    }).filter(Boolean);
  }

  if (!all) show(n);
  function ready() { send({ type: "ready", count: count, n: n, slides: meta, overflow: overflow() }); }
  ready();
  // Web fonts and images can change the sizes: check again once they're in.
  addEventListener("load", function () { send({ type: "overflow", overflow: overflow() }); });

  // Editing: in edit mode every text block on a slide (the outermost of TEXT_BLOCKS, counted as decks.ts counts
  // them) can be clicked and typed in. Leaving it sends the block's new HTML to the viewer, which saves it.
  var EDIT = ${JSON.stringify(TEXT_BLOCKS)};
  var editing = false, was = null;
  function blocksOf(s) {
    return Array.prototype.filter.call(s.querySelectorAll(EDIT), function (b) {
      if (b.closest("aside.notes, .deck-foot, .plot")) return false;
      var up = b.parentElement ? b.parentElement.closest(EDIT) : null;
      return !(up && s.contains(up));
    });
  }
  function setEditing(on) {
    if (all || thumb) return;
    editing = on;
    root.classList.toggle("deck-editing", on);
    slides.forEach(function (s) {
      blocksOf(s).forEach(function (b, k) {
        if (on) { b.setAttribute("contenteditable", "true"); b.setAttribute("data-deck-edit", String(k)); b.spellcheck = true; }
        else { b.removeAttribute("contenteditable"); b.removeAttribute("data-deck-edit"); }
      });
    });
    if (!on && document.activeElement && document.activeElement.blur) document.activeElement.blur();
  }
  function editable(t) { return editing && t && t.closest ? t.closest("[data-deck-edit]") : null; }
  document.addEventListener("focusin", function (e) {
    var b = editable(e.target);
    if (!b) return;
    was = { b: b, html: b.innerHTML, text: b.textContent };
    send({ type: "editing", on: true });
  });
  document.addEventListener("focusout", function (e) {
    if (!was || e.target !== was.b) return;
    var w = was; was = null;
    send({ type: "editing", on: false });
    var html = w.b.innerHTML.replace(/(<br\\s*\\/?>\\s*)+$/i, "");
    if (html === w.html) return;
    var s = w.b.closest("section[data-id]");
    var i = slides.indexOf(s);
    send({ type: "text", id: s.getAttribute("data-id"), n: i + 1, block: Number(w.b.getAttribute("data-deck-edit")), html: html, was: w.text });
    meta[i] = metaOf(s);
    send({ type: "slides", slides: meta });
  });
  // Pasted text comes in plain, so a slide keeps its own look.
  document.addEventListener("paste", function (e) {
    if (!editable(e.target)) return;
    e.preventDefault();
    document.execCommand("insertText", false, (e.clipboardData || window.clipboardData).getData("text/plain").replace(/\\s*\\n\\s*/g, " "));
  });
  document.addEventListener("drop", function (e) { if (editable(e.target)) e.preventDefault(); });

  addEventListener("message", function (e) {
    if (e.source !== window.parent) return;
    var m = e.data || {};
    if (m.type === "edit") setEditing(!!m.on);
    else if (m.type === "go" && typeof m.n === "number") show(m.n);
    else if (m.type === "hello") ready();
    else if (m.type === "print") window.print();
  });

  function key(k) {
    if (k === "ArrowRight" || k === "ArrowDown" || k === " " || k === "PageDown" || k === "Enter") show(n + 1);
    else if (k === "ArrowLeft" || k === "ArrowUp" || k === "PageUp" || k === "Backspace") show(n - 1);
    else if (k === "Home") show(1);
    else if (k === "End") show(count);
    else if ((k === "f" || k === "F") && document.documentElement.requestFullscreen) {
      if (document.fullscreenElement) document.exitFullscreen(); else document.documentElement.requestFullscreen().catch(function () {});
    }
  }
  var NAV = ["ArrowRight", "ArrowLeft", "ArrowDown", "ArrowUp", " ", "PageDown", "PageUp", "Home", "End"];
  if (!thumb && !all) {
    document.addEventListener("keydown", function (e) {
      var b = editable(e.target);
      if (b) {
        // Typing stays on the slide. Enter saves (Shift+Enter is a new line), Esc puts the text back.
        if (e.key === "Escape") { e.preventDefault(); if (was) b.innerHTML = was.html; b.blur(); }
        else if (e.key === "Enter" && !e.shiftKey && b.tagName !== "PRE") { e.preventDefault(); b.blur(); }
        return;
      }
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      if (embedded) send({ type: "key", key: e.key }); else key(e.key);
      if (NAV.indexOf(e.key) >= 0) e.preventDefault();
    });
    var x0 = null;
    document.addEventListener("touchstart", function (e) { x0 = e.touches.length === 1 ? e.touches[0].clientX : null; }, { passive: true });
    document.addEventListener("touchend", function (e) {
      if (x0 === null) return;
      var dx = e.changedTouches[0].clientX - x0; x0 = null;
      if (Math.abs(dx) < 40) return;
      var k = dx < 0 ? "ArrowRight" : "ArrowLeft";
      if (embedded) send({ type: "key", key: k }); else key(k);
    });
  }
})();
`.trim();

/** The deck's HTML with the theme first in <head> (so the deck's own CSS overrides it) and the runtime before </body>. */
export function withDeckRuntime(data: Uint8Array): Uint8Array {
  let html = new TextDecoder().decode(data);
  const style = `<style data-deck-theme>\n${DECK_CSS}\n</style>`;
  const head = /<head(\s[^>]*)?>/i.exec(html);
  html = head ? html.slice(0, head.index + head[0].length) + style + html.slice(head.index + head[0].length) : style + html;
  const script = `<script data-deck-runtime>\n${DECK_JS}\n</script>\n`;
  const end = html.toLowerCase().lastIndexOf("</body>");
  html = end < 0 ? html + script : html.slice(0, end) + script + html.slice(end);
  return new TextEncoder().encode(html);
}
