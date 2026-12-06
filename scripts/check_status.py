#!/usr/bin/env python3
"""检测站点与采集源状态，输出 status.json（供 GitHub Actions 定时运行）"""
import concurrent.futures as cf
import json
import os
import re
import shutil
import subprocess
import sys
import time
import urllib.parse

import requests
from requests.packages.urllib3.exceptions import InsecureRequestWarning

requests.packages.urllib3.disable_warnings(InsecureRequestWarning)

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
UA = {
    "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 "
                  "(KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
    "Accept": "*/*",
}
QUERY = os.environ.get("CHECK_QUERY", "怪奇物语")
TIMEOUT = 14
FFPROBE = shutil.which("ffprobe") or r"C:\ffmpeg-master-latest-win64-lgpl\bin\ffprobe.exe"


def load(name):
    with open(os.path.join(ROOT, "data", name), encoding="utf-8") as fh:
        return json.load(fh)


def get(url, timeout=TIMEOUT):
    return requests.get(url, headers=UA, timeout=timeout, verify=False, allow_redirects=True)


def check_site(site):
    t0 = time.time()
    rec = {"id": site["id"], "name": site["name"], "url": site["url"],
           "category": site.get("category", ""), "status": "down",
           "http": None, "ms": 0, "final_url": ""}
    try:
        r = get(site["url"], 12)
        rec["http"] = r.status_code
        rec["final_url"] = r.url
        if 200 <= r.status_code < 400:
            rec["status"] = "ok"
        elif r.status_code in (401, 403, 407, 451):
            rec["status"] = "restricted"
    except Exception as exc:
        rec["note"] = type(exc).__name__
    rec["ms"] = int((time.time() - t0) * 1000)
    return rec


def resolve_media(play_url, mode):
    if mode == "share" and not re.search(r"\.m3u8(\?|$)", play_url, re.I):
        play_url = play_url.rstrip("/") + "/index.m3u8"
    return play_url


def probe_resolution(url):
    try:
        r = get(url, 12)
        text = r.text[:300000]
        if "#EXTM3U" not in text:
            return None
        found = re.findall(r"RESOLUTION=(\d+)x(\d+)", text)
        if found:
            w, h = max(((int(a), int(b)) for a, b in found), key=lambda x: x[1])
            return f"{w}x{h}"
        if not os.path.exists(FFPROBE):
            return None
        p = subprocess.run(
            [FFPROBE, "-v", "error", "-select_streams", "v:0",
             "-show_entries", "stream=width,height", "-of", "csv=p=0",
             "-probesize", "2M", "-analyzeduration", "2M",
             "-rw_timeout", "12000000", url],
            capture_output=True, text=True, timeout=35)
        m = re.search(r"(\d+),(\d+)", p.stdout or "")
        return f"{m.group(1)}x{m.group(2)}" if m else None
    except Exception:
        return None


def check_source(src):
    t0 = time.time()
    rec = {"key": src["key"], "name": src["name"], "api": src["api"],
           "status": "down", "http": None, "ms": 0, "count": 0,
           "res": "", "note": ""}
    sep = "&" if "?" in src["api"] else "?"
    url = src["api"] + sep + "ac=videolist&wd=" + urllib.parse.quote(QUERY)
    try:
        r = get(url)
        rec["http"] = r.status_code
        data = json.loads(r.content.decode("utf-8-sig", "replace")[:800000])
        items = data.get("list") or []
        rec["count"] = len(items)
        if items:
            rec["status"] = "degraded"
            play = ""
            for it in items[:3]:
                pu = (it.get("vod_play_url") or "").split("#")[0]
                if "$" in pu:
                    play = pu.split("$", 1)[1]
                    break
            if play:
                media = resolve_media(play, src.get("resolve", "direct"))
                res = probe_resolution(media)
                if res:
                    rec["res"] = res
                    rec["status"] = "ok"
                else:
                    rec["note"] = "play-fail"
            else:
                rec["note"] = "no-play-url"
        else:
            rec["note"] = "no-result"
    except Exception as exc:
        rec["note"] = f"{type(exc).__name__}:{str(exc)[:60]}"
    rec["ms"] = int((time.time() - t0) * 1000)
    return rec


def main():
    sites = load("sites.json")
    sources = load("sources.json")
    with cf.ThreadPoolExecutor(max_workers=12) as pool:
        site_rows = list(pool.map(check_site, sites))
    with cf.ThreadPoolExecutor(max_workers=10) as pool:
        src_rows = list(pool.map(check_source, sources))

    def h_of(row):
        m = re.match(r"(\d+)x(\d+)", row.get("res") or "")
        return int(m.group(2)) if m else 0

    out = {
        "generated_at": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()),
        "query": QUERY,
        "summary": {
            "sites_total": len(site_rows),
            "sites_ok": sum(1 for x in site_rows if x["status"] == "ok"),
            "sites_restricted": sum(1 for x in site_rows if x["status"] == "restricted"),
            "sites_down": sum(1 for x in site_rows if x["status"] == "down"),
            "sources_total": len(src_rows),
            "sources_ok": sum(1 for x in src_rows if x["status"] == "ok"),
            "sources_1080": sum(1 for x in src_rows if h_of(x) >= 1080),
        },
        "sites": site_rows,
        "sources": src_rows,
    }
    path = os.path.join(ROOT, "status.json")
    with open(path, "w", encoding="utf-8") as fh:
        json.dump(out, fh, ensure_ascii=False, indent=1)
    s = out["summary"]
    print(f"sites {s['sites_ok']}/{s['sites_total']} ok, "
          f"{s['sites_restricted']} restricted, {s['sites_down']} down")
    print(f"sources {s['sources_ok']}/{s['sources_total']} ok, {s['sources_1080']} >=1080p")
    return 0


if __name__ == "__main__":
    sys.exit(main())
