/*
 * latex.js — a small, dependency-free LaTeX -> HTML converter for notes.
 *
 * It handles the subset of LaTeX that typical lecture notes use:
 *   sectioning, paragraphs, lists, theorem-like boxes, figures, tables,
 *   verbatim/code, footnotes, citations/bibliography, \label/\ref,
 *   text formatting, links, and user macros (\newcommand, \def, ...).
 * All mathematics is left untouched and typeset by MathJax afterwards.
 *
 * Usage:
 *   const doc = LatexRenderer.render(texSource, { baseUrl: "notes/x/y/" });
 *   doc.html      -> HTML string
 *   doc.sections  -> [{ id, title, number, level }] (level 1 = \section)
 *   doc.macros    -> string of \newcommand definitions for MathJax
 *   doc.title     -> \title{...} if present
 */
(function (global) {
  "use strict";

  const MATH_ENVS = [
    "equation", "equation*", "align", "align*", "gather", "gather*",
    "multline", "multline*", "eqnarray", "eqnarray*", "flalign", "flalign*",
    "alignat", "alignat*", "displaymath", "math", "split", "dmath", "dmath*",
  ];
  const VERBATIM_ENVS = ["verbatim", "verbatim*", "lstlisting", "minted", "Verbatim", "comment"];
  const DEFAULT_THEOREMS = {
    theorem: "Theorem", lemma: "Lemma", proposition: "Proposition",
    corollary: "Corollary", definition: "Definition", remark: "Remark",
    example: "Example", note: "Note", exercise: "Exercise",
    solution: "Solution", claim: "Claim", conjecture: "Conjecture",
    assumption: "Assumption", observation: "Observation", problem: "Problem",
    proof: "Proof",
  };
  const SECTION_LEVELS = {
    part: 0, chapter: 0, section: 1, subsection: 2, subsubsection: 3,
    paragraph: 4, subparagraph: 5,
  };
  const SYMBOLS = {
    LaTeX: "L<sup class=\"la\">a</sup>T<sub class=\"tex\">e</sub>X",
    TeX: "T<sub class=\"tex\">e</sub>X", ldots: "…", dots: "…", textellipsis: "…",
    textendash: "–", textemdash: "—", textbar: "|", textbackslash: "\\",
    textasciitilde: "~", textasciicircum: "^", textdegree: "°", copyright: "©",
    S: "§", P: "¶", dag: "†", ddag: "‡", pounds: "£", euro: "€",
    quad: "&emsp;", qquad: "&emsp;&emsp;", enspace: "&ensp;", thinspace: "&thinsp;",
    newline: "<br>", linebreak: "<br>", break: "<br>", ss: "ß", ae: "æ", AE: "Æ",
    o: "ø", O: "Ø", aa: "å", AA: "Å", i: "ı", checkmark: "✓", textregistered: "®",
    texttrademark: "™", textbullet: "•", slash: "/",
  };
  // Commands whose (brace) arguments are dropped entirely.
  const DROP_WITH_ARGS = {
    setlength: 2, addtolength: 2,
    setcounter: 2, addtocounter: 2, pagestyle: 1, thispagestyle: 1, pagenumbering: 1,
    bibliographystyle: 1, bibliography: 1, addbibresource: 1, usepackage: 1,
    documentclass: 1, graphicspath: 1, input: 1, include: 1, hypersetup: 1,
    newtheorem: 2, theoremstyle: 1, numberwithin: 2, color: 1, definecolor: 3,
    newcommand: 2, renewcommand: 2, providecommand: 2, DeclareMathOperator: 2,
    "DeclareMathOperator*": 2, newenvironment: 3, renewenvironment: 3,
    addcontentsline: 3, phantomsection: 0, index: 1, fontsize: 2, selectfont: 0,
    nocite: 1, captionsetup: 1, lstset: 1, geometry: 1,
    tikzset: 1, pgfplotsset: 1, newgeometry: 1, restoregeometry: 0, usetikzlibrary: 1, pagecolor: 1, renewenvironment_: 0, linespread: 1, raisebox: 1,
  };
  // Commands with no arguments that produce nothing.
  const DROP_NOARG = new Set([
    "indent", "centering", "raggedright", "raggedleft", "clearpage",
    "newpage", "cleardoublepage", "pagebreak", "nopagebreak", "tableofcontents",
    "listoffigures", "listoftables", "rmfamily", "sffamily", "rm", "sf", "hline", "toprule",
    "midrule", "bottomrule", "protect", "relax",
    "vfill", "hfill", "par", "frontmatter", "mainmatter", "backmatter",
    "makeatletter", "makeatother", "maketitle_", "sloppy", "fussy", "onecolumn",
    "twocolumn", "null", "strut", "hrule", "noalign", "FloatBarrier", "allowbreak",
    "printbibliography", "selectlanguage",
  ]);

  // Declarations that change the font for the rest of the current group, e.g. {\large ...}.
  const SWITCHES = {
    tiny: "font-size:calc(var(--tex-size, 17px) * 0.5)", scriptsize: "font-size:calc(var(--tex-size, 17px) * 0.667)", footnotesize: "font-size:calc(var(--tex-size, 17px) * 0.833)",
    small: "font-size:calc(var(--tex-size, 17px) * 0.917)", normalsize: "font-size:calc(var(--tex-size, 17px) * 1)", large: "font-size:calc(var(--tex-size, 17px) * 1.2)", Large: "font-size:calc(var(--tex-size, 17px) * 1.44)",
    LARGE: "font-size:calc(var(--tex-size, 17px) * 1.728)", huge: "font-size:calc(var(--tex-size, 17px) * 2.074)", Huge: "font-size:calc(var(--tex-size, 17px) * 2.488)",
    bfseries: "font-weight:bold", bf: "font-weight:bold", mdseries: "font-weight:normal",
    itshape: "font-style:italic", it: "font-style:italic", em: "font-style:italic", slshape: "font-style:oblique",
    upshape: "font-style:normal", scshape: "font-variant:small-caps", sc: "font-variant:small-caps",
    ttfamily: "font-family:'Latin Modern Mono','Courier New',monospace", tt: "font-family:'Latin Modern Mono','Courier New',monospace",
    normalfont: "font-weight:normal;font-style:normal;font-variant:normal",
  };

  /* ----------------------------- helpers ------------------------------ */
  const esc = (s) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
  const escAttr = (s) => esc(s).replace(/"/g, "&quot;");
  const stripTags = (s) => s.replace(/<[^>]*>/g, "");
  const has = (o, k) => Object.prototype.hasOwnProperty.call(o, k);

  function slugify(s) {
    return stripTags(s)
      .replace(/\u0001\d+\u0001/g, "")
      .toLowerCase().replace(/&[a-z]+;/g, "").replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "").slice(0, 60) || "section";
  }

  /** Read a balanced {...} group starting at s[i] === "{". Returns [content, nextIndex]. */
  function readGroup(s, i, open = "{", close = "}") {
    let depth = 0;
    for (let j = i; j < s.length; j++) {
      const c = s[j];
      if (c === "\\") { j++; continue; }
      if (c === open) depth++;
      else if (c === close) { depth--; if (depth === 0) return [s.slice(i + 1, j), j + 1]; }
    }
    return [s.slice(i + 1), s.length];
  }

  function skipWs(s, i) {
    while (i < s.length && /[ \t\n]/.test(s[i])) {
      if (s[i] === "\n" && /^\n[ \t]*\n/.test(s.slice(i))) break; // keep paragraph breaks
      i++;
    }
    return i;
  }

  /** Read optional [..] then n mandatory {..} arguments starting at i. */
  function readArgs(s, i, n, wantOpt = true) {
    let opt = null;
    let j = i;
    if (wantOpt) {
      const k = skipWs(s, j);
      if (s[k] === "[") { const r = readGroup(s, k, "[", "]"); opt = r[0]; j = r[1]; }
    }
    const args = [];
    for (let a = 0; a < n; a++) {
      const k = skipWs(s, j);
      if (s[k] === "{") { const r = readGroup(s, k); args.push(r[0]); j = r[1]; }
      else if (s[k] === "\\") { // single control-sequence argument
        const m = /^\\([A-Za-z]+|.)/.exec(s.slice(k));
        args.push(m[0]); j = k + m[0].length;
      } else if (k < s.length) { args.push(s[k]); j = k + 1; }
      else args.push("");
    }
    return { opt, args, end: j };
  }

  /** Find the \end{name} matching a \begin{name} whose content starts at i. */
  function findEnd(s, i, name) {
    const b = "\\begin{" + name + "}", e = "\\end{" + name + "}";
    let depth = 1, j = i;
    while (j < s.length) {
      const nb = s.indexOf(b, j), ne = s.indexOf(e, j);
      if (ne === -1) return [s.length, s.length];
      if (nb !== -1 && nb < ne) { depth++; j = nb + b.length; continue; }
      depth--;
      if (depth === 0) return [ne, ne + e.length];
      j = ne + e.length;
    }
    return [s.length, s.length];
  }

  /** Split at top level (outside braces / environments) on a separator regex. */
  function splitTop(s, sepRe) {
    const parts = [];
    let depth = 0, envDepth = 0, last = 0;
    for (let i = 0; i < s.length; i++) {
      const c = s[i];
      if (c === "\\") {
        if (s.startsWith("\\begin{", i)) envDepth++;
        else if (s.startsWith("\\end{", i)) envDepth--;
        if (depth === 0 && envDepth === 0) {
          sepRe.lastIndex = i;
          const m = sepRe.exec(s);
          if (m && m.index === i) { parts.push(s.slice(last, i)); last = i + m[0].length; i = last - 1; continue; }
        }
        i++; continue;
      }
      if (c === "{") depth++;
      else if (c === "}") depth--;
      else if (depth === 0 && envDepth === 0 && sepRe.source[0] !== "\\") {
        sepRe.lastIndex = i;
        const m = sepRe.exec(s);
        if (m && m.index === i) { parts.push(s.slice(last, i)); last = i + m[0].length; i = last - 1; }
      }
    }
    parts.push(s.slice(last));
    return parts;
  }

  /* ------------------------------ TikZ -------------------------------- */
  const TIKZ_RE = /\\begin\{tikzpicture\}[\s\S]*?\\end\{tikzpicture\}/g;
  const TIKZ_DIR = "_tikz/";
  // FNV-1a (32-bit) over UTF-8 bytes; two seeds give a 16-hex-digit fingerprint.
  function fnv1a(str, seed) {
    const bytes = new TextEncoder().encode(str);
    let h = seed >>> 0;
    for (let i = 0; i < bytes.length; i++) { h ^= bytes[i]; h = Math.imul(h, 16777619) >>> 0; }
    return h.toString(16).padStart(8, "0");
  }
  function tikzHash(preamble, picture) {
    const norm = (x) => x.replace(/\s+/g, " ").trim();
    const key = norm(preamble) + "\n" + norm(picture);
    return fnv1a(key, 0x811c9dc5) + fnv1a(key, 0x9747b28c);
  }

  /** Folders named in \graphicspath{{dir1/}{dir2/}}, in order ([] if none). */
  function graphicsDirs(tex) {
    const m = /^[^%\n]*\\graphicspath\s*\{((?:\s*\{[^}]*\})+)\s*\}/m.exec(tex || "");
    if (!m) return [];
    return [...m[1].matchAll(/\{([^}]*)\}/g)].map((x) => {
      const d = x[1].trim().replace(/^\.\//, "");
      return d && !d.endsWith("/") ? d + "/" : d;
    }).filter(Boolean);
  }

  /**
   * Paths (relative to the .tex file) to try for \includegraphics{arg}, most likely first.
   * Like LaTeX: next to the .tex file and in each \graphicspath folder; without an extension
   * try .png, .jpg, .jpeg, .svg; PDF/EPS figures are expected as a PNG with the same name.
   * A path with a folder in it is tried next to the .tex first, a bare name in \graphicspath first.
   */
  function figureCandidates(arg, dirs = []) {
    if (typeof dirs === "string") dirs = dirs ? [dirs] : [];
    const p = String(arg).trim().replace(/^\.\//, "");
    if (/^(https?:|data:|\/)/.test(p)) return [p];
    const names = /\.[a-z0-9]{2,4}$/i.test(p)
      ? [p.replace(/\.(pdf|eps|ps)$/i, ".png")]
      : [".png", ".jpg", ".jpeg", ".svg"].map((e) => p + e);
    const prefixes = p.includes("/") || !dirs.length ? ["", ...dirs] : [...dirs, ""];
    return [...new Set(prefixes.flatMap((d) => names.map((n) => d + n)))];
  }
  const figurePath = (arg, dirs) => figureCandidates(arg, dirs)[0];

  /** Figures a .tex file references: [{ path, candidates }] in order, no duplicates. */
  function figureRefs(tex) {
    const src = String(tex || "").replace(/(^|[^\\])%.*$/gm, "$1");
    const dirs = graphicsDirs(src);
    const out = [];
    const re = /\\includegraphics\*?\s*(?:\[[^\]]*\])?\s*\{([^}]*)\}/g;
    let m;
    while ((m = re.exec(src))) {
      const candidates = figureCandidates(m[1], dirs);
      if (!/^(https?:|data:|\/)/.test(candidates[0]) && !out.some((f) => f.path === candidates[0])) out.push({ path: candidates[0], candidates });
    }
    return out;
  }
  const figures = (tex) => figureRefs(tex).map((f) => f.path);

  /* Image helpers used by the rendered HTML (onerror / onload attributes). */
  // Try the next candidate path when an image fails to load.
  function nextSrc(img) {
    const alts = (img.dataset.alt || "").split("|").filter(Boolean);
    if (!alts.length) { img.onerror = null; img.classList.add("tex-img-missing"); img.alt = "Missing figure: " + (img.dataset.ref || img.alt); return; }
    img.dataset.alt = alts.slice(1).join("|");
    const map = (global.LatexRenderer && global.LatexRenderer.mapUrl) || ((x) => x);
    img.src = map(alts[0]);
  }
  // Size like LaTeX: scale=s is s x natural size (1 image pixel = 1bp = 4/3 CSS px); no size = natural size.
  function imgLoaded(img) {
    img.classList.remove("tex-img-missing");
    if (img.dataset.sized) return;
    const scale = parseFloat(img.dataset.scale || "1");
    if (!img.style.width && !img.style.height && img.naturalWidth) img.style.width = Math.round(img.naturalWidth * scale * 4 / 3) + "px";
  }

  /* ----------------------------- renderer ----------------------------- */
  function render(tex, options = {}) {
    const baseUrl = options.baseUrl || "";
    const gdir = graphicsDirs(String(tex || "").replace(/(^|[^\\])%.*$/gm, "$1"));
    const idPrefix = options.idPrefix || "";
    const stash = [];          // raw HTML restored at the end (math, code)
    const put = (html) => "\u0001" + (stash.push(html) - 1) + "\u0001";
    const BLOCK_OPEN = "\u0002", BLOCK_CLOSE = "\u0003";
    const block = (html) => BLOCK_OPEN + html.replace(/\n[ \t]*\n/g, "\n") + BLOCK_CLOSE;

    const sections = [];
    const tikz = [];           // { hash, source, preamble } for each tikzpicture
    const labels = {};         // key -> { number, id }
    const footnotes = [];
    const bib = {};            // cite key -> number
    const usedIds = new Set();
    const counters = { s: [0, 0, 0, 0, 0, 0], figure: 0, table: 0, thm: {} };
    let appendix = false;
    let titleDone = false;
    let lastAnchor = null;     // most recent numbered thing, for \label
    let macros = "";
    let meta = { title: "", author: "", date: "" };
    const theorems = Object.assign({}, DEFAULT_THEOREMS);
    // amsthm styles: plain (italic body), definition (upright body), remark (italic head, upright body).
    const thmStyle = {};
    ["definition", "example", "exercise", "problem", "assumption", "solution"].forEach((n) => (thmStyle[n] = "definition"));
    ["remark", "note", "observation"].forEach((n) => (thmStyle[n] = "remark"));
    const thmCounter = {};   // env -> counter it shares (\newtheorem{lemma}[theorem]{Lemma})
    const thmWithin = {};    // env -> "section" etc. (\newtheorem{theorem}{Theorem}[section])
    const thmUnnumbered = new Set();
    let curThmStyle = "plain";

    let src = String(tex || "").replace(/\r\n?/g, "\n");

    // listings frame (\lstset{frame=tb} or per-listing [frame=single]): none | tb | lines | single
    const lstDefault = (/\\lstset\s*\{[^}]*?\bframe\s*=\s*(\w+)/.exec(src) || [])[1] || "none";
    const lstFrame = (args) => {
      const f = (/\bframe\s*=\s*(\w+)/.exec(args || "") || [])[1] || lstDefault;
      return { single: "single", shadowbox: "single", lines: "tb", tb: "tb", topline: "t", bottomline: "b" }[f] || (/[TBLR]/i.test(f) && f.length <= 4 ? "tb" : "none");
    };

    // 1. Verbatim environments and \verb (before comment stripping).
    src = src.replace(/\\begin\{(verbatim\*?|lstlisting|minted|Verbatim|comment)\}((?:\[[^\]]*\])?(?:\{[^}]*\})?)([\s\S]*?)\\end\{\1\}/g,
      (m, env, args, body) => {
        if (env === "comment") return "";
        let lang = "";
        const lm = /language\s*=\s*([\w+#-]+)/i.exec(args) || /\{([^}]*)\}/.exec(args);
        if (lm) lang = lm[1];
        body = body.replace(/^\n/, "").replace(/\s+$/, "");
        const kind = /^(verbatim\*?|Verbatim)$/.test(env) ? "tex-verbatim" : "tex-lst lst-frame-" + lstFrame(args);
        return "\n\n" + block(put(`<pre class="tex-code ${kind}"${lang ? ` data-lang="${escAttr(lang)}"` : ""}><code>${esc(body)}</code></pre>`)) + "\n\n";
      });
    src = src.replace(/\\verb\*?([^A-Za-z\s])([\s\S]*?)\1/g, (m, d, body) => put(`<code>${esc(body)}</code>`));

    // 2. Comments.
    src = src.replace(/^[ \t]*%.*\n/gm, "");
    src = src.replace(/(^|[^\\])%.*$/gm, "$1");

    // 2b. TikZ: a GitHub Action (scripts/build_tikz.py) compiles every tikzpicture to
    //     <tex folder>/_tikz/<fingerprint>.svg. The fingerprint here must match that script.
    {
      const bd0 = src.indexOf("\\begin{document}");
      const preamble = bd0 === -1 ? "" : src.slice(0, bd0);
      const head = bd0 === -1 ? "" : preamble;
      const rest = bd0 === -1 ? src : src.slice(bd0);
      src = head + rest.replace(TIKZ_RE, (pic) => {
        const hash = tikzHash(preamble, pic);
        const svg = TIKZ_DIR + hash + ".svg";
        tikz.push({ hash, source: pic, preamble });
        return "\n\n" + block(put(
          `<div class="tex-tikz missing" data-tikz="${hash}"><img src="${escAttr(baseUrl + svg)}" alt="TikZ diagram" ` +
          `onload="this.parentNode.classList.remove('missing')" onerror="this.parentNode.classList.add('missing')">` +
          `<div class="tex-unsupported">TikZ diagram — it is compiled on GitHub after you publish and appears here a few minutes later.</div></div>`)) + "\n\n";
      });
    }

    // 3. Preamble: macros, theorem names, title/author.
    let body = src;
    const bd = src.indexOf("\\begin{document}");
    if (bd !== -1) {
      const ed = src.indexOf("\\end{document}");
      body = src.slice(bd + 16, ed === -1 ? undefined : ed);
    }
    const scan = src; // macros may be defined anywhere
    const macroRe = /\\(newcommand|renewcommand|providecommand|DeclareMathOperator\*?|def|newtheorem\*?|theoremstyle|title|author|date)\b/g;
    let mm;
    while ((mm = macroRe.exec(scan))) {
      const cmd = mm[1];
      let i = mm.index + mm[0].length;
      if (cmd === "def") {
        const m2 = /^\s*(\\[A-Za-z]+)([^{]*)/.exec(scan.slice(i));
        if (!m2) continue;
        i += m2[0].length;
        if (scan[i] !== "{") continue;
        const [def, end] = readGroup(scan, i);
        macros += `\\def${m2[1]}${m2[2]}{${def}}\n`;
        macroRe.lastIndex = end;
      } else if (/^(newcommand|renewcommand|providecommand)$/.test(cmd)) {
        let k = skipWs(scan, i);
        if (scan[k] === "*") k++;
        k = skipWs(scan, k);
        let name;
        if (scan[k] === "{") { const r = readGroup(scan, k); name = r[0].trim(); k = r[1]; }
        else { const m2 = /^\\[A-Za-z]+/.exec(scan.slice(k)); if (!m2) continue; name = m2[0]; k += name.length; }
        let opts = "";
        k = skipWs(scan, k);
        while (scan[k] === "[") { const r = readGroup(scan, k, "[", "]"); opts += `[${r[0]}]`; k = skipWs(scan, r[1]); }
        if (scan[k] !== "{") continue;
        const [def, end] = readGroup(scan, k);
        macros += `\\newcommand{${name}}${opts}{${def}}\n`;
        macroRe.lastIndex = end;
      } else if (cmd.startsWith("DeclareMathOperator")) {
        const r = readArgs(scan, i, 2, false);
        const star = cmd.endsWith("*");
        macros += `\\newcommand{${r.args[0].trim()}}{\\operatorname${star ? "*" : ""}{${r.args[1]}}}\n`;
        macroRe.lastIndex = r.end;
      } else if (cmd === "theoremstyle") {
        const r = readArgs(scan, i, 1, false);
        curThmStyle = r.args[0].trim() || "plain";
        macroRe.lastIndex = r.end;
      } else if (cmd.startsWith("newtheorem")) {
        // \newtheorem{name}[shared]{Label}[within]  or  \newtheorem*{name}{Label}
        let k = skipWs(scan, i);
        if (scan[k] !== "{") continue;
        let r = readGroup(scan, k);
        const name = r[0].trim();
        k = skipWs(scan, r[1]);
        let shared = null;
        if (scan[k] === "[") { r = readGroup(scan, k, "[", "]"); shared = r[0].trim(); k = skipWs(scan, r[1]); }
        if (scan[k] !== "{") continue;
        r = readGroup(scan, k);
        const label = r[0];
        let end = r[1];
        const k2 = skipWs(scan, end);
        if (!shared && scan[k2] === "[") { const w = readGroup(scan, k2, "[", "]"); thmWithin[name] = w[0].trim(); end = w[1]; }
        theorems[name] = label;
        thmStyle[name] = curThmStyle === "plain" && thmStyle[name] && !has(DEFAULT_THEOREMS, name) ? "plain" : curThmStyle;
        if (shared) thmCounter[name] = shared;
        if (cmd.endsWith("*")) thmUnnumbered.add(name);
        macroRe.lastIndex = end;
      } else {
        const r = readArgs(scan, i, 1, true);
        const mt = scan.indexOf("\\maketitle");
        if (mt === -1 || mm.index < mt) { meta[cmd] = r.args[0]; meta[cmd + "Set"] = true; }
        macroRe.lastIndex = r.end;
      }
    }

    // 4. Mathematics -> stash (MathJax typesets it later).
    const mathEnvRe = new RegExp("\\\\begin\\{(" + MATH_ENVS.map((e) => e.replace("*", "\\*")).join("|") + ")\\}([\\s\\S]*?)\\\\end\\{\\1\\}", "g");
    // Number equations ourselves so \eqref / \ref work for forward references too.
    let eqNo = 0;
    const eqLabels = {};
    body = body.replace(mathEnvRe, (m, env, inner) => {
      const base = env.replace(/\*$/, "");
      const numbered = !env.endsWith("*") && !["displaymath", "math", "split"].includes(base);
      const rows = ["equation", "multline", "dmath"].includes(base) ? [inner] : splitTop(inner, /\\\\/g);
      rows.forEach((row) => {
        const tag = /\\tag\*?\{([^}]*)\}/.exec(row);
        const lbl = /\\label\{([^}]*)\}/.exec(row);
        let num = null;
        if (tag) num = tag[1];
        else if (numbered && !/\\(nonumber|notag)\b/.test(row) && (base === "equation" || base === "multline" || base === "dmath" || row.trim())) num = String(++eqNo);
        if (lbl) eqLabels[lbl[1].trim()] = { number: num ? "(" + num + ")" : "", id: "mjx-eqn:" + lbl[1].trim() };
      });
      return put(`<div class="math-display">${esc(m)}</div>`);
    });
    body = body.replace(/\\\[([\s\S]*?)\\\]/g, (m) => put(`<div class="math-display">${esc(m)}</div>`));
    body = body.replace(/(^|[^\\])\$\$([\s\S]*?)\$\$/g, (m, pre, x) => pre + put(`<div class="math-display">\\[${esc(x)}\\]</div>`));
    body = body.replace(/\\\(([\s\S]*?)\\\)/g, (m) => put(`<span class="math-inline">${esc(m)}</span>`));
    body = body.replace(/(^|[^\\])\$((?:\\\$|[^$])+?)\$/g, (m, pre, x) => pre + put(`<span class="math-inline">\\(${esc(x)}\\)</span>`));
    // Make display math into its own block so it never sits inside a <p>.
    body = body.replace(/\u0001(\d+)\u0001/g, (m, n) => (stash[n].startsWith("<div class=\"math-display\"") ? BLOCK_OPEN + m + BLOCK_CLOSE : m));

    // 5. Escape remaining text.
    body = esc(body);

    /* ------------------------- recursive parse ------------------------ */
    function newId(base) {
      let id = idPrefix + base, n = 2;
      while (usedIds.has(id)) id = `${idPrefix}${base}-${n++}`;
      usedIds.add(id);
      return id;
    }

    function resolveUrl(p) {
      p = p.trim();
      if (/^(https?:|data:|\/)/.test(p)) return p;
      return baseUrl + p;
    }

    // "2.1", or "A.1" after \appendix.
    function sectionNumber(level) {
      const parts = counters.s.slice(1, level + 1).map(String);
      if (appendix && parts.length) parts[0] = String.fromCharCode(64 + Math.max(1, +parts[0]));
      return parts.join(".");
    }

    function parse(s) {
      let out = "";
      let i = 0;
      while (i < s.length) {
        const c = s[i];
        if (c === "\\") {
          const m = /^\\([A-Za-z]+\*?|.)/.exec(s.slice(i));
          if (!m) { i++; continue; }
          let name = m[1];
          let j = i + m[0].length;
          // "\&amp;" is an escaped ampersand after HTML escaping.
          if (name === "&") { out += "&amp;"; i = j + (s.startsWith("amp;", j) ? 4 : 0); continue; }
          if (name === "begin") {
            const r = readArgs(s, j, 1, false);
            const env = r.args[0].trim();
            const [innerEnd, after] = findEnd(s, r.end, env);
            out += environment(env, s.slice(r.end, innerEnd));
            i = after; continue;
          }
          if (name === "end") { const r = readArgs(s, j, 1, false); i = r.end; continue; }
          const res = command(name, s, j);
          out += res[0]; i = res[1]; continue;
        }
        if (c === "{") { const [inner, end] = readGroup(s, i); out += parse(inner); i = end; continue; }
        if (c === "}") { i++; continue; }
        if (c === "~") { out += "&nbsp;"; i++; continue; }
        if (c === "-" && s.startsWith("---", i)) { out += "—"; i += 3; continue; }
        if (c === "-" && s.startsWith("--", i)) { out += "–"; i += 2; continue; }
        if (c === "`" && s.startsWith("``", i)) { out += "“"; i += 2; continue; }
        if (c === "'" && s.startsWith("''", i)) { out += "”"; i += 2; continue; }
        if (c === "`") { out += "‘"; i++; continue; }
        out += c; i++;
      }
      return out;
    }

    function command(name, s, j) {
      const star = name.endsWith("*");
      const base = star ? name.slice(0, -1) : name;

      // Single-character commands.
      if (name.length === 1 && !/[A-Za-z]/.test(name)) {
        switch (name) {
          case "\\": {
            const k = skipWs(s, j);
            let extra = "";
            if (s[k] === "[") { const g = readGroup(s, k, "[", "]"); const len = cssLength(g[0]); if (len && !len.startsWith("-")) extra = `<span class="vspace" style="display:block;height:${len}"></span>`; j = g[1]; }
            return ["<br>" + extra, j];
          }
          case "%": case "#": case "_": case "{": case "}": case "$": return [name, j];
          case " ": case "\n": return [" ", j];
          case ",": return ["&thinsp;", j];
          case ";": case ":": return [" ", j];
          case "@": case "/": case "-": return ["", j];
          case "'": case "`": case "^": case "\"": case "~": case "=": case ".": {
            const r = readArgs(s, j, 1, false);
            const acc = { "'": "\u0301", "`": "\u0300", "^": "\u0302", "\"": "\u0308", "~": "\u0303", "=": "\u0304", ".": "\u0307" }[name];
            return [(parse(r.args[0]) + acc).normalize("NFC"), r.end];
          }
          default: return [name, j];
        }
      }

      if (has(SECTION_LEVELS, base)) {
        const r = readArgs(s, j, 1, true);
        const level = SECTION_LEVELS[base];
        const titleHtml = parse(r.args[0]);
        let number = "";
        if (!star && level >= 1 && level <= 3) {
          counters.s[level]++;
          for (let l = level + 1; l < counters.s.length; l++) counters.s[l] = 0;
          number = sectionNumber(level);
          // Theorems numbered within this level (or a deeper one) restart.
          for (const ctr of Object.keys(counters.thm)) {
            const w = thmWithin[ctr];
            if (w && has(SECTION_LEVELS, w) && SECTION_LEVELS[w] >= level) counters.thm[ctr] = 0;
          }
        }
        const id = newId(slugify(titleHtml));
        lastAnchor = { number, id };
        sections.push({ id, title: stripTags(restoreInline(titleHtml)), titleHtml, number, level });
        const tag = "h" + Math.min(6, Math.max(2, level + 1));
        const num = number ? `<span class="sec-num">${number}</span>` : "";
        return [block(`<${tag} id="${id}" class="tex-h tex-l${level}">${num}${titleHtml}</${tag}>`), r.end];
      }

      if (has(SWITCHES, name)) {
        // Applies to everything up to the end of the enclosing group / environment.
        const rest = parse(s.slice(j));
        const style = SWITCHES[name];
        const multi = /\n[ \t]*\n|[\u0002\u0003]/.test(rest);
        return [multi ? block(`<div style="${style}">${blockify(rest)}</div>`) : `<span style="${style}">${rest}</span>`, s.length];
      }

      if (has(SYMBOLS, base)) { const k = s[j] === "{" && s[j + 1] === "}" ? j + 2 : j; return [SYMBOLS[base], k]; }
      if (DROP_NOARG.has(name) || DROP_NOARG.has(base)) return ["", j];
      if (has(DROP_WITH_ARGS, name) || has(DROP_WITH_ARGS, base)) {
        const r = readArgs(s, j, has(DROP_WITH_ARGS, name) ? DROP_WITH_ARGS[name] : DROP_WITH_ARGS[base], true);
        return ["", r.end];
      }

      const one = (fn) => { const r = readArgs(s, j, 1, false); return [fn(parse(r.args[0]), r.args[0]), r.end]; };
      switch (base) {
        case "textbf": case "mathbf": return one((x) => `<strong>${x}</strong>`);
        case "textit": case "textsl": return one((x) => `<em>${x}</em>`);
        case "emph": return one((x) => `<em>${x}</em>`);
        case "texttt": return one((x) => `<code>${x}</code>`);
        case "underline": case "uline": return one((x) => `<u>${x}</u>`);
        case "sout": return one((x) => `<s>${x}</s>`);
        case "textsc": return one((x) => `<span class="sc">${x}</span>`);
        case "textsuperscript": return one((x) => `<sup>${x}</sup>`);
        case "textsubscript": return one((x) => `<sub>${x}</sub>`);
        case "textrm": case "textsf": case "textnormal": case "textup": case "mbox": case "hbox": case "text": case "makebox": case "fbox": case "framebox":
          return one((x) => x);
        case "textcolor": { const r = readArgs(s, j, 2, true); return [`<span style="color:${escAttr(r.args[0].replace(/[^#\w]/g, ""))}">${parse(r.args[1])}</span>`, r.end]; }
        case "colorbox": { const r = readArgs(s, j, 2, true); return [`<mark>${parse(r.args[1])}</mark>`, r.end]; }
        case "hl": return one((x) => `<mark>${x}</mark>`);
        case "url": return one((x, raw) => `<a href="${escAttr(unesc(raw))}" target="_blank" rel="noopener">${x}</a>`);
        case "href": { const r = readArgs(s, j, 2, false); return [`<a href="${escAttr(unesc(r.args[0]))}" target="_blank" rel="noopener">${parse(r.args[1])}</a>`, r.end]; }
        case "footnote": {
          const r = readArgs(s, j, 1, true);
          const n = footnotes.push(parse(r.args[0]));
          return [`<sup class="fn-ref"><a href="#${idPrefix}fn-${n}" id="${idPrefix}fnref-${n}">${n}</a></sup>`, r.end];
        }
        case "label": {
          const r = readArgs(s, j, 1, false);
          const key = unesc(r.args[0]).trim();
          if (lastAnchor) labels[key] = lastAnchor;
          return [lastAnchor ? "" : `<span id="${escAttr(idPrefix + "lbl-" + slugify(key))}"></span>`, r.end];
        }
        case "ref": case "autoref": case "cref": case "Cref": case "pageref": case "nameref":
          return one((x, raw) => put("\u0004REF:" + unesc(raw).trim() + "\u0004"));
        case "eqref": return one((x, raw) => put("\u0004EQREF:" + unesc(raw).trim() + "\u0004"));
        case "cite": case "citep": case "citet": case "parencite": case "textcite": case "autocite": {
          const r = readArgs(s, j, 1, true);
          const keys = unesc(r.args[0]).split(",").map((k) => k.trim()).filter(Boolean);
          return [put("\u0004CITE:" + keys.join(",") + (r.opt ? "|" + r.opt : "") + "\u0004"), r.end];
        }
        case "includegraphics": {
          const r = readArgs(s, j, 1, true);
          const ref = unesc(r.args[0]).trim();
          const [first, ...alts] = figureCandidates(ref, gdir).map(resolveUrl);
          const opt = r.opt || "";
          let style = "", sized = false, scale = "";
          const rel = /(?:^|,)\s*(width|height)\s*=\s*([\d.]*)\s*\\(textwidth|linewidth|columnwidth|textheight)/.exec(opt);
          const abs = /(?:^|,)\s*(width|height)\s*=\s*([\d.]+)\s*(cm|mm|in|pt|bp|em|ex|px)\b/.exec(opt);
          const sc = /(?:^|,)\s*scale\s*=\s*([\d.]+)/.exec(opt);
          if (rel && rel[1] === "width") { style = `width:${(parseFloat(rel[2] || "1") * 100).toFixed(2)}%`; sized = true; }
          else if (rel) { style = `height:${(parseFloat(rel[2] || "1") * 70).toFixed(1)}vh`; sized = true; }
          else if (abs) { style = `${abs[1]}:${abs[2]}${abs[3] === "bp" ? "pt" : abs[3]}`; sized = true; }
          else if (sc) scale = sc[1];
          return [`<img class="tex-img" src="${escAttr(first)}" alt="${escAttr(ref.split("/").pop())}" data-ref="${escAttr(ref)}"` +
            (alts.length ? ` data-alt="${escAttr(alts.join("|"))}"` : "") + (sized ? ' data-sized="1"' : "") + (scale ? ` data-scale="${scale}"` : "") +
            (style ? ` style="${style}"` : "") + ` onerror="LatexRenderer.nextSrc(this)" onload="LatexRenderer.imgLoaded(this)">`, r.end];
        }
        case "caption": {
          const r = readArgs(s, j, 1, true);
          return ["\u0005CAPTION:" + parse(r.args[0]) + "\u0005", r.end];
        }
        case "item": { const r = readArgs(s, j, 0, true); return ["", r.end]; } // handled by lists
        case "maketitle": titleDone = true; return [block(titleBlock()), j];
        case "title": case "author": case "date": {
          // Before \maketitle these only store the title; after it LaTeX prints the argument as text.
          const r = readArgs(s, j, 1, false);
          return [titleDone ? parse(r.args[0]).replace(/\\and\b/g, ", ") : "", r.end];
        }
        case "appendix": appendix = true; counters.s[1] = 0; return ["", j];
        case "noindent": return ["\u0006", j];
        case "smallskip": return [block('<div class="vspace" style="height:3pt"></div>'), j];
        case "medskip": return [block('<div class="vspace" style="height:6pt"></div>'), j];
        case "bigskip": return [block('<div class="vspace" style="height:12pt"></div>'), j];
        case "vspace": {
          const r = readArgs(s, j, 1, false);
          const len = cssLength(r.args[0]);
          return [len ? `<span class="vspace" style="display:block;${len.startsWith("-") ? "margin-top:" + len : "height:" + len}"></span>` : "", r.end];
        }
        case "hspace": {
          const r = readArgs(s, j, 1, false);
          const len = cssLength(r.args[0]);
          return [len && !len.startsWith("-") ? `<span class="hspace" style="display:inline-block;width:${len}"></span>` : "", r.end];
        }
        case "today": return [new Date().toLocaleDateString(undefined, { year: "numeric", month: "long", day: "numeric" }), j];
        case "thanks": { const r = readArgs(s, j, 1, false); return ["", r.end]; }
        case "bibitem": { const r = readArgs(s, j, 1, true); return ["", r.end]; }
        case "newline": return ["<br>", j];
        default: {
          // Unknown command: keep the content of a following {group}, drop the name.
          const k = j;
          if (s[k] === "{") { const [inner, end] = readGroup(s, k); return [parse(inner), end]; }
          if (/^[a-z]/.test(name) || /^[A-Z]/.test(name)) return ["", j];
          return [esc(name), j];
        }
      }
    }

    // LaTeX length -> CSS length ("" if not understood).
    function cssLength(x) {
      const m = /^\s*(-?[\d.]+)\s*(cm|mm|in|pt|bp|pc|em|ex|px)\s*$/.exec(unesc(x || ""));
      if (m) return m[1] + (m[2] === "bp" ? "pt" : m[2]);
      const f = /^\s*(-?[\d.]*)\s*\\(textwidth|linewidth|columnwidth)\s*$/.exec(unesc(x || ""));
      return f ? (parseFloat(f[1] || "1") * 100).toFixed(1) + "%" : "";
    }

    function unesc(s) { return s.replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/\\([_%#&$])/g, "$1"); }

    // Paragraphs: a blank line starts a new (indented) paragraph; text that continues a
    // paragraph after display math, a list, etc. or follows \noindent is not indented.
    function blockify(html, tight = false) {
      const paras = [];
      html.split(/\n[ \t]*\n/).forEach((chunk) => {
        const parts = chunk.split(/\u0002([\s\S]*?)\u0003/);
        parts.forEach((part, k) => {
          if (k % 2 === 1) paras.push({ b: true, h: part });
          else if (part.replace(/\u0006/g, "").trim()) {
            const noindent = k > 0 || /^\s*\u0006/.test(part);
            paras.push({ b: false, h: part.replace(/\u0006/g, "").trim(), noindent });
          }
        });
      });
      if (tight && paras.length === 1 && !paras[0].b) return paras[0].h;
      return paras.map((p) => (p.b ? p.h : `<p${p.noindent ? ' class="noindent"' : ""}>${p.h}</p>`)).join("\n");
    }

    function list(tag, inner, cls = "") {
      const items = splitTop(inner, /\\item\b/g).slice(1);
      const lis = items.map((it) => {
        let label = null;
        const k = skipWs(it, 0);
        if (it[k] === "[") { const r = readGroup(it, k, "[", "]"); label = r[0]; it = it.slice(r[1]); }
        const content = blockify(parse(it), true);
        if (tag === "dl") return `<dt>${label ? parse(label) : ""}</dt><dd>${content}</dd>`;
        return label != null ? `<li class="custom-label"><span class="li-label">${parse(label)}</span>${content}</li>` : `<li>${content}</li>`;
      });
      return block(`<${tag}${cls ? ` class="${cls}"` : ""}>${lis.join("")}</${tag}>`);
    }

    // Column spec "|l|c|p{3cm}|" -> [{ align, left, right }].
    function parseSpec(spec) {
      const cols = [];
      let bars = 0;
      for (let i = 0; i < spec.length; i++) {
        const c = spec[i];
        if (c === "|") { if (cols.length) cols[cols.length - 1].right++; else bars++; continue; }
        if (c === "@" || c === "!" || c === ">" || c === "<") { const k = spec.indexOf("{", i); if (k !== -1) i = readGroup(spec, k)[1] - 1; continue; }
        if (c === "*") { // *{3}{c}
          const a = readGroup(spec, spec.indexOf("{", i)); const b = readGroup(spec, spec.indexOf("{", a[1]));
          const sub = parseSpec(b[0]);
          for (let n = 0; n < (+a[0] || 1); n++) sub.forEach((x) => cols.push({ ...x }));
          i = b[1] - 1; continue;
        }
        if (/[lcrXpmbSL CR]/.test(c) && c !== " ") {
          const col = { align: { c: "center", r: "right", C: "center", R: "right" }[c] || "left", left: bars, right: 0, width: "" };
          bars = 0;
          if (/[pmb]/.test(c) && spec[i + 1] === "{") { const g = readGroup(spec, i + 1); col.width = cssLength(esc(g[0])); i = g[1] - 1; }
          cols.push(col);
        }
      }
      return cols;
    }

    function table(spec, inner) {
      const cols = parseSpec(spec);
      // Rules before / after rows: \hline (thin), booktabs \toprule / \bottomrule (thick), \midrule (thin).
      const RULE = /^\s*\\(hline|toprule|midrule|bottomrule|cline\{[^}]*\}|cmidrule(?:\([^)]*\))?\{[^}]*\}|specialrule\{[^}]*\}\{[^}]*\}\{[^}]*\})\s*/;
      const raw = splitTop(inner.replace(/\\(endhead|endfirsthead|endfoot|endlastfoot)\b/g, ""), /\\\\(\[[^\]]*\])?/g);
      const rows = [];
      raw.forEach((r) => {
        let rules = [];
        let m;
        while ((m = RULE.exec(r))) { rules.push(m[1].replace(/\{.*$|\(.*$/, "")); r = r.slice(m[0].length); }
        if (r.trim()) rows.push({ text: r, above: rules });
        else if (rows.length) rows[rows.length - 1].below = rules;
        else rows.push({ text: null, above: rules });
      });
      const ruleCss = (list, side) => {
        const r = list.filter((x) => x !== "cline" && x !== "cmidrule");
        if (!r.length) return "";
        const thick = r.some((x) => x === "toprule" || x === "bottomrule" || x === "specialrule");
        return `border-${side}:${r.length > 1 ? "3px double" : (thick ? "1.6px" : "0.8px") + " solid"} #000;`;
      };
      let pending = [];
      const trs = [];
      rows.forEach((row) => {
        if (row.text == null) { pending = row.above; return; }
        const above = [...pending, ...row.above];
        pending = [];
        const cells = splitTop(row.text, /&amp;/g);
        let col = 0;
        const tds = cells.map((cell) => {
          let span = 1, txt = cell.trim();
          let c = cols[col] || { align: "left", left: 0, right: 0 };
          const mc = /^\\multicolumn\s*\{(\d+)\}\s*\{([^}]*)\}\s*\{([\s\S]*)\}$/.exec(txt);
          if (mc) { span = +mc[1]; txt = mc[3]; c = parseSpec(mc[2])[0] || c; c = { ...c, left: col === 0 ? c.left : 0 }; }
          txt = txt.replace(/^\\multirow\s*\{[^}]*\}\s*\{[^}]*\}\s*\{([\s\S]*)\}$/, "$1");
          const last = cols[col + span - 1] || c;
          const style = `text-align:${c.align};` + (c.width ? `width:${c.width};` : "") +
            (c.left ? `border-left:${c.left > 1 ? "3px double" : "0.8px solid"} #000;` : "") +
            (last.right ? `border-right:${last.right > 1 ? "3px double" : "0.8px solid"} #000;` : "") +
            ruleCss(above, "top") + (row.below ? ruleCss(row.below, "bottom") : "");
          col += span;
          return `<td${span > 1 ? ` colspan="${span}"` : ""} style="${style}">${parse(txt)}</td>`;
        });
        trs.push(`<tr>${tds.join("")}</tr>`);
      });
      return `<div class="table-wrap"><table class="tex-table">${trs.join("")}</table></div>`;
    }

    function withCaption(html, kind) {
      let caption = "";
      html = html.replace(/\u0005CAPTION:([\s\S]*?)\u0005/g, (m, c) => { caption = c; return ""; });
      return { html, caption };
    }

    function environment(env, inner) {
      const base = env.replace(/\*$/, "");
      switch (base) {
        case "document": return parse(inner);
        case "itemize": return list("ul", inner, "tex-ul");
        case "enumerate": return list("ol", inner, "tex-ol");
        case "description": return list("dl", inner, "tex-dl");
        case "center": return block(`<div class="tex-center">${blockify(parse(inner))}</div>`);
        case "flushleft": return block(`<div style="text-align:left">${blockify(parse(inner))}</div>`);
        case "flushright": return block(`<div style="text-align:right">${blockify(parse(inner))}</div>`);
        case "quote": case "quotation": case "verse": return block(`<blockquote>${blockify(parse(inner))}</blockquote>`);
        case "abstract": return block(`<div class="tex-abstract"><div class="tex-abstract-title">Abstract</div>${blockify(parse(inner))}</div>`);
        case "figure": case "wrapfigure": case "SCfigure": {
          const rest = base === "wrapfigure"
            ? inner.replace(/^\s*(\[[^\]]*\])?\{[^}]*\}(\[[^\]]*\])?(\{[^}]*\})?/, "")
            : inner.replace(/^\s*\[[^\]]*\]/, "");
          const before = lastAnchor;
          counters.figure++;
          const id = newId("fig-" + counters.figure);
          lastAnchor = { number: String(counters.figure), id };
          let { html, caption } = withCaption(parse(rest));
          html = html.replace(/(<img[^>]*>)\s+(?=<img)/g, "$1");
          lastAnchor = before;
          return block(`<figure class="tex-figure" id="${id}">${blockify(html)}${caption ? `<figcaption>Figure ${counters.figure}: ${caption}</figcaption>` : ""}</figure>`);
        }
        case "subfigure": case "minipage": {
          const r = readArgs(inner, 0, 1, true);
          const { html, caption } = withCaption(parse(inner.slice(r.end)));
          return `<div class="tex-sub">${blockify(html)}${caption ? `<div class="subcap">${caption}</div>` : ""}</div>`;
        }
        case "table": {
          const rest = inner.replace(/^\s*\[[^\]]*\]/, "");
          const before = lastAnchor;
          counters.table++;
          const id = newId("tab-" + counters.table);
          lastAnchor = { number: String(counters.table), id };
          const { html, caption } = withCaption(parse(rest));
          lastAnchor = before;
          return block(`<figure class="tex-figure tex-tablefig" id="${id}">${caption ? `<figcaption>Table ${counters.table}: ${caption}</figcaption>` : ""}${blockify(html)}</figure>`);
        }
        case "tabular": case "tabularx": case "tabulary": case "longtable": case "array": {
          let r = readArgs(inner, 0, base === "tabularx" || base === "tabulary" ? 2 : 1, true);
          const spec = r.args[r.args.length - 1] || "";
          return block(table(spec, inner.slice(r.end)));
        }
        case "thebibliography": {
          const r = readArgs(inner, 0, 1, false);
          const items = splitTop(inner.slice(r.end), /\\bibitem\b/g).slice(1);
          const lis = items.map((it, n) => {
            const a = readArgs(it, 0, 1, true);
            const key = unesc(a.args[0]).trim();
            bib[key] = n + 1;
            return `<li id="${idPrefix}bib-${slugify(key)}">${blockify(parse(it.slice(a.end)), true)}</li>`;
          });
          const id = newId("references");
          sections.push({ id, title: "References", titleHtml: "References", number: "", level: 1 });
          return block(`<h2 id="${id}" class="tex-h tex-l1">References</h2><ol class="tex-bib">${lis.join("")}</ol>`);
        }
        case "tikzpicture": case "pgfpicture": case "picture": case "forest":
          return block(`<div class="tex-unsupported">[${esc(env)} diagram — export it as an image and use \\includegraphics]</div>`);
        default: {
          if (has(theorems, base)) {
            const r = readArgs(inner, 0, 0, true);
            const isProof = base === "proof";
            const style = isProof ? "proof" : thmStyle[base] || "plain";
            let num = "";
            if (!isProof && !env.endsWith("*") && !thmUnnumbered.has(base)) {
              const ctr = thmCounter[base] || base;
              counters.thm[ctr] = (counters.thm[ctr] || 0) + 1;
              const within = thmWithin[ctr] || thmWithin[base];
              const lvl = within && has(SECTION_LEVELS, within) ? SECTION_LEVELS[within] : 0;
              num = (lvl >= 1 ? sectionNumber(lvl) + "." : "") + counters.thm[ctr];
            }
            const id = newId(base + (num ? "-" + num : ""));
            const before = lastAnchor;
            lastAnchor = { number: num, id };
            const content = blockify(parse(inner.slice(r.end)));
            lastAnchor = before;
            const name = isProof ? (r.opt ? parse(r.opt) : "Proof") : esc(theorems[base]) + (num ? " " + num : "");
            const head = `<span class="thm-name">${name}</span>${!isProof && r.opt ? ` <span class="thm-opt">(${parse(r.opt)})</span>` : ""}.`;
            return block(`<div class="tex-thm tex-${base} thm-${style}" id="${id}"><span class="thm-head">${head}</span> ${content}${isProof ? '<span class="qed">∎</span>' : ""}</div>`);
          }
          return block(`<div class="tex-env tex-env-${escAttr(base)}">${blockify(parse(inner))}</div>`);
        }
      }
    }

    function titleBlock() {
      if (!meta.title && !meta.author) return "";
      const author = meta.author ? parse(esc(meta.author).replace(/\\and\b/g, ", ")) : "";
      // LaTeX prints today's date when \date was never given.
      const date = meta.dateSet ? parse(esc(meta.date)) : new Date().toLocaleDateString("en-US", { year: "numeric", month: "long", day: "numeric" });
      return `<header class="tex-title"><h1>${parse(esc(meta.title))}</h1>${author ? `<div class="tex-author">${author}</div>` : ""}${date ? `<div class="tex-date">${date}</div>` : ""}</header>`;
    }

    function restoreInline(h) {
      return h.replace(/\u0001(\d+)\u0001/g, (m, n) => stash[n]);
    }

    // 6. Parse and assemble.
    let html = blockify(parse(body));
    if (footnotes.length) {
      html += `\n<section class="tex-footnotes"><hr><ol>${footnotes.map((f, k) => `<li id="${idPrefix}fn-${k + 1}">${f} <a href="#${idPrefix}fnref-${k + 1}" class="fn-back">↩</a></li>`).join("")}</ol></section>`;
    }
    // Restore stashed content (twice: stashes can nest).
    for (let pass = 0; pass < 3 && /\u0001\d+\u0001/.test(html); pass++) html = restoreInline(html);
    html = html.replace(/[\u0002\u0003\u0006]/g, "");
    html = html.replace(/\u0004REF:([^\u0004]*)\u0004/g, (m, key) => {
      const l = labels[key] || eqLabels[key];
      if (l) return `<a href="#${escAttr(l.id)}" class="tex-ref">${(l.number || "↗").replace(/^\((.*)\)$/, "$1")}</a>`;
      return `<span class="math-inline">\\(\\ref{${esc(key)}}\\)</span>`;
    });
    html = html.replace(/\u0004EQREF:([^\u0004]*)\u0004/g, (m, key) => {
      const l = eqLabels[key] || labels[key];
      if (l) return `<a href="#${escAttr(l.id)}" class="tex-ref">${l.number && !l.number.startsWith("(") ? "(" + l.number + ")" : l.number || "(?)"}</a>`;
      return `<span class="math-inline">\\(\\eqref{${esc(key)}}\\)</span>`;
    });
    html = html.replace(/\u0004CITE:([^\u0004|]*)(?:\|([^\u0004]*))?\u0004/g, (m, keys, opt) => {
      const parts = keys.split(",").map((k) => (bib[k] ? `<a href="#${idPrefix}bib-${slugify(k)}">${bib[k]}</a>` : esc(k)));
      return `<span class="tex-cite">[${parts.join(", ")}${opt ? ", " + opt : ""}]</span>`;
    });
    sections.forEach((s) => {
      let h = s.titleHtml;
      for (let pass = 0; pass < 3; pass++) h = restoreInline(h);
      s.titleHtml = h.replace(/[\u0001-\u0005]/g, "");
      s.title = stripTags(s.titleHtml);
    });

    return {
      html,
      sections,
      macros,
      tikz,
      title: meta.title ? stripTags(parse(esc(meta.title))) : "",
    };
  }

  /** Plain text of a rendered document, split per section (for search). */
  function textBySection(tex) {
    const doc = render(tex, {});
    const div = document.createElement("div");
    div.innerHTML = doc.html;
    div.querySelectorAll(".math-display, .tex-code, .tex-footnotes, .tex-tikz").forEach((n) => n.remove());
    div.querySelectorAll(".math-inline").forEach((n) => { n.textContent = n.textContent.replace(/^\\\(|\\\)$/g, ""); });
    div.querySelectorAll(".sec-num").forEach((n) => { n.textContent += " "; });
    const out = [];
    let cur = { id: "", title: "", text: "" };
    div.childNodes.forEach((n) => {
      if (n.nodeType === 1 && n.classList.contains("tex-h")) {
        if (cur.text.trim() || cur.title) out.push(cur);
        cur = { id: n.id, title: n.textContent, text: "" };
      } else cur.text += " " + (n.textContent || "");
    });
    out.push(cur);
    return { title: doc.title, parts: out.map((p) => ({ ...p, text: p.text.replace(/\s+/g, " ").trim() })) };
  }

  global.LatexRenderer = { render, textBySection, slugify, figures, figureRefs, nextSrc, imgLoaded, mapUrl: null };
})(typeof window !== "undefined" ? window : globalThis);
