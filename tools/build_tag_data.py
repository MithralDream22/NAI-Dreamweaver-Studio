#!/usr/bin/env python3
"""
Build the tag data shipped with NAI Dreamweaver Studio.

Fetches, from the public Danbooru and e621 APIs:
  * the most-used tags (name, category, post count) for autocomplete,
  * tag aliases (so typing an old/alternative name finds the real tag),
  * the "tag groups" wiki index of each site and every tag-group page it links to,
    parsed into headings + tag lists.

Writes:
  data/danbooru_tags.tsv   data/e621_tags.tsv
  data/danbooru_groups.json data/e621_groups.json

Usage:  python3 tools/build_tag_data.py [--tags-only | --groups-only] [--quick]

The app can also refresh tag groups live from inside the Tag Library; this script
only produces the bundled snapshot so the app works offline from the first start.
Wiki text is CC BY-SA (Danbooru) / user-contributed (e621); only tag names and
headings are kept, with a link back to each source page.
"""
import json
import re
import sys
import time
import urllib.parse
import urllib.request
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
DATA = ROOT / "data"
UA = "NAIDreamweaverStudio/1.0 (tag data builder; https://github.com/MithralDream22)"
QUICK = "--quick" in sys.argv

SITES = {
    "danbooru": {
        "base": "https://danbooru.donmai.us",
        "index": "tag_groups",
        "delay": 0.35,
        "tag_pages": 4 if QUICK else 40,      # x1000 tags
        "tag_limit": 1000,
        "alias_pages": 2 if QUICK else 25,
        "max_pages": 30 if QUICK else 420,
        # danbooru: 0 general, 1 artist, 3 copyright, 4 character, 5 meta
        "cats": {0: "general", 1: "artist", 3: "copyright", 4: "character", 5: "meta"},
    },
    "e621": {
        "base": "https://e621.net",
        "index": "1671",
        "delay": 0.75,
        "tag_pages": 5 if QUICK else 160,     # x320 tags
        "tag_limit": 320,
        "alias_pages": 2 if QUICK else 60,
        "max_pages": 30 if QUICK else 300,
        # e621: 0 general, 1 artist, 2 contributor, 3 copyright, 4 character,
        #       5 species, 6 invalid, 7 meta, 8 lore
        "cats": {0: "general", 1: "artist", 2: "contributor", 3: "copyright", 4: "character",
                 5: "species", 6: "invalid", 7: "meta", 8: "lore"},
    },
}

_last = {}


def get_json(site, path, params=None):
    cfg = SITES[site]
    wait = cfg["delay"] - (time.time() - _last.get(site, 0))
    if wait > 0:
        time.sleep(wait)
    url = cfg["base"] + path
    if params:
        url += "?" + urllib.parse.urlencode(params)
    for attempt in range(4):
        try:
            req = urllib.request.Request(url, headers={"User-Agent": UA, "Accept": "application/json"})
            with urllib.request.urlopen(req, timeout=40) as r:
                _last[site] = time.time()
                return json.loads(r.read().decode("utf-8"))
        except urllib.error.HTTPError as e:
            _last[site] = time.time()
            if e.code == 404:
                return None
            if e.code in (429, 500, 502, 503) and attempt < 3:
                time.sleep(3 * (attempt + 1))
                continue
            print(f"  ! {e.code} {url}", file=sys.stderr)
            return None
        except Exception as e:  # network hiccup
            _last[site] = time.time()
            if attempt < 3:
                time.sleep(3 * (attempt + 1))
                continue
            print(f"  ! {e} {url}", file=sys.stderr)
            return None


# --------------------------------------------------------------------------- tags

def build_tags(site):
    cfg = SITES[site]
    tags = {}
    for page in range(1, cfg["tag_pages"] + 1):
        rows = get_json(site, "/tags.json", {
            "search[order]": "count", "search[hide_empty]": "true",
            "limit": cfg["tag_limit"], "page": page,
            **({"only": "name,category,post_count"} if site == "danbooru" else {}),
        })
        if not rows:
            break
        if isinstance(rows, dict):  # e621 returns {"tags": []} when empty
            break
        for t in rows:
            if t.get("post_count", 0) <= 0:
                continue
            if site == "e621" and t.get("category") == 6:  # invalid
                continue
            tags[t["name"]] = [t["category"], t["post_count"], []]
        print(f"  {site} tags page {page}: {len(tags)}")
        if rows[-1].get("post_count", 0) < (20 if site == "danbooru" else 15):
            break
    # aliases: antecedent -> consequent, kept only for tags we ship
    for page in range(1, cfg["alias_pages"] + 1):
        rows = get_json(site, "/tag_aliases.json", {
            "search[status]": "active", "search[order]": "tag_count",
            "limit": cfg["tag_limit"], "page": page,
        })
        if not rows or isinstance(rows, dict):
            break
        for a in rows:
            c = a.get("consequent_name")
            if c in tags and len(tags[c][2]) < 12:
                tags[c][2].append(a["antecedent_name"])
        print(f"  {site} aliases page {page}")
    out = DATA / f"{site}_tags.tsv"
    with out.open("w", encoding="utf-8") as f:
        f.write(f"# {site} tags: name\\tcategory\\tpost_count\\taliases(comma) — fetched {time.strftime('%Y-%m-%d')}\n")
        for name, (cat, count, aliases) in sorted(tags.items(), key=lambda kv: -kv[1][1]):
            al = ",".join(a.replace("\t", " ").replace(",", " ") for a in aliases)
            f.write(f"{name}\t{cat}\t{count}\t{al}\n")
    print(f"  wrote {out} ({len(tags)} tags)")


# --------------------------------------------------------------------------- tag groups

LINK_RE = re.compile(r"\[\[([^\]|]+?)(?:\|([^\]]*))?\]\]")
HEAD_RE = re.compile(r"^h([1-6])(?:#[\w-]+)?\.\s*(.*)$", re.I)
EXPAND_RE = re.compile(r"\[(expand|section)(?:=([^\]]*))?\]", re.I)
SKIP_NS = ("help:", "howto:", "about:", "api:", "e621:", "e621_", "forum", "wiki:", "pool:",
           "post:", "user:", "artist:", "template:", "danbooru:", "#")


def norm(title):
    t = title.strip().lower().replace(" ", "_")
    t = t.split("#", 1)[0]
    return t


def is_group_link(t):
    return t.startswith(("tag_group:", "tag_groups", "list_of_")) and t != "tag_groups"


def clean_heading(s):
    s = re.sub(r"\[#[^\]]*\]", "", s)
    s = LINK_RE.sub(lambda m: (m.group(2) or m.group(1)).strip(), s)
    s = re.sub(r"\[/?[a-z]+(=[^\]]*)?\]", "", s, flags=re.I)
    s = re.sub(r'"([^"]+)":\S+', r"\1", s)
    s = re.sub(r"\s*\^\s*$", "", s)
    s = re.sub(r"\[\s*\]", "", s)
    return s.strip(" *:-^")


class Nest:
    """Headings and [expand]/[section] blocks nest in the order they appear."""
    def __init__(self):
        self.stack = []  # (kind, level, title)

    def heading(self, lvl, title):
        while self.stack and self.stack[-1][0] == "h" and self.stack[-1][1] >= lvl:
            self.stack.pop()
        self.stack.append(("h", lvl, title))

    def open(self, title):
        self.stack.append(("b", 0, title))

    def close(self):
        while self.stack:
            if self.stack.pop()[0] == "b":
                break

    def has(self, title):
        return any(t == title for _, _, t in self.stack)

    def key(self):
        return " › ".join(t for _, _, t in self.stack if t and t != "__toc__") or "General"


def parse_page(body):
    """Return (sections, group_links). sections = [{h: 'A > B', items: [[tag, depth], ...]}]"""
    nest = Nest()
    sections = []
    cur = None
    group_links = []
    for raw in body.replace("\r", "").split("\n"):
        line = raw.strip()
        if not line:
            continue
        m = HEAD_RE.match(line)
        if m:
            nest.heading(int(m.group(1)), clean_heading(m.group(2)))
            cur = None
            continue
        for em in EXPAND_RE.finditer(line):
            nest.open(clean_heading(em.group(2) or ""))
            cur = None
        closes = len(re.findall(r"\[/(expand|section)\]", line, re.I))
        lm = re.match(r"^(\*+)\s", line)
        depth = len(lm.group(1)) if lm else 0
        for target, label in LINK_RE.findall(line):
            t = norm(target)
            if not t or t.startswith(SKIP_NS) or t in ("tag_groups", "tag_group:index"):
                continue
            if is_group_link(t):
                if t not in group_links:
                    group_links.append(t)
                continue
            key = nest.key()
            if cur is None or cur["h"] != key:
                cur = {"h": key, "items": []}
                sections.append(cur)
            if not any(i[0] == t for i in cur["items"]):
                cur["items"].append([t, max(1, depth)])
        for _ in range(closes):
            nest.close()
            cur = None
    merged, order = {}, []
    for sec in sections:
        if sec["h"] not in merged:
            merged[sec["h"]] = {"h": sec["h"], "items": []}
            order.append(sec["h"])
        seen = {i[0] for i in merged[sec["h"]]["items"]}
        merged[sec["h"]]["items"].extend(i for i in sec["items"] if i[0] not in seen)
    return [merged[h] for h in order if merged[h]["items"]], group_links


def parse_index(body):
    """Index page -> [{h, groups: [[title, label, depth]]}] keeping only group / list links."""
    nest = Nest()
    out = []
    cur = None
    for raw in body.replace("\r", "").split("\n"):
        line = raw.strip()
        if not line:
            continue
        m = HEAD_RE.match(line)
        if m:
            nest.heading(int(m.group(1)), clean_heading(m.group(2)))
            cur = None
            continue
        for em in EXPAND_RE.finditer(line):
            title = clean_heading(em.group(2) or "")
            nest.open("__toc__" if title.lower() == "table of contents" else title)
            cur = None
        closes = len(re.findall(r"\[/(expand|section)\]", line, re.I))
        if not nest.has("__toc__"):
            lm = re.match(r"^(\*+)\s", line)
            depth = len(lm.group(1)) if lm else 1
            for target, label in LINK_RE.findall(line):
                t = norm(target)
                if not t or t.startswith(SKIP_NS) or t == "tag_groups":
                    continue
                key = nest.key()
                if cur is None or cur["h"] != key:
                    cur = {"h": key, "groups": []}
                    out.append(cur)
                cur["groups"].append([t, clean_heading(label or target), depth])
        for _ in range(closes):
            nest.close()
            cur = None
    return [s for s in out if s["groups"] and not s["h"].lower().startswith(("see also", "intro"))]


def fetch_wiki(site, title):
    if site == "danbooru":
        d = get_json(site, f"/wiki_pages/{urllib.parse.quote(title, safe=':()')}.json")
    else:
        if title.isdigit():
            d = get_json(site, f"/wiki_pages/{title}.json")
        else:
            d = get_json(site, "/wiki_pages.json", {"search[title]": title, "limit": 1})
            d = d[0] if isinstance(d, list) and d else None
    if not d or not d.get("body"):
        return None
    return d


def build_groups(site):
    cfg = SITES[site]
    idx = fetch_wiki(site, cfg["index"])
    index = parse_index(idx["body"])
    queue = []
    for sec in index:
        for g in sec["groups"]:
            queue.append((g[0], 1))
    pages = {}
    seen = set()
    while queue and len(pages) < cfg["max_pages"]:
        title, lvl = queue.pop(0)
        if title in seen:
            continue
        seen.add(title)
        d = fetch_wiki(site, title)
        if not d:
            continue
        sections, links = parse_page(d["body"])
        real = norm(d.get("title", title))
        pages[title] = {"title": d.get("title", title), "sections": sections, "links": links}
        if real != title:
            pages[title]["canonical"] = real
        ntags = sum(len(s["items"]) for s in sections)
        print(f"  {site} [{len(pages)}] {title}: {len(sections)} sections, {ntags} tags")
        if lvl < 3:
            for l in links:
                if l not in seen and (l.startswith("tag_group:") or lvl < 2):
                    queue.append((l, lvl + 1))
    out = {
        "source": site,
        "base": cfg["base"],
        "fetched": time.strftime("%Y-%m-%d"),
        "index": index,
        "pages": pages,
    }
    path = DATA / f"{site}_groups.json"
    path.write_text(json.dumps(out, ensure_ascii=False, separators=(",", ":")), encoding="utf-8")
    print(f"  wrote {path} ({len(pages)} pages)")


if __name__ == "__main__":
    DATA.mkdir(exist_ok=True)
    only = [a for a in sys.argv[1:] if a in ("danbooru", "e621")] or ["danbooru", "e621"]
    for s in only:
        if "--groups-only" not in sys.argv:
            build_tags(s)
        if "--tags-only" not in sys.argv:
            build_groups(s)
