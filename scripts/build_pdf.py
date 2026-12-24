#!/usr/bin/env python3
"""Compile every note's .tex file to PDF, for the "Download PDF" button on the Notes pages.

For each topic in data/notes.json that has a .tex file, the PDF is written next to it
(notes/<card>/<topic>/main.tex -> notes/<card>/<topic>/main.pdf), compiled with pdflatex
exactly as LaTeX would on a desktop (bibtex and reruns included).

data/pdfs.json records which PDFs exist and a fingerprint of the files each was built from,
so a PDF is only rebuilt when its .tex file or the files in its folder change.

    python3 scripts/build_pdf.py           # build what changed
    python3 scripts/build_pdf.py --check   # only say what would be built
    python3 scripts/build_pdf.py --force   # rebuild everything
"""
import hashlib
import json
import os
import re
import shutil
import subprocess
import sys
import tempfile

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
NOTES = os.path.join(ROOT, "data", "notes.json")
MANIFEST = os.path.join(ROOT, "data", "pdfs.json")
# Bump to rebuild every PDF when the way they are compiled changes.
BUILD_VERSION = "2"


def tex_files():
    """All .tex paths named by topics in data/notes.json (archived ones included)."""
    with open(NOTES, encoding="utf-8") as f:
        data = json.load(f)
    out = []

    def walk(topics):
        for t in topics or []:
            if t.get("tex"):
                out.append(t["tex"])
            walk(t.get("children"))

    for card in data.get("cards", []):
        walk(card.get("topics"))
    return sorted(set(p for p in out if p.endswith(".tex")))


def pdf_path(tex):
    return tex[:-4] + ".pdf"


def fingerprint(tex):
    """Hash of the .tex file and everything else in its folder (figures, .bib, .sty ...)."""
    folder = os.path.dirname(os.path.join(ROOT, tex))
    own_pdf = os.path.abspath(os.path.join(ROOT, pdf_path(tex)))
    h = hashlib.sha256(BUILD_VERSION.encode() + b"\0")
    for dirpath, dirnames, filenames in os.walk(folder):
        dirnames[:] = sorted(d for d in dirnames if d != "_tikz" and not d.startswith("."))
        for name in sorted(filenames):
            full = os.path.abspath(os.path.join(dirpath, name))
            if full == own_pdf:
                continue
            h.update(os.path.relpath(full, folder).encode() + b"\0")
            with open(full, "rb") as f:
                h.update(f.read())
    return h.hexdigest()[:16]


def use_png_fallbacks(work, source):
    r"""The site asks for PDF/EPS figures to be uploaded as PNG (browsers can't show PDF images).
    Where \includegraphics names x.pdf / x.eps that isn't there but x.png (or .jpg) is, use that."""
    m = re.search(r"^[^%\n]*\\graphicspath\s*\{((?:\s*\{[^}]*\})+)\s*\}", source, re.M)
    dirs = [""] + ([d.strip() for d in re.findall(r"\{([^}]*)\}", m.group(1))] if m else [])

    def exists(ref):
        return any(os.path.isfile(os.path.join(work, d, ref)) for d in dirs)

    def fix(mm):
        ref = mm.group(2).strip()
        base, ext = os.path.splitext(ref)
        if ext.lower() in (".pdf", ".eps", ".ps") and not exists(ref):
            for alt in (".png", ".jpg", ".jpeg"):
                if exists(base + alt):
                    return mm.group(1) + base + alt + "}"
        return mm.group(0)

    return re.sub(r"(\\includegraphics\*?\s*(?:\[[^\]]*\])?\s*\{)([^}]*)\}", fix, source)


def compile_pdf(tex):
    """Compile in a scratch copy of the folder; returns (ok, log tail)."""
    src_dir = os.path.dirname(os.path.join(ROOT, tex))
    name = os.path.basename(tex)[:-4]
    with tempfile.TemporaryDirectory() as tmp:
        work = os.path.join(tmp, "doc")
        shutil.copytree(src_dir, work, ignore=shutil.ignore_patterns("_tikz"))
        with open(os.path.join(work, name + ".tex"), encoding="utf-8", errors="replace") as f:
            source = f.read()
        if not re.search(r"^[^%\n]*\\documentclass", source, re.M):
            return False, "no \\documentclass: not a complete LaTeX document"

        source = use_png_fallbacks(work, source)
        with open(os.path.join(work, name + ".tex"), "w", encoding="utf-8") as f:
            f.write(source)

        def latex():
            r = subprocess.run(["pdflatex", "-interaction=nonstopmode", "-file-line-error", name + ".tex"],
                               cwd=work, capture_output=True, timeout=300)
            return r.stdout.decode("utf-8", "replace")

        log = latex()
        if re.search(r"^[^%\n]*\\(bibliography|addbibresource)\{", source, re.M):
            tool = "biber" if "\\addbibresource" in source else "bibtex"
            subprocess.run([tool, name], cwd=work, capture_output=True, timeout=120)
            log = latex()
        for _ in range(3):
            if not re.search(r"Rerun to get|Label\(s\) may have changed|Please rerun", log):
                break
            log = latex()
        pdf = os.path.join(work, name + ".pdf")
        errors = [l for l in log.splitlines() if re.match(r"^(\S+:\d+:|! )", l)]
        if not os.path.exists(pdf) or os.path.getsize(pdf) == 0:
            return False, "\n".join(errors[-15:] or log.splitlines()[-25:])
        shutil.copyfile(pdf, os.path.join(ROOT, pdf_path(tex)))
        return True, "\n".join(errors[:10])


def main():
    check = "--check" in sys.argv
    force = "--force" in sys.argv
    try:
        with open(MANIFEST, encoding="utf-8") as f:
            manifest = json.load(f)
    except (OSError, ValueError):
        manifest = {}
    texs = [t for t in tex_files() if os.path.exists(os.path.join(ROOT, t))]
    failed = 0
    new = {}
    for tex in texs:
        fp = fingerprint(tex)
        old = manifest.get(tex)
        have_pdf = os.path.exists(os.path.join(ROOT, pdf_path(tex)))
        if not force and old and old.get("hash") == fp and (have_pdf or not old.get("pdf")):
            new[tex] = old
            continue
        if check:
            print("would build", tex)
            continue
        ok, info = compile_pdf(tex)
        if ok:
            print("built", pdf_path(tex))
            if info:
                print("  LaTeX reported errors but produced a PDF:\n    " + info.replace("\n", "\n    "))
            new[tex] = {"pdf": pdf_path(tex), "hash": fp}
        else:
            failed += 1
            print(f"FAILED {tex}\n    " + info.replace("\n", "\n    "))
            # Keep an older PDF if there is one, but remember this version failed.
            new[tex] = {"pdf": pdf_path(tex) if have_pdf else None, "hash": fp, "failed": True}
    # Notes that were removed: drop their PDF.
    for tex, entry in manifest.items():
        if tex not in new:
            if check:
                print("would remove", tex)
                continue
            pdf = entry.get("pdf")
            if pdf and os.path.exists(os.path.join(ROOT, pdf)) and not os.path.exists(os.path.join(ROOT, tex)):
                os.remove(os.path.join(ROOT, pdf))
            print("removed", tex)
    if not check and new != manifest:
        with open(MANIFEST, "w", encoding="utf-8") as f:
            json.dump(new, f, indent=2, sort_keys=True)
            f.write("\n")
    return 1 if failed else 0


if __name__ == "__main__":
    sys.exit(main())
