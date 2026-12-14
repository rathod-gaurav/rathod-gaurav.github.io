/* Renders the Main tab from data/site.json. Also used by the admin preview. */
(function (global) {
  "use strict";
  const { esc } = global.Site;

  // `resolve` maps stored paths to URLs (the admin uses it for unsaved uploads).
  function render(site, el, resolve = global.Site.url) {
    const img = (p, alt = "") => (p ? `<img src="${esc(resolve(p))}" alt="${esc(alt)}" loading="lazy">` : "");
    const linkList = (links) => (links || []).filter((l) => l.label).map((l) => `<a href="${esc(resolve(l.url || "#"))}"${/^https?:/.test(l.url || "") ? ' target="_blank" rel="noopener"' : ""}>${esc(l.label)}</a>`);
    const heading = (s) => (s.showTitle === false ? "" : `<h2>${esc(s.title)}</h2><hr>`);

    const R = {
      profile: (s) => `
        <div class="profile">
          <div class="profile-text">
            <h1>${esc(s.name || "")}</h1>
            ${(s.paragraphs || []).map((p) => `<p>${p}</p>`).join("")}
            <p class="profile-links">${linkList(s.links).join('<span class="sep">/</span>')}</p>
          </div>
          ${s.photo ? `<div class="profile-photo">${img(s.photo, "profile photo")}</div>` : ""}
        </div>`,
      affiliations: (s) => `${heading(s)}
        <div class="affiliations">
          ${(s.items || []).map((i) => `<div>${img(i.image, i.line1)}<p>${esc(i.line1 || "")}</p><p>${esc(i.line2 || "")}</p></div>`).join("")}
        </div>`,
      news: (s) => `${s.showTitle === false ? "" : `<h2>${esc(s.title)}</h2><hr>`}
        <div class="news-scroll"><ul>
          ${(s.items || []).map((i) => `<li><span class="date">${esc(i.date || "")}</span><span>${i.text || ""}</span></li>`).join("")}
        </ul></div>`,
      entries: (s) => `${heading(s)}
        ${(s.items || []).filter((i) => i.visible !== false).map((i, k) => {
          const title = `<h3>${esc(i.title || "")}</h3>`;
          const links = linkList(i.links);
          if (i.bibtex) links.push(`<a href="#" data-bib="${esc(s.id)}-${k}">BibTeX</a>`);
          return `
          <div class="entry">
            ${i.image || i.hoverImage ? `<div class="entry-media">${img(i.image || i.hoverImage, i.title)}${i.hoverImage && i.image ? `<div class="hover">${img(i.hoverImage, i.title)}</div>` : ""}</div>` : ""}
            <div class="entry-body">
              ${i.url ? `<a href="${esc(resolve(i.url))}">${title}</a>` : title}
              ${i.authors ? `<div class="entry-meta">${i.authors}</div>` : ""}
              ${i.venue ? `<div class="entry-meta">${i.venue}</div>` : ""}
              ${links.length ? `<div class="entry-links">${links.join("")}</div>` : ""}
              ${i.bibtex ? `<pre class="bibtex" id="bib-${esc(s.id)}-${k}">${esc(i.bibtex)}</pre>` : ""}
              ${i.description ? `<p>${i.description}</p>` : ""}
            </div>
          </div>`;
        }).join("")}`,
      html: (s) => `${heading(s)}<div class="custom-html">${s.html || ""}</div>`,
    };

    el.innerHTML = (site.sections || [])
      .filter((s) => s.visible !== false)
      .map((s) => `<section class="main-section main-${esc(s.type)}" id="sec-${esc(s.id)}">${(R[s.type] || R.html)(s)}</section>`)
      .join("");

    el.querySelectorAll("[data-bib]").forEach((a) => a.addEventListener("click", (ev) => {
      ev.preventDefault();
      el.querySelector("#bib-" + CSS.escape(a.dataset.bib))?.classList.toggle("open");
    }));
  }

  global.MainRenderer = { render };
})(window);
