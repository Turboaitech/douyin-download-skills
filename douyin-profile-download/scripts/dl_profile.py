# -*- coding: utf-8 -*-
"""Bulk-download a Douyin profile's videos from a harvested TSV.

TSV columns (tab separated, no header):
    aweme_id \t video_id \t height \t create_time \t title

Usage:
    python dl_profile.py --rows rows.tsv --dest "C:\\path\\to\\out"
    python dl_profile.py --rows rows.tsv --dest out --no-hd     # skip 1080p mux
"""
import argparse, io, os, re, subprocess, sys, time, datetime

sys.stdout = io.TextIOWrapper(sys.stdout.buffer, encoding='utf-8', errors='replace')
sys.stderr = io.TextIOWrapper(sys.stderr.buffer, encoding='utf-8', errors='replace')

UA = ("Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 "
      "(KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36")
MIN_OK = 200 * 1024
RETRIES = 3


def sanitize(s):
    s = re.sub(r'[\\/:*?"<>|\r\n\t]', ' ', s)
    s = re.sub(r'\s+', ' ', s).strip().strip('.')
    return s[:70] or 'untitled'


def load(path):
    rows = []
    with io.open(path, encoding='utf-8') as f:
        for line in f:
            p = line.rstrip('\n').split('\t')
            if len(p) < 5 or not p[0].isdigit():
                continue
            try:
                h = int(p[2])
            except ValueError:
                h = 720
            try:
                date = datetime.datetime.fromtimestamp(int(p[3])).strftime('%Y%m%d')
            except Exception:
                date = '00000000'
            rows.append((p[0], p[1], h, date, p[4]))
    return rows


def rm(path):
    """Delete, tolerating the Windows lock a virus scanner briefly holds on a
    file ffmpeg/curl just closed. Never raises."""
    for i in range(6):
        try:
            if os.path.exists(path):
                os.remove(path)
            return True
        except OSError:
            time.sleep(0.5 * (i + 1))
    return False


def rename(src, dst):
    """os.replace with the same lock tolerance. Never raises."""
    for i in range(6):
        try:
            os.replace(src, dst)
            return True
        except OSError:
            if not os.path.exists(src):
                return False
            time.sleep(0.5 * (i + 1))
    return False


def play_url(vid, ratio):
    return "https://www.douyin.com/aweme/v1/play/?video_id=%s&ratio=%s&line=0" % (vid, ratio)


def curl(url, out):
    cmd = ['curl', '-sL', '--fail', '--connect-timeout', '20', '--max-time', '1800',
           '-A', UA, '-H', 'Referer: https://www.douyin.com/', url, '-o', out]
    r = subprocess.run(cmd)
    if r.returncode != 0 or not os.path.exists(out) or os.path.getsize(out) < MIN_OK:
        rm(out)
        return False
    return True


def probe(path):
    """(duration, width, height) or None if not a usable video."""
    try:
        out = subprocess.check_output(
            ['ffprobe', '-v', 'error', '-select_streams', 'v:0',
             '-show_entries', 'stream=width,height', '-show_entries', 'format=duration',
             '-of', 'default=noprint_wrappers=1:nokey=1', path],
            stderr=subprocess.STDOUT).decode('utf-8', 'replace').split()
        w, h, d = int(out[0]), int(out[1]), float(out[2])
        return None if (d <= 1 or w <= 0) else (d, w, h)
    except Exception:
        return None


def audio_bitrate(path):
    try:
        out = subprocess.check_output(
            ['ffprobe', '-v', 'error', '-select_streams', 'a:0',
             '-show_entries', 'stream=bit_rate', '-of', 'csv=p=0', path],
            stderr=subprocess.STDOUT)
        return int(out.decode('utf-8', 'replace').strip().split('\n')[0])
    except Exception:
        return None


def hd_eligible(row_h):
    """True only when a real 1080-class rung exists. Landscape 1080 videos
    report height 1080; portrait 1080 videos report 1920. Portrait 720 videos
    report height 1280 and have NO 1080 rung -- excluding them here is what
    stops an endless rebuild loop on every re-run."""
    return row_h == 1080 or row_h >= 1920


def existing(dest, aid, row_h, want_hd):
    """Return path of a good existing file, else None (deleting bad ones).
    An HD-eligible row is rebuilt if its file still has the thin 51kbps audio
    or never got upgraded past 720p."""
    for n in os.listdir(dest):
        if not n.endswith('-%s.mp4' % aid):
            continue
        p = os.path.join(dest, n)
        info = probe(p)
        if os.path.getsize(p) < MIN_OK or info is None:
            rm(p)
            return None
        if want_hd and hd_eligible(row_h):
            ab = audio_bitrate(p)
            if (ab is not None and ab < 100000) or min(info[1], info[2]) < 1080:
                rm(p)
                return None
        return p
    return None


def fetch(vid, row_h, dst, want_hd):
    """720p rung = best audio (128k). 1080p rung = best video but 51k audio.
    Base on 720p, upgrade the video only if the 1080p rung validates as the
    same clip with more pixels (portrait clips advertise h=1280 but have no
    real 1080 rung -- validation, not the advertised height, decides)."""
    base = dst + '.a.part'
    if not curl(play_url(vid, '720p'), base):
        return None
    pa = probe(base)
    if pa is None:
        rm(base)
        return None

    if want_hd and hd_eligible(row_h) and min(pa[1], pa[2]) < 1080:
        hd = dst + '.v.part'
        if curl(play_url(vid, '1080p'), hd):
            pb = probe(hd)
            if pb and abs(pb[0] - pa[0]) < 1.0 and pb[1] * pb[2] > pa[1] * pa[2]:
                tmp = dst + '.part'
                # -f mp4 is required: ffmpeg cannot infer the format from '.part'
                r = subprocess.run(['ffmpeg', '-y', '-loglevel', 'error',
                                    '-i', hd, '-i', base,
                                    '-map', '0:v:0', '-map', '1:a:0', '-c', 'copy',
                                    '-movflags', '+faststart', '-f', 'mp4', tmp])
                if r.returncode == 0 and probe(tmp):
                    if rename(tmp, dst):
                        rm(hd)
                        rm(base)
                        return dst
                rm(tmp)
            rm(hd)
    if not rename(base, dst):
        return None
    return dst


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--rows', required=True)
    ap.add_argument('--dest', required=True)
    ap.add_argument('--no-hd', action='store_true',
                    help='skip the 1080p video / 720p audio mux (one download per video)')
    a = ap.parse_args()

    want_hd = not a.no_hd
    dest = a.dest
    os.makedirs(dest, exist_ok=True)
    rows = load(a.rows)
    print("loaded %d rows -> %s" % (len(rows), dest))

    ok = skip = fail = 0
    failed = []
    for i, (aid, vid, h, date, title) in enumerate(rows, 1):
        have = existing(dest, aid, h, want_hd)
        if have:
            skip += 1
            print("[%d/%d] SKIP %s" % (i, len(rows), os.path.basename(have)))
            sys.stdout.flush()
            continue
        dst = os.path.join(dest, "%s-%s-%s.mp4" % (date, sanitize(title), aid))
        got = None
        for attempt in range(1, RETRIES + 1):
            got = fetch(vid, h, dst, want_hd)
            if got:
                break
            time.sleep(2 * attempt)
        if got:
            ok += 1
            p = probe(got)
            print("[%d/%d] OK  %.1fMB %s  %s" % (
                i, len(rows), os.path.getsize(got) / 1048576.0,
                ('%dx%d' % (p[1], p[2])) if p else '?', os.path.basename(got)))
        else:
            fail += 1
            failed.append('\t'.join([aid, vid, str(h), str(date), title]))
            print("[%d/%d] FAIL %s (%s)" % (i, len(rows), aid, title))
        sys.stdout.flush()
        time.sleep(0.8)

    print("\ndone: ok=%d skip=%d fail=%d" % (ok, skip, fail))
    if failed:
        fp = os.path.join(dest, '_failed.tsv')
        with io.open(fp, 'w', encoding='utf-8') as f:
            f.write('\n'.join(failed))
        print("failed rows -> %s (re-run with --rows on it)" % fp)


if __name__ == '__main__':
    main()
