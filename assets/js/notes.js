/* Notes tab: cards -> topics -> (sub)topic documents rendered from LaTeX. */
(function (global) {
  "use strict";
  const { esc, url } = global.Site;

  const dirOf = (p) => (p || "").replace(/[^/]*$/, "");
  const link = (path) => url("notes.html") + "?p=" + path.map(encodeURIComponent).join("/");
  const visible = (list) => (list || []).filter((x) => x.visible !== false);
  const countLabel = (n, w) => (n ? `<span class="count">${n} ${w}${n === 1 ? "" : "s"} →</span>` : "");

  function breadcrumb(trail) {
    const parts = [`<a href="${url("notes.html")}">Notes</a>`];
    trail.forEach((node, k) => {
      const path = trail.slice(0, k + 1).map((n) => n.id);
      parts.push(k === trail.length - 1 ? `<span>${esc(node.title)}</span>` : `<a href="${link(path)}">${esc(node.title)}</a>`);
    });
    return `<nav class="breadcrumb">${parts.join('<span class="sep">›</span>')}</nav>`;
  }

  function topicBoxes(topics, basePath) {
    const list = visible(topics);
    if (!list.length) return `<div class="empty">No topics here yet.</div>`;
    return `<div class="topic-grid">${list.map((t) => `
      <a class="topic-box" href="${link([...basePath, t.id])}">
        <h3>${esc(t.title)}</h3>
        ${t.summary ? `<p>${esc(t.summary)}</p>` : ""}
        ${countLabel(visible(t.children).length, "subtopic")}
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

  function setupToc(aside, content) {
    const links = [...aside.querySelectorAll("a[data-id]")];
    const heads = links.map((a) => document.getElementById(a.dataset.id)).filter(Boolean);
    // Scroll-spy: highlight the section currently being read.
    const spy = () => {
      let cur = heads[0];
      for (const h of heads) if (h.getBoundingClientRect().top < 120) cur = h;
      links.forEach((a) => a.classList.toggle("active", cur && a.dataset.id === cur.id));
    };
    addEventListener("scroll", spy, { passive: true });
    spy();
    // Filter: keep sections whose title or text contains the query.
    const text = {};
    heads.forEach((h, k) => {
      let t = h.textContent, n = h.nextElementSibling;
      while (n && n !== heads[k + 1]) { t += " " + n.textContent; n = n.nextElementSibling; }
      text[h.id] = t.toLowerCase();
    });
    const input = aside.querySelector("input");
    input?.addEventListener("input", () => {
      const q = input.value.trim().toLowerCase();
      links.forEach((a) => { a.parentElement.style.display = !q || text[a.dataset.id]?.includes(q) ? "" : "none"; });
    });
    if (matchMedia("(max-width: 900px)").matches) aside.querySelector("details")?.removeAttribute("open");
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
            <h1 class="doc-title">${esc(topic.title)}</h1>
            ${topic.summary ? `<p class="doc-summary">${esc(topic.summary)}</p>` : ""}
            <div id="tex">${topic.tex ? '<div class="doc-loading">Loading…</div>' : ""}</div>
          </article>
          ${visible(topic.children).length ? `<div class="subtopics"><h2>Subtopics</h2>${topicBoxes(topic.children, path)}</div>` : ""}
        </div>
      </div>`;
    document.title = `${topic.title} · ${document.title}`;
    const content = el.querySelector("#tex"), toc = el.querySelector("#toc");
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
    setupToc(el.querySelector(".doc-toc"), content);
    if (location.hash) document.getElementById(decodeURIComponent(location.hash.slice(1)))?.scrollIntoView();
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
    await docView(el, card, trail);
  }

  global.NotesView = { renderDoc, init };
})(window);
