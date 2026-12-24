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
    vspace: 1, "vspace*": 1, hspace: 1, "hspace*": 1, setlength: 2, addtolength: 2,
    setcounter: 2, addtocounter: 2, pagestyle: 1, thispagestyle: 1, pagenumbering: 1,
    bibliographystyle: 1, bibliography: 1, addbibresource: 1, usepackage: 1,
    documentclass: 1, graphicspath: 1, input: 1, include: 1, hypersetup: 1,
    newtheorem: 2, theoremstyle: 1, numberwithin: 2, color: 1, definecolor: 3,
    newcommand: 2, renewcommand: 2, providecommand: 2, DeclareMathOperator: 2,
    "DeclareMathOperator*": 2, newenvironment: 3, renewenvironment: 3,
    addcontentsline: 3, phantomsection: 0, index: 1, fontsize: 2, selectfont: 0,
    title: 1, author: 1, date: 1, nocite: 1, captionsetup: 1, lstset: 1, geometry: 1,
    tikzset: 1, pgfplotsset: 1, newgeometry: 1, restoregeometry: 0, usetikzlibrary: 1, pagecolor: 1, renewenvironment_: 0, linespread: 1, raisebox: 1,
  };
  // Commands with no arguments that produce nothing.
  const DROP_NOARG = new Set([
    "noindent", "indent", "centering", "raggedright", "raggedleft", "clearpage",
    "newpage", "cleardoublepage", "pagebreak", "nopagebreak", "tableofcontents",
    "listoffigures", "listoftables", "small", "footnotesize", "scriptsize", "tiny",
    "normalsize", "large", "Large", "LARGE", "huge", "Huge", "bfseries", "itshape",
    "rmfamily", "sffamily", "ttfamily", "mdseries", "upshape", "slshape", "scshape",
    "normalfont", "em", "bf", "it", "rm", "sf", "tt", "sc", "hline", "toprule",
    "midrule", "bottomrule", "protect", "relax", "smallskip", "medskip", "bigskip",
    "vfill", "hfill", "par", "frontmatter", "mainmatter", "backmatter", "appendix",
    "makeatletter", "makeatother", "maketitle_", "sloppy", "fussy", "onecolumn",
    "twocolumn", "null", "strut", "hrule", "noalign", "FloatBarrier", "allowbreak",
    "printbibliography", "selectlanguage",
  ]);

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

  /** First folder named in \graphicspath{{dir/}...}, or "". */
  function graphicsDir(tex) {
    const m = /^[^%\n]*\\graphicspath\s*\{\s*\{([^}]*)\}/m.exec(tex || "");
    if (!m) return "";
    let d = m[1].trim().replace(/^\.\//, "");
    return d && !d.endsWith("/") ? d + "/" : d;
  }

  /** The path (relative to the .tex file) the browser will load for \includegraphics{arg}. */
  function figurePath(arg, gdir = "") {
    let p = String(arg).trim().replace(/^\.\//, "");
    if (/^(https?:|data:|\/)/.test(p)) return p;
    if (!/\.[a-z0-9]{2,4}$/i.test(p)) p += ".png";
    p = p.replace(/\.(pdf|eps|ps)$/i, ".png");
    return gdir + p;
  }

  /** All figure paths a .tex file references (relative to its folder), in order, no duplicates. */
  function figures(tex) {
    const src = String(tex || "").replace(/(^|[^\\])%.*$/gm, "$1");
    const gdir = graphicsDir(src);
    const out = [];
    const re = /\\includegraphics\*?\s*(?:\[[^\]]*\])?\s*\{([^}]*)\}/g;
    let m;
    while ((m = re.exec(src))) {
      const p = figurePath(m[1], gdir);
      if (!/^(https?:|data:|\/)/.test(p) && !out.includes(p)) out.push(p);
    }
    return out;
  }

  /* ----------------------------- renderer ----------------------------- */
  function render(tex, options = {}) {
    const baseUrl = options.baseUrl || "";
    const gdir = graphicsDir(String(tex || "").replace(/(^|[^\\])%.*$/gm, "$1"));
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
    let lastAnchor = null;     // most recent numbered thing, for \label
    let macros = "";
    let meta = { title: "", author: "", date: "" };
    const theorems = Object.assign({}, DEFAULT_THEOREMS);

    let src = String(tex || "").replace(/\r\n?/g, "\n");

    // 1. Verbatim environments and \verb (before comment stripping).
    src = src.replace(/\\begin\{(verbatim\*?|lstlisting|minted|Verbatim|comment)\}((?:\[[^\]]*\])?(?:\{[^}]*\})?)([\s\S]*?)\\end\{\1\}/g,
      (m, env, args, body) => {
        if (env === "comment") return "";
        let lang = "";
        const lm = /language\s*=\s*([\w+#-]+)/i.exec(args) || /\{([^}]*)\}/.exec(args);
        if (lm) lang = lm[1];
        body = body.replace(/^\n/, "").replace(/\s+$/, "");
        return "\n\n" + block(put(`<pre class="tex-code"${lang ? ` data-lang="${escAttr(lang)}"` : ""}><code>${esc(body)}</code></pre>`)) + "\n\n";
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
    const macroRe = /\\(newcommand|renewcommand|providecommand|DeclareMathOperator\*?|def|newtheorem\*?|title|author|date)\b/g;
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
      } else if (cmd.startsWith("newtheorem")) {
        const r = readArgs(scan, i, 2, false);
        if (r.args[0]) theorems[r.args[0].trim()] = r.args[1];
        macroRe.lastIndex = r.end;
      } else {
        const r = readArgs(scan, i, 1, true);
        meta[cmd] = r.args[0];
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
          case "\\": { const k = skipWs(s, j); if (s[k] === "[") j = readGroup(s, k, "[", "]")[1]; return ["<br>", j]; }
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
          number = counters.s.slice(1, level + 1).join(".");
        }
        const id = newId(slugify(titleHtml));
        lastAnchor = { number, id };
        sections.push({ id, title: stripTags(restoreInline(titleHtml)), titleHtml, number, level });
        const tag = "h" + Math.min(6, Math.max(2, level + 1));
        const num = number ? `<span class="sec-num">${number}</span>` : "";
        return [block(`<${tag} id="${id}" class="tex-h tex-l${level}">${num}${titleHtml}</${tag}>`), r.end];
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
          const path = figurePath(unesc(r.args[0]), gdir);
          let style = "";
          const w = r.opt && /width\s*=\s*([\d.]+)\s*\\(textwidth|linewidth|columnwidth)/.exec(r.opt);
          if (w) style = ` style="width:${Math.min(100, parseFloat(w[1]) * 100)}%"`;
          return [`<img class="tex-img" src="${escAttr(resolveUrl(path))}" alt="${escAttr(path.split("/").pop())}" loading="lazy"${style}>`, r.end];
        }
        case "caption": {
          const r = readArgs(s, j, 1, true);
          return ["\u0005CAPTION:" + parse(r.args[0]) + "\u0005", r.end];
        }
        case "item": { const r = readArgs(s, j, 0, true); return ["", r.end]; } // handled by lists
        case "maketitle": return [block(titleBlock()), j];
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

    function unesc(s) { return s.replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/\\([_%#&$])/g, "$1"); }

    function blockify(html, tight = false) {
      const paras = [];
      html.split(/\n[ \t]*\n/).forEach((chunk) => {
        const parts = chunk.split(/\u0002([\s\S]*?)\u0003/);
        parts.forEach((part, k) => {
          if (k % 2 === 1) paras.push({ b: true, h: part });
          else if (part.trim()) paras.push({ b: false, h: part.trim() });
        });
      });
      if (tight && paras.length === 1 && !paras[0].b) return paras[0].h;
      return paras.map((p) => (p.b ? p.h : `<p>${p.h}</p>`)).join("\n");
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

    function table(spec, inner) {
      inner = inner.replace(/\\(hline|toprule|midrule|bottomrule|endhead|endfirsthead|endfoot|endlastfoot)\b/g, "")
        .replace(/\\cline\{[^}]*\}|\\cmidrule(\([^)]*\))?\{[^}]*\}/g, "");
      const rows = splitTop(inner, /\\\\(\[[^\]]*\])?/g).filter((r) => r.trim());
      const aligns = (spec.match(/[lcrpmbX]/g) || []).map((a) => ({ l: "left", c: "center", r: "right" }[a] || "left"));
      const trs = rows.map((row, ri) => {
        const cells = splitTop(row, /&amp;/g);
        let col = 0;
        const tds = cells.map((cell) => {
          let span = 1, txt = cell.trim(), al = aligns[col] || "left";
          const mc = /^\\multicolumn\s*\{(\d+)\}\s*\{([^}]*)\}\s*\{([\s\S]*)\}$/.exec(txt);
          if (mc) { span = +mc[1]; txt = mc[3]; al = { l: "left", c: "center", r: "right" }[(mc[2].match(/[lcr]/) || ["l"])[0]]; }
          col += span;
          const t = ri === 0 && /\\textbf/.test(row) ? "th" : "td";
          return `<${t}${span > 1 ? ` colspan="${span}"` : ""} style="text-align:${al}">${parse(txt)}</${t}>`;
        });
        return `<tr>${tds.join("")}</tr>`;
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
          const { html, caption } = withCaption(parse(rest));
          lastAnchor = before;
          return block(`<figure class="tex-figure" id="${id}">${blockify(html)}${caption ? `<figcaption><strong>Figure ${counters.figure}.</strong> ${caption}</figcaption>` : ""}</figure>`);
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
          return block(`<figure class="tex-figure tex-tablefig" id="${id}">${caption ? `<figcaption><strong>Table ${counters.table}.</strong> ${caption}</figcaption>` : ""}${blockify(html)}</figure>`);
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
            let num = "";
            if (!isProof && !env.endsWith("*")) {
              counters.thm[base] = (counters.thm[base] || 0) + 1;
              num = " " + counters.thm[base];
            }
            const id = newId(base + (num ? "-" + num.trim() : ""));
            const before = lastAnchor;
            lastAnchor = { number: num.trim(), id };
            const content = blockify(parse(inner.slice(r.end)));
            lastAnchor = before;
            const head = `<span class="thm-name">${esc(theorems[base])}${num}</span>${r.opt ? ` <span class="thm-opt">(${parse(r.opt)})</span>` : ""}${isProof ? "" : "."}`;
            return block(`<div class="tex-thm tex-${base}" id="${id}"><div class="thm-head">${head}</div>${content}${isProof ? '<span class="qed">∎</span>' : ""}</div>`);
          }
          return block(`<div class="tex-env tex-env-${escAttr(base)}">${blockify(parse(inner))}</div>`);
        }
      }
    }

    function titleBlock() {
      if (!meta.title && !meta.author) return "";
      const author = meta.author ? parse(esc(meta.author).replace(/\\and\b/g, ", ")) : "";
      return `<header class="tex-title"><h1>${parse(esc(meta.title))}</h1>${author ? `<div class="tex-author">${author}</div>` : ""}${meta.date ? `<div class="tex-date">${parse(esc(meta.date))}</div>` : ""}</header>`;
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
    html = html.replace(/[\u0002\u0003]/g, "");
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

  global.LatexRenderer = { render, textBySection, slugify, figures };
})(typeof window !== "undefined" ? window : globalThis);
