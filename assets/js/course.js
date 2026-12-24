/* Course topics on the Notes tab: a course home page, material lists (PDF notes, videos, pages)
 * and a page per resource with an embedded PDF viewer or video.
 *
 * A course is a topic with type "course" in data/notes.json:
 *   { id, title, summary, type: "course", visible,
 *     course: { code, term, instructors, level, description,
 *       materials: [ { id, title, kind: "pdf" | "video" | "page", intro, body, labelHeader, titleHeader, visible,
 *                      items: [ { id, label, title, file | url, description, visible } ] } ] } }
 *
 * URLs: notes.html?p=<card>/<course>            course home
 *       notes.html?p=<card>/<course>&m=<material>        material (table of notes / videos)
 *       notes.html?p=<card>/<course>&m=<material>&r=<item>  one resource (PDF viewer / video)
 */
(function (global) {
  "use strict";
  const esc = (s) => global.Site.esc(s);
  const visible = (list) => (list || []).filter((x) => x.visible !== false);
  const PDFJS = "https://cdn.jsdelivr.net/npm/pdfjs-dist@4.10.38/build/";

  const KIND = {
    pdf: { action: "View PDF", type: "PDF" },
    video: { action: "Watch video", type: "Video" },
    page: { action: "", type: "Page" },
  };

  /** Plain text (blank line = new paragraph) or HTML (if it contains a tag). */
  function richText(s) {
    s = String(s || "").trim();
    if (!s) return "";
    if (/<[a-z][\s\S]*>/i.test(s)) return s;
    return s.split(/\n\s*\n/).map((p) => `<p>${esc(p).replace(/\n/g, "<br>")}</p>`).join("");
  }

  /* --------------------------------- video --------------------------------- */
  function videoEmbed(u) {
    u = String(u || "").trim();
    let m;
    if ((m = /(?:youtube\.com\/(?:watch\?(?:.*&)?v=|embed\/|shorts\/|live\/)|youtu\.be\/)([\w-]{6,})/.exec(u))) {
      const t = /[?&#]t=(\d+)/.exec(u);
      return `<iframe src="https://www.youtube-nocookie.com/embed/${m[1]}${t ? "?start=" + t[1] : ""}" allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture" allowfullscreen loading="lazy" title="Video"></iframe>`;
    }
    if ((m = /youtube\.com\/playlist\?(?:.*&)?list=([\w-]+)/.exec(u)))
      return `<iframe src="https://www.youtube-nocookie.com/embed/videoseries?list=${m[1]}" allowfullscreen loading="lazy" title="Playlist"></iframe>`;
    if ((m = /vimeo\.com\/(?:video\/)?(\d+)/.exec(u)))
      return `<iframe src="https://player.vimeo.com/video/${m[1]}" allow="autoplay; fullscreen; picture-in-picture" allowfullscreen loading="lazy" title="Video"></iframe>`;
    if ((m = /drive\.google\.com\/file\/d\/([\w-]+)/.exec(u)))
      return `<iframe src="https://drive.google.com/file/d/${m[1]}/preview" allow="autoplay" allowfullscreen loading="lazy" title="Video"></iframe>`;
    if (/\.(mp4|webm|ogg|mov)(\?|$)/i.test(u)) return `<video src="${esc(u)}" controls preload="metadata"></video>`;
    return "";
  }

  /* ------------------------------- PDF viewer ------------------------------- */
  let pdfjsPromise = null;
  function loadPdfJs() {
    return (pdfjsPromise ||= import(PDFJS + "pdf.min.mjs").then((lib) => {
      lib.GlobalWorkerOptions.workerSrc = PDFJS + "pdf.worker.min.mjs";
      return lib;
    }));
  }

  /** Draw every page of the PDF at `src` into `box` (pages are rendered as they scroll into view). */
  async function pdfViewer(box, src, { title = "" } = {}) {
    box.innerHTML = `<div class="pdfv">
      <div class="pdfv-bar">
        <span class="pdfv-pages">Loading PDF…</span>
        <span class="pdfv-zoom">
          <button type="button" data-z="-" title="Zoom out" aria-label="Zoom out">−</button>
          <button type="button" data-z="fit" title="Fit to width">Fit</button>
          <button type="button" data-z="+" title="Zoom in" aria-label="Zoom in">+</button>
        </span>
        <a class="pdfv-open" href="${esc(src)}" target="_blank" rel="noopener" title="Open in a new tab">Open ↗</a>
      </div>
      <div class="pdfv-scroll" tabindex="0" aria-label="${esc(title || "PDF")}"></div>
    </div>`;
    const scroll = box.querySelector(".pdfv-scroll"), info = box.querySelector(".pdfv-pages");
    let doc;
    try {
      const lib = await loadPdfJs();
      doc = await lib.getDocument({ url: src }).promise;
    } catch (e) {
      // pdf.js unavailable: fall back to the browser's own viewer.
      scroll.innerHTML = `<iframe class="pdfv-native" src="${esc(src)}" title="${esc(title || "PDF")}"></iframe>`;
      info.textContent = "";
      box.querySelector(".pdfv-zoom").hidden = true;
      return;
    }
    const n = doc.numPages;
    info.textContent = `${n} page${n === 1 ? "" : "s"}`;
    const first = await doc.getPage(1);
    const base = first.getViewport({ scale: 1 });
    let zoom = 0; // 0 = fit width
    const pages = [];
    for (let i = 1; i <= n; i++) {
      const holder = document.createElement("div");
      holder.className = "pdfv-page";
      holder.dataset.n = i;
      scroll.append(holder);
      pages.push({ holder, rendered: 0, task: null });
    }
    const scaleNow = () => (zoom || Math.min(2.5, (scroll.clientWidth - 24) / base.width));
    function size() {
      const s = scaleNow();
      pages.forEach((p) => {
        p.holder.style.width = Math.floor(base.width * s) + "px";
        p.holder.style.height = Math.floor(base.height * s) + "px";
      });
    }
    async function render(p, idx) {
      const s = scaleNow();
      if (p.rendered === s) return;
      p.rendered = s;
      const page = idx === 0 ? first : await doc.getPage(idx + 1);
      const vp = page.getViewport({ scale: s });
      const ratio = Math.min(window.devicePixelRatio || 1, 3);
      const canvas = document.createElement("canvas");
      canvas.width = Math.floor(vp.width * ratio);
      canvas.height = Math.floor(vp.height * ratio);
      canvas.style.width = Math.floor(vp.width) + "px";
      canvas.style.height = Math.floor(vp.height) + "px";
      p.task?.cancel();
      p.task = page.render({ canvasContext: canvas.getContext("2d"), viewport: vp, transform: ratio !== 1 ? [ratio, 0, 0, ratio, 0, 0] : null });
      try { await p.task.promise; } catch (e) { return; }
      p.holder.style.height = "";
      p.holder.replaceChildren(canvas);
      p.holder.style.width = Math.floor(vp.width) + "px";
    }
    const io = new IntersectionObserver((entries) => {
      entries.forEach((en) => { if (en.isIntersecting) { const i = +en.target.dataset.n - 1; render(pages[i], i); } });
    }, { root: scroll, rootMargin: "600px 0px" });
    function relayout() {
      pages.forEach((p) => { p.rendered = 0; });
      size();
      pages.forEach((p) => { io.unobserve(p.holder); io.observe(p.holder); });
    }
    box.querySelector(".pdfv-zoom").addEventListener("click", (e) => {
      const z = e.target.closest("button")?.dataset.z;
      if (!z) return;
      const cur = scaleNow();
      zoom = z === "fit" ? 0 : Math.max(0.4, Math.min(4, z === "+" ? cur * 1.2 : cur / 1.2));
      relayout();
    });
    let w = scroll.clientWidth;
    new ResizeObserver(() => { if (!zoom && Math.abs(scroll.clientWidth - w) > 8) { w = scroll.clientWidth; relayout(); } }).observe(scroll);
    relayout();
    // Show which page is in view.
    scroll.addEventListener("scroll", () => {
      const top = scroll.scrollTop + scroll.clientHeight / 3;
      const cur = pages.findIndex((p) => p.holder.offsetTop + p.holder.offsetHeight > top);
      info.textContent = `Page ${cur + 1} of ${n}`;
    }, { passive: true });
  }

  /* ------------------------------- the views -------------------------------- */
  const fmtSize = (b) => (b > 1048576 ? (b / 1048576).toFixed(1) + " MB" : Math.max(1, Math.round(b / 1024)) + " kB");

  /**
   * Render a course page into `el`.
   *  ctx.trail   [card, ..., course]
   *  ctx.m, ctx.r  selected material / resource ids (or null)
   *  ctx.href(m, r)  link to a page of this course; ctx.fileUrl(path) URL of a file in the repo
   *  ctx.crumbs(extra) breadcrumb HTML for the trail plus [{title, href}] extras
   */
  async function render(el, ctx) {
    const course = ctx.trail[ctx.trail.length - 1];
    const info = course.course || {};
    const mats = visible(info.materials);
    const mat = ctx.m ? mats.find((x) => x.id === ctx.m) : null;
    const items = mat ? visible(mat.items) : [];
    const item = mat && ctx.r ? items.find((x) => x.id === ctx.r) : null;
    const notFound = (ctx.m && !mat) || (ctx.r && !item);

    const extra = [];
    if (mat) extra.push({ title: mat.title, href: item ? ctx.href(mat.id) : null });
    if (item) extra.push({ title: item.title, href: null });

    const nav = `<aside class="doc-toc course-nav">
        <details open>
          <summary>Course material</summary>
          <h4>${esc(info.code ? info.code : "Course")}</h4>
          <ol>
            <li><a href="${ctx.href()}" class="${!mat && !notFound ? "active" : ""}" data-nav="">Course Home</a></li>
            ${mats.map((x) => `<li><a href="${ctx.href(x.id)}" class="${mat === x ? "active" : ""}" data-nav="${esc(x.id)}">${esc(x.title)}</a></li>`).join("")}
          </ol>
        </details>
      </aside>`;

    let main;
    if (notFound) main = `<div class="empty">This page of the course was not found.</div>`;
    else if (item) main = resourceHtml(course, info, mat, item, items, ctx);
    else if (mat) main = materialHtml(info, mat, items, ctx);
    else main = homeHtml(course, info, mats, ctx);

    el.innerHTML = `${ctx.crumbs(extra)}
      <div class="doc-layout course">
        ${nav}
        <div class="doc-main"><article class="doc-content course-content">${main}</article></div>
      </div>`;

    if (matchMedia("(max-width: 900px)").matches) el.querySelector(".course-nav details")?.removeAttribute("open");

    if (item && mat.kind === "pdf") {
      const src = item.file ? ctx.fileUrl(item.file) : item.url;
      const box = el.querySelector(".pdf-box");
      if (src && box) pdfViewer(box, src, { title: item.title });
      const sizeEl = el.querySelector(".res-size");
      if (src && sizeEl) {
        fetch(src, { method: src.startsWith("blob:") ? "GET" : "HEAD" })
          .then(async (r) => { const n = +r.headers.get("content-length") || (src.startsWith("blob:") ? (await r.blob()).size : 0); if (n) sizeEl.textContent = fmtSize(n); else sizeEl.parentElement.remove(); })
          .catch(() => sizeEl.parentElement.remove());
      }
    }
  }

  function homeHtml(course, info, mats, ctx) {
    const facts = [
      ["Course number", info.code], ["Term", info.term], ["Instructor(s)", info.instructors], ["Level", info.level],
    ].filter((f) => f[1]);
    return `<header class="course-hero">
        ${info.code || info.term ? `<div class="course-kicker">${esc([info.code, info.term].filter(Boolean).join(" · "))}</div>` : ""}
        <h1 class="doc-title">${esc(course.title)}</h1>
        ${info.instructors ? `<div class="course-instr">${esc(info.instructors)}</div>` : ""}
      </header>
      ${info.description || course.summary ? `<section class="course-section"><h2>Course Description</h2><div class="course-desc">${richText(info.description || course.summary)}</div></section>` : ""}
      ${facts.length ? `<section class="course-section"><h2>Course Info</h2><dl class="course-facts">${facts.map((f) => `<dt>${f[0]}</dt><dd>${esc(f[1])}</dd>`).join("")}</dl></section>` : ""}
      ${mats.length ? `<section class="course-section"><h2>Course Material</h2><div class="course-mats">${mats.map((x) => {
        const n = visible(x.items).length;
        return `<a class="course-mat" href="${ctx.href(x.id)}" data-nav="${esc(x.id)}"><span class="mat-ico mat-${esc(x.kind || "pdf")}"></span><span><strong>${esc(x.title)}</strong>${x.kind !== "page" ? `<small>${n} item${n === 1 ? "" : "s"}</small>` : ""}</span></a>`;
      }).join("")}</div></section>` : ""}`;
  }

  function materialHtml(info, mat, items, ctx) {
    const kind = mat.kind || "pdf";
    let body = "";
    if (kind === "page") body = `<div class="course-desc">${richText(mat.body)}</div>`;
    else if (!items.length) body = `<div class="empty">Nothing here yet.</div>`;
    else {
      const hasLabel = items.some((x) => x.label);
      const head = `<tr>${hasLabel ? `<th class="c-label">${esc(mat.labelHeader || "#")}</th>` : ""}<th>${esc(mat.titleHeader || (kind === "video" ? "Video" : "Topics"))}</th><th class="c-act">${esc(mat.actionHeader || mat.title)}</th></tr>`;
      const rows = items.map((x) => {
        const target = x.file || x.url;
        const action = target ? `<a class="res-btn" href="${ctx.href(mat.id, x.id)}" data-nav="${esc(mat.id)}" data-r="${esc(x.id)}">${KIND[kind].action}</a>` : `<span class="muted">—</span>`;
        return `<tr>${hasLabel ? `<td class="c-label" data-th="${esc(mat.labelHeader || "#")}">${esc(x.label || "")}</td>` : ""}<td class="c-title">${esc(x.title)}${x.description && kind === "video" ? `<div class="c-desc">${esc(x.description)}</div>` : ""}</td><td class="c-act">${action}</td></tr>`;
      }).join("");
      body = `<div class="table-wrap"><table class="course-table">${head}${rows}</table></div>`;
    }
    return `<h1 class="doc-title">${esc(mat.title)}</h1>
      ${mat.intro ? `<div class="course-desc mat-intro">${richText(mat.intro)}</div>` : ""}
      ${body}`;
  }

  function resourceHtml(course, info, mat, item, items, ctx) {
    const kind = mat.kind || "pdf";
    const src = item.file ? ctx.fileUrl(item.file) : item.url;
    const i = items.indexOf(item);
    const prev = items[i - 1], next = items[i + 1];
    const name = item.file ? item.file.split("/").pop() : (course.id + "-" + item.id + ".pdf");
    const meta = [
      `<span><b>Resource type:</b> ${esc(mat.title)}</span>`,
      kind === "pdf" ? `<span><b>File:</b> PDF</span>` : "",
      kind === "pdf" ? `<span><b>Size:</b> <span class="res-size">…</span></span>` : "",
    ].filter(Boolean).join("");
    let viewer = "";
    if (kind === "pdf") viewer = src ? `<div class="pdf-box"></div>` : `<div class="empty">No file attached.</div>`;
    else if (kind === "video") {
      const emb = videoEmbed(src);
      viewer = emb ? `<div class="video-box">${emb}</div>` : src ? `<p><a href="${esc(src)}" target="_blank" rel="noopener">Open the video ↗</a></p>` : `<div class="empty">No video link.</div>`;
    }
    const step = (x, dir) => x ? `<a class="pager-btn ${dir}" href="${ctx.href(mat.id, x.id)}" data-nav="${esc(mat.id)}" data-r="${esc(x.id)}"><span class="pager-dir">${dir === "prev" ? "← Previous" : "Next →"}</span><span class="pager-title">${esc(x.title)}</span></a>` : "<span></span>";
    return `<div class="res-head">
        <div class="res-titles">
          <div class="course-kicker">${esc([info.code, course.title].filter(Boolean).join(" · "))}</div>
          <h1 class="doc-title">${esc(item.title)}</h1>
          <div class="res-meta">${meta}</div>
        </div>
        ${kind === "pdf" && src ? `<a class="btn-pdf" href="${esc(src)}" download="${esc(name)}">
          <svg viewBox="0 0 24 24" width="16" height="16" aria-hidden="true"><path fill="currentColor" d="M12 3a1 1 0 0 1 1 1v9.59l3.3-3.3a1 1 0 1 1 1.4 1.42l-5 5a1 1 0 0 1-1.4 0l-5-5a1 1 0 1 1 1.4-1.42l3.3 3.3V4a1 1 0 0 1 1-1zM5 19h14a1 1 0 1 1 0 2H5a1 1 0 1 1 0-2z"/></svg>
          Download File</a>` : ""}
      </div>
      ${item.description && kind !== "video" ? `<div class="course-desc">${richText(item.description)}</div>` : ""}
      ${viewer}
      ${item.description && kind === "video" ? `<div class="course-desc">${richText(item.description)}</div>` : ""}
      <nav class="doc-pager">${step(prev, "prev")}${step(next, "next")}</nav>`;
  }

  /** Text for the site search: the course, its materials and items. */
  function searchEntries(course, href, crumbs) {
    const info = course.course || {};
    const out = [{ title: course.title, path: crumbs.join(" › "), text: [info.code, info.term, info.instructors, course.summary, String(info.description || "").replace(/<[^>]*>/g, " ")].filter(Boolean).join(" "), href: href(), weight: 3 }];
    visible(info.materials).forEach((m) => {
      out.push({ title: m.title, path: [...crumbs, course.title].join(" › "), text: [m.intro, m.body].filter(Boolean).join(" ").replace(/<[^>]*>/g, " "), href: href(m.id), weight: 2 });
      visible(m.items).forEach((x) => out.push({ title: x.title, path: [...crumbs, course.title, m.title].join(" › "), text: [x.label, x.description].filter(Boolean).join(" "), href: href(m.id, x.id), weight: 1 }));
    });
    return out;
  }

  global.CourseView = { render, searchEntries, videoEmbed, pdfViewer };
})(window);
