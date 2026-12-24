/* Notes tab: cards -> topics -> (sub)topic documents rendered from LaTeX. */
(function (global) {
  "use strict";
  const { esc, url } = global.Site;

  const dirOf = (p) => (p || "").replace(/[^/]*$/, "");
  const link = (path) => url("notes.html") + "?p=" + path.map(encodeURIComponent).join("/");
  const visible = (list) => (list || []).filter((x) => x.visible !== false);
  const countLabel = (n, w) => (n ? `<span class="count">${n} ${w}${n === 1 ? "" : "s"} →</span>` : "");

  // extra: [{ title, href|null }] after the trail (course material / resource pages).
  function breadcrumb(trail, extra = []) {
    const parts = [`<a href="${url("notes.html")}">Notes</a>`];
    trail.forEach((node, k) => {
      const path = trail.slice(0, k + 1).map((n) => n.id);
      parts.push(k === trail.length - 1 && !extra.length ? `<span>${esc(node.title)}</span>` : `<a href="${link(path)}">${esc(node.title)}</a>`);
    });
    extra.forEach((x) => parts.push(x.href ? `<a href="${x.href}">${esc(x.title)}</a>` : `<span>${esc(x.title)}</span>`));
    return `<nav class="breadcrumb">${parts.join('<span class="sep">›</span>')}</nav>`;
  }

  function topicBoxes(topics, basePath) {
    const list = visible(topics);
    if (!list.length) return `<div class="empty">No topics here yet.</div>`;
    return `<div class="topic-grid">${list.map((t) => `
      <a class="topic-box${t.type === "course" ? " is-course" : ""}" href="${link([...basePath, t.id])}">
        ${t.type === "course" ? `<span class="course-tag">Course${t.course && (t.course.code || t.course.term) ? " · " + esc([t.course.code, t.course.term].filter(Boolean).join(" · ")) : ""}</span>` : ""}
        <h3>${esc(t.title)}</h3>
        ${t.summary ? `<p>${esc(t.summary)}</p>` : ""}
        ${t.type === "course" ? countLabel(visible(t.course && t.course.materials).length, "section") : countLabel(visible(t.children).length, "subtopic")}
      </a>`).join("")}</div>`;
  }

  function cardsView(notes) {
    const cards = visible(notes.cards);
    return `
      <div class="notes-header"><h1>Notes</h1><p>${esc(notes.intro || "Technical notes, derivations and references.")}</p></div>
      ${cards.length ? `<div class="card-grid">${cards.map((c) => `
        <a class="note-card" href="${link([c.id])}">
          <div class="thumb">${c.image ? `<img src="${esc(url(c.image))}" alt="" loading="lazy">` : ""}</div>
          <div class="body">
            <h3>${esc(c.title)}</h3>
            ${c.subtitle ? `<p>${esc(c.subtitle)}</p>` : ""}
            ${countLabel(visible(c.topics).length, "topic")}
          </div>
        </a>`).join("")}</div>` : '<div class="empty">No notes yet.</div>'}`;
  }

  function cardView(card) {
    return `${breadcrumb([card])}
      <div class="notes-header"><h1>${esc(card.title)}</h1>${card.subtitle ? `<p>${esc(card.subtitle)}</p>` : ""}</div>
      ${topicBoxes(card.topics, [card.id])}`;
  }

  /** Render LaTeX into `content` and the section legend into `toc`. Used by the admin preview too. */
  async function renderDoc({ tex, baseUrl, content, toc }) {
    const doc = global.LatexRenderer.render(tex, { baseUrl });
    content.innerHTML = doc.html;
    const top = doc.sections.filter((s) => s.level <= 1);
    if (toc) {
      toc.innerHTML = top.length
        ? top.map((s) => `<li><a href="#${esc(s.id)}" data-id="${esc(s.id)}">${s.number ? `<span class="num">${esc(s.number)}</span>` : ""}${s.titleHtml}</a></li>`).join("")
        : '<li style="color:#999;font-size:.9rem;padding:.3rem .5rem">No sections</li>';
    }
    await global.Site.typeset(content, doc.macros);
    if (toc) await global.Site.typeset(toc, doc.macros);
    return doc;
  }

  const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; };

  /**
   * Show one \section per page with Prev / Next buttons.
   * content: the element holding the rendered LaTeX. links: the legend's <a data-id> elements.
   * useHash: keep the current section in the URL (#section-id); off for the admin preview.
   * Returns null when the document has no sections.
   */
  function paginate(content, { links = [], useHash = true } = {}) {
    const isHead = (n) => n.nodeType === 1 && n.matches("h2.tex-l1, h2.tex-l0");
    const nodes = [...content.childNodes];
    if (!nodes.some(isHead)) return null;
    const fnBlock = nodes.find((n) => n.nodeType === 1 && n.classList.contains("tex-footnotes"));
    const fnItems = fnBlock ? [...fnBlock.querySelectorAll("li[id]")] : [];
    if (fnBlock) fnBlock.remove();

    // Split the top-level nodes into pages; anything before the first section joins page 1.
    const pages = [];
    let prelude = [];
    for (const n of nodes) {
      if (n === fnBlock) continue;
      if (isHead(n)) {
        const page = { id: n.id, title: n.textContent.trim(), titleHtml: n.innerHTML, el: el("section", "doc-page") };
        if (prelude) { page.el.append(...prelude); prelude = null; }
        pages.push(page);
      }
      if (prelude) prelude.push(n); else pages[pages.length - 1].el.append(n);
    }
    // Each footnote goes to the page that cites it (unreferenced ones to the last page).
    const fnPage = new Map();
    pages.forEach((p) => p.el.querySelectorAll('sup.fn-ref a[href^="#"]').forEach((a) => {
      const id = decodeURIComponent(a.getAttribute("href").slice(1));
      if (!fnPage.has(id)) fnPage.set(id, p);
    }));
    fnItems.forEach((li) => {
      const p = fnPage.get(li.id) || pages[pages.length - 1];
      if (!p.fn) {
        const sec = el("section", "tex-footnotes");
        sec.append(el("hr"), (p.fn = el("ol")));
        p.el.append(sec);
      }
      const num = /(\d+)$/.exec(li.id);
      if (num) li.value = +num[1];
      p.fn.append(li);
    });
    content.replaceChildren(...pages.map((p) => p.el));

    // Pager controls: a compact one above the content and a full one below it.
    const article = content.closest(".doc-content") || content.parentElement;
    const top = el("div", "doc-pager-top");
    const topPrev = el("button", "pager-arrow", "‹"), topPos = el("span", "pager-pos"), topNext = el("button", "pager-arrow", "›");
    topPrev.title = "Previous section"; topNext.title = "Next section";
    top.append(topPrev, topPos, topNext);
    content.before(top);
    const bottom = el("nav", "doc-pager");
    const mk = (cls, dir) => { const b = el("button", "pager-btn " + cls); b.append(el("span", "pager-dir", dir), el("span", "pager-title")); return b; };
    const prev = mk("prev", "← Previous"), next = mk("next", "Next →");
    bottom.append(prev, next);
    content.after(bottom);

    let current = -1;
    function show(k, { scrollTo = null, quiet = false } = {}) {
      k = Math.max(0, Math.min(pages.length - 1, k));
      const changed = k !== current;
      current = k;
      pages.forEach((p, i) => { p.el.hidden = i !== k; });
      const before = pages[k - 1], after = pages[k + 1];
      prev.hidden = !before; next.hidden = !after;
      prev.querySelector(".pager-title").innerHTML = before ? before.titleHtml : "";
      next.querySelector(".pager-title").innerHTML = after ? after.titleHtml : "";
      topPrev.disabled = !before; topNext.disabled = !after;
      topPos.textContent = `Section ${k + 1} of ${pages.length}`;
      links.forEach((a) => a.classList.toggle("active", a.dataset.id === pages[k].id));
      if (scrollTo) scrollTo.scrollIntoView({ block: "start" });
      else if (changed && !quiet) article.scrollIntoView({ block: "start" });
    }
    const pageOf = (target) => pages.findIndex((p) => p.el.contains(target));
    // Go to an element id (a section, equation, figure, footnote…), showing its page.
    function goToId(id, { initial = false } = {}) {
      const target = id && document.getElementById(id);
      const k = target ? pageOf(target) : -1;
      if (k === -1) { if (initial) show(0, { quiet: true }); return initial; }
      const isPageStart = target.id === pages[k].id;
      if (initial && k === 0 && isPageStart) { show(0, { quiet: true }); return true; }
      show(k, { scrollTo: isPageStart ? article : target });
      return true;
    }
    function go(k) {
      if (k < 0 || k >= pages.length) return;
      if (useHash) location.hash = pages[k].id; else show(k);
    }
    prev.onclick = topPrev.onclick = () => go(current - 1);
    next.onclick = topNext.onclick = () => go(current + 1);

    if (useHash) {
      addEventListener("hashchange", () => {
        const id = decodeURIComponent(location.hash.slice(1));
        if (!id) show(0); else goToId(id);
      });
      document.addEventListener("keydown", (e) => {
        if (e.altKey || e.ctrlKey || e.metaKey || /INPUT|TEXTAREA|SELECT/.test(document.activeElement.tagName)) return;
        if (e.key === "ArrowLeft") go(current - 1);
        else if (e.key === "ArrowRight") go(current + 1);
      });
      goToId(decodeURIComponent(location.hash.slice(1)), { initial: true });
    } else {
      // In the admin preview, keep links inside the preview instead of changing the URL.
      const root = article.closest(".doc-layout") || article;
      root.addEventListener("click", (e) => {
        const a = e.target.closest('a[href^="#"], a[data-id]');
        if (!a || !root.contains(a)) return;
        e.preventDefault();
        goToId(a.dataset.id || decodeURIComponent(a.getAttribute("href").slice(1)));
      });
      show(0, { quiet: true });
    }
    return { pages, show, goToId };
  }

  function setupToc(aside, content, pager) {
    const links = [...aside.querySelectorAll("a[data-id]")];
    // Filter: keep sections whose title or text contains the query.
    const text = {};
    (pager ? pager.pages : []).forEach((p) => { text[p.id] = p.el.textContent.toLowerCase(); });
    const input = aside.querySelector("input");
    input?.addEventListener("input", () => {
      const q = input.value.trim().toLowerCase();
      links.forEach((a) => { a.parentElement.style.display = !q || text[a.dataset.id]?.includes(q) ? "" : "none"; });
    });
    if (matchMedia("(max-width: 900px)").matches) {
      const d = aside.querySelector("details");
      d?.removeAttribute("open");
      // On phones, close the legend after picking a section.
      links.forEach((a) => a.addEventListener("click", () => d?.removeAttribute("open")));
    }
  }

  // "Download PDF": the note compiled with LaTeX by the GitHub Action (scripts/build_pdf.py),
  // listed in data/pdfs.json. No button until a PDF has been built.
  async function addPdfButton(slot, topic) {
    let pdfs = {};
    try { pdfs = await global.Site.getJSON("data/pdfs.json"); } catch (e) { return; }
    const pdf = pdfs[topic.tex] && pdfs[topic.tex].pdf;
    if (!pdf) return;
    const file = (topic.id || "note") + ".pdf";
    slot.outerHTML = `<a class="btn-pdf" href="${esc(url(pdf))}" download="${esc(file)}" title="Download this note as a PDF, compiled with LaTeX">
      <svg viewBox="0 0 24 24" width="16" height="16" aria-hidden="true"><path fill="currentColor" d="M12 3a1 1 0 0 1 1 1v9.59l3.3-3.3a1 1 0 1 1 1.4 1.42l-5 5a1 1 0 0 1-1.4 0l-5-5a1 1 0 1 1 1.4-1.42l3.3 3.3V4a1 1 0 0 1 1-1zM5 19h14a1 1 0 1 1 0 2H5a1 1 0 1 1 0-2z"/></svg>
      Download PDF</a>`;
  }

  async function docView(el, card, trail) {
    const topic = trail[trail.length - 1];
    const path = trail.map((n) => n.id);
    el.innerHTML = `${breadcrumb(trail)}
      <div class="doc-layout">
        <aside class="doc-toc">
          <details open>
            <summary>Contents</summary>
            <h4>Contents</h4>
            <input type="search" placeholder="Filter sections…" aria-label="Filter sections">
            <ol id="toc"></ol>
          </details>
        </aside>
        <div class="doc-main">
          <article class="doc-content">
            <div class="doc-head">
              <h1 class="doc-title">${esc(topic.title)}</h1>
              <span id="pdf-slot"></span>
            </div>
            ${topic.summary ? `<p class="doc-summary">${esc(topic.summary)}</p>` : ""}
            <div id="tex">${topic.tex ? '<div class="doc-loading">Loading…</div>' : ""}</div>
          </article>
          ${visible(topic.children).length ? `<div class="subtopics"><h2>Subtopics</h2>${topicBoxes(topic.children, path)}</div>` : ""}
        </div>
      </div>`;
    document.title = `${topic.title} · ${document.title}`;
    const content = el.querySelector("#tex"), toc = el.querySelector("#toc");
    if (topic.tex) addPdfButton(el.querySelector("#pdf-slot"), topic);
    if (topic.tex) {
      try {
        const tex = await global.Site.getText(topic.tex);
        await renderDoc({ tex, baseUrl: url(dirOf(topic.tex)), content, toc });
      } catch (e) {
        content.innerHTML = `<div class="empty">${esc(e.message)}</div>`;
      }
    } else {
      toc.innerHTML = '<li style="color:#999;font-size:.9rem;padding:.3rem .5rem">No sections</li>';
    }
    const aside = el.querySelector(".doc-toc");
    const pager = paginate(content, { links: [...aside.querySelectorAll("a[data-id]")] });
    setupToc(aside, content, pager);
    if (!pager && location.hash) document.getElementById(decodeURIComponent(location.hash.slice(1)))?.scrollIntoView();
  }

  async function init() {
    const el = document.getElementById("notes");
    const site = await global.Site.loadSite().catch(() => ({ siteTitle: "", nav: [] }));
    global.Site.renderNav(site, "notes.html");
    global.Site.renderFooter(true);
    document.title = `Notes · ${site.siteTitle || ""}`;
    let notes;
    try { notes = await global.Site.loadNotes(); } catch (e) { el.innerHTML = `<div class="empty">${esc(e.message)}</div>`; return; }

    const p = new URLSearchParams(location.search).get("p");
    if (!p) { el.innerHTML = cardsView(notes); return; }
    const ids = p.split("/").filter(Boolean);
    const card = visible(notes.cards).find((c) => c.id === ids[0]);
    if (!card) { el.innerHTML = `${breadcrumb([])}<div class="empty">Not found.</div>`; return; }
    if (ids.length === 1) { el.innerHTML = cardView(card); return; }
    const trail = [card];
    let list = card.topics;
    for (const id of ids.slice(1)) {
      const t = visible(list).find((x) => x.id === id);
      if (!t) { el.innerHTML = `${breadcrumb(trail)}<div class="empty">Not found.</div>`; return; }
      trail.push(t);
      list = t.children;
    }
    const last = trail[trail.length - 1];
    if (last.type === "course") {
      const q = new URLSearchParams(location.search);
      const base = link(trail.map((n) => n.id));
      await global.CourseView.render(el, {
        trail, m: q.get("m"), r: q.get("r"),
        href: (m, r) => base + (m ? "&m=" + encodeURIComponent(m) : "") + (r ? "&r=" + encodeURIComponent(r) : ""),
        fileUrl: (p) => url(p),
        crumbs: (extra) => breadcrumb(trail, extra),
      });
      document.title = `${last.title} · ${document.title}`;
      return;
    }
    await docView(el, card, trail);
  }

  global.NotesView = { renderDoc, paginate, init, breadcrumb };
})(window);
