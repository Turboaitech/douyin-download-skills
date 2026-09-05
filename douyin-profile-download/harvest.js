// Paste-in snippets for harvesting a Douyin profile's whole works list.
// Run them with mcp__claude-in-chrome__javascript_tool, in this order.
// Each block is one javascript_tool call.

// ---------------------------------------------------------------- BLOCK 1
// Install the capture hook. Run this IMMEDIATELY after navigating to the
// profile (batch navigate + this in one browser_batch).
window.__cap = window.__cap || [];
window.__ids = window.__ids || new Set();
window.__harvest = () => {
  document.querySelectorAll('a[href*="/video/"]').forEach(a => {
    const m = a.getAttribute('href').match(/\/video\/(\d+)/);
    if (m) window.__ids.add(m[1]);
  });
};
if (!window.__hooked) {
  window.__hooked = true;
  const grab = (u, t) => {
    if (!/aweme\/post/.test(u)) return;
    try { (JSON.parse(t).aweme_list || []).forEach(a => { if (a && a.aweme_id) window.__cap.push(a); }); }
    catch (e) {}
  };
  const of = window.fetch;
  window.fetch = async function (...a) {
    const u = (typeof a[0] === 'string' ? a[0] : a[0]?.url) || '';
    const r = await of.apply(this, a);
    try { r.clone().text().then(t => grab(u, t)).catch(() => {}); } catch (e) {}
    return r;
  };
  const oo = XMLHttpRequest.prototype.open, os = XMLHttpRequest.prototype.send;
  XMLHttpRequest.prototype.open = function (m, u, ...r) { this.__u = u; return oo.call(this, m, u, ...r); };
  XMLHttpRequest.prototype.send = function (...r) {
    this.addEventListener('load', () => grab(String(this.__u || ''), this.responseText));
    return os.apply(this, r);
  };
}
'hooked'

// ---------------------------------------------------------------- BLOCK 2
// Scroll to the bottom. NOTE: window/body do NOT scroll -- the scroller is
// .parent-route-container. Repeat this block until `ids` stops growing.
// Keep each call under ~40s or the CDP eval times out.
const sc = document.querySelector('.parent-route-container');
for (let i = 0; i < 20; i++) {
  sc.scrollTop = sc.scrollHeight;
  await new Promise(r => setTimeout(r, 1600));
  window.__harvest();
}
JSON.stringify({ ids: window.__ids.size, awemes: window.__cap.length, sh: sc.scrollHeight })

// ---------------------------------------------------------------- BLOCK 3
// Build the TSV and save it via a blob download -> lands in ~/Downloads.
// Chrome only allows ONE automatic download per site without a prompt, so do
// this once and make it count.
const clean = s => (s || '').replace(/[\\\/:*?"<>|\r\n\t]/g, ' ')
  .replace(/#\S+/g, '').replace(/\s+/g, ' ').trim().slice(0, 60);
const by = {}; window.__cap.forEach(a => by[a.aweme_id] = a);
const rows = Object.values(by).map(a => {
  const b = (a.video.bit_rate || []).slice().sort((x, y) => y.bit_rate - x.bit_rate)[0];
  return [a.aweme_id, b.play_addr.uri, b.play_addr.height, a.create_time, clean(a.desc)].join('\t');
});
const blob = new Blob([rows.join('\n')], { type: 'text/plain' });
const el = document.createElement('a');
el.href = URL.createObjectURL(blob); el.download = 'dy_rows.tsv';
document.body.appendChild(el); el.click(); el.remove();
JSON.stringify({ rows: rows.length, missing: [...window.__ids].filter(i => !by[i]).length })
