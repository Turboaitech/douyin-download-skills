#!/usr/bin/env node
// Download a whole Douyin profile (every 作品), watermark-free, original quality.
//
//   node douyin_profile.mjs "<分享文案 / 主页链接 / 单条视频链接>" [--dest Z:\douyin] [--harvest-only] [--no-hd] [--single]
//
// A video link downloads its AUTHOR's whole profile; add --single to download only that video.
// Output: <dest>\<作者昵称>\YYYYMMDD-标题-awemeid.mp4, log in _download.log there.
// Resumable: re-run the same command and finished files are skipped.
//
// How (Windows only; needs Chrome + Node 22+ + Python with ffmpeg on PATH):
//   1. resolve the link -> author sec_uid (video links via the iesdouyin share page)
//   2. drive a dedicated Chrome over CDP (port 9333, profile %LOCALAPPDATA%\dy-harvest-profile):
//      hook fetch/XHR BEFORE navigating (so page 1 is captured too), scroll the
//      works grid until it stops growing, keep only aweme/post items whose author
//      is this sec_uid (drops the 猜你喜欢 feed)
//   3. hand the rows to dl_profile.py (plain curl on aweme/v1/play/?video_id=..., no signing)
//
// Not logged in -> aweme/post returns nothing. The script saves a screenshot of
// the QR login modal (prints QR_SCREENSHOT <path>), then waits up to 5 min for a
// sessionid cookie. The login persists in that Chrome profile.
//
// Exit codes: 0 ok, 2 bad link, 3 login never happened, 4 harvest found nothing, 5 download had failures.

import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const PORT = Number(process.env.DY_CDP_PORT || 9333);
const CHROME = process.env.DY_CHROME || "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe";
const PROFILE_DIR = path.join(process.env.LOCALAPPDATA || os.homedir(), "dy-harvest-profile");
const PY_LOCAL = path.join(os.homedir(), ".local", "fastvideo", ".venv", "Scripts", "python.exe");
const PY = process.env.DY_PYTHON || (fs.existsSync(PY_LOCAL) ? PY_LOCAL : "python");
const MOBILE_UA = "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1";

const args = process.argv.slice(2);
const flag = (n) => args.includes(n);
const opt = (n, d) => { const i = args.indexOf(n); return i >= 0 ? args[i + 1] : d; };
const input = args.find((a, i) => !a.startsWith("--") && args[i - 1] !== "--dest");
const DEST_ROOT = opt("--dest", "Z:\\douyin");
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const log = (...m) => console.log(...m);

if (!input) { console.error("usage: node douyin_profile.mjs \"<douyin link or share text>\" [--dest Z:\\douyin]"); process.exit(2); }

// ------------------------------------------------------------ run log (2026-11-28)
// The script keeps its OWN run log, so nobody redirects into the Z:\douyin root
// again (that produced 36 "_last_runNx.log" files). Everything printed is teed to
// %TEMP%\douyin-runs\run-<ts>.log; once the author is known the file moves to
// <author>\_logs\run-<ts>.log (last 10 kept). Runs that die before the author is
// known stay in %TEMP%\douyin-runs. Never write anything into DEST_ROOT itself.
const RUN_TS = new Date(Date.now() - new Date().getTimezoneOffset() * 60000).toISOString().replace(/[-:]/g, "").replace("T", "-").slice(0, 15); // local time
let runLog = path.join(os.tmpdir(), "douyin-runs", `run-${RUN_TS}.log`);
fs.mkdirSync(path.dirname(runLog), { recursive: true });
// Fixed path for progress checks (Hermes greps it): reset at every run start.
const CURRENT_LOG = path.join(path.dirname(runLog), "current.log");
try { fs.writeFileSync(CURRENT_LOG, ""); } catch {}
for (const stream of [process.stdout, process.stderr]) {
  const orig = stream.write.bind(stream);
  stream.write = (chunk, ...rest) => {
    try { fs.appendFileSync(runLog, chunk); } catch {}
    try { fs.appendFileSync(CURRENT_LOG, chunk); } catch {}
    return orig(chunk, ...rest);
  };
}
function adoptRunLog(dest) {
  const dir = path.join(dest, "_logs");
  fs.mkdirSync(dir, { recursive: true });
  const target = path.join(dir, path.basename(runLog));
  try { fs.renameSync(runLog, target); } catch { try { fs.copyFileSync(runLog, target); fs.unlinkSync(runLog); } catch {} }
  runLog = target;
  const old = fs.readdirSync(dir).filter((n) => /^run-.*\.log$/.test(n)).sort().slice(0, -10);
  for (const n of old) { try { fs.unlinkSync(path.join(dir, n)); } catch {} }
  console.log("RUN_LOG " + runLog);
}

// ------------------------------------------------------------ 1. link -> sec_uid
async function resolveSecUid(text) {
  const m = text.match(/https?:\/\/[^\s，。]+/);
  if (!m) throw new Error("no URL in input");
  let url = m[0];
  const direct = (u) => (u.match(/\/user\/(MS4w[\w-]+)/) || u.match(/sec_uid=(MS4w[\w-]+)/) || [])[1];
  if (direct(url)) return direct(url);
  const r = await fetch(url, { redirect: "follow", headers: { "user-agent": MOBILE_UA } });
  const final = r.url;
  if (direct(final)) return direct(final);
  const vid = (final.match(/\/(?:video|note)\/(\d+)/) || final.match(/modal_id=(\d+)/) || url.match(/\/video\/(\d+)/) || [])[1];
  if (!vid) throw new Error("cannot tell profile or video from " + final);
  log("video link (aweme " + vid + ") -> looking up its author");
  try {
    const html = await (await fetch("https://www.iesdouyin.com/share/video/" + vid, { headers: { "user-agent": MOBILE_UA } })).text();
    const s = (html.match(/"sec_uid"\s*:\s*"(MS4w[\w-]+)"/) || [])[1];
    if (s) return s;
  } catch {}
  // share page now often ships a captcha stub -> ask the real video page in the harvest Chrome
  return await authorFromVideoPage(vid);
}

async function authorFromVideoPage(vid) {
  return (await detailFromVideoPage(vid)).secUid;
}

// Open the video page in the harvest Chrome and capture its aweme/detail response.
// Returns { secUid, nickname, row (TSV for dl_profile.py, or null for image posts) }.
async function detailFromVideoPage(vid) {
  await ensureChrome();
  const t = await (await fetch(`http://127.0.0.1:${PORT}/json/new?about:blank`, { method: "PUT" })).json();
  const c = cdp(t.webSocketDebuggerUrl);
  await c.ready;
  try {
    await c.send("Page.enable"); await c.send("Runtime.enable");
    await c.send("Page.addScriptToEvaluateOnNewDocument", { source: `(() => { window.__det = [];
      const grab = (u, t) => { if (!/aweme\\/detail/.test(u)) return; try { const a = JSON.parse(t).aweme_detail; if (a && a.author) window.__det.push(a); } catch (e) {} };
      const of = window.fetch; window.fetch = async function (...a) { const u = (typeof a[0] === 'string' ? a[0] : a[0]?.url) || ''; const r = await of.apply(this, a); try { r.clone().text().then(t => grab(u, t)).catch(() => {}); } catch (e) {} return r; };
      const oo = XMLHttpRequest.prototype.open, os = XMLHttpRequest.prototype.send;
      XMLHttpRequest.prototype.open = function (m, u, ...r) { this.__u = u; return oo.call(this, m, u, ...r); };
      XMLHttpRequest.prototype.send = function (...r) { this.addEventListener('load', () => grab(String(this.__u || ''), this.responseText)); return os.apply(this, r); }; })();` });
    await c.send("Page.navigate", { url: "https://www.douyin.com/video/" + vid });
    for (let i = 0; i < 20; i++) {
      await sleep(1000);
      const s = await c.evaluate(`(() => {
        const clean = s => (s || '').replace(/[\\\\\\/:*?"<>|\\r\\n\\t]/g, ' ').replace(/#\\S+/g, '').replace(/\\s+/g, ' ').trim().slice(0, 60);
        const coverOf = a => { const v = a.video || {}; for (const k of ['dynamic_cover', 'cover_original_scale', 'origin_cover', 'cover']) { const u = v[k] && v[k].url_list && v[k].url_list[0]; if (u) return u; } return ''; };
        const a = (window.__det || []).find(x => x.aweme_id === ${JSON.stringify(vid)}) || (window.__det || [])[0];
        if (a) {
          const br = ((a.video && a.video.bit_rate) || []).slice().sort((x, y) => y.bit_rate - x.bit_rate)[0];
          const row = (!br || !br.play_addr || (a.images && a.images.length)) ? null
            : [a.aweme_id, br.play_addr.uri, br.play_addr.height, a.create_time, clean(a.desc), coverOf(a)].join('\\t');
          return { secUid: a.author.sec_uid, nickname: a.author.nickname || '', row };
        }
        const l = [...document.querySelectorAll('a[href*="/user/MS4w"]')].find(x => !/self/.test(x.href));
        const su = i_last ? (l && (l.href.match(/user\\/(MS4w[\\w-]+)/) || [])[1]) : null;
        return su ? { secUid: su, nickname: '', row: null, noDetail: true } : null; })()`.replace("i_last", String(i >= 12)));
      if (s) return s;
    }
    throw new Error("video page shows no author (deleted / private video?)");
  } finally {
    try { await c.send("Page.close"); } catch {}
    c.close();
  }
}

// ------------------------------------------------------------ 2. CDP harvest
async function ensureChrome() {
  const up = async () => { try { return (await fetch(`http://127.0.0.1:${PORT}/json/version`)).ok; } catch { return false; } };
  if (await up()) return;
  log("starting harvest Chrome on port " + PORT);
  spawn(CHROME, [`--remote-debugging-port=${PORT}`, `--user-data-dir=${PROFILE_DIR}`, "--no-first-run", "--no-default-browser-check", "about:blank"],
    { detached: true, stdio: "ignore" }).unref();
  for (let i = 0; i < 40; i++) { if (await up()) return; await sleep(500); }
  throw new Error("Chrome did not open CDP port " + PORT);
}

function cdp(wsUrl) {
  const ws = new WebSocket(wsUrl);
  let id = 0; const pending = new Map(); const handlers = [];
  ws.onmessage = (e) => { const m = JSON.parse(e.data); if (m.id && pending.has(m.id)) { const p = pending.get(m.id); pending.delete(m.id); m.error ? p.rej(new Error(m.error.message)) : p.res(m.result); }
    else if (m.method) handlers.forEach((h) => { try { h(m); } catch {} }); };
  ws.onclose = () => { for (const p of [...pending.values()]) p.rej(new Error("cdp socket closed")); pending.clear(); };
  const ready = new Promise((res, rej) => { ws.onopen = res; ws.onerror = rej; });
  const send = (method, params = {}) => new Promise((res, rej) => { const i = ++id; pending.set(i, { res, rej }); ws.send(JSON.stringify({ id: i, method, params })); });
  const evaluate = async (expr) => {
    const r = await send("Runtime.evaluate", { expression: expr, awaitPromise: true, returnByValue: true });
    if (r.exceptionDetails) throw new Error("page eval: " + (r.exceptionDetails.exception?.description || r.exceptionDetails.text));
    return r.result.value;
  };
  return { ready, send, evaluate, onEvent: (h) => handlers.push(h), close: () => ws.close() };
}

const HOOK = `(() => {
  if (window.__hooked) return; window.__hooked = true; window.__cap = [];
  const grab = (u, t) => { if (!/aweme\\/post/.test(u)) return;
    try { (JSON.parse(t).aweme_list || []).forEach(a => { if (a && a.aweme_id) window.__cap.push(a); }); } catch (e) {} };
  const of = window.fetch;
  window.fetch = async function (...a) { const u = (typeof a[0] === 'string' ? a[0] : a[0]?.url) || '';
    const r = await of.apply(this, a); try { r.clone().text().then(t => grab(u, t)).catch(() => {}); } catch (e) {} return r; };
  const oo = XMLHttpRequest.prototype.open, os = XMLHttpRequest.prototype.send;
  XMLHttpRequest.prototype.open = function (m, u, ...r) { this.__u = u; return oo.call(this, m, u, ...r); };
  XMLHttpRequest.prototype.send = function (...r) { this.addEventListener('load', () => grab(String(this.__u || ''), this.responseText)); return os.apply(this, r); };
})();`;

async function harvest(secUid) {
  await ensureChrome();
  const t = await (await fetch(`http://127.0.0.1:${PORT}/json/new?about:blank`, { method: "PUT" })).json();
  const tabId = t.id;
  const c = cdp(t.webSocketDebuggerUrl);
  await c.ready;
  try {
    await c.send("Page.enable"); await c.send("Runtime.enable");
    await c.send("Network.enable", { maxTotalBufferSize: 200e6, maxResourceBufferSize: 20e6 });
    await c.send("Page.addScriptToEvaluateOnNewDocument", { source: HOOK });
    // Primary capture = CDP network log. Since 2026-11-27 the in-page fetch/XHR
    // hook sees nothing (the aweme/post XHR goes to www-hj.douyin.com through
    // the rc-client-security SDK), so the page hook is only a second source.
    const netCap = []; const postReqs = new Set();
    c.onEvent((m) => {
      if (m.method === "Network.responseReceived" && /aweme\/post/.test(m.params.response.url) && m.params.type !== "Preflight") postReqs.add(m.params.requestId);
      if (m.method === "Network.loadingFinished" && postReqs.has(m.params.requestId)) {
        postReqs.delete(m.params.requestId);
        c.send("Network.getResponseBody", { requestId: m.params.requestId }).then((b) => {
          const j = JSON.parse(b.base64Encoded ? Buffer.from(b.body, "base64").toString("utf8") : b.body);
          (j.aweme_list || []).forEach((a) => { if (a && a.aweme_id) netCap.push(a); });
        }).catch(() => {});
      }
    });
    const mine = async () => {
      let page = [];
      try { page = await c.evaluate(`JSON.stringify((window.__cap || []).filter(a => a.author && a.author.sec_uid === ${JSON.stringify(secUid)}))`).then(JSON.parse); } catch {}
      const by = {}; for (const a of [...netCap, ...page]) if (a.author && a.author.sec_uid === secUid) by[a.aweme_id] = a;
      return Object.values(by);
    };
    const profileUrl = "https://www.douyin.com/user/" + secUid;
    const loggedIn = async () => (await c.send("Network.getCookies", { urls: ["https://www.douyin.com"] })).cookies.some((k) => k.name === "sessionid" && k.value);

    await c.send("Page.navigate", { url: profileUrl });
    await sleep(7000);
    if (!(await loggedIn())) {
      const shot = path.join(os.tmpdir(), "douyin_login_qr.png");
      const s = await c.send("Page.captureScreenshot", { format: "png" });
      fs.writeFileSync(shot, Buffer.from(s.data, "base64"));
      log("NOT LOGGED IN - scan the QR code with the Douyin app (Chrome window on this PC).");
      log("QR_SCREENSHOT " + shot);
      let ok = false;
      for (let i = 0; i < 100 && !ok; i++) { await sleep(3000); ok = await loggedIn(); }
      if (!ok) { log("login timed out"); process.exit(3); }
      log("logged in - reloading profile");
      await c.send("Page.navigate", { url: profileUrl });
      await sleep(7000);
    }

    const works = await c.evaluate(`(() => { const m = document.body.innerText.match(/作品\\s*(\\d+)/); return m ? +m[1] : null; })()`);
    log("profile 作品 count: " + (works ?? "?"));

    const evalT = async (expr, ms = 25000) => Promise.race([
      c.evaluate(expr).catch(() => null),
      sleep(ms).then(() => null),
    ]);
    let last = -1, still = 0;
    for (let round = 0; round < 80 && still < 3; round++) {
      // Scroll via a fire-and-forget eval (no in-page await): background-tab
      // timer throttling hangs awaited page loops and kills the whole run
      // with "unsettled top-level await" (exit 13). bringToFront keeps the
      // tab out of throttled-background mode; evalT bounds every eval so a
      // hung call degrades to a skipped round instead of a dead process.
      try { c.send("Page.bringToFront").catch(() => {}); } catch {}
      await evalT(`(() => { const sc = document.querySelector('.parent-route-container') || document.scrollingElement; sc.scrollTop = sc.scrollHeight; return 1; })()`, 10000);
      await sleep(1500);
      await evalT(`(() => { const sc = document.querySelector('.parent-route-container') || document.scrollingElement; sc.scrollTop = sc.scrollHeight; return 1; })()`, 10000);
      await sleep(1500);
      const n = (await evalT(`JSON.stringify((window.__cap || []).filter(a => a.author && a.author.sec_uid === ${JSON.stringify(secUid)}))`, 30000).then(JSON.parse)) || [];
      const by = {}; for (const a of [...netCap, ...n]) if (a.author && a.author.sec_uid === secUid) by[a.aweme_id] = a;
      const total = Object.keys(by).length;
      log(`  scroll round ${round + 1}: ${total} works captured`);
      if (works && total >= works) break;
      still = total === last ? still + 1 : 0; last = total;
    }

    const clean = (s) => (s || "").replace(/[\\/:*?"<>|\r\n\t]/g, " ").replace(/#\S+/g, "").replace(/\s+/g, " ").trim().slice(0, 60);
    const coverOf = (a) => { const v = a.video || {}; for (const k of ["dynamic_cover", "cover_original_scale", "origin_cover", "cover"]) { const u = v[k] && v[k].url_list && v[k].url_list[0]; if (u) return u; } return ""; };
    // bounded final read: a hung eval here used to leave the top-level await
    // unsettled (exit 13) and throw away the whole harvest
    let all = [];
    try {
      const pageRaw = await Promise.race([
        c.evaluate(`JSON.stringify((window.__cap || []).filter(a => a.author && a.author.sec_uid === ${JSON.stringify(secUid)}))`).then(JSON.parse),
        sleep(20000).then(() => null),
      ]);
      const by = {}; for (const a of [...netCap, ...(pageRaw || [])]) if (a.author && a.author.sec_uid === secUid) by[a.aweme_id] = a;
      all = Object.values(by);
    } catch {}
    let images = 0; const rows = []; let nickname = "";
    for (const a of all) {
      nickname = nickname || a.author.nickname || "";
      const br = ((a.video && a.video.bit_rate) || []).slice().sort((x, y) => y.bit_rate - x.bit_rate)[0];
      if (!br || !br.play_addr || (a.images && a.images.length)) { images++; continue; }
      rows.push([a.aweme_id, br.play_addr.uri, br.play_addr.height, a.create_time, clean(a.desc), coverOf(a)].join("\t"));
    }
    return { nickname, rows, images, total: all.length, works };
  } finally {
    // never await CDP here: a hung Page.close left the top-level await
    // unsettled (exit 13). the tab is torn down over plain HTTP instead.
    try { fetch(`http://127.0.0.1:${PORT}/json/close/${tabId}`).catch(() => {}); } catch {}
    try { c.close(); } catch {}
  }
}

// ------------------------------------------------------------ 3. download
const safe = (s) => (s || "").replace(/[\\/:*?"<>|\r\n\t]/g, " ").replace(/\s+/g, " ").trim().replace(/\.+$/, "").slice(0, 60);

async function runDownload(rowsFile, dest, nickname, count) {
  const logFile = fs.createWriteStream(path.join(dest, "_download.log"), { flags: "a" });
  const pyArgs = ["-u", path.join(HERE, "dl_profile.py"), "--rows", rowsFile, "--dest", dest];
  if (flag("--no-hd")) pyArgs.push("--no-hd");
  const p = spawn(PY, pyArgs, { env: { ...process.env, PYTHONIOENCODING: "utf-8" } });
  let failed = 0, ok = 0, skip = 0;
  const onData = (d) => {
    const s = d.toString("utf8"); process.stdout.write(s); logFile.write(s);
    const m = s.match(/done: ok=(\d+) skip=(\d+) fail=(\d+)/); if (m) { ok = +m[1]; skip = +m[2]; failed = +m[3]; }
  };
  p.stdout.on("data", onData); p.stderr.on("data", onData);
  const code = await new Promise((r) => p.on("close", r));
  await new Promise((r) => logFile.end(r));
  try { fs.unlinkSync(rowsFile); } catch {}
  // Auto-organize: the author folder keeps only finished .mp4s + _download.log
  // (+ _failed.tsv while there are failures) + the 封面 folder of .jpg covers.
  // Leftovers from killed runs (*.part, *.a.part, *.v.part) and old list files are removed.
  let removed = 0;
  for (const n of fs.readdirSync(dest)) {
    const junk = /\.part$/i.test(n) || n === "_rows.tsv" || (n === "_failed.tsv" && failed === 0);
    if (junk) { try { fs.unlinkSync(path.join(dest, n)); removed++; } catch {} }
  }
  const coverDir = path.join(dest, "封面");
  let covers = 0;
  if (fs.existsSync(coverDir)) {
    for (const n of fs.readdirSync(coverDir)) {
      if (/\.part$/i.test(n)) { try { fs.unlinkSync(path.join(coverDir, n)); removed++; } catch {} }
      else if (/\.jpg$/i.test(n)) covers++;
    }
  }
  const mp4s = fs.readdirSync(dest).filter((n) => /\.mp4$/i.test(n)).length;
  log(`TIDY ${dest}: ${mp4s} mp4 files, ${covers} covers in 封面, removed ${removed} leftover file(s)`);
  // Series organizing (user rule 2026-11-27: every download ends organized).
  // <dest>\_series.rules holds "folder=regex" lines; when present, root videos are
  // sorted into series subfolders. When absent, print ORGANIZE_NEEDED so the agent
  // writes the rules from the titles and runs organize_series.py --rules-file.
  const rulesFile = path.join(dest, "_series.rules");
  if (fs.existsSync(rulesFile)) {
    const o = spawn(PY, [path.join(HERE, "organize_series.py"), "--dest", dest, "--rules-file", rulesFile],
      { env: { ...process.env, PYTHONIOENCODING: "utf-8" } });
    o.stdout.on("data", (d) => process.stdout.write(d)); o.stderr.on("data", (d) => process.stdout.write(d));
    await new Promise((r) => o.on("close", r));
  }
  const rootLeft = fs.readdirSync(dest).filter((n) => /\.mp4$/i.test(n)).length;
  if (rootLeft) log(`ORGANIZE_NEEDED ${dest}: ${rootLeft} video(s) in the author root — ${fs.existsSync(rulesFile) ? "add rules for them to" : "write"} _series.rules and run organize_series.py --rules-file`);
  log(`SUMMARY author=${nickname} videos=${count} ok=${ok} skip=${skip} fail=${failed} dest=${dest}`);
  process.exit(code !== 0 ? code : failed ? 5 : 0);
}

// ------------------------------------------------------------ --single: just this one video
if (flag("--single")) {
  const m = input.match(/https?:\/\/[^\s，。]+/);
  if (!m) { console.error("bad link: no URL in input"); process.exit(2); }
  const vidOf = (u) => (u.match(/\/(?:video|note)\/(\d+)/) || u.match(/modal_id=(\d+)/) || [])[1];
  let vid = vidOf(m[0]);
  if (!vid) { try { vid = vidOf((await fetch(m[0], { redirect: "follow", headers: { "user-agent": MOBILE_UA } })).url); } catch {} }
  if (!vid) { console.error("bad link: not a video link (use it without --single for a whole profile)"); process.exit(2); }
  log("single video aweme " + vid);
  let d;
  try { d = await detailFromVideoPage(vid); } catch (e) { console.error("bad link: " + e.message); process.exit(2); }
  if (!d.row) { console.error(d.noDetail ? "video page loaded but no aweme/detail captured - retry" : "image post (图文), nothing to download"); process.exit(4); }
  const dest = path.join(DEST_ROOT, safe(d.nickname) || d.secUid.slice(0, 16));
  fs.mkdirSync(dest, { recursive: true });
  const rowsFile = path.join(os.tmpdir(), `dy_single_${vid}.tsv`);
  fs.writeFileSync(rowsFile, d.row, "utf8");
  log("DEST " + dest);
  adoptRunLog(dest);
  await runDownload(rowsFile, dest, d.nickname, 1);
}

// ------------------------------------------------------------ whole profile
let secUid;
try { secUid = await resolveSecUid(input); } catch (e) { console.error("bad link: " + e.message); process.exit(2); }
log("sec_uid " + secUid);

const h = await harvest(secUid);
log(`harvest: ${h.rows.length} videos, ${h.images} image posts skipped, profile says ${h.works ?? "?"} 作品`);
if (!h.rows.length) { console.error("nothing harvested (empty profile, private, or login problem)"); process.exit(4); }
if (h.works && h.total < h.works) log(`WARNING: captured ${h.total} of ${h.works} 作品 - re-run later to pick up the rest`);

const dest = path.join(DEST_ROOT, safe(h.nickname) || secUid.slice(0, 16));
fs.mkdirSync(dest, { recursive: true });
const savedRows = path.join(dest, "_rows.tsv");
let rowsFile;
if (flag("--rows")) {
  rowsFile = args[args.indexOf("--rows") + 1]; // resume/mop-up from a saved list
  log("ROWS " + rowsFile);
} else if (flag("--harvest-only")) {
  rowsFile = savedRows;
  fs.writeFileSync(rowsFile, h.rows.join("\n"), "utf8");
} else {
  rowsFile = path.join(os.tmpdir(), `dy_rows_${secUid.slice(-16)}.tsv`);
  fs.writeFileSync(rowsFile, h.rows.join("\n"), "utf8");
}
log("DEST " + dest);
adoptRunLog(dest);
if (flag("--harvest-only")) process.exit(0);
const nRows = flag("--rows") ? fs.readFileSync(rowsFile, "utf8").split("\n").filter(Boolean).length : h.rows.length;
await runDownload(rowsFile, dest, h.nickname, nRows);
