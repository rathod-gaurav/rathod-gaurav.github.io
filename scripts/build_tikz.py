#!/usr/bin/env python3
"""Compile every tikzpicture in notes/**/*.tex to an SVG next to the .tex file.

Run by .github/workflows/build-notes.yml after each push. For a picture in
notes/<card>/<topic>/main.tex the output is notes/<card>/<topic>/_tikz/<fingerprint>.svg.
The fingerprint covers the picture and the document's preamble, so editing either one
produces a new SVG. It MUST match tikzHash() in assets/js/latex.js, which the browser
uses to find the SVG. SVGs that no picture uses any more are deleted.

Usage: python3 scripts/build_tikz.py [--check]   (--check: only report, compile nothing)
"""
import pathlib
import re
import subprocess
import sys
import tempfile

ROOT = pathlib.Path(__file__).resolve().parent.parent
TIKZ_DIR = "_tikz"
TIKZ_RE = re.compile(r"\\begin\{tikzpicture\}[\s\S]*?\\end\{tikzpicture\}")


# --------------------------------------------------------------------------- #
# Mirror of the first steps of LatexRenderer.render() in assets/js/latex.js.  #
# --------------------------------------------------------------------------- #
def preprocess(tex: str) -> str:
    src = tex.replace("\r\n", "\n").replace("\r", "\n")
    counter = [0]

    def put() -> str:
        n = counter[0]
        counter[0] += 1
        return f"\u0001{n}\u0001"

    def verbatim(m: re.Match) -> str:
        if m.group(1) == "comment":
            return ""
        return "\n\n\u0002" + put() + "\u0003\n\n"

    src = re.sub(r"\\begin\{(verbatim\*?|lstlisting|minted|Verbatim|comment)\}((?:\[[^\]]*\])?(?:\{[^}]*\})?)([\s\S]*?)\\end\{\1\}",
                 verbatim, src)
    src = re.sub(r"\\verb\*?([^A-Za-z\s])([\s\S]*?)\1", lambda m: put(), src)
    src = re.sub(r"^[ \t]*%.*\n", "", src, flags=re.M)
    src = re.sub(r"(^|[^\\])%.*$", r"\1", src, flags=re.M)
    return src


def fnv1a(s: str, seed: int) -> str:
    h = seed
    for b in s.encode("utf-8"):
        h ^= b
        h = (h * 16777619) & 0xFFFFFFFF
    return f"{h:08x}"


def tikz_hash(preamble: str, picture: str) -> str:
    norm = lambda x: re.sub(r"[ \t\n\r\f\v\u00a0\u1680\u2000-\u200a\u2028\u2029\u202f\u205f\u3000\ufeff]+", " ", x).strip()
    key = norm(preamble) + "\n" + norm(picture)
    return fnv1a(key, 0x811C9DC5) + fnv1a(key, 0x9747B28C)


def pictures(tex: str):
    """Yield (fingerprint, preamble, picture) for each tikzpicture, as the browser sees them."""
    src = preprocess(tex)
    bd = src.find("\\begin{document}")
    preamble = "" if bd == -1 else src[:bd]
    rest = src if bd == -1 else src[bd:]
    for m in TIKZ_RE.finditer(rest):
        yield tikz_hash(preamble, m.group(0)), preamble, m.group(0)


# --------------------------------------------------------------------------- #
# Compilation                                                                 #
# --------------------------------------------------------------------------- #
CLASS = "\\documentclass[{size},tikz,border=2pt]{{standalone}}\n"
BASE_PACKAGES = "\\usepackage{amsmath,amssymb}\n\\usepackage{tikz}\n\\usepackage{pgfplots}\n\\pgfplotsset{compat=newest}\n"
# Preamble commands that matter for drawings; kept when the full preamble fails.
KEEP = re.compile(r"\\(usetikzlibrary|usepgfplotslibrary|tikzset|pgfplotsset|tikzstyle|definecolor|colorlet|"
                  r"newcommand|renewcommand|providecommand|DeclareMathOperator\*?|def)\b")


def read_group(s: str, i: int):
    """s[i] == '{' -> index after the matching '}'."""
    depth = 0
    j = i
    while j < len(s):
        c = s[j]
        if c == "\\":
            j += 2
            continue
        if c == "{":
            depth += 1
        elif c == "}":
            depth -= 1
            if depth == 0:
                return j + 1
        j += 1
    return len(s)


def drawing_preamble(preamble: str) -> str:
    """Only the drawing-related definitions of a preamble (with their brace arguments)."""
    out = []
    for m in KEEP.finditer(preamble):
        j = m.end()
        # take following [..] / {..} / \name groups
        while j < len(preamble):
            k = j
            while k < len(preamble) and preamble[k] in " \t\n":
                k += 1
            if k < len(preamble) and preamble[k] == "{":
                j = read_group(preamble, k)
            elif k < len(preamble) and preamble[k] == "[":
                e = preamble.find("]", k)
                j = len(preamble) if e == -1 else e + 1
            elif m.group(1) in ("newcommand", "renewcommand", "providecommand", "def") and k < len(preamble) and preamble[k] == "\\" and j == m.end():
                mm = re.match(r"\\[A-Za-z]+[^{]*", preamble[k:])
                j = k + (mm.end() if mm else 1)
            else:
                break
        out.append(preamble[m.start():j])
    return "\n".join(out) + "\n"


# Packages that set the page layout fight standalone's tight crop (and clip the picture).
PAGE_PACKAGES = {"geometry", "fullpage", "showframe", "anysize", "vmargin", "typearea", "a4wide", "fancyhdr", "titlesec", "lastpage"}


def font_size(preamble: str) -> str:
    m = re.search(r"\\documentclass\s*\[([^\]]*)\]", preamble)
    size = re.search(r"\b(1[012]pt)\b", m.group(1)) if m else None
    return size.group(1) if size else "10pt"


def drop_package(m: re.Match) -> str:
    names = [n.strip() for n in m.group(2).split(",")]
    keep = [n for n in names if n and n not in PAGE_PACKAGES]
    return f"\\usepackage{m.group(1) or ''}{{{','.join(keep)}}}" if keep else ""


def full_preamble(preamble: str) -> str:
    p = re.sub(r"\\documentclass\s*(\[[^\]]*\])?\s*\{[^}]*\}", "", preamble, count=1)
    p = re.sub(r"\\usepackage\s*(\[[^\]]*\])?\s*\{([^}]*)\}", drop_package, p)
    p = re.sub(r"\\(geometry|pagestyle|thispagestyle|fancyhf|fancyhead|fancyfoot|newgeometry|titleformat)\b\*?(\s*\[[^\]]*\])?(\s*\{[^{}]*(\{[^{}]*\}[^{}]*)*\})*", "", p)
    return p.replace("\u0001", "").replace("\u0002", "").replace("\u0003", "")


PT_TO_PX = 4 / 3  # SVG sizes come out in points; browsers read them as pixels.


def scale_svg(svg: str) -> str:
    def fix(m: re.Match) -> str:
        tag = m.group(0)
        for attr in ("width", "height"):
            tag = re.sub(rf'\b{attr}="([\d.]+)(pt)?"', lambda a: f'{attr}="{float(a.group(1)) * PT_TO_PX:.2f}"', tag, count=1)
        return tag
    return re.sub(r"<svg\b[^>]*>", fix, svg, count=1)


def compile_svg(preamble: str, picture: str, out: pathlib.Path) -> str:
    """Compile one picture; return '' on success or an error excerpt."""
    cls = CLASS.format(size=font_size(preamble))
    attempts = [
        cls + full_preamble(preamble) + "\\usepackage{tikz}\n",
        cls + BASE_PACKAGES + drawing_preamble(preamble),
    ]
    log_tail = ""
    for doc_head in attempts:
        with tempfile.TemporaryDirectory() as d:
            tex = pathlib.Path(d, "pic.tex")
            tex.write_text(doc_head + "\\begin{document}\n" + picture + "\n\\end{document}\n", encoding="utf-8")
            r = subprocess.run(["pdflatex", "-interaction=nonstopmode", "-halt-on-error", "pic.tex"],
                               cwd=d, capture_output=True, text=True, errors="replace", timeout=180)
            pdf = pathlib.Path(d, "pic.pdf")
            if r.returncode == 0 and pdf.exists():
                svg = pathlib.Path(d, "pic.svg")
                r2 = subprocess.run(["pdftocairo", "-svg", str(pdf), str(svg)], capture_output=True, text=True)
                if r2.returncode == 0 and svg.exists():
                    out.parent.mkdir(parents=True, exist_ok=True)
                    out.write_text(scale_svg(svg.read_text(encoding="utf-8")), encoding="utf-8")
                    return ""
                log_tail = r2.stderr[-800:]
            else:
                lines = [l for l in r.stdout.splitlines() if l.startswith("!") or l.startswith("l.")]
                log_tail = "\n".join(lines[:6]) or r.stdout[-800:]
    return log_tail


def main() -> int:
    check = "--check" in sys.argv
    failures = 0
    built = 0
    wanted = {}  # _tikz folder -> SVG names still in use
    for tex_path in sorted((ROOT / "notes").rglob("*.tex")):
        tex = tex_path.read_text(encoding="utf-8", errors="replace")
        out_dir = tex_path.parent / TIKZ_DIR
        names = wanted.setdefault(out_dir, set())
        for h, preamble, pic in pictures(tex):
            target = out_dir / f"{h}.svg"
            names.add(target.name)
            if target.exists():
                continue
            rel = target.relative_to(ROOT)
            if check:
                print(f"would build {rel}")
                continue
            err = compile_svg(preamble, pic, target)
            if err:
                failures += 1
                print(f"::error file={tex_path.relative_to(ROOT)}::TikZ picture failed to compile:\n{err}")
            else:
                built += 1
                print(f"built {rel}")
    # Remove SVGs no picture uses any more (including folders whose .tex is gone).
    for out_dir in sorted((ROOT / "notes").rglob(TIKZ_DIR)):
        if not out_dir.is_dir():
            continue
        names = wanted.get(out_dir, set())
        for f in out_dir.glob("*.svg"):
            if f.name not in names:
                print(f"{'would remove' if check else 'removed'} {f.relative_to(ROOT)}")
                if not check:
                    f.unlink()
        if not check and not any(out_dir.iterdir()):
            out_dir.rmdir()
    print(f"{built} built, {failures} failed")
    return 1 if failures else 0


if __name__ == "__main__":
    sys.exit(main())
