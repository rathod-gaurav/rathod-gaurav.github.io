# rathod-gaurav.github.io

Personal website of Gaurav Rathod: https://rathod-gaurav.github.io

## Credits

The design is based on the website template by **[Jon Barron](https://jonbarron.info)**.
Math is typeset with [MathJax](https://www.mathjax.org/).

## How the site works

A static site with no build step (`.nojekyll`): GitHub Pages serves the files as they are, and the
pages render themselves from JSON data.

| Path | What it is |
| --- | --- |
| `index.html` | **Main** tab, rendered from `data/site.json` |
| `notes.html` | **Notes** tab: cards → topics → subtopics, from `data/notes.json` |
| `notes/<card>/<topic>/main.tex` | The LaTeX source for each topic page (figures sit next to it) |
| `admin/` | The admin editor |
| `assets/js/latex.js` | LaTeX → HTML converter (MathJax typesets the math) |

### Notes pages

* `notes.html` shows one card per top-level heading (image, heading, subheading).
* `notes.html?p=<card>` lists the card's topics as boxes.
* `notes.html?p=<card>/<topic>[/<subtopic>...]` renders that topic's `.tex` file. Every topic page has the
  same layout: breadcrumb, the `\section`s of the file as a legend on the left (with a filter box), and
  the content, with subtopic boxes underneath. The content shows **one section at a time** with Previous /
  Next buttons (also ← / → keys); the URL ends in `#section-id`, so pages can be linked and the browser's
  back button works. Links to equations, figures or footnotes on another page open that page.
* The search bar in the navbar of the Notes tab (press `/`) searches every card, topic and section of every `.tex` file.

**Courses:** a topic can also be a *course* (admin → Notes → Add topic → kind "Course"). A course
page has a description home page and a left sidebar listing its sections, e.g. "Lecture Notes" (a table
of notes with **View PDF** buttons), "Videos" (YouTube, Vimeo, Google Drive or .mp4 links, each shown
embedded on its own page) and plain text pages such as a syllabus. **View PDF** opens a page for that file
with its details, a **Download File** button and the PDF shown in the page (pdf.js). PDFs are uploaded
in the admin (several at once is fine) and stored in `notes/<card>/<course>/<section>/`.

**Download PDF:** after each push that changes a note, the same GitHub Action compiles every note's
`.tex` with pdflatex (bibtex and reruns included) into a PDF next to it (`main.tex` → `main.pdf`), so it
looks exactly like compiling it yourself. `data/pdfs.json` lists the built PDFs; a note shows its
"Download PDF" button once its PDF exists (about 2–4 minutes after publishing). Only notes whose files
changed are recompiled. If a note fails to compile, the run is marked failed and the log names the error.
To rebuild everything: Actions → "Build notes (TikZ + PDF)" → Run workflow → tick "Rebuild every PDF".

**Supported LaTeX:** sectioning, `$..$`, `\[..\]`, `equation`/`align`/`gather`/... (with `\label`, `\eqref`),
`\newcommand`, `\def`, `\DeclareMathOperator`, `itemize`/`enumerate`/`description`, theorem-like
environments (`theorem`, `lemma`, `definition`, `proof`, `\newtheorem`...), `figure` + `\includegraphics`
+ `\caption`, `table`/`tabular`, `verbatim`/`lstlisting`, `\footnote`, `\cite` + `thebibliography`,
`\href`, `\url`, `\textbf`, `\emph`, ... Browsers can't
display PDF figures, so export figures as PNG/JPG/SVG (`\includegraphics{fig.pdf}` loads `fig.png`).

**TikZ:** `tikzpicture`s are compiled with a real LaTeX installation by the GitHub Action
`.github/workflows/build-notes.yml` (script: `scripts/build_tikz.py`) after every push that changes a `.tex`.
Each diagram becomes `<topic folder>/_tikz/<fingerprint>.svg`; the page shows a placeholder until it exists
(a few minutes after publishing). The diagram is compiled with the document's own preamble (packages,
`\usetikzlibrary`, `\tikzset`, colours, macros; page-layout packages such as `geometry` are skipped), so
it uses the same fonts and styles. If one fails to compile, the Action run is marked failed: open the
repository's **Actions** tab to see the LaTeX error. In the admin preview, compiled diagrams show their SVG, and new or edited ones
are drawn in the browser with [TikZJax](https://github.com/drgrice1/tikzjax) (admin only; the public site
never loads it). That drawing uses TeX's default font and supports most TikZ libraries and pgfplots, but not
every package (e.g. circuitikz); when it can't draw a diagram, the preview says so.

**Figures:** in the admin, open a topic's **Figures / files…**. It lists every image the `.tex` uses
(found / missing). Click **Upload figures…** and select all the images at once: each one is matched to its
`\includegraphics` by file name and saved at the path the `.tex` expects (subfolders and `\graphicspath`
included). Uploading a `.tex` that uses missing images opens this dialog automatically.

## Admin

Open **https://rathod-gaurav.github.io/admin/**.

GitHub Pages can't run a server, so the admin "login" is a GitHub token. Every change you make is held as
a draft in your browser, and **Publish** saves everything as one commit to this repository. GitHub Pages
then redeploys the site, which takes about a minute.

1. Create a [fine-grained personal access token](https://github.com/settings/personal-access-tokens/new):
   *Repository access* → **Only select repositories** → `rathod-gaurav.github.io`;
   *Permissions* → **Contents: Read and write**. Choose an expiry you're comfortable with.
2. Paste it on the admin page (tick *Remember me* on your own devices only).

What you can do there:

* **Main page:** edit each section (text, images, links, news, entries), reorder, add or delete sections,
  and **Archive** a section (or a single entry) to hide it without deleting it. *Publications* starts archived.
* **Notes:** add / edit / archive / delete / reorder cards; add topics and subtopics; upload or replace a
  topic's `.tex` file; edit LaTeX in the browser with a live preview; upload figures.
* **Settings:** site title, navbar tabs, and download the JSON files as a backup.

Anyone can open `/admin/`, but without a token that can write to this repository nobody can change anything.

## Local preview

```bash
python3 -m http.server 8000
```

Then open http://localhost:8000.
