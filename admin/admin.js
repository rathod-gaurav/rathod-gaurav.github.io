/*
 * Admin editor for the site.
 *
 * GitHub Pages only serves static files, so "logging in" means giving this page
 * a GitHub token that can write to the repository. Every change is kept as a
 * local draft and published as ONE commit through the GitHub API. GitHub Pages
 * then rebuilds the site (usually within a minute).
 */
(function () {
  "use strict";

  const DEFAULT_REPO = { owner: "rathod-gaurav", repo: "rathod-gaurav.github.io", branch: "main" };
  const SITE_JSON = "data/site.json";
  const NOTES_JSON = "data/notes.json";
  const LS = { token: "admin.token", repo: "admin.repo", draft: "admin.draft" };

  /* =============================== state =============================== */
  const S = {
    token: null,
    user: null,
    repo: JSON.parse(localStorage.getItem(LS.repo) || "null") || { ...DEFAULT_REPO },
    offline: false,
    site: null,
    notes: null,
    orig: { site: "", notes: "" },
    headSha: null,
    tree: new Set(),            // paths in the repo at load time
    uploads: new Map(),         // path -> { b64, url, text? }
    deletes: new Set(),         // paths to delete
    tab: "main",
    open: new Set(),            // expanded panels
  };

  /* ============================== helpers ============================== */
  function h(tag, props, ...kids) {
    const el = document.createElement(tag);
    for (const [k, v] of Object.entries(props || {})) {
      if (v == null || v === false) continue;
      if (k.startsWith("on")) el.addEventListener(k.slice(2).toLowerCase(), v);
      else if (k === "class") el.className = v;
      else if (k === "style") el.style.cssText = v;
      else if (k === "html") el.innerHTML = v;
      else if (["value", "checked", "disabled", "hidden", "multiple", "open", "accept", "selected"].includes(k)) el[k] = v;
      else el.setAttribute(k, v === true ? "" : v);
    }
    kids.flat(Infinity).forEach((c) => { if (c != null && c !== false) el.append(c instanceof Node ? c : String(c)); });
    return el;
  }
  const $ = (sel, root = document) => root.querySelector(sel);
  const slugify = (s) => String(s).toLowerCase().normalize("NFKD").replace(/[̀-ͯ]/g, "").replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 60) || "item";
  const uniqueId = (base, list) => { let id = slugify(base), n = 2; while ((list || []).some((x) => x.id === id)) id = `${slugify(base)}-${n++}`; return id; };
  const safeName = (n) => n.toLowerCase().replace(/[^a-z0-9._/-]+/g, "-").replace(/-+/g, "-");
  const dirOf = (p) => (p || "").replace(/[^/]*$/, "");

  function toast(msg, kind = "") {
    const t = $("#toast");
    t.className = "toast show " + kind;
    t.innerHTML = msg;
    clearTimeout(toast.timer);
    toast.timer = setTimeout(() => (t.className = "toast"), kind === "error" ? 9000 : 5000);
  }

  function utf8ToB64(str) {
    const bytes = new TextEncoder().encode(str);
    let bin = "";
    for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
    return btoa(bin);
  }
  const readFileB64 = (file) => new Promise((res, rej) => {
    const r = new FileReader();
    r.onload = () => res(String(r.result).split(",")[1] || "");
    r.onerror = rej;
    r.readAsDataURL(file);
  });
  const readFileText = (file) => file.text();

  /** URL for a stored path: a staged upload or the published file. */
  function resolve(p) {
    if (!p) return "";
    if (S.uploads.has(p)) return S.uploads.get(p).url;
    return Site.url(p);
  }

  /* ============================= GitHub API ============================ */
  async function gh(path, opts = {}) {
    const r = await fetch("https://api.github.com" + path, {
      ...opts,
      headers: {
        Accept: opts.accept || "application/vnd.github+json",
        Authorization: `Bearer ${S.token}`,
        "X-GitHub-Api-Version": "2022-11-28",
        ...(opts.body ? { "Content-Type": "application/json" } : {}),
      },
    });
    if (!r.ok) {
      let msg = r.status + " " + r.statusText;
      try { msg = (await r.json()).message || msg; } catch (e) { /* ignore */ }
      throw new Error(`GitHub API: ${msg}`);
    }
    return opts.accept && opts.accept.includes("raw") ? r.text() : r.json();
  }
  const repoPath = () => `/repos/${S.repo.owner}/${S.repo.repo}`;

  async function readRemote(path) {
    if (S.offline) return Site.getText(path);
    return gh(`${repoPath()}/contents/${path.split("/").map(encodeURIComponent).join("/")}?ref=${encodeURIComponent(S.repo.branch)}`, { accept: "application/vnd.github.raw+json" });
  }

  async function loadTree() {
    const ref = await gh(`${repoPath()}/git/ref/heads/${encodeURIComponent(S.repo.branch)}`);
    S.headSha = ref.object.sha;
    const t = await gh(`${repoPath()}/git/trees/${S.headSha}?recursive=1`);
    S.tree = new Set(t.tree.filter((x) => x.type === "blob").map((x) => x.path));
  }

  /** Commit a set of file changes atomically. files: [{ path, b64 | null }] */
  async function commitFiles(files, message) {
    const ref = await gh(`${repoPath()}/git/ref/heads/${encodeURIComponent(S.repo.branch)}`);
    const parent = ref.object.sha;
    if (S.headSha && parent !== S.headSha) {
      // Only warn when someone else changed a file we are about to write
      // (the TikZ workflow's own commits only add SVGs, so they never conflict).
      let clash = null;
      try {
        const cmp = await gh(`${repoPath()}/compare/${S.headSha}...${parent}`);
        const ours = new Set(files.map((f) => f.path));
        clash = (cmp.files || []).map((f) => f.filename).filter((p) => ours.has(p));
      } catch (e) { clash = ["(could not compare)"]; }
      if (clash.length && !confirm(`These files changed on GitHub since you opened the admin page (e.g. from another device):\n\n${clash.join("\n")}\n\nPublishing will overwrite them with your version. Continue?`)) {
        throw new Error("Publishing cancelled.");
      }
    }
    const base = await gh(`${repoPath()}/git/commits/${parent}`);
    const tree = [];
    for (const f of files) {
      if (f.b64 == null) { tree.push({ path: f.path, mode: "100644", type: "blob", sha: null }); continue; }
      const blob = await gh(`${repoPath()}/git/blobs`, { method: "POST", body: JSON.stringify({ content: f.b64, encoding: "base64" }) });
      tree.push({ path: f.path, mode: "100644", type: "blob", sha: blob.sha });
    }
    const newTree = await gh(`${repoPath()}/git/trees`, { method: "POST", body: JSON.stringify({ base_tree: base.tree.sha, tree }) });
    const commit = await gh(`${repoPath()}/git/commits`, { method: "POST", body: JSON.stringify({ message, tree: newTree.sha, parents: [parent] }) });
    await gh(`${repoPath()}/git/refs/heads/${encodeURIComponent(S.repo.branch)}`, { method: "PATCH", body: JSON.stringify({ sha: commit.sha }) });
    return commit;
  }

  /* ============================ change tracking ======================== */
  const siteStr = () => JSON.stringify(S.site, null, 2) + "\n";
  const notesStr = () => JSON.stringify(S.notes, null, 2) + "\n";

  function pendingChanges() {
    const list = [];
    if (siteStr() !== S.orig.site) list.push({ path: SITE_JSON, kind: "edit" });
    if (notesStr() !== S.orig.notes) list.push({ path: NOTES_JSON, kind: "edit" });
    for (const p of S.uploads.keys()) list.push({ path: p, kind: S.tree.has(p) ? "replace" : "add" });
    for (const p of S.deletes) if (!S.uploads.has(p)) list.push({ path: p, kind: "delete" });
    return list;
  }

  let saveTimer;
  function changed() {
    clearTimeout(saveTimer);
    saveTimer = setTimeout(() => {
      localStorage.setItem(LS.draft, JSON.stringify({ site: S.site, notes: S.notes, at: Date.now(), repo: S.repo }));
    }, 300);
    updateBar();
  }

  function updateBar() {
    const n = pendingChanges().length;
    const badge = $("#pending-count");
    if (badge) { badge.textContent = n; badge.parentElement.classList.toggle("has", n > 0); }
    const pub = $("#publish-btn");
    if (pub) pub.disabled = n === 0 || S.offline;
  }

  function stage(path, b64, opts = {}) {
    const old = S.uploads.get(path);
    if (old?.url?.startsWith("blob:")) URL.revokeObjectURL(old.url);
    const bytes = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
    const type = /\.svg$/i.test(path) ? "image/svg+xml" : /\.(tex|txt|bib)$/i.test(path) ? "text/plain" : "";
    S.uploads.set(path, { b64, url: URL.createObjectURL(new Blob([bytes], type ? { type } : {})), text: opts.text });
    S.deletes.delete(path);
    changed();
  }

  function removePrefix(prefix) {
    for (const p of S.tree) if (p.startsWith(prefix)) S.deletes.add(p);
    for (const p of [...S.uploads.keys()]) if (p.startsWith(prefix)) S.uploads.delete(p);
  }

  /** All files (published + staged, minus deleted) directly inside `dir`. */
  function filesIn(dir) {
    const out = new Set();
    for (const p of S.tree) if (p.startsWith(dir) && !p.slice(dir.length).includes("/") && !S.deletes.has(p)) out.add(p);
    for (const p of S.uploads.keys()) if (p.startsWith(dir) && !p.slice(dir.length).includes("/")) out.add(p);
    return [...out].sort();
  }

  async function pickFiles({ accept = "", multiple = false } = {}) {
    return new Promise((res) => {
      const inp = h("input", { type: "file", accept, multiple, style: "display:none" });
      inp.addEventListener("change", () => { res([...inp.files]); inp.remove(); });
      document.body.append(inp);
      inp.click();
    });
  }

  async function uploadInto(dir, files) {
    const paths = [];
    for (const f of files) {
      if (f.size > 25 * 1024 * 1024) { toast(`${f.name} is larger than 25 MB, which GitHub can't take through the API.`, "error"); continue; }
      const path = dir + safeName(f.name);
      stage(path, await readFileB64(f));
      paths.push(path);
    }
    return paths;
  }

  /* ============================ form widgets =========================== */
  function field(label, input, hint) {
    return h("label", { class: "field" }, h("span", { class: "field-label" }, label), input, hint ? h("span", { class: "hint" }, hint) : null);
  }
  function text(label, obj, key, opts = {}) {
    const inp = h("input", { type: "text", value: obj[key] ?? "", placeholder: opts.placeholder || "", oninput: (e) => { obj[key] = e.target.value; opts.onchange?.(e.target.value); changed(); } });
    return field(label, inp, opts.hint);
  }
  function area(label, obj, key, opts = {}) {
    const ta = h("textarea", { rows: opts.rows || 3, placeholder: opts.placeholder || "", class: opts.mono ? "mono" : "", oninput: (e) => { obj[key] = e.target.value; changed(); } });
    ta.value = obj[key] ?? "";
    return field(label, ta, opts.hint);
  }
  function toggle(label, obj, key, onchange) {
    const inp = h("input", { type: "checkbox", checked: obj[key] !== false, onchange: (e) => { obj[key] = e.target.checked; changed(); onchange?.(); } });
    return h("label", { class: "toggle" }, inp, h("span", {}, label));
  }
  function image(label, obj, key, dir) {
    const thumb = h("img", { class: "thumb", alt: "" });
    const inp = h("input", { type: "text", value: obj[key] || "", placeholder: "path or URL", oninput: (e) => { obj[key] = e.target.value.trim(); refresh(); changed(); } });
    function refresh() { thumb.src = resolve(obj[key]) || "data:image/svg+xml,<svg xmlns='http://www.w3.org/2000/svg'/>"; thumb.classList.toggle("empty", !obj[key]); }
    refresh();
    const up = h("button", { type: "button", class: "btn sm", onclick: async () => {
      const [f] = await pickFiles({ accept: "image/*" });
      if (!f) return;
      const [p] = await uploadInto(dir, [f]);
      if (p) { obj[key] = p; inp.value = p; refresh(); changed(); }
    } }, "Upload…");
    const clr = h("button", { type: "button", class: "btn sm ghost", title: "Remove image", onclick: () => { obj[key] = ""; inp.value = ""; refresh(); changed(); } }, "✕");
    return h("div", { class: "field" }, h("span", { class: "field-label" }, label), h("div", { class: "image-field" }, thumb, inp, up, clr));
  }

  /** Editable list of objects with add / remove / reorder. */
  function listEditor(label, arr, render, make, opts = {}) {
    const wrap = h("div", { class: "list-editor" });
    const draw = () => {
      wrap.replaceChildren(
        h("div", { class: "list-head" }, h("span", { class: "field-label" }, label),
          h("button", { type: "button", class: "btn sm", onclick: () => { arr[opts.prepend ? "unshift" : "push"](make()); changed(); draw(); } }, opts.addLabel || "+ Add")),
        ...(arr.length ? [] : [h("div", { class: "hint" }, "Nothing here yet.")]),
        ...arr.map((item, i) => h("div", { class: "list-item" + (item && item.visible === false ? " archived" : "") },
          h("div", { class: "list-item-body" }, render(item, i, draw)),
          h("div", { class: "list-item-tools" },
            h("button", { type: "button", class: "icon", title: "Move up", disabled: i === 0, onclick: () => { [arr[i - 1], arr[i]] = [arr[i], arr[i - 1]]; changed(); draw(); } }, "↑"),
            h("button", { type: "button", class: "icon", title: "Move down", disabled: i === arr.length - 1, onclick: () => { [arr[i + 1], arr[i]] = [arr[i], arr[i + 1]]; changed(); draw(); } }, "↓"),
            h("button", { type: "button", class: "icon danger", title: "Remove", onclick: () => { if (confirm(opts.confirm || "Remove this item?")) { opts.onRemove?.(item); arr.splice(i, 1); changed(); draw(); } } }, "🗑")))),
        ...(opts.footer ? [opts.footer(draw)] : []));
    };
    draw();
    return wrap;
  }

  /** Collapsible panel with a header toolbar. */
  function panel(key, header, body, opts = {}) {
    const isOpen = S.open.has(key);
    const p = h("div", { class: "panel" + (opts.archived ? " archived" : "") + (isOpen ? " open" : "") });
    const head = h("div", { class: "panel-head" },
      h("button", { type: "button", class: "caret", "aria-label": "Expand", onclick: () => { S.open.has(key) ? S.open.delete(key) : S.open.add(key); p.classList.toggle("open"); } }, "▸"),
      h("div", { class: "panel-title", onclick: () => head.firstChild.click() }, header),
      h("div", { class: "panel-tools" }, opts.tools || []));
    p.append(head, h("div", { class: "panel-body" }, typeof body === "function" ? (isOpen ? body() : lazy(p, body)) : body));
    return p;
  }
  function lazy(p, fn) {
    const holder = h("div");
    const obs = new MutationObserver(() => { if (p.classList.contains("open") && !holder.dataset.done) { holder.dataset.done = 1; holder.replaceWith(fn()); obs.disconnect(); } });
    obs.observe(p, { attributes: true, attributeFilter: ["class"] });
    return holder;
  }

  function visBadge(obj) {
    return obj.visible === false ? h("span", { class: "badge muted" }, "Archived") : h("span", { class: "badge ok" }, "Visible");
  }
  function moveTools(arr, i, redraw) {
    return [
      h("button", { type: "button", class: "icon", title: "Move up", disabled: i === 0, onclick: (e) => { e.stopPropagation(); [arr[i - 1], arr[i]] = [arr[i], arr[i - 1]]; changed(); redraw(); } }, "↑"),
      h("button", { type: "button", class: "icon", title: "Move down", disabled: i === arr.length - 1, onclick: (e) => { e.stopPropagation(); [arr[i + 1], arr[i]] = [arr[i], arr[i + 1]]; changed(); redraw(); } }, "↓"),
    ];
  }
  function archiveBtn(obj, redraw) {
    const hidden = obj.visible === false;
    return h("button", { type: "button", class: "btn sm " + (hidden ? "" : "ghost"), title: hidden ? "Show on the site" : "Hide from the site but keep it", onclick: (e) => { e.stopPropagation(); obj.visible = hidden; changed(); redraw(); } }, hidden ? "Unarchive" : "Archive");
  }

  /* ============================== modals =============================== */
  function modal(title, content, { wide = false, actions = [] } = {}) {
    const close = () => { back.remove(); document.removeEventListener("keydown", onKey); };
    const onKey = (e) => { if (e.key === "Escape") close(); };
    document.addEventListener("keydown", onKey);
    const back = h("div", { class: "modal-back", onclick: (e) => { if (e.target === back) close(); } },
      h("div", { class: "modal" + (wide ? " wide" : "") },
        h("div", { class: "modal-head" }, h("h3", {}, title), h("div", { class: "modal-actions" }, actions, h("button", { type: "button", class: "btn ghost", onclick: close }, "Close"))),
        h("div", { class: "modal-body" }, content)));
    document.body.append(back);
    return { close, el: back };
  }

  /* ============================== main page ============================ */
  const SECTION_TYPES = {
    profile: "Profile / introduction",
    affiliations: "Logos row (affiliations)",
    news: "News list",
    entries: "Entries (publications, research, projects…)",
    html: "Custom HTML",
  };
  const IMG_DIR = "assets/uploads/";

  function sectionBody(s) {
    const parts = [];
    parts.push(h("div", { class: "row" }, text("Heading", s, "title", { onchange: () => $(`[data-sec-title="${s.id}"]`).textContent = s.title || "(untitled)" }),
      s.type === "profile" ? h("div") : h("div", { class: "field" }, h("span", { class: "field-label" }, "Options"), toggle("Show heading on page", s, "showTitle"))));
    switch (s.type) {
      case "profile":
        parts.push(text("Name", s, "name"), image("Photo", s, "photo", IMG_DIR));
        s.paragraphs ||= [];
        parts.push(listEditor("Paragraphs (HTML allowed, e.g. <a href=…>, <b>)", s.paragraphs, (p, i) => {
          const ta = h("textarea", { rows: 3, oninput: (e) => { s.paragraphs[i] = e.target.value; changed(); } });
          ta.value = p;
          return ta;
        }, () => "New paragraph."));
        s.links ||= [];
        parts.push(listEditor("Links under the introduction", s.links, (l) => h("div", { class: "row" }, text("Label", l, "label"), text("URL", l, "url", { placeholder: "https://… or mailto:… or a file path" })), () => ({ label: "Link", url: "" })));
        break;
      case "affiliations":
        s.items ||= [];
        parts.push(listEditor("Logos", s.items, (it) => h("div", {}, image("Logo", it, "image", IMG_DIR), h("div", { class: "row" }, text("Line 1", it, "line1"), text("Line 2", it, "line2"))), () => ({ image: "", line1: "", line2: "" })));
        break;
      case "news":
        s.items ||= [];
        parts.push(listEditor("News items (newest first)", s.items, (it) => h("div", { class: "row news-row" }, text("Date", it, "date", { placeholder: "Jan 2027" }), text("Text (HTML allowed)", it, "text")), () => ({ date: "", text: "" }), { prepend: true }));
        break;
      case "entries":
        s.items ||= [];
        parts.push(listEditor("Entries", s.items, (it, i, redraw) => h("div", {},
          h("div", { class: "row" }, text("Title", it, "title"), text("Title link (optional)", it, "url")),
          h("div", { class: "row" }, image("Image", it, "image", IMG_DIR), image("Image on hover (e.g. a GIF)", it, "hoverImage", IMG_DIR)),
          h("div", { class: "row" }, text("Authors (HTML)", it, "authors", { placeholder: "A. Author, <b>Gaurav Rathod</b>" }), text("Venue / subtitle (HTML)", it, "venue", { placeholder: "<em>Conference 2027</em>" })),
          area("Description (HTML)", it, "description", { rows: 2 }),
          listEditor("Links", (it.links ||= []), (l) => h("div", { class: "row" }, text("Label", l, "label"), text("URL", l, "url")), () => ({ label: "Paper", url: "" })),
          area("BibTeX (optional)", it, "bibtex", { rows: 3, mono: true }),
          toggle("Visible (untick to archive just this entry)", it, "visible", redraw)),
        () => ({ title: "New entry", url: "", image: "", hoverImage: "", authors: "", venue: "", links: [], bibtex: "", description: "", visible: true })));
        break;
      default:
        parts.push(area("HTML", s, "html", { rows: 8, mono: true }));
    }
    return h("div", { class: "stack" }, parts);
  }

  function renderMainTab(root) {
    const secs = (S.site.sections ||= []);
    const redraw = () => renderTab();
    root.append(h("div", { class: "tab-intro" },
      h("p", {}, "Each heading of the Main page is a section. Expand a section to edit it. ", h("b", {}, "Archive"), " hides a section from the site without deleting it, so you can bring it back later."),
      h("button", { type: "button", class: "btn", onclick: previewMain }, "Preview Main page")));
    secs.forEach((s, i) => {
      root.append(panel("sec:" + s.id,
        [h("span", { class: "type-chip" }, s.type), h("strong", { "data-sec-title": s.id }, s.title || "(untitled)"), visBadge(s)],
        () => sectionBody(s),
        { archived: s.visible === false, tools: [archiveBtn(s, redraw), ...moveTools(secs, i, redraw),
          h("button", { type: "button", class: "icon danger", title: "Delete section", onclick: (e) => { e.stopPropagation(); if (confirm(`Delete the section “${s.title}” permanently?\n\nTip: use Archive to hide it instead.`)) { secs.splice(i, 1); changed(); redraw(); } } }, "🗑")] }));
    });
    const sel = h("select", {}, Object.entries(SECTION_TYPES).map(([k, v]) => h("option", { value: k }, v)));
    const title = h("input", { type: "text", placeholder: "Heading, e.g. Teaching" });
    root.append(h("div", { class: "add-row" }, h("strong", {}, "Add a section:"), title, sel,
      h("button", { type: "button", class: "btn primary", onclick: () => {
        const t = title.value.trim() || SECTION_TYPES[sel.value];
        const s = { id: uniqueId(t, secs), type: sel.value, title: t, visible: true };
        if (sel.value === "profile") Object.assign(s, { name: S.site.siteTitle || "", photo: "", paragraphs: [], links: [] });
        else if (sel.value === "html") s.html = "<p>Write HTML here.</p>";
        else s.items = [];
        secs.push(s); S.open.add("sec:" + s.id); changed(); redraw();
      } }, "Add")));
  }

  function previewMain() {
    const el = h("div", { class: "page preview-page" });
    MainRenderer.render(S.site, el, resolve);
    modal("Preview — Main page (draft)", el, { wide: true });
  }

  /* ================================ notes ============================== */
  const texTemplate = (title) => `\\documentclass{article}
\\usepackage{amsmath,amssymb,amsthm,graphicx,hyperref}

\\title{${title}}

\\begin{document}
\\maketitle

\\section{Introduction}
Write your notes here. Inline math $e^{i\\pi} + 1 = 0$ and display math:
\\begin{equation}
  \\nabla \\cdot \\mathbf{u} = 0 .
\\end{equation}

\\section{Details}

\\end{document}
`;

  function topicDir(cardId, path) { return `notes/${cardId}/${path.join("/")}/`; }

  async function getTex(topic) {
    if (!topic.tex) return "";
    const up = S.uploads.get(topic.tex);
    if (up) return up.text ?? new TextDecoder().decode(Uint8Array.from(atob(up.b64), (c) => c.charCodeAt(0)));
    try { return await readRemote(topic.tex); } catch (e) { return ""; }
  }

  /** Rewrite image URLs in a preview so staged (unpublished) figures show up. */
  function fixPreviewImages(el) {
    el.querySelectorAll("img").forEach((img) => {
      const raw = img.getAttribute("src") || "";
      if (raw.startsWith("@@/")) { const p = raw.slice(3); img.src = resolve(p); }
    });
  }

  /* ---- TikZ in the preview -------------------------------------------------
   * Diagrams already compiled on GitHub show their SVG. Any other (new or edited)
   * diagram is drawn in the browser with TikZJax (TeX compiled to WebAssembly), which
   * is close to, but not exactly, the final result. Only the admin loads TikZJax. */
  const TIKZJAX = "https://cdn.jsdelivr.net/npm/@drgrice1/tikzjax@1.0.0-beta24/dist/";
  const TIKZJAX_PACKAGES = new Set(["amsbsy", "amsfonts", "amsgen", "amsmath", "amsopn", "amssymb", "amstext", "array",
    "etoolbox", "hf-tikz", "pgfplots", "tikz-3dplot", "tikz-cd", "xparse"]);
  // Preamble commands copied into the TikZJax preamble (with their arguments).
  const TIKZ_PREAMBLE_RE = /\\(tikzset|pgfplotsset|usepgfplotslibrary|tikzstyle|definecolor|colorlet|newcommand|renewcommand|providecommand|DeclareMathOperator\*?|def)(?![A-Za-z])/g;
  let tikzjaxLoaded = false;

  function loadTikzJax() {
    if (tikzjaxLoaded) return;
    tikzjaxLoaded = true;
    document.head.append(h("link", { rel: "stylesheet", href: TIKZJAX + "fonts.css" }), h("script", { src: TIKZJAX + "tikzjax.js" }));
  }

  /** End index of a command's arguments ([..], {..}, or a control-sequence name for \newcommand/\def). */
  function commandEnd(src, i, name) {
    let j = i;
    for (;;) {
      let k = j;
      while (/[ \t\n]/.test(src[k] || "")) k++;
      if (src[k] === "{") {
        let depth = 0;
        for (; k < src.length; k++) {
          if (src[k] === "\\") { k++; continue; }
          if (src[k] === "{") depth++;
          else if (src[k] === "}" && --depth === 0) break;
        }
        j = k + 1;
      } else if (src[k] === "[") {
        const e = src.indexOf("]", k);
        j = e === -1 ? src.length : e + 1;
      } else if (/^(newcommand|renewcommand|providecommand|def)$/.test(name) && src[k] === "\\" && j === i) {
        const m = /^\\[A-Za-z]+[^{]*/.exec(src.slice(k));
        j = k + (m ? m[0].length : 1);
      } else return j;
    }
  }

  function tikzjaxOptions(preamble) {
    const packages = { amsmath: "", amssymb: "" };
    for (const m of preamble.matchAll(/\\usepackage\s*(?:\[([^\]]*)\])?\s*\{([^}]*)\}/g)) {
      for (const name of m[2].split(",").map((x) => x.trim())) if (TIKZJAX_PACKAGES.has(name)) packages[name] = m[1] || "";
    }
    const libraries = [...preamble.matchAll(/\\usetikzlibrary\s*\{([^}]*)\}/g)].flatMap((m) => m[1].split(",").map((x) => x.trim()).filter(Boolean));
    const extra = [];
    for (const m of preamble.matchAll(TIKZ_PREAMBLE_RE)) {
      let cmd = preamble.slice(m.index, commandEnd(preamble, m.index + m[0].length, m[1]));
      if (m[1] === "pgfplotsset") cmd = cmd.replace(/compat\s*=\s*[\w.]+\s*,?/g, "");
      extra.push(cmd);
    }
    return { packages, libraries: [...new Set(libraries)].join(","), extra: extra.join("\n") };
  }

  function previewTikz(content, doc) {
    const byHash = new Map((doc.tikz || []).map((t) => [t.hash, t]));
    content.querySelectorAll(".tex-tikz[data-tikz]").forEach((box) => {
      const img = box.querySelector("img");
      const t = byHash.get(box.dataset.tikz);
      if (!img || !t) return;
      const draw = () => {
        if (box.dataset.preview || !box.isConnected) return;
        box.dataset.preview = "1";
        const o = tikzjaxOptions(t.preamble);
        const script = h("script", { type: "text/tikz", "data-tex-packages": JSON.stringify(o.packages) });
        if (o.libraries) script.dataset.tikzLibraries = o.libraries;
        if (o.extra) script.dataset.addToPreamble = o.extra;
        script.textContent = t.source;
        const holder = h("div", { class: "tikz-preview-draw" }, script);
        box.classList.remove("missing");
        box.classList.add("previewing");
        box.replaceChildren(holder,
          h("div", { class: "tikz-preview-note" }, "Preview drawing — the exact version is compiled on GitHub when you publish."));
        // TikZJax shows a broken image when TeX fails: replace it with an explanation.
        new MutationObserver((_, obs) => {
          if (holder.querySelector('img[src*="invalid.site"]')) {
            obs.disconnect();
            box.classList.remove("previewing");
            box.replaceChildren(h("div", { class: "tex-unsupported tikz-fail" },
              "This diagram can't be drawn in the preview (the browser version of TikZ doesn't support everything it uses). " +
              "It will still be compiled on GitHub when you publish — if that fails too, the error is in the repository's Actions tab."));
          } else if (holder.querySelector("svg") && !holder.querySelector("svg animate")) obs.disconnect();
        }).observe(holder, { childList: true, subtree: true });
        loadTikzJax();
      };
      img.addEventListener("error", draw);
    });
  }

  async function renderTexInto(content, toc, tex, dir) {
    // Render with a marker base so that we can map figures to staged uploads.
    const doc = LatexRenderer.render(tex, { baseUrl: "@@/" + dir });
    content.innerHTML = doc.html;
    fixPreviewImages(content);
    previewTikz(content, doc);
    if (toc) toc.innerHTML = doc.sections.filter((s) => s.level <= 1).map((s) => `<li><a href="#" data-id="${s.id}">${s.number ? `<span class="num">${s.number}</span>` : ""}${s.titleHtml}</a></li>`).join("") || '<li class="hint">No \\section found</li>';
    toc?.querySelectorAll("a").forEach((a) => a.addEventListener("click", (e) => { e.preventDefault(); content.querySelector("#" + CSS.escape(a.dataset.id))?.scrollIntoView({ behavior: "smooth", block: "start" }); }));
    await Site.typeset(content, doc.macros);
    if (toc) await Site.typeset(toc, doc.macros);
  }

  /** Side-by-side LaTeX editor with live preview. */
  async function editTex(card, topic, path) {
    const dir = topicDir(card.id, path);
    if (!topic.tex) topic.tex = dir + "main.tex";
    const src = (await getTex(topic)) || texTemplate(topic.title);
    const ta = h("textarea", { class: "mono tex-src", spellcheck: "false" });
    ta.value = src;
    const toc = h("ol", {});
    const content = h("div", {});
    const status = h("span", { class: "hint" }, "");
    let t;
    const update = () => { clearTimeout(t); t = setTimeout(() => renderTexInto(content, toc, ta.value, dir), 400); };
    ta.addEventListener("input", update);
    ta.addEventListener("keydown", (e) => { if (e.key === "Tab") { e.preventDefault(); ta.setRangeText("  ", ta.selectionStart, ta.selectionEnd, "end"); } });
    const save = () => { stage(topic.tex, utf8ToB64(ta.value), { text: ta.value }); status.textContent = "Saved to draft."; renderTab(); };
    const m = modal(`LaTeX — ${topic.title}`, h("div", { class: "tex-editor" },
      h("div", { class: "tex-editor-src" }, h("div", { class: "hint" }, "Source: ", h("code", {}, topic.tex), ". Images: upload them to this topic and use \\includegraphics{name.png}."), ta),
      h("div", { class: "tex-editor-preview" }, h("div", { class: "doc-layout mini" }, h("aside", { class: "doc-toc" }, h("h4", {}, "Contents"), toc), h("article", { class: "doc-content" }, content)))),
    { wide: true, actions: [status, h("button", { type: "button", class: "btn primary", onclick: () => { save(); m.close(); } }, "Save to draft")] });
    renderTexInto(content, toc, ta.value, dir);
  }

  async function previewTopic(card, topic, path) {
    const dir = topicDir(card.id, path);
    const toc = h("ol", {}), content = h("div", {}, h("div", { class: "doc-loading" }, "Loading…"));
    modal(`Preview — ${topic.title}`, h("div", { class: "doc-layout" }, h("aside", { class: "doc-toc" }, h("h4", {}, "Contents"), toc),
      h("article", { class: "doc-content" }, h("h1", { class: "doc-title" }, topic.title), topic.summary ? h("p", { class: "doc-summary" }, topic.summary) : null, content)), { wide: true });
    const tex = await getTex(topic);
    if (!tex) { content.innerHTML = '<div class="empty">No LaTeX file yet.</div>'; return; }
    await renderTexInto(content, toc, tex, topic.tex ? dirOf(topic.tex) : dir);
    NotesView.paginate(content, { links: [...toc.querySelectorAll("a[data-id]")], useHash: false });
  }

  async function uploadTex(card, topic, path) {
    const [f] = await pickFiles({ accept: ".tex,text/x-tex,text/plain" });
    if (!f) return;
    const txt = await readFileText(f);
    topic.tex ||= topicDir(card.id, path) + "main.tex";
    stage(topic.tex, utf8ToB64(txt), { text: txt });
    renderTab();
    const missing = LatexRenderer.figures(txt).filter((r) => !fileExists(dirOf(topic.tex) + r));
    if (missing.length && !S.offline) {
      toast(`Staged <b>${f.name}</b>. It uses ${missing.length} image${missing.length === 1 ? "" : "s"} that ${missing.length === 1 ? "isn't" : "aren't"} uploaded yet.`);
      filesDialog(card, topic, path);
    } else toast(`Staged <b>${f.name}</b> as <code>${topic.tex}</code>.`);
  }

  const IMG_RE = /\.(png|jpe?g|gif|svg|webp|avif)$/i;
  const stem = (p) => p.split("/").pop().replace(/\.[^.]+$/, "").toLowerCase();
  const fileExists = (p) => S.uploads.has(p) || (S.tree.has(p) && !S.deletes.has(p));

  /** Files under `dir` (including figure subfolders), excluding subtopic folders. */
  function filesUnder(dir, topic) {
    const kids = new Set((topic.children || []).map((c) => c.id + "/"));
    const keep = (p) => p.startsWith(dir) && !p.slice(dir.length).startsWith("_tikz/") && ![...kids].some((k) => p.slice(dir.length).startsWith(k));
    const out = new Set();
    for (const p of S.tree) if (keep(p) && !S.deletes.has(p)) out.add(p);
    for (const p of S.uploads.keys()) if (keep(p)) out.add(p);
    return [...out].sort();
  }

  /** Stage image files for the figures a .tex references, matching by file name. */
  async function uploadFigures(dir, refs, files) {
    const byStem = new Map(refs.map((r) => [stem(r), r]));
    let matched = 0;
    const loose = [];
    for (const f of files) {
      const ref = byStem.get(stem(f.name));
      if (ref) { stage(dir + ref, await readFileB64(f)); matched++; }
      else loose.push(f);
    }
    if (loose.length) await uploadInto(dir, loose);
    return { matched, loose: loose.length };
  }

  async function filesDialog(card, topic, path) {
    const dir = topic.tex ? dirOf(topic.tex) : topicDir(card.id, path);
    const refs = LatexRenderer.figures(await getTex(topic));
    const figEl = h("div", { class: "file-list" });
    const listEl = h("div", { class: "file-list" });
    const thumbOrIcon = (p) => (IMG_RE.test(p) ? h("img", { src: resolve(p), class: "thumb" }) : h("span", { class: "file-icon" }, "📄"));
    const missingBadge = h("span", { class: "badge danger" });
    const draw = () => {
      const missing = refs.filter((r) => !fileExists(dir + r)).length;
      missingBadge.textContent = `${missing} missing`;
      missingBadge.hidden = !missing || S.offline;
      figEl.replaceChildren(...(refs.length ? refs.map((r) => {
        const p = dir + r, ok = fileExists(p);
        return h("div", { class: "file-row" },
          ok ? thumbOrIcon(p) : h("span", { class: "file-icon" }, "🖼"),
          h("code", {}, r),
          S.offline ? h("span", { class: "badge" }, "log in to check") : ok ? h("span", { class: "badge " + (S.uploads.has(p) ? "warn" : "ok") }, S.uploads.has(p) ? "unpublished" : "found") : h("span", { class: "badge danger" }, "missing"),
          h("button", { type: "button", class: "btn sm", onclick: async () => {
            const [f] = await pickFiles({ accept: "image/*" });
            if (!f) return;
            stage(p, await readFileB64(f));
            draw(); renderTab();
          } }, ok ? "Replace…" : "Upload…"));
      }) : [h("div", { class: "hint" }, "The .tex file doesn't reference any images (\\includegraphics).")]));
      const files = filesUnder(dir, topic);
      listEl.replaceChildren(...(files.length ? files.map((p) => h("div", { class: "file-row" },
        thumbOrIcon(p),
        h("code", {}, p.slice(dir.length)), S.uploads.has(p) ? h("span", { class: "badge warn" }, "unpublished") : null,
        h("button", { type: "button", class: "icon danger", title: "Delete file", onclick: () => {
          if (!confirm(`Delete ${p}?`)) return;
          if (S.uploads.has(p)) S.uploads.delete(p);
          if (S.tree.has(p)) S.deletes.add(p);
          if (p === topic.tex) topic.tex = "";
          changed(); draw(); renderTab();
        } }, "🗑"))) : [h("div", { class: "hint" }, "No files yet.")]));
    };
    draw();
    modal(`Files — ${topic.title}`, h("div", { class: "stack" },
      h("div", { class: "subhead" }, `Figures used by the .tex file (${refs.length})`),
      h("p", { class: "hint" }, "Select all the images at once with “Upload figures…”: each one is matched to its \\includegraphics by file name (so plot.png fills figures/plot.png) and saved where the .tex expects it. Browsers can't show PDF/EPS figures, so export those as PNG with the same name (\\includegraphics{mesh.pdf} loads mesh.png)."),
      h("div", { class: "btn-row" },
        h("button", { type: "button", class: "btn primary", onclick: async () => {
          const fs = await pickFiles({ accept: "image/*", multiple: true });
          if (!fs.length) return;
          const r = await uploadFigures(dir, refs, fs);
          toast(`Matched ${r.matched} figure${r.matched === 1 ? "" : "s"}` + (r.loose ? `; ${r.loose} other file${r.loose === 1 ? "" : "s"} added to the folder.` : "."));
          draw(); renderTab();
        } }, "Upload figures…"),
        missingBadge),
      figEl,
      h("div", { class: "subhead" }, "All files in this topic's folder"),
      h("p", { class: "hint" }, "Folder: ", h("code", {}, dir)),
      h("div", {}, h("button", { type: "button", class: "btn", onclick: async () => { const fs = await pickFiles({ multiple: true }); await uploadInto(dir, fs); draw(); renderTab(); } }, "Upload other files…")),
      listEl));
  }

  function topicNode(card, list, topic, i, path, depth, redraw) {
    if (topic.type === "course") return courseNode(card, list, topic, i, path, redraw);
    const key = "topic:" + card.id + "/" + path.join("/");
    const hasTex = topic.tex && (S.uploads.has(topic.tex) || (S.tree.has(topic.tex) && !S.deletes.has(topic.tex)) || S.offline);
    const kids = (topic.children ||= []);
    return panel(key,
      [h("strong", {}, topic.title), visBadge(topic),
        hasTex ? h("span", { class: "badge" }, "tex") : h("span", { class: "badge warn" }, "no .tex"),
        kids.length ? h("span", { class: "badge" }, `${kids.length} sub`) : null,
        topic.tex && S.uploads.has(topic.tex) ? h("span", { class: "badge warn" }, "unpublished") : null],
      () => h("div", { class: "stack" },
        h("div", { class: "row" }, text("Title", topic, "title"), h("div", { class: "field" }, h("span", { class: "field-label" }, "ID (used in the URL)"), h("code", { class: "id" }, topic.id))),
        area("Short summary (shown on the box)", topic, "summary", { rows: 2 }),
        h("div", { class: "btn-row" },
          h("button", { type: "button", class: "btn primary", onclick: () => editTex(card, topic, path) }, hasTex ? "Edit LaTeX" : "Write LaTeX"),
          h("button", { type: "button", class: "btn", onclick: () => uploadTex(card, topic, path) }, hasTex ? "Replace .tex file…" : "Upload .tex file…"),
          h("button", { type: "button", class: "btn", onclick: () => filesDialog(card, topic, path) }, "Figures / files…"),
          h("button", { type: "button", class: "btn", onclick: () => previewTopic(card, topic, path) }, "Preview")),
        h("div", { class: "subhead" }, "Subtopics"),
        h("div", { class: "tree" }, kids.map((k, j) => topicNode(card, kids, k, j, [...path, k.id], depth + 1, redraw))),
        addTopicRow(card, kids, path, redraw, "Add subtopic")),
      { archived: topic.visible === false, tools: [archiveBtn(topic, redraw), ...moveTools(list, i, redraw),
        h("button", { type: "button", class: "icon danger", title: "Delete topic", onclick: (e) => {
          e.stopPropagation();
          if (!confirm(`Delete “${topic.title}”, its subtopics and all of its files?\n\nTip: use Archive to hide it instead.`)) return;
          removePrefix(topicDir(card.id, path));
          if (topic.tex) removePrefix(dirOf(topic.tex));
          list.splice(i, 1); changed(); redraw();
        } }, "🗑")] });
  }

  /* ------------------------------ courses ------------------------------ */
  // Ids of sections / items created in this session follow their title until published.
  const fresh = new WeakSet();
  const MAT_KINDS = { pdf: "PDF notes (table with View PDF)", video: "Videos (table with Watch)", page: "Text page" };

  function courseNode(card, list, topic, i, path, redraw) {
    const key = "topic:" + card.id + "/" + path.join("/");
    const dir = topicDir(card.id, path);
    const info = (topic.course ||= {});
    const mats = (info.materials ||= []);
    const nItems = mats.reduce((n, m) => n + (m.items || []).length, 0);
    return panel(key,
      [h("strong", {}, topic.title), visBadge(topic), h("span", { class: "badge course" }, "course"),
        h("span", { class: "badge" }, `${mats.length} section${mats.length === 1 ? "" : "s"} · ${nItems} item${nItems === 1 ? "" : "s"}`)],
      () => h("div", { class: "stack" },
        h("div", { class: "row" }, text("Course title", topic, "title"), h("div", { class: "field" }, h("span", { class: "field-label" }, "ID (used in the URL)"), h("code", { class: "id" }, topic.id))),
        area("Short summary (shown on the box)", topic, "summary", { rows: 2 }),
        h("div", { class: "row" }, text("Course number", info, "code", { placeholder: "e.g. ME 903" }), text("Term", info, "term", { placeholder: "e.g. Spring 2026" })),
        h("div", { class: "row" }, text("Instructor(s)", info, "instructors"), text("Level", info, "level", { placeholder: "e.g. Graduate" })),
        area("Course description (course home page)", info, "description", { rows: 6, hint: "Plain text: a blank line starts a new paragraph. HTML is also accepted." }),
        h("div", { class: "subhead" }, "Course material (listed in the left sidebar)"),
        listEditor("Sections", mats, (m) => materialEditor(card, topic, dir, m, mats),
          () => { const m = { id: uniqueId("new-section", mats), title: "", kind: "pdf", intro: "", visible: true, items: [] }; fresh.add(m); return m; },
          { addLabel: "+ Add section", confirm: "Remove this section and its uploaded files?", onRemove: (m) => { removePrefix(dir + m.id + "/"); (m.items || []).forEach((x) => x.file && x.file.startsWith(dir) && removePrefix(x.file)); } }),
        h("div", { class: "btn-row" }, h("button", { type: "button", class: "btn", onclick: () => previewCourse(card, topic, path) }, "Preview course"))),
      { archived: topic.visible === false, tools: [archiveBtn(topic, redraw), ...moveTools(list, i, redraw),
        h("button", { type: "button", class: "icon danger", title: "Delete course", onclick: (e) => {
          e.stopPropagation();
          if (!confirm(`Delete the course “${topic.title}” and all of its files?\n\nTip: use Archive to hide it instead.`)) return;
          removePrefix(dir);
          list.splice(i, 1); changed(); redraw();
        } }, "🗑")] });
  }

  function materialEditor(card, topic, dir, m, mats) {
    const items = (m.items ||= []);
    const kindSel = h("select", { onchange: (e) => { m.kind = e.target.value; changed(); redrawBody(); } },
      Object.entries(MAT_KINDS).map(([k, v]) => h("option", { value: k, selected: (m.kind || "pdf") === k }, v)));
    const idCode = h("code", { class: "id" }, m.id);
    const body = h("div", { class: "stack" });
    const redrawBody = () => {
      const parts = [area("Intro text (above the table)", m, "intro", { rows: 2 })];
      if (m.kind === "page") parts.push(area("Page text", m, "body", { rows: 8, hint: "Plain text (blank line = new paragraph) or HTML." }));
      else {
        parts.push(h("div", { class: "row" },
          text("First column heading", m, "labelHeader", { placeholder: "#", hint: "e.g. Lec #. Hidden when no item has a number." }),
          text("Title column heading", m, "titleHeader", { placeholder: m.kind === "video" ? "Video" : "Topics" })));
        parts.push(listEditor(m.kind === "video" ? "Videos" : "Notes", items, (x) => itemEditor(dir, m, x, items),
          () => { const x = { id: uniqueId("item", items), label: "", title: "", visible: true }; fresh.add(x); return x; },
          { addLabel: m.kind === "video" ? "+ Add video" : "+ Add note", confirm: "Remove this item (and its uploaded file)?",
            onRemove: (x) => { if (x.file && x.file.startsWith(dir)) removePrefix(x.file); },
            footer: m.kind === "pdf" ? (draw) => h("div", { class: "btn-row" }, h("button", { type: "button", class: "btn sm", onclick: async () => {
              const files = (await pickFiles({ accept: "application/pdf,.pdf", multiple: true })).sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }));
              for (const f of files) {
                const x = { id: uniqueId(stem(f.name), items), label: "", title: f.name.replace(/\.pdf$/i, "").replace(/[_-]+/g, " "), visible: true };
                const [p] = await uploadInto(dir + m.id + "/", [f]);
                if (!p) continue;
                x.file = p; items.push(x); fresh.add(x);
              }
              if (files.length) { changed(); draw(); toast(`Added ${files.length} PDF${files.length === 1 ? "" : "s"}. Edit their titles and numbers below.`); }
            } }, "Upload several PDFs at once…"), h("span", { class: "hint" }, "Each file becomes a row; edit titles afterwards.")) : null }));
      }
      body.replaceChildren(...parts);
    };
    redrawBody();
    return h("div", { class: "stack" },
      h("div", { class: "row" },
        text("Section title (sidebar)", m, "title", { placeholder: "e.g. Lecture Notes, Videos, Syllabus", onchange: (v) => {
          if (fresh.has(m) && v.trim()) { m.id = uniqueId(v, mats.filter((o) => o !== m)); idCode.textContent = m.id; }
        } }),
        h("div", { class: "field" }, h("span", { class: "field-label" }, "Kind"), kindSel)),
      h("div", { class: "row" }, h("div", { class: "field" }, h("span", { class: "field-label" }, "ID (used in the URL)"), idCode),
        h("div", { class: "field" }, h("span", { class: "field-label" }, "Options"), toggle("Show on the site", m, "visible"))),
      body);
  }

  function itemEditor(dir, m, x, items) {
    const idCode = h("code", { class: "id" }, x.id);
    const setIdFrom = (v) => { if (fresh.has(x) && v.trim()) { x.id = uniqueId(v, items.filter((o) => o !== x)); idCode.textContent = x.id; } };
    const head = h("div", { class: "row item-row" },
      text(m.labelHeader || "#", x, "label", { placeholder: "e.g. L1" }),
      text("Title", x, "title", { placeholder: m.kind === "video" ? "e.g. Lecture 1: Introduction" : "e.g. Introduction to thermodynamics", onchange: setIdFrom }));
    let src;
    if (m.kind === "video") {
      src = h("div", { class: "stack" },
        text("Video link", x, "url", { placeholder: "YouTube, Vimeo, Google Drive or .mp4 link", hint: "Shown embedded on the video's page." }),
        area("Description (optional)", x, "description", { rows: 2 }));
    } else {
      const status = h("span", { class: "hint" });
      const pathInp = h("input", { type: "text", value: x.file || x.url || "", placeholder: "Upload a PDF, or paste a link to one", oninput: (e) => {
        const v = e.target.value.trim();
        if (/^https?:/i.test(v)) { x.url = v; delete x.file; } else { x.file = v; delete x.url; }
        draw(); changed();
      } });
      const draw = () => {
        const p = x.file;
        status.textContent = !p && !x.url ? "No PDF yet." : x.url ? "External link." : S.uploads.has(p) ? "Uploaded (unpublished)." : fileExists(p) || S.offline ? "" : "File not found in the repository.";
        status.className = "hint" + (p && !fileExists(p) && !S.offline ? " danger" : "");
      };
      draw();
      src = h("div", { class: "field" }, h("span", { class: "field-label" }, "PDF"),
        h("div", { class: "image-field" }, pathInp,
          h("button", { type: "button", class: "btn sm", onclick: async () => {
            const [f] = await pickFiles({ accept: "application/pdf,.pdf" });
            if (!f) return;
            if (x.file && x.file.startsWith(dir) && S.uploads.has(x.file)) removePrefix(x.file);
            const [p] = await uploadInto(dir + m.id + "/", [f]);
            if (!p) return;
            x.file = p; delete x.url; pathInp.value = p;
            if (!x.title) { x.title = f.name.replace(/\.pdf$/i, "").replace(/[_-]+/g, " "); head.querySelectorAll("input")[1].value = x.title; }
            setIdFrom(stem(f.name));
            draw(); changed();
          } }, x.file ? "Replace…" : "Upload PDF…"),
          h("button", { type: "button", class: "btn sm ghost", title: "Open", onclick: () => { const u = x.file ? resolve(x.file) : x.url; if (u) window.open(u, "_blank"); } }, "Open")),
        status);
    }
    return h("div", { class: "stack" }, head, src,
      h("div", { class: "row" }, h("div", { class: "field" }, h("span", { class: "field-label" }, "ID (used in the URL)"), idCode),
        h("div", { class: "field" }, h("span", { class: "field-label" }, "Options"), toggle("Show on the site", x, "visible"))));
  }

  function previewCourse(card, topic, path) {
    const host = h("div", { class: "course-preview" });
    const go = (m, r) => CourseView.render(host, {
      trail: [card, topic], m, r,
      href: () => "#", fileUrl: (p) => resolve(p),
      crumbs: () => "",
    });
    host.addEventListener("click", (e) => {
      const a = e.target.closest("a[data-nav]");
      if (!a) return;
      e.preventDefault();
      go(a.dataset.nav || null, a.dataset.r || null);
      host.closest(".modal-body")?.scrollTo(0, 0);
    });
    modal(`Preview: ${topic.title}`, host, { wide: true });
    go(null, null);
  }

  function addTopicRow(card, list, parentPath, redraw, label = "Add topic") {
    const title = h("input", { type: "text", placeholder: "Title, e.g. Phase-field basics" });
    const withFile = h("input", { type: "checkbox" });
    const kind = h("select", { title: "What kind of page" }, h("option", { value: "note" }, "LaTeX note"), h("option", { value: "course" }, "Course"));
    const fileOpt = h("label", { class: "toggle" }, withFile, h("span", {}, "upload a .tex now"));
    kind.addEventListener("change", () => { fileOpt.hidden = kind.value === "course"; });
    return h("div", { class: "add-row" }, h("strong", {}, label + ":"), title, kind, fileOpt,
      h("button", { type: "button", class: "btn primary", onclick: async () => {
        const t = title.value.trim();
        if (!t) { title.focus(); return; }
        const id = uniqueId(t, list);
        const path = [...parentPath, id];
        if (kind.value === "course") {
          list.push({ id, title: t, summary: "", type: "course", visible: true,
            course: { code: "", term: "", instructors: "", level: "", description: "",
              materials: [{ id: "notes", title: "Lecture Notes", kind: "pdf", intro: "", labelHeader: "Lec #", titleHeader: "Topics", visible: true, items: [] }] } });
          S.open.add("topic:" + card.id + "/" + path.join("/"));
          changed(); redraw();
          return;
        }
        const topic = { id, title: t, summary: "", tex: topicDir(card.id, path) + "main.tex", visible: true, children: [] };
        let txt = texTemplate(t);
        if (withFile.checked) {
          const [f] = await pickFiles({ accept: ".tex,text/x-tex,text/plain" });
          if (f) txt = await readFileText(f);
        }
        stage(topic.tex, utf8ToB64(txt), { text: txt });
        list.push(topic);
        S.open.add("topic:" + card.id + "/" + path.join("/"));
        changed(); redraw();
      } }, "Add"));
  }

  function renderNotesTab(root) {
    const cards = (S.notes.cards ||= []);
    const redraw = () => renderTab();
    root.append(h("div", { class: "tab-intro" },
      h("p", {}, "Cards are the top-level boxes on the Notes page. Each card holds topics, and topics can hold subtopics. Each topic page is rendered from its own ", h("code", {}, ".tex"), " file, with its \\section headings listed on the left."),
      text("Text under the “Notes” heading", S.notes, "intro", { placeholder: "Technical notes, derivations and references." })));
    cards.forEach((c, i) => {
      const n = (c.topics || []).length;
      root.append(panel("card:" + c.id,
        [c.image ? h("img", { class: "mini-thumb", src: resolve(c.image), alt: "" }) : null, h("strong", {}, c.title), visBadge(c), h("span", { class: "badge" }, `${n} topic${n === 1 ? "" : "s"}`)],
        () => h("div", { class: "stack" },
          h("div", { class: "row" }, text("Heading", c, "title"), text("Subheading", c, "subtitle")),
          h("div", { class: "row" }, image("Representative image", c, "image", "assets/img/cards/"), h("div", { class: "field" }, h("span", { class: "field-label" }, "ID (used in the URL)"), h("code", { class: "id" }, c.id))),
          h("div", { class: "subhead" }, "Topics"),
          h("div", { class: "tree" }, (c.topics ||= []).map((t, j) => topicNode(c, c.topics, t, j, [t.id], 1, redraw))),
          addTopicRow(c, c.topics, [], redraw)),
        { archived: c.visible === false, tools: [archiveBtn(c, redraw), ...moveTools(cards, i, redraw),
          h("button", { type: "button", class: "icon danger", title: "Delete card", onclick: (e) => {
            e.stopPropagation();
            if (!confirm(`Delete the card “${c.title}” with all of its topics and files?\n\nTip: use Archive to hide it instead.`)) return;
            removePrefix(`notes/${c.id}/`);
            cards.splice(i, 1); changed(); redraw();
          } }, "🗑")] }));
    });
    const title = h("input", { type: "text", placeholder: "Heading, e.g. Optimization" });
    const sub = h("input", { type: "text", placeholder: "Subheading" });
    root.append(h("div", { class: "add-row" }, h("strong", {}, "Add a card:"), title, sub,
      h("button", { type: "button", class: "btn primary", onclick: () => {
        const t = title.value.trim();
        if (!t) { title.focus(); return; }
        const c = { id: uniqueId(t, cards), title: t, subtitle: sub.value.trim(), image: "", visible: true, topics: [] };
        cards.push(c); S.open.add("card:" + c.id); changed(); redraw();
      } }, "Add")));
  }

  /* =============================== settings ============================ */
  function renderSettingsTab(root) {
    S.site.nav ||= [];
    root.append(h("div", { class: "stack" },
      h("div", { class: "card-box stack" }, h("h3", {}, "Site"),
        text("Site title (navbar)", S.site, "siteTitle"),
        listEditor("Navigation tabs", S.site.nav, (n) => h("div", { class: "row" }, text("Label", n, "label"), text("Link", n, "href", { placeholder: "page.html" }), h("div", { class: "field" }, h("span", { class: "field-label" }, " "), toggle("Visible", n, "visible"))), () => ({ label: "New tab", href: "", visible: true })),
        h("p", { class: "hint" }, "A new tab needs its own page in the repository (for example teaching.html). Main and Notes already exist.")),
      h("div", { class: "card-box stack" }, h("h3", {}, "Repository"),
        h("p", {}, "Publishing to ", h("code", {}, `${S.repo.owner}/${S.repo.repo}`), " on branch ", h("code", {}, S.repo.branch), "."),
        h("div", { class: "btn-row" },
          h("button", { type: "button", class: "btn", onclick: () => download("site.json", siteStr()) }, "Download site.json"),
          h("button", { type: "button", class: "btn", onclick: () => download("notes.json", notesStr()) }, "Download notes.json"),
          h("button", { type: "button", class: "btn danger", onclick: discardAll }, "Discard all unpublished changes")))));
  }

  function download(name, content) {
    const a = h("a", { href: URL.createObjectURL(new Blob([content], { type: "application/json" })), download: name });
    a.click();
  }

  /* =============================== publish ============================= */
  function showChanges() {
    const list = pendingChanges();
    const msg = h("input", { type: "text", value: "Update website via admin" });
    const btn = h("button", { type: "button", class: "btn primary", disabled: S.offline || !list.length, onclick: async () => {
      btn.disabled = true; btn.textContent = "Publishing…";
      try {
        await publish(msg.value.trim() || "Update website via admin");
        m.close();
      } catch (e) { toast(e.message, "error"); btn.disabled = false; btn.textContent = "Publish"; }
    } }, "Publish");
    const m = modal("Unpublished changes", h("div", { class: "stack" },
      list.length ? h("ul", { class: "change-list" }, list.map((c) => h("li", {}, h("span", { class: "badge " + (c.kind === "delete" ? "danger" : c.kind === "add" ? "ok" : "") }, c.kind), " ", h("code", {}, c.path)))) : h("p", {}, "No changes."),
      S.offline ? h("p", { class: "hint" }, "You are in preview mode. Log in with a GitHub token to publish.") : field("Commit message", msg)),
    { actions: [btn] });
  }

  async function publish(message) {
    const files = [];
    if (siteStr() !== S.orig.site) files.push({ path: SITE_JSON, b64: utf8ToB64(siteStr()) });
    if (notesStr() !== S.orig.notes) files.push({ path: NOTES_JSON, b64: utf8ToB64(notesStr()) });
    for (const [p, u] of S.uploads) files.push({ path: p, b64: u.b64 });
    for (const p of S.deletes) if (!S.uploads.has(p) && S.tree.has(p)) files.push({ path: p, b64: null });
    if (!files.length) return;
    const commit = await commitFiles(files, message);
    S.orig = { site: siteStr(), notes: notesStr() };
    S.uploads.clear(); S.deletes.clear();
    localStorage.removeItem(LS.draft);
    await loadTree();
    renderTab(); updateBar();
    toast(`Published ✓ <a href="${commit.html_url}" target="_blank" rel="noopener">view commit</a>. GitHub Pages usually updates the live site within a minute or two.`, "ok");
  }

  function discardAll() {
    if (!confirm("Discard ALL unpublished changes?")) return;
    S.site = JSON.parse(S.orig.site); S.notes = JSON.parse(S.orig.notes);
    S.uploads.clear(); S.deletes.clear();
    localStorage.removeItem(LS.draft);
    renderTab(); updateBar();
  }

  /* ================================ shell ============================== */
  function renderTab() {
    const root = $("#tab");
    if (!root) return;
    const y = scrollY;
    root.replaceChildren();
    ({ main: renderMainTab, notes: renderNotesTab, settings: renderSettingsTab })[S.tab](root);
    document.querySelectorAll(".admin-tabs button").forEach((b) => b.classList.toggle("active", b.dataset.tab === S.tab));
    scrollTo(0, y);
    updateBar();
  }

  function renderShell() {
    const app = $("#app");
    app.replaceChildren(
      h("header", { class: "admin-bar" },
        h("div", { class: "admin-bar-inner" },
          h("a", { class: "navbar-brand", href: "../index.html", target: "_blank" }, (S.site.siteTitle || "Site") + " ", h("span", { class: "admin-tag" }, "admin")),
          h("nav", { class: "admin-tabs" }, [["main", "Main page"], ["notes", "Notes"], ["settings", "Settings"]].map(([k, v]) =>
            h("button", { type: "button", "data-tab": k, onclick: () => { S.tab = k; renderTab(); } }, v))),
          h("div", { class: "admin-actions" },
            h("button", { type: "button", class: "btn ghost pending", onclick: showChanges }, "Changes ", h("span", { id: "pending-count", class: "count" }, "0")),
            h("button", { type: "button", id: "publish-btn", class: "btn primary", onclick: showChanges, title: S.offline ? "Log in to publish" : "" }, "Publish"),
            S.user ? h("img", { class: "avatar", src: S.user.avatar_url, alt: S.user.login, title: S.user.login }) : h("span", { class: "badge warn" }, "preview mode"),
            h("button", { type: "button", class: "btn ghost", onclick: logout }, S.offline ? "Log in" : "Log out")))),
      h("main", { class: "admin-main", id: "tab" }));
    renderTab();
  }

  async function loadContent() {
    let site, notes;
    if (S.offline) {
      [site, notes] = await Promise.all([Site.getText(SITE_JSON), Site.getText(NOTES_JSON)]);
    } else {
      await loadTree();
      [site, notes] = await Promise.all([readRemote(SITE_JSON), readRemote(NOTES_JSON)]);
    }
    S.site = JSON.parse(site); S.notes = JSON.parse(notes);
    S.orig = { site: siteStr(), notes: notesStr() };
    const draft = JSON.parse(localStorage.getItem(LS.draft) || "null");
    if (draft && (JSON.stringify(draft.site, null, 2) + "\n" !== S.orig.site || JSON.stringify(draft.notes, null, 2) + "\n" !== S.orig.notes)) {
      if (confirm(`You have an unpublished draft from ${new Date(draft.at).toLocaleString()}.\n\nRestore it? (Uploaded files are not kept in drafts.)`)) {
        S.site = draft.site; S.notes = draft.notes;
      } else localStorage.removeItem(LS.draft);
    }
  }

  /* ================================ login ============================== */
  function renderLogin(error) {
    const token = h("input", { type: "password", placeholder: "github_pat_…", autocomplete: "off" });
    const remember = h("input", { type: "checkbox" });
    const owner = h("input", { type: "text", value: S.repo.owner });
    const repo = h("input", { type: "text", value: S.repo.repo });
    const branch = h("input", { type: "text", value: S.repo.branch });
    const go = h("button", { type: "submit", class: "btn primary" }, "Log in");
    const form = h("form", { class: "login stack", onsubmit: async (e) => {
      e.preventDefault();
      S.repo = { owner: owner.value.trim(), repo: repo.value.trim(), branch: branch.value.trim() || "main" };
      localStorage.setItem(LS.repo, JSON.stringify(S.repo));
      go.disabled = true; go.textContent = "Checking…";
      try { await login(token.value.trim(), remember.checked); }
      catch (err) { renderLogin(err.message); }
    } },
      h("h1", {}, "Site admin"),
      error ? h("div", { class: "alert" }, error) : null,
      h("p", {}, "This site is hosted on GitHub Pages, so changes are saved as commits to your repository. Log in with a ",
        h("a", { href: "https://github.com/settings/personal-access-tokens/new", target: "_blank", rel: "noopener" }, "fine-grained personal access token"),
        " that has access to ", h("b", {}, "only this repository"), " with ", h("b", {}, "Contents: Read and write"), " permission."),
      field("GitHub token", token),
      h("label", { class: "toggle" }, remember, h("span", {}, "Remember me on this device")),
      h("details", {}, h("summary", {}, "Repository settings"), h("div", { class: "row" }, field("Owner", owner), field("Repository", repo), field("Branch", branch))),
      h("div", { class: "btn-row" }, go,
        h("button", { type: "button", class: "btn ghost", onclick: async () => { S.offline = true; S.token = null; S.user = null; try { await loadContent(); renderShell(); } catch (err) { renderLogin(err.message); } } }, "Look around without logging in")),
      h("p", { class: "hint" }, "Your token stays in this browser and is sent only to api.github.com. Anyone can open this page, but without a token that can write to the repository nobody can change the site."));
    $("#app").replaceChildren(h("div", { class: "login-wrap" }, form));
    token.focus();
  }

  async function login(token, remember) {
    if (!token) throw new Error("Please paste a token.");
    S.token = token; S.offline = false;
    S.user = await gh("/user").catch(() => { throw new Error("The token was rejected by GitHub. Check that it was copied correctly and hasn't expired."); });
    const repo = await gh(repoPath()).catch(() => { throw new Error(`Can't see ${S.repo.owner}/${S.repo.repo}. Make sure the token has access to this repository.`); });
    if (repo.permissions && !repo.permissions.push) throw new Error("This token can read the repository but not write to it. Give it Contents: Read and write.");
    (remember ? localStorage : sessionStorage).setItem(LS.token, token);
    await loadContent();
    renderShell();
  }

  function logout() {
    if (pendingChanges().length && !confirm("You have unpublished changes. They stay saved as a draft in this browser (except uploaded files). Log out anyway?")) return;
    localStorage.removeItem(LS.token); sessionStorage.removeItem(LS.token);
    S.token = null; S.user = null; S.offline = false;
    renderLogin();
  }

  addEventListener("beforeunload", (e) => { if (S.uploads.size || S.deletes.size) { e.preventDefault(); e.returnValue = ""; } });

  (async function start() {
    const token = sessionStorage.getItem(LS.token) || localStorage.getItem(LS.token);
    if (token) {
      try { await login(token, !!localStorage.getItem(LS.token)); return; }
      catch (e) { renderLogin(e.message); return; }
    }
    renderLogin();
  })();
})();
