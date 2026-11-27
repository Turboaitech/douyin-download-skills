# -*- coding: utf-8 -*-
"""Group a Douyin author folder into per-series subfolders.

    python organize_series.py --dest "Z:/douyin/<昵称>" \
        --rule "海绵宝宝=海绵|比奇堡|章鱼哥" --rule "太空之王=太空|星际战士" \
        [--other 其他] [--dry-run]

Each rule is  <folder>=<regex>  matched against the video title (the part
between the date and the aweme id). First matching rule wins. Unmatched videos
go to --other (default 其他; pass --other "" to leave them in the root).
File names never change. Covers move along: <dir>/封面/<name>.jpg or a
<name>.jpg sitting next to the video -> <series>/封面/<name>.jpg.
Only videos in the author ROOT are moved, so re-running after a new download
just sorts the newcomers. dl_profile.py finds videos recursively, so re-runs of
the download still SKIP them.
"""
import argparse
import os
import re
import shutil
import sys

COVER_DIR = u'封面'
NAME_RE = re.compile(r'^(\d{8})-(.*)-(\d+)\.mp4$')


def main():
    try:
        sys.stdout.reconfigure(encoding='utf-8')
    except Exception:
        pass
    ap = argparse.ArgumentParser()
    ap.add_argument('--dest', required=True)
    ap.add_argument('--rule', action='append', default=[])
    ap.add_argument('--rules-file', help='file of "folder=regex" lines (# comments); '
                    'saved as <author>/_series.rules so every later download auto-sorts')
    ap.add_argument('--save', action='store_true',
                    help='write the --rule list to <dest>/_series.rules (appending new ones)')
    ap.add_argument('--other', default=u'其他')
    ap.add_argument('--dry-run', action='store_true')
    a = ap.parse_args()

    rules_path = os.path.join(a.dest, '_series.rules')
    file_rules = []
    if a.rules_file:
        with open(a.rules_file, encoding='utf-8-sig') as f:
            file_rules = [l.strip() for l in f if l.strip() and not l.strip().startswith('#')]
    if a.save and a.rule and not a.dry_run:
        old = []
        if os.path.exists(rules_path):
            with open(rules_path, encoding='utf-8-sig') as f:
                old = [l.strip() for l in f if l.strip() and not l.strip().startswith('#')]
        # new rules go before a catch-all "x=." so it stays last
        catch = [r for r in old if r.split('=', 1)[-1] == '.']
        keep = [r for r in old if r not in catch]
        merged = keep + [r for r in a.rule if r not in old and r.split('=', 1)[-1] != '.']
        merged += catch or [r for r in a.rule if r.split('=', 1)[-1] == '.']
        with open(rules_path, 'w', encoding='utf-8') as f:
            f.write('# folder=regex on the title; first match wins. Used after every download.\n')
            f.write('\n'.join(merged) + '\n')
        print('SAVED %s (%d rules)' % (rules_path, len(merged)))
    rules = []
    for r in file_rules + a.rule:
        if '=' not in r:
            sys.exit('bad --rule (want folder=regex): ' + r)
        folder, rx = r.split('=', 1)
        rules.append((folder.strip(), re.compile(rx)))

    counts = {}
    moved = 0
    for n in sorted(os.listdir(a.dest)):
        m = NAME_RE.match(n)
        if not m or not os.path.isfile(os.path.join(a.dest, n)):
            continue
        title = m.group(2)
        target = next((f for f, rx in rules if rx.search(title)), a.other)
        counts[target or '(root)'] = counts.get(target or '(root)', 0) + 1
        if not target:
            continue
        base = n[:-4]
        sdir = os.path.join(a.dest, target)
        moves = [(os.path.join(a.dest, n), os.path.join(sdir, n))]
        for c in (os.path.join(a.dest, COVER_DIR, base + '.jpg'), os.path.join(a.dest, base + '.jpg')):
            if os.path.exists(c):
                moves.append((c, os.path.join(sdir, COVER_DIR, base + '.jpg')))
                break
        for src, dst in moves:
            if a.dry_run:
                continue
            os.makedirs(os.path.dirname(dst), exist_ok=True)
            if os.path.exists(dst):
                print('EXISTS, left in place: ' + src)
                continue
            shutil.move(src, dst)
        moved += 1

    # drop the root 封面 folder once every cover has moved out
    if not a.dry_run:
        root_cov = os.path.join(a.dest, COVER_DIR)
        if os.path.isdir(root_cov) and not os.listdir(root_cov):
            os.rmdir(root_cov)

    for k in sorted(counts, key=lambda k: -counts[k]):
        print('%5d  %s' % (counts[k], k))
    print('ORGANIZED %s: %d videos moved%s' % (a.dest, 0 if a.dry_run else moved, ' (dry run)' if a.dry_run else ''))


if __name__ == '__main__':
    main()
