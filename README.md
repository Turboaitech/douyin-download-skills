# douyin-download-skills

Two Claude Code skills for downloading 抖音 (Douyin) videos, watermark-free.
yt-dlp does not work for Douyin (needs fresh signed cookies), so these use a
Chrome-driven route via the claude-in-chrome extension plus curl/ffmpeg.

| Skill | Use when |
|---|---|
| `douyin-download/` | A single video link (`v.douyin.com/...` or `douyin.com/video/...`) |
| `douyin-profile-download/` | A profile / 主页 link, download every 作品 at original quality |

## Install

```
git clone https://github.com/Turboaitech/douyin-download-skills
cp -r douyin-download-skills/douyin-download douyin-download-skills/douyin-profile-download ~/.claude/skills/
```

Then `/douyin-download <link>` or `/douyin-profile-download <link>` in Claude Code.

## Requirements

- Claude Code with the claude-in-chrome extension (logged-in Chrome session)
- `curl`, `ffmpeg` on PATH
- Python 3 for `douyin-profile-download/scripts/dl_profile.py`
