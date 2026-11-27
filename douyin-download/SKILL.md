---
name: douyin-download
description: Download a single Douyin (抖音) video to disk, watermark-free, original quality. Use when the user gives a douyin.com or v.douyin.com video link (or 分享文案) and wants that video/audio saved locally. For a whole profile use douyin-profile-download. yt-dlp does NOT work for Douyin — follow this skill instead.
---

# Douyin Download (single video)

## Output location (user rule, 2026-11-23)

**Save to `Z:\douyin\<作者昵称>\YYYYMMDD-标题-awemeid.mp4`** — same per-author
folder and naming as douyin-profile-download, so a later whole-profile run skips
it. Not Desktop / Downloads unless the user names another place (`--dest <root>`).

## The command ⭐ (verified 2026-11-23)

```bash
node ~/.claude/skills/douyin-profile-download/scripts/douyin_profile.mjs --single "<分享文案或链接>"
```

- Quote the whole share text — it has spaces and punctuation. The script pulls
  the URL out itself.
- Shares its code with douyin-profile-download (one script, `--single` = only
  this video; without it a video link downloads the author's whole profile).
- ~1 minute. Prints `DEST <folder>`, `[1/1] OK <size> <WxH> <file>`, then
  `TIDY ...` (auto-cleanup of leftovers in the author folder), then
  `SUMMARY ... ok=1`. The cover is saved too, to
  `Z:\douyin\<作者昵称>\封面\<same name>.jpg`. Exit codes: 0 ok, 2 bad link, 4 image post / nothing
  captured, 5 download failed (just rerun).
- `--no-hd` downloads the 720p rung only (skips the 1080p mux).

Audio only, afterwards: `ffmpeg -i "<file>.mp4" -vn -c:a copy "<file>.m4a"`.
Verify: `ffprobe -v error -show_entries stream=codec_type,width,height,bit_rate -of compact "<file>"`
— expect a video stream + an AAC ~128 kbps audio stream.

### How it works

1. Short link → aweme id (follows the redirect).
2. Opens `https://www.douyin.com/video/<id>` in a dedicated Chrome driven over
   CDP (port 9333, profile `%LOCALAPPDATA%\dy-harvest-profile`; started
   automatically). A fetch/XHR hook is installed with
   `Page.addScriptToEvaluateOnNewDocument` **before** navigating, and captures
   the page's own `aweme/detail` response.
3. That response holds the full bitrate ladder with the 32-char `video_id`
   (`play_addr.uri`, e.g. `v0300fg10000...`). The signature-free endpoint
   `https://www.douyin.com/aweme/v1/play/?video_id=<id>&ratio=720p|1080p&line=0`
   serves it with plain curl, no cookies.
4. `dl_profile.py` downloads it: for 1080-class videos it muxes the 1080p video
   with the 720p rung's AAC 128k audio (the 1080p rung only carries ~51k audio)
   and validates the 1080p file (portrait videos have no real 1080 rung).

Requirements: Chrome, Node 22+, Python 3 (stdlib only; the script prefers
`~/.local/fastvideo/.venv`, else `python`, override with `DY_PYTHON`), ffmpeg +
ffprobe on PATH. Env overrides: `DY_CHROME`, `DY_CDP_PORT`.

## Fallback — only if the command breaks

Debug with the same CDP Chrome (port 9333); `Runtime.evaluate` over CDP returns
URLs in full (the claude-in-chrome privacy guard that redacts query strings does
not apply).

- **`window.player.config.url`** on the video page: sometimes contains
  `aweme/v1/play/` entries with `video_id` (use as above); on 2026-10-14 it had
  none and its CDN entries were **video-only DASH** tracks (`media-video-hvc1`),
  not muxed MP4s. It is also session-dependent and can serve a low ~550 kbps
  rung — check `br` / `qs` (qs=0 = original).
- **DASH capture** (last resort, quality is whatever rung ABR picked): play the
  page muted, read `performance.getEntriesByType('resource')` for the
  `media-video-hvc1` and `media-audio-und-mp4a` URLs, drop the `range` params,
  curl both with a desktop UA + `Referer: https://www.douyin.com/`, then
  `ffmpeg -i v.mp4 -i a.m4a -c copy out.mp4`. Always ffprobe for an audio stream.
- Don't `await video.play()` inside an eval — it can hang past the 45 s CDP timeout.
- Don't trigger `alert`/`confirm` in the page.

## Why not yt-dlp / douyin-router (verified broken 2026-08)

- **yt-dlp** errors `Fresh cookies (not necessarily logged in) are needed`; it
  needs `msToken` + `a_bogus`, and `--cookies-from-browser chrome` can't copy the
  cookie DB while Chrome runs.
- **iesdouyin share page** (`iesdouyin.com/share/video/<id>`, what the old
  douyin-router script parsed) now returns a ~33 KB captcha stub with no
  `play_addr`.

## Notes

- Git Bash garbles Chinese filenames on Z: in some commands — if you rename or
  move files, do it in PowerShell.
- Python on Windows with Chinese output: set `PYTHONIOENCODING=utf-8` (the
  script already does this for `dl_profile.py`).
