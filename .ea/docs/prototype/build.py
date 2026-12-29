# Renders entries/*/ into preview.html (one self-contained page, no network).
# Run: uv run --with pyyaml --with markdown python .ea/docs/prototype/build.py
import html, json, re, subprocess
from pathlib import Path

import markdown
import yaml

ROOT = Path(__file__).parent
REL_LABEL = {"extends": "extends", "borrows": "borrows", "revives": "revives", "similar": "similar to",
             "spun_off": "spun off from", "uses": "uses", "used_by": "used by", "inspired": "inspired",
             "graduated_to": "graduated to"}
INVERSE = {"extends": "extended by", "borrows": "borrowed by", "similar": "similar to", "spun_off": "spun off",
           "uses": "used by", "used_by": "uses", "inspired": "inspired by", "revives": "revived by",
           "graduated_to": "graduated from"}


def split(text):
    m = re.match(r"---\n(.*?)\n---\n(.*)", text, re.S)
    return (yaml.safe_load(m.group(1)), m.group(2)) if m else ({}, text)


def md(text):
    text = re.sub(r"```mermaid\n(.*?)```", lambda m: "<pre class='mermaid'><span class='tag'>mermaid</span>\n"
                  + html.escape(m.group(1)) + "</pre>", text, flags=re.S)
    out = markdown.markdown(text, extensions=["tables", "fenced_code"])
    out = out.replace("<li>[ ] ", "<li class='task'>☐ ").replace("<li>[x] ", "<li class='task'>☑ ")
    return re.sub(r'href="(\.\./)?([a-z0-9-]+)/index\.md"', r'href="#\2"', out).replace('.md"', '"')


def baton(name):
    try:
        d = json.loads(subprocess.run(["baton", "projects", "show", name, "--json"], capture_output=True,
                                      text=True, timeout=20).stdout)
        return {"summary": d.get("summary"), "status": d.get("status"), "layer": d.get("layer"),
                "area": d.get("area"), "forge": (d.get("live") or {}).get("forge", {}).get("counts")}
    except Exception:
        return None


entries = {}
for d in sorted(p for p in (ROOT / "entries").iterdir() if p.is_dir()):
    fm, body = split((d / "index.md").read_text())
    docs = [{"path": "index", "title": "Overview", "html": md(body)}]
    for f in sorted(d.glob("*.md")):
        if f.name != "index.md":
            tfm, tbody = split(f.read_text())
            docs.append({"path": f.stem, "title": tfm.get("title", f.stem), "html": md(tbody)})
    fm["docs"] = docs
    # derived: latest judgment, and the area = the first tag under area/
    hist = sorted(fm.get("ratings") or [], key=lambda r: str(r["at"]))
    fm["ratings"] = hist
    fm["rating"] = hist[-1] if hist else None
    fm["area"] = next((t.split("/", 1)[1] for t in fm.get("tags") or [] if t.startswith("area/")), None)
    # visual: GitHub owner avatar as the icon when there is a repo link; covers are generated client-side
    repo = next((l["url"] for l in fm.get("links") or [] if "github.com/" in l["url"]), None)
    if repo:
        owner = repo.split("github.com/")[1].split("/")[0]
        fm["icon"] = f"https://github.com/{owner}.png?size=64"
        if fm.get("kind") == "external":  # own repos are mostly private: their social card is a generic logo
            fm["og"] = "https://opengraph.githubassets.com/1/" + "/".join(repo.split("github.com/")[1].split("/")[:2])
    if fm.get("source", "").startswith("baton:"):
        fm["baton"] = baton(fm["source"].split(":", 1)[1])
    entries[fm["slug"]] = fm

# relations both ways
for e in entries.values():
    e["rel"] = [{"label": REL_LABEL.get(r["relation"], r["relation"]), "to": r["to"]} for r in e.get("relations") or []]
for e in entries.values():
    for r in e.get("relations") or []:
        t = entries.get(r["to"])
        if t is not None and not any(x["to"] == e["slug"] for x in t["rel"]):
            t["rel"].append({"label": INVERSE.get(r["relation"], r["relation"]), "to": e["slug"]})

tpl = (ROOT / "preview.template.html").read_text()
(ROOT / "preview.html").write_text(tpl.replace("/*DATA*/null", json.dumps(entries, ensure_ascii=False, default=str)))
print(f"preview.html: {len(entries)} entries")
