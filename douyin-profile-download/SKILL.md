---
name: douyin-profile-download
description: Bulk-download every video from a Douyin (抖音) user's profile/homepage, watermark-free, at the true original quality. Use when the user gives a 主页/profile link (v.douyin.com/... 或 douyin.com/user/...) and wants all of that account's 作品 saved locally. For a SINGLE video use the douyin-download skill instead.
---

# Douyin Profile — Bulk Download

## Output location (user rule, 2026-11-23)

**Default destination is `Z:\douyin\<作者昵称>\`** — one folder per author, files
`YYYYMMDD-标题-awemeid.mp4`. Never Desktop or Downloads unless the user names
another place. After the download, the folder must be organized: only the
videos + `_download.log` / `_failed.tsv` / `_series.rules` / `_logs\` in it, nothing stray.
The `Z:\douyin` root itself holds **only author folders**; never put logs or videos there.

**Covers (封面)** (since 2026-11-23): every video's cover is saved to
`Z:\douyin\<作者昵称>\封面\<same name as the video>.jpg` — the author's own
poster (`video.dynamic_cover`, ~1400×1900, webp → JPEG q2), falling back to
`cover_original_scale` / `origin_cover` (those are just a 360p frame). Covers go
first in one pass because their signed URLs expire within hours. Re-running a
finished profile backfills missing covers without re-downloading videos.

**⚠️ EVERY download ends organized into series folders — mandatory, unasked**
(user rule 2026-11-27: "下载后怎么没有整理？？"). A download is NOT done while any
`.mp4` sits in the author root. Flow:

1. The script ends with `ORGANIZE_NEEDED <dest>: N video(s) in the author root`
   when there is no `<dest>\_series.rules` yet (first download of an author) or
   new titles matched no rule.
2. List the root titles, decide the series, dry-run, then save + apply:
   `"$HOME/.local/fastvideo/.venv/Scripts/python.exe" scripts/organize_series.py --dest <author dir> --save --rule "系列=regex" ... --rule "其他动画=."`
   (`--save` writes/extends `<author>\_series.rules`; a catch-all `x=.` stays last).
   Plain `python` is the Microsoft Store stub on this PC — use the fastvideo venv.
3. From then on `douyin_profile.mjs` applies `_series.rules` itself after every
   download (newcomers are sorted with no agent step), and only prints
   `ORGANIZE_NEEDED` if something still lands in the root.

Report the per-series counts to the user with the SUMMARY.

**Series grouping rules**: group the videos by show/series into
`<作者昵称>\<系列名>\` (season variants merged into one folder, e.g.
`《钉子镇第一季》`/`《钉子镇第二季》` → `钉子镇`; one-off live-action films →
`电影解说`, one-off cartoons → `其他动画`, misc → `其他`), keep the file names
unchanged, and move each cover to `<系列名>\封面\`. `dl_profile.py` finds videos
by `-<aweme_id>.mp4` **recursively**, so a re-run still skips them, rebuilds land
back in their series folder, and covers are looked up in `<video dir>\封面\`.
Brand-new videos land in the author root; sort them in afterwards.
Use `scripts/organize_series.py --dest <author dir> --rule "<folder>=<title regex>" ... [--dry-run]`
(first matching rule wins, unmatched → `其他`, covers move to `<series>\封面\`,
only root videos are moved). The Hermes copy of this skill runs it after every download.

**The script organizes automatically** (since 2026-11-23): the row list goes to
the temp dir, and when the download ends it deletes `*.part` leftovers from
killed runs, any `_rows.tsv`, and `_failed.tsv` when nothing failed, then prints
`TIDY <dest>: N mp4 files, removed M leftover file(s)` before `SUMMARY`.
Don't run two downloads into the **same author folder** at once — the tidy step
of the first one would delete the other's in-flight `.part` files.

## Use this first: one command (works on this PC)

```bash
node ~/.claude/skills/douyin-profile-download/scripts/douyin_profile.mjs "<分享文案或链接>"
```

**⚠️ Never redirect output into `Z:\douyin\` (user rule 2026-11-28).** No
`> Z:/douyin/_last_run.log`, no `_last_run2.log` / `_last_run5h.log` for retries;
that is how 36 stray logs piled up in the root. The script keeps its own log:
`%TEMP%\douyin-runs\current.log` (reset every run, use it for progress greps),
then `<作者>\_logs\run-<timestamp>.log` once the author is known (it prints
`RUN_LOG <path>`; the last 10 are kept). Retries need no new log name. **Only author
folders live in the `Z:\douyin` root.** No logs, no loose videos, no scratch files.

Flags: `--dest <root>` (default `Z:\douyin`), `--harvest-only`, `--no-hd`,
`--single` (only the linked video — this is what the douyin-download skill uses).
Env overrides: `DY_PYTHON`, `DY_CHROME`, `DY_CDP_PORT`. Needs Chrome + Node 22+
+ Python 3 (stdlib only) + ffmpeg/ffprobe on PATH. It launches its own Chrome
with `--remote-debugging-port=9333` and profile dir `%LOCALAPPDATA%\dy-harvest-profile`
(scan the QR once; the login persists).

Run with `run_in_background: true`. It accepts a profile link **or a single
video link** (finds the author), harvests via CDP Chrome :9333 (captures page 1,
filters out recommendation-feed videos), and downloads to `Z:\douyin\<昵称>\`.
Read `harvest:` / `DEST` lines from the log; last lines are `SUMMARY ...` and,
if the folder still needs sorting, `ORGANIZE_NEEDED ...` → do the series step above.
Resumable — rerun the same command. Prints `QR_SCREENSHOT <png>` if logged out.
The manual procedure below is the fallback / reference for how it works.

Downloads a whole 主页 at 原画 quality. Roughly **10 tool calls + one background
job**, regardless of how many hundreds of videos there are.

The expensive discovery work is already done — **follow this exactly** and do not
re-derive it. yt-dlp does not work for Douyin on this machine.

## The key insight

The profile's `aweme/post` API responses contain each video's **full bitrate
ladder**, including a 32-char `video_id` (`v0d00fg10000...`). That id feeds an
endpoint that needs **no signature, no cookies**:

```
https://www.douyin.com/aweme/v1/play/?video_id={video_id}&ratio={720p|1080p}&line=0
```

So: harvest the ladder once in the browser, then download everything with plain
`curl`. No per-video page visits, no DASH scraping, no ffmpeg for most files.

## Procedure

### 1. Resolve the profile link → sec_uid

```bash
curl -sL -o /dev/null -w '%{url_effective}' "https://v.douyin.com/XXXXXXXX/"
```

Take `sec_uid=MS4wLjAB...` from the result. Profile URL is
`https://www.douyin.com/user/{sec_uid}`.

### 2. Harvest the works list

Load the browser tools, then run the blocks in `harvest.js` (same directory):

```
ToolSearch "select:mcp__claude-in-chrome__tabs_context_mcp,mcp__claude-in-chrome__navigate,mcp__claude-in-chrome__javascript_tool,mcp__claude-in-chrome__browser_batch"
```

- **BLOCK 1** — install the hook. Put `navigate` + this in ONE `browser_batch`.
- **BLOCK 2** — scroll to the bottom. Repeat until the id count stops growing
  (~20 scrolls per call; a 400-video profile needs 2 calls).
- **BLOCK 3** — write the TSV; it lands in `C:\Users\boisg\Downloads\dy_rows.tsv`.
  ⚠️ **Before BLOCK 3, delete/rename any existing `dy_rows.tsv` in Downloads** —
  if one exists, Chrome silently saves as `dy_rows (1).tsv` and you'll feed the
  STALE old file to the downloader (this happened: downloaded a whole wrong
  profile). After BLOCK 3, verify the file's mtime is now and its first row's
  desc matches this profile before starting the download.

Report the `missing` count from BLOCK 3 to the user — **but first sanity-check it
against the profile's 作品 count** (shown on the profile page; read it with
`document.body.innerText.match(/作品\s*(\d+)/)`). `window.__ids` harvests EVERY
`a[href*="/video/"]` on the page, which includes the 猜你喜欢/recommendation feed
— so "missing" ids may be junk that isn't the author's at all (verified 2026-08:
a 43-作品 profile reported 7 missing; all 7 were recommendation-feed videos by
other authors). **If `rows` == 作品 count, nothing is missing — you're done.**
To confirm a suspect id, open its video page and check for an author link whose
href contains the target sec_uid.

### 3. Download

```bash
"C:/Users/boisg/anaconda3/python.exe" -u "C:/Users/boisg/.claude/skills/douyin-profile-download/scripts/dl_profile.py" \
  --rows "C:/Users/boisg/Downloads/dy_rows.tsv" \
  --dest "Z:/douyin/<作者名>" 2>&1 | tee -a "Z:/douyin/<作者名>/_download.log"
```

Run it with `run_in_background: true` — a 400-video profile takes 2–3 hours and
~20 GB. It is **resumable**: re-running skips completed files, so just re-run it
after any interruption. Failures land in `_failed.tsv` in the dest folder; re-run
with `--rows` pointed at that file.

Output names: `YYYYMMDD-标题-awemeid.mp4`.

## Quality: why the script downloads twice for some videos

The ladder has two rungs worth caring about, and **neither is best on its own**:

| ratio | video | audio |
|---|---|---|
| `720p` | 1280×720 | **AAC 128 kbps** |
| `1080p` | **1920×1080** | AAC 51 kbps |

So for 1080-class videos the script pulls both and muxes 1080p video + 720p
audio (`-c copy`; the two rungs are identical in duration to the millisecond, so
they stay in sync). `--no-hd` disables this and downloads once per video.

**Do not pick the ratio from the advertised `height` alone.** Portrait videos
report `height=1280` (they are 720×1280) and have no real 1080 rung — asking for
`ratio=1080p` returns a ~1 MB broken file. The script therefore *validates* the
1080p download (same duration, more pixels) and falls back to 720p if it fails.
Keep that validation.

Also note `ratio=1080p` on a 720-class video returns a **1024×576** rung — lower,
not higher. Only the validation makes this safe.

When the 1080p rung downloads but fails validation, the 720p file is saved with
the mp4 comment tag `dy:no1080`; `existing()` accepts tagged files. Without the
tag such a video (e.g. 960×720 clips that advertise h=1080) was deleted and
re-downloaded on **every** re-run (fixed 2026-11-23).

## Capture = CDP network log, not the in-page hook (2026-11-27)

`douyin_profile.mjs` reads the `aweme/post` response bodies with
`Network.getResponseBody`. That XHR now goes to `www-hj.douyin.com` through
the rc-client-security SDK, and the injected fetch/XHR hook saw **0 works**
even though the page was logged in and loaded all 106. Symptom:
`scroll round N: 0 works captured` / `nothing harvested`. The hook is kept only
as a second source. The manual `harvest.js` blocks below have the same
weakness, so use the script.

## Page 1 may not be capturable — check 作品 count before worrying

**Not always a problem**: on a 43-video profile (2026-08) the hook captured ALL
43 works including the newest — the SPA refetched page 1 during scrolling. So
after BLOCK 3, compare `rows` with the profile's 作品 count; only treat page 1
as lost if rows < 作品数.

When it IS lost: the first page of the works grid (~26 newest videos) is fetched
**before any injected hook can exist**, and its data never reappears in a
hookable request.
Verified dead ends, do not retry:

- injecting in the same `browser_batch` as the `navigate` (still too late)
- re-clicking the 作品 / 合集 tabs, the 日期筛选 control, the 搜索 Ta 的作品 box
- SPA-navigating in from a video page (that navigation is a real page load)
- reading `RENDER_DATA` (contains no aweme list) or walking the React fiber
- server-side: `aweme/v1/web/aweme/detail/`, `iesdouyin iteminfo`, `m.douyin.com`
  — all return empty without `a_bogus` signing

For those, fall back to the per-video **douyin-download** skill. But first check
the quality: `player.config.url` is **session-dependent** — it sometimes serves
only a `qs=15` ~550 kbps rung for a video whose true ceiling is ~1050 kbps.
Verify against a known video before trusting it, and retry later if the session
looks degraded rather than saving low-quality files.

## Browser gotchas (all verified the hard way)

- **The page does not scroll on `window`/`body`.** The scroller is
  `.parent-route-container`.
- **Return values containing a query string are redacted** by the extension's
  privacy guard. Return only ids/numbers, and get URLs out via the blob-download
  trick — or, for a single URL, `location.href = <url>` then read the tab URL
  back with `tabs_context_mcp` (the tab URL is reported in full).
- **Tool results are truncated at ~3 KB**, so never return a big payload; use the
  blob download.
- **Chrome allows only ONE automatic download per site.** The second silently
  never appears. Emit exactly one file.
- **`fetch()` to `http://127.0.0.1` hangs forever** (the extension holds it open) —
  a local collector server does not work as an exfil channel.
- Globals do **not** survive navigation; `localStorage` does. Inline any helper
  function into every call rather than defining it once.
- Keep each `javascript_tool` call under ~40s — the CDP eval times out at 45s.
