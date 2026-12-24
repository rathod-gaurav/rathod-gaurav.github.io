/* Shared helpers: data loading, navbar, global search, footer, MathJax. */
(function (global) {
  "use strict";
  const ROOT = global.SITE_ROOT || "";

  const esc = (s) => String(s ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

  /** Resolve a site-relative path (e.g. "assets/x.png") against the site root. */
  function url(p) {
    if (!p) return "";
    if (/^([a-z]+:|\/|#)/i.test(p)) return p;
    return ROOT + p;
  }

  async function getJSON(path) {
    const r = await fetch(url(path), { cache: "no-cache" });
    if (!r.ok) throw new Error(`Could not load ${path} (${r.status})`);
    return r.json();
  }
  async function getText(path) {
    const r = await fetch(url(path), { cache: "no-cache" });
    if (!r.ok) throw new Error(`Could not load ${path} (${r.status})`);
    return r.text();
  }

  let sitePromise, notesPromise;
  const loadSite = () => (sitePromise ||= getJSON("data/site.json"));
  const loadNotes = () => (notesPromise ||= getJSON("data/notes.json"));

  /* ------------------------------ navbar ------------------------------ */
  function renderNav(site, active) {
    const nav = document.getElementById("navbar");
    if (!nav) return;
    const items = (site.nav || []).filter((n) => n.visible !== false);
    const showSearch = active === "notes.html"; // the search bar lives on the Notes tab only
    nav.innerHTML = `
      <div class="nav-container">
        <a class="navbar-brand" href="${url("index.html")}">${esc(site.siteTitle || "")}</a>
        <div class="nav-right">
          ${showSearch ? `<div class="search" role="search">
            <input id="site-search" type="search" placeholder="Search notes…" autocomplete="off" aria-label="Search notes">
            <div class="search-results" id="search-results"></div>
          </div>` : ""}
          <ul class="navbar-nav">
            ${items.map((n) => `<li class="nav-item"><a class="nav-link${n.href === active ? " active" : ""}" href="${esc(url(n.href))}">${esc(n.label)}</a></li>`).join("")}
          </ul>
        </div>
      </div>`;
    if (showSearch) initSearch(site);
    document.title = document.title || site.siteTitle;
  }

  function renderFooter(wide) {
    const f = document.getElementById("footer");
    if (!f) return;
    f.className = "site-footer" + (wide ? " wide" : "");
    f.innerHTML = `Website template by <a href="https://jonbarron.info" target="_blank" rel="noopener">Jon Barron</a>`;
  }

  /* ------------------------------ search ------------------------------ */
  let index = null;      // [{ title, path, text, href, weight }]
  let indexPromise = null;

  function visibleTopics(topics, trail, out, cardId) {
    (topics || []).forEach((t) => {
      if (t.visible === false) return;
      const p = [...trail, t.id];
      out.push({ t, path: p, cardId });
      visibleTopics(t.children, p, out, cardId);
    });
    return out;
  }

  async function buildIndex(site) {
    const entries = [];
    (site.sections || []).filter((s) => s.visible !== false).forEach((s) => {
      const items = (s.items || []).map((i) => [i.title, i.text, i.description, i.line1].filter(Boolean).join(" ")).join(" ");
      const text = [s.title, (s.paragraphs || []).join(" "), items].join(" ").replace(/<[^>]*>/g, " ");
      entries.push({ title: s.title || s.name, path: "Main", text, href: url("index.html") + "#sec-" + s.id, weight: 1 });
    });
    let notes;
    try { notes = await loadNotes(); } catch (e) { return entries; }
    const docs = [];
    (notes.cards || []).filter((c) => c.visible !== false).forEach((c) => {
      entries.push({ title: c.title, path: "Notes", text: c.subtitle || "", href: url("notes.html") + "?p=" + c.id, weight: 3 });
      visibleTopics(c.topics, [c.id], [], c.id).forEach(({ t, path }) => {
        const crumbs = ["Notes", c.title];
        const href = url("notes.html") + "?p=" + path.join("/");
        if (t.type === "course" && global.CourseView) {
          entries.push(...global.CourseView.searchEntries(t, (m, r) => href + (m ? "&m=" + encodeURIComponent(m) : "") + (r ? "&r=" + encodeURIComponent(r) : ""), crumbs));
          return;
        }
        entries.push({ title: t.title, path: crumbs.join(" › "), text: t.summary || "", href, weight: 3 });
        if (t.tex) docs.push({ t, href, crumbs: [...crumbs, t.title] });
      });
    });
    await Promise.all(docs.map(async (d) => {
      try {
        const tex = await getText(d.t.tex);
        const { parts } = global.LatexRenderer.textBySection(tex);
        parts.forEach((p) => {
          if (!p.text && !p.title) return;
          entries.push({ title: p.title || d.t.title, path: d.crumbs.join(" › "), text: p.text, href: d.href + (p.id ? "#" + p.id : ""), weight: p.title ? 2 : 1 });
        });
      } catch (e) { /* missing file: skip */ }
    }));
    return entries;
  }

  function search(q) {
    const terms = q.toLowerCase().split(/\s+/).filter(Boolean);
    if (!terms.length) return [];
    const res = [];
    for (const e of index) {
      const t = (e.title || "").toLowerCase(), x = (e.text || "").toLowerCase();
      let score = 0, ok = true;
      for (const term of terms) {
        const inT = t.includes(term), inX = x.includes(term);
        if (!inT && !inX) { ok = false; break; }
        score += (inT ? 10 : 0) + (inX ? 1 : 0);
      }
      if (ok) res.push({ e, score: score * e.weight });
    }
    return res.sort((a, b) => b.score - a.score).slice(0, 25).map((r) => r.e);
  }

  function highlight(text, terms) {
    let h = esc(text);
    terms.forEach((t) => {
      if (!t) return;
      h = h.replace(new RegExp("(" + esc(t).replace(/[.*+?^${}()|[\]\\]/g, "\\$&") + ")", "ig"), "<mark>$1</mark>");
    });
    return h;
  }

  function snippet(text, terms) {
    if (!text) return "";
    const lower = text.toLowerCase();
    let pos = lower.indexOf(terms.join(" "));
    for (const t of terms) { if (pos !== -1) break; pos = lower.indexOf(t); }
    if (pos === -1) return text.slice(0, 140) + (text.length > 140 ? "…" : "");
    const start = Math.max(0, pos - 50);
    return (start ? "…" : "") + text.slice(start, start + 160) + (start + 160 < text.length ? "…" : "");
  }

  function initSearch(site) {
    const input = document.getElementById("site-search");
    const box = document.getElementById("search-results");
    if (!input) return;
    let sel = -1;
    const ensure = () => (indexPromise ||= buildIndex(site).then((x) => (index = x)));
    const show = async () => {
      const q = input.value.trim();
      if (!q) { box.classList.remove("open"); return; }
      if (!index) { box.innerHTML = '<div class="r-empty">Loading index…</div>'; box.classList.add("open"); await ensure(); }
      if (input.value.trim() !== q) return;
      const terms = q.toLowerCase().split(/\s+/).filter(Boolean);
      const results = search(q);
      sel = -1;
      box.innerHTML = results.length
        ? results.map((e) => `<a href="${esc(e.href)}"><div class="r-title">${highlight(e.title, terms)}</div><div class="r-path">${esc(e.path)}</div><div class="r-snip">${highlight(snippet(e.text, terms), terms)}</div></a>`).join("")
        : '<div class="r-empty">No results.</div>';
      box.classList.add("open");
      // Same-page anchors: navigate even if only the hash changes.
      box.querySelectorAll("a").forEach((a) => a.addEventListener("click", () => setTimeout(() => global.dispatchEvent(new HashChangeEvent("hashchange")), 0)));
    };
    input.addEventListener("focus", () => { ensure(); if (input.value.trim()) show(); });
    input.addEventListener("input", show);
    input.addEventListener("keydown", (ev) => {
      const links = [...box.querySelectorAll("a")];
      if (ev.key === "ArrowDown" || ev.key === "ArrowUp") {
        ev.preventDefault();
        sel = Math.max(0, Math.min(links.length - 1, sel + (ev.key === "ArrowDown" ? 1 : -1)));
        links.forEach((l, k) => l.classList.toggle("sel", k === sel));
        links[sel]?.scrollIntoView({ block: "nearest" });
      } else if (ev.key === "Enter") {
        const target = links[sel] || links[0];
        if (target) target.click();
      } else if (ev.key === "Escape") { box.classList.remove("open"); input.blur(); }
    });
    document.addEventListener("click", (ev) => { if (!ev.target.closest(".search")) box.classList.remove("open"); });
    document.addEventListener("keydown", (ev) => {
      if (ev.key === "/" && !/INPUT|TEXTAREA/.test(document.activeElement.tagName)) { ev.preventDefault(); input.focus(); }
    });
  }

  /* ------------------------------ MathJax ----------------------------- */
  let mjPromise = null;
  function loadMathJax() {
    if (mjPromise) return mjPromise;
    mjPromise = new Promise((resolve) => {
      global.MathJax = {
        tex: {
          tags: "ams",
          inlineMath: [["\\(", "\\)"]],
          displayMath: [["\\[", "\\]"]],
          processEnvironments: true,
          processEscapes: false,
        },
        options: { skipHtmlTags: ["script", "noscript", "style", "textarea", "pre", "code"] },
        chtml: { scale: 1 },
        startup: { typeset: false, ready: () => { global.MathJax.startup.defaultReady(); resolve(global.MathJax); } },
      };
      const s = document.createElement("script");
      s.src = "https://cdn.jsdelivr.net/npm/mathjax@3/es5/tex-chtml.js";
      s.async = true;
      s.onerror = () => resolve(null);
      document.head.appendChild(s);
    });
    return mjPromise;
  }

  async function typeset(el, macros) {
    const MJ = await loadMathJax();
    if (!MJ) return;
    try {
      MJ.texReset();
      MJ.typesetClear([el]);
      if (macros) {
        const m = document.createElement("span");
        m.style.display = "none";
        m.textContent = "\\(" + macros + "\\)";
        el.prepend(m);
      }
      await MJ.typesetPromise([el]);
    } catch (e) { console.warn("MathJax error", e); }
  }

  global.Site = { esc, url, getJSON, getText, loadSite, loadNotes, renderNav, renderFooter, typeset, visibleTopics };
})(window);
