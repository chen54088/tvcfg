/* 影视聚合 · Netflix 风格前端 */
const PROXIES = [
  u => 'https://libretv-6mu.pages.dev/proxy/' + encodeURIComponent(u),
  u => 'https://api.allorigins.win/raw?url=' + encodeURIComponent(u)
];
const $ = s => document.querySelector(s);
const view = () => $('#view');
const esc = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const enc = s => encodeURIComponent(String(s)).replace(/'/g, '%27');
const strip = s => String(s || '').replace(/<[^>]+>/g, '').replace(/&nbsp;/g, ' ').trim();
const norm = s => String(s || '').toLowerCase().replace(/[\s·:：,，.。!！?？'"“”‘’\-—_()（）\[\]【】]/g, '');
const dotCls = s => s === 'ok' ? 'ok' : s === 'restricted' ? 'warn' : s === 'down' ? 'bad' : 'unk';

const SRC_RANK = { mdzy: 100, zy360: 96, zy360zz: 92, modu: 84, cxys: 78, huya: 64, hongniu: 56, ikun: 44, maoyan: 30, iqiyi: 20 };
const ALIAS = {
  '怪奇物语': 'Stranger Things', '怪奇物语：1985故事集': 'Stranger Things', '怪奇物语：1985故事集第二季': 'Stranger Things',
  '权力的游戏': 'Game of Thrones', '最后生还者': 'The Last of Us', '绝命毒师': 'Breaking Bad',
  '黑袍纠察队': 'The Boys', '老友记': 'Friends'
};

let SOURCES = [], SITES = [], STATUS = null;
let ART = null, EP = 0, CUR = null, CURSRC = 0, CUREP = null;
let FORCE_PROXY = false;
let PROXY_BROKEN = false;
let SRC_TRIES = 0;
let SRC_TRY_TS = 0;
let AUTO_RETRIED = false;
let DM = [], DM_OFF = 0, DM_ON = true, DM_KEY = '';
let DM_FILTER = { words: [], regex: false };
try { DM_FILTER = Object.assign(DM_FILTER, JSON.parse(localStorage.getItem('agg_dm_filter') || '{}')); } catch (e) {}
let SHARPEN = false;
try { SHARPEN = sessionStorage.getItem('agg_sharpen') === '1'; } catch (e) {}
const DM_API = 'https://danmu.nging.kdns.fr';
let REMOTE_DM = [], DM_TOKEN = 0;
const dmCache = new Map();
const QUALITY = new Map();
let CUR_HLS = null;
const cache = new Map();
const GROUPS = new Map();

function imgUrl(u, w = 420) {
  if (!u) return '';
  u = String(u).trim();
  if (u.startsWith('//')) u = 'https:' + u;
  if (/doubanio\.com|douban\.com/.test(u)) return 'https://danmu.nging.kdns.fr/img?url=' + encodeURIComponent(u);
  if (u.startsWith('http://')) return 'https://wsrv.nl/?url=' + encodeURIComponent(u) + '&w=' + w + '&output=webp&q=88';
  return u;
}
async function px(u, ms = 16000) {
  let last;
  for (const p of PROXIES) {
    try {
      const c = new AbortController(), t = setTimeout(() => c.abort(), ms);
      const r = await fetch(p(u), { signal: c.signal });
      clearTimeout(t);
      if (r.ok) return await r.text();
      last = new Error('HTTP ' + r.status);
    } catch (e) { last = e; }
  }
  throw last || new Error('proxy failed');
}
function toast(msg) {
  let el = $('.toast');
  if (!el) { el = document.createElement('div'); el.className = 'toast lg'; document.body.appendChild(el); }
  el.textContent = msg; el.classList.add('show');
  clearTimeout(el._t); el._t = setTimeout(() => el.classList.remove('show'), 2400);
}

/* TVMaze 高清图 */
let artCache = {};
try { artCache = JSON.parse(localStorage.getItem('agg_art') || '{}'); } catch (e) { artCache = {}; }
async function tvArt(name) {
  const hit = artCache[name];
  if (hit && Date.now() - hit.t < 7 * 864e5) return hit.url;
  const q = ALIAS[name] || name;
  try {
    const r = await fetch('https://api.tvmaze.com/search/shows?q=' + encodeURIComponent(q));
    const d = await r.json();
    const s = d[0] && d[0].show;
    const url = s && s.image ? s.image.original : '';
    artCache[name] = { url, t: Date.now() };
    localStorage.setItem('agg_art', JSON.stringify(artCache));
    return url;
  } catch (e) { return ''; }
}
async function enrichArt(root, limit = 12) {
  const els = [...root.querySelectorAll('img[data-art]')].slice(0, limit);
  for (let i = 0; i < els.length; i += 3) {
    await Promise.all(els.slice(i, i + 3).map(async el => {
      const u = await tvArt(el.dataset.art);
      if (u) el.src = u;
    }));
  }
}

/* 数据 */
function pickPic(pics) {
  let best = '', rank = -1;
  for (const p of pics || []) {
    const r = SRC_RANK[p.key] || 0;
    if (p.url && r > rank) { rank = r; best = p.url; }
  }
  return best || (pics && pics[0] && pics[0].url) || '';
}
async function searchAll(q, opts = {}) {
  const ck = q + '|' + (opts.sources ? opts.sources.map(s => s.key).join(',') : 'all');
  const hit = cache.get(ck);
  if (hit && Date.now() - hit.t < 10 * 60 * 1000) return hit.groups;
  const srcs = opts.sources || SOURCES;
  const rows = await Promise.all(srcs.map(async s => {
    const sep = s.api.includes('?') ? '&' : '?';
    const url = s.api + sep + 'ac=videolist&wd=' + encodeURIComponent(q);
    try {
      const d = JSON.parse(await px(url));
      return { s, items: (d.list || []) };
    } catch (e) { return { s, items: [] }; }
  }));
  const map = new Map();
  for (const r of rows) {
    for (const it of r.items) {
      const k = norm(it.vod_name);
      if (!k) continue;
      let g = map.get(k);
      if (!g) {
        g = { key: k, name: it.vod_name, year: it.vod_year || '', remarks: it.vod_remarks || '',
              area: it.vod_area || '', content: it.vod_content || '', pics: [], sources: [] };
        map.set(k, g);
      }
      if (!g.content && it.vod_content) g.content = it.vod_content;
      if (!g.area && it.vod_area) g.area = it.vod_area;
      if (!g.year && it.vod_year) g.year = it.vod_year;
      if (it.vod_pic) g.pics.push({ key: r.s.key, url: it.vod_pic });
      g.sources.push({ key: r.s.key, name: r.s.name, item: it });
    }
  }
  const groups = [...map.values()];
  for (const g of groups) { g.pic = pickPic(g.pics); GROUPS.set(g.name, g); }
  const qn = norm(q);
  const rank = g => (g.key === qn ? 0 : (qn && g.key.startsWith(qn) ? 1 : 2));
  groups.sort((a, b) => (rank(a) - rank(b)) || (b.sources.length - a.sources.length) || a.name.localeCompare(b.name, 'zh'));
  cache.set(ck, { t: Date.now(), groups });
  return groups;
}
async function latestList(src, n = 18) {
  const sep = src.api.includes('?') ? '&' : '?';
  try {
    const d = JSON.parse(await px(src.api + sep + 'ac=videolist&pg=1'));
    return (d.list || []).slice(0, n).map(it => ({
      name: it.vod_name, pic: it.vod_pic || '', remarks: it.vod_remarks || '', year: it.vod_year || '',
      key: norm(it.vod_name), sources: [1], pics: [{ key: src.key, url: it.vod_pic }]
    }));
  } catch (e) { return []; }
}
function parseEps(pu) {
  if (!pu) return [];
  const out = [];
  for (const seg of String(pu).split('#')) {
    const i = seg.indexOf('$');
    if (i < 0) continue;
    out.push({ name: seg.slice(0, i) || '播放', url: seg.slice(i + 1) });
  }
  return out;
}
function mediaUrl(epUrl, src) {
  let u = epUrl;
  if (src && src.resolve === 'share' && !/\.m3u8(\?|$)/i.test(u)) u = u.replace(/\/$/, '') + '/index.m3u8';
  return u;
}

/* 本地数据 */
const readJSON = (k, d) => { try { return JSON.parse(localStorage.getItem(k) || JSON.stringify(d)); } catch (e) { return d; } };
const writeJSON = (k, v) => localStorage.setItem(k, JSON.stringify(v));

let SYNC_CODE = localStorage.getItem('agg_sync_code') || '';
function ensureSyncCode() {
  if (!SYNC_CODE) {
    SYNC_CODE = Math.random().toString(36).slice(2, 12);
    localStorage.setItem('agg_sync_code', SYNC_CODE);
  }
  return SYNC_CODE;
}
let lastSyncPush = 0, syncTimer = null;
async function pushSync(force) {
  const now = Date.now();
  if (!force && now - lastSyncPush < 25000) return;
  lastSyncPush = now;
  try {
    const data = { list: readJSON('agg_list', []), progress: readJSON('agg_progress', {}), t: now };
    await fetch('https://danmu.nging.kdns.fr/sync/' + ensureSyncCode(), {
      method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(data)
    });
  } catch (e) {}
}
function scheduleSync() {
  if (Date.now() - lastSyncPush < 25000) return;
  clearTimeout(syncTimer);
  syncTimer = setTimeout(() => pushSync(true), 1500);
}
async function pullSync() {
  try {
    const r = await fetch('https://danmu.nging.kdns.fr/sync/' + ensureSyncCode());
    if (!r.ok) return;
    const d = await r.json();
    if (!d || (!d.list && !d.progress)) return;
    const map = new Map();
    for (const x of [...(d.list || []), ...readJSON('agg_list', [])]) {
      if (!x || !x.name) continue;
      const prev = map.get(x.name);
      if (!prev || (x.ts || 0) > (prev.ts || 0)) map.set(x.name, x);
    }
    writeJSON('agg_list', [...map.values()].sort((a, b) => (b.ts || 0) - (a.ts || 0)).slice(0, 60));
    const lp = readJSON('agg_progress', {});
    const rp = d.progress || {};
    for (const k of Object.keys(rp)) {
      if (!lp[k] || (rp[k].ts || 0) > (lp[k].ts || 0)) lp[k] = rp[k];
    }
    writeJSON('agg_progress', lp);
  } catch (e) {}
}
function copySync() {
  const c = ensureSyncCode();
  navigator.clipboard.writeText(c).then(() => toast('同步码已复制：' + c), () => toast(c));
}
function changeSync() {
  const c = prompt('输入另一台设备的同步码（留空取消）');
  if (!c) return;
  const code = c.trim().replace(/[^A-Za-z0-9_-]/g, '').slice(0, 40);
  if (!code) return;
  SYNC_CODE = code;
  localStorage.setItem('agg_sync_code', code);
  pullSync().then(() => { renderList(); toast('已切换同步码并拉取数据'); });
}
const inList = name => readJSON('agg_list', []).some(x => x.name === name);
function toggleList(name) {
  const g = GROUPS.get(name) || { name };
  const list = readJSON('agg_list', []);
  const i = list.findIndex(x => x.name === name);
  if (i >= 0) list.splice(i, 1);
  else list.unshift({ name, pic: g.pic || '', year: g.year || '', remarks: g.remarks || '', ts: Date.now() });
  writeJSON('agg_list', list.slice(0, 60));
  scheduleSync();
  toast(i >= 0 ? '已从我的片单移除' : '已加入我的片单');
  if (location.hash.startsWith('#/detail/')) renderDetailView();
}
function saveProgress(rec) {
  const map = readJSON('agg_progress', {});
  map[rec.name] = rec;
  writeJSON('agg_progress', map);
  scheduleSync();
}
function progressList() {
  const map = readJSON('agg_progress', {});
  return Object.values(map).sort((a, b) => b.ts - a.ts).slice(0, 12);
}

/* shell */
function shell(inner, navOn) {
  if (ART && !location.hash.startsWith('#/play/')) {
    try { ART.destroy(false); } catch (e) {}
    ART = null; CUR_HLS = null;
  }
  view().innerHTML = inner;
  try {
    view().animate([{ opacity: 0, transform: 'translateY(6px)' }, { opacity: 1, transform: 'none' }],
      { duration: 280, easing: 'cubic-bezier(.22,.61,.36,1)' });
  } catch (e) {}
  document.querySelectorAll('.navlinks button').forEach(b => b.classList.toggle('on', b.dataset.nav === navOn));
  $('.nav').classList.toggle('solid', scrollY > 20 || navOn !== 'home');
  scrollTo(0, 0);
}
function navHTML() {
  return `<header class="nav">
    <a class="logo" href="#/">影视聚合</a>
    <div class="navlinks">
      <button data-nav="home" onclick="location.hash='#/'">首页</button>
      <button data-nav="cats" onclick="location.hash='#/cats'">分类</button>
      <button data-nav="direct" onclick="location.hash='#/direct'">4K</button>
      <button data-nav="list" onclick="location.hash='#/list'">我的片单</button>
      <button data-nav="sites" onclick="location.hash='#/sites'">站点</button>
      <button data-nav="status" onclick="location.hash='#/status'">状态</button>
    </div>
    <div class="navsearch lg">
      <input id="navq" placeholder="搜索电影、剧集" autocomplete="off">
      <button onclick="navSearch()" aria-label="搜索">
        <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
          <circle cx="11" cy="11" r="7"/><path d="M20 20l-3.5-3.5"/></svg>
      </button>
    </div>
  </header>`;
}
function navSearch() {
  const q = ($('#navq') && $('#navq').value || '').trim();
  if (q) location.hash = '#/search/' + encodeURIComponent(q);
}
document.addEventListener('keydown', e => {
  if (e.key === 'Enter' && document.activeElement && document.activeElement.id === 'navq') navSearch();
  if (e.key === 'Escape' && location.hash.startsWith('#/detail/')) history.back();
  if (!location.hash.startsWith('#/play/')) return;
  const t = e.target;
  if (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.tagName === 'SELECT' || t.isContentEditable)) return;
  const k = e.key.toLowerCase();
  if (k === 'n') { e.preventDefault(); jumpEp(EP + 1); }
  else if (k === 'p') { e.preventDefault(); jumpEp(EP - 1); }
  else if (k === 'e') { e.preventDefault(); nextSource(); }
  else if (k === 's') { e.preventDefault(); toggleSharpen(); }
});

/* 卡片 */
function cardHTML(g, opts = {}) {
  const nsrc = (g.sources && g.sources.length) || 1;
  const prog = opts.progress;
  return `<div class="card" style="--i:${Math.min(opts.i || 0, 12)}" onclick="openDetail('${enc(g.name)}')">
    <img loading="lazy" referrerpolicy="no-referrer" data-art="${esc(g.name)}" src="${esc(imgUrl(g.pic))}" alt=""
      onload="this.classList.add('loaded')" onerror="this.style.opacity=.15">
    ${g.remarks ? `<span class="cbadge">${esc(g.remarks)}</span>` : ''}
    ${nsrc > 1 ? `<span class="csrc">${nsrc} 源</span>` : ''}
    ${g.rating ? `<span class="crating">★ ${esc(g.rating)}</span>` : ''}
    <div class="ctitle">${esc(g.name)}</div>
    <div class="cinfo">
      <div class="cname">${esc(g.name)}</div>
      <div class="cmeta">${esc([g.year, g.remarks].filter(Boolean).join(' · '))}</div>
      <div class="cbtns">
        <i class="play">▶</i>
        <i onclick="event.stopPropagation();toggleList('${enc(g.name)}')">${inList(g.name) ? '✓' : '+'}</i>
      </div>
    </div>
    ${prog ? `<div class="cprog"><b style="width:${Math.min(100, Math.round((prog.time / (prog.dur || 1)) * 100))}%"></b></div>` : ''}
  </div>`;
}
function railHTML(title, hint, inner) {
  if (!inner) return '';
  return `<div class="row"><div class="rowhead"><h2>${esc(title)}</h2><span>${esc(hint || '')}</span></div>
    <div class="rail">${inner}</div></div>`;
}

/* 首页 */
let rowObs = null;
function observeRows() {
  const rows = document.querySelectorAll('.row:not(.in)');
  if (!('IntersectionObserver' in window)) { rows.forEach(r => r.classList.add('in')); return; }
  if (!rowObs) rowObs = new IntersectionObserver(es => es.forEach(e => {
    if (e.isIntersecting) { e.target.classList.add('in'); rowObs.unobserve(e.target); }
  }), { threshold: .08 });
  rows.forEach(r => rowObs.observe(r));
}

async function fetchHot() {
  const key = 'agg_hot_v1';
  try { const c = JSON.parse(localStorage.getItem(key) || 'null'); if (c && Date.now() - c.t < 30 * 60 * 1000) return c.items; } catch (e) {}
  try {
    const txt = await px('https://m.douban.com/rexxar/api/v2/subject_collection/tv_hot/items?start=0&count=20', 20000);
    const d = JSON.parse(txt);
    const items = (d.subject_collection_items || []).map(x => ({
      name: x.title,
      pic: x.pic && (x.pic.large || x.pic.normal),
      year: x.year || '',
      rating: x.rating && x.rating.value,
      subtitle: x.card_subtitle || '',
      content: x.comment || ''
    })).filter(x => x.name && x.pic);
    if (items.length) localStorage.setItem(key, JSON.stringify({ t: Date.now(), items }));
    return items;
  } catch (e) { return []; }
}

const CAT_ALIASES = {
  '电影': ['电影'], '电视剧': ['连续剧', '电视剧'], '动漫': ['动漫', '动画'], '综艺': ['综艺'],
  '动作片': ['动作片'], '喜剧片': ['喜剧片'], '爱情片': ['爱情片'], '科幻片': ['科幻片'],
  '恐怖片': ['恐怖片'], '剧情片': ['剧情片'], '战争片': ['战争片'], '纪录片': ['纪录片'],
  '国产剧': ['国产剧'], '港台剧': ['港台剧'], '日韩剧': ['日韩剧'], '欧美剧': ['欧美剧']
};
const CAT_GROUPS = [
  ['主分类', ['电影', '电视剧', '动漫', '综艺']],
  ['电影类型', ['动作片', '喜剧片', '爱情片', '科幻片', '恐怖片', '剧情片', '战争片', '纪录片']],
  ['剧集类型', ['国产剧', '港台剧', '日韩剧', '欧美剧']]
];
let CLASS_MAP = null, CAT_PAGE = 1, CAT_NAME = '';
const catCache = new Map();
async function loadClassMap() {
  if (CLASS_MAP) return CLASS_MAP;
  const map = {};
  await Promise.all(['mdzy', 'zy360', 'hongniu'].map(async key => {
    const src = SOURCES.find(x => x.key === key);
    if (!src) return;
    try {
      const sep = src.api.includes('?') ? '&' : '?';
      const d = JSON.parse(await px(src.api + sep + 'ac=list', 15000));
      map[key] = { types: d.class || [], byName: {} };
      for (const c of d.class || []) map[key].byName[c.type_name] = c.type_id;
    } catch (e) {}
  }));
  CLASS_MAP = map;
  return map;
}
async function fetchCategory(name, page) {
  const ck = name + '|' + page;
  if (catCache.has(ck)) return catCache.get(ck);
  const map = await loadClassMap();
  const aliases = CAT_ALIASES[name] || [name];
  const rows = await Promise.all(Object.keys(map).map(async key => {
    const src = SOURCES.find(x => x.key === key);
    if (!src) return { s: null, items: [] };
    const info = map[key];
    const tid = aliases.map(a => info.byName[a]).find(x => x != null);
    if (tid == null) return { s: src, items: [] };
    const sep = src.api.includes('?') ? '&' : '?';
    const children = (info.types || []).filter(c => c.type_pid === tid).map(c => c.type_id);
    const ids = (children.length ? children : [tid]).slice(0, 5);
    const lists = await Promise.all(ids.map(async id => {
      try {
        const d = JSON.parse(await px(src.api + sep + 'ac=videolist&t=' + id + '&pg=' + page, 20000));
        return d.list || [];
      } catch (e) { return []; }
    }));
    return { s: src, items: lists.flat() };
  }));
  const m = new Map();
  for (const r of rows) {
    if (!r.s) continue;
    for (const it of r.items) {
      const k = norm(it.vod_name); if (!k) continue;
      let g = m.get(k);
      if (!g) {
        g = { key: k, name: it.vod_name, year: it.vod_year || '', remarks: it.vod_remarks || '',
              area: it.vod_area || '', content: it.vod_content || '', pics: [], sources: [] };
        m.set(k, g);
      }
      if (!g.content && it.vod_content) g.content = it.vod_content;
      if (!g.area && it.vod_area) g.area = it.vod_area;
      if (!g.year && it.vod_year) g.year = it.vod_year;
      if (it.vod_pic) g.pics.push({ key: r.s.key, url: it.vod_pic });
      g.sources.push({ key: r.s.key, name: r.s.name, item: it });
    }
  }
  const groups = [...m.values()];
  for (const g of groups) { g.pic = pickPic(g.pics); GROUPS.set(g.name, g); }
  groups.sort((a, b) => (b.sources.length - a.sources.length) || a.name.localeCompare(b.name, 'zh'));
  catCache.set(ck, groups);
  return groups;
}

async function renderHome() {
  shell(navHTML() + `<div class="billboard"><div class="bbbg" id="bbbg"></div><div class="bbgrad"></div>
      <div class="bbinner" id="bbinner"><div class="loading"><span class="spinner"></span>正在准备今日片单…</div></div>
    </div><div class="rows" id="rows"></div>`, 'home');

  const first = SOURCES[0];
  const hot = await fetchHot().catch(() => []);
  let hero = null;
  if (hot.length) {
    const h = hot[0];
    hero = { name: h.name, pic: h.pic, year: h.year || '', remarks: '', content: h.content || '',
             subtitle: h.subtitle || '', rating: h.rating, sources: [] };
    try {
      const gs = await searchAll(h.name, { sources: [first] });
      if (gs[0]) hero = Object.assign({}, gs[0], {
        pic: h.pic || gs[0].pic, rating: h.rating,
        content: gs[0].content || h.content, subtitle: h.subtitle || ''
      });
    } catch (e) {}
  }
  if (!hero) hero = { name: '怪奇物语', year: '2016', area: '美国', remarks: '全五季', pic: '', sources: [], content: '' };

  const hq = await tvArt(hero.name).catch(() => '');
  const heroPic = hero.pic || hq;
  $('#bbbg').style.backgroundImage = heroPic ? `url("${esc(imgUrl(heroPic, 1280))}")` : 'linear-gradient(120deg,#232323,#141414)';
  $('#bbinner').innerHTML = `
    <div class="bbtext">
      <div class="bbtag"><b>豆瓣热门</b> 实时剧集榜单</div>
      <h1>${esc(hero.name)}</h1>
      <div class="bbmeta">
        ${hero.rating ? `<span class="score">★ ${esc(hero.rating)}</span>` : `<span class="score">豆瓣热门</span>`}
        ${hero.year ? `<span>${esc(hero.year)}</span>` : ''}
        ${hero.area ? `<span>${esc(hero.area)}</span>` : ''}
        ${hero.remarks ? `<span>${esc(hero.remarks)}</span>` : ''}
      </div>
      <p class="bbdesc">${esc(strip(hero.content) || hero.subtitle || '豆瓣实时热门，点开自动搜索片源。')}</p>
      <div class="bbactions">
        <button class="btn white" onclick="openDetail('${enc(hero.name)}')">▶ 播放</button>
        <button class="btn gray" onclick="openDetail('${enc(hero.name)}')">ⓘ 更多信息</button>
      </div>
    </div>
    ${heroPic ? `<div class="bbposterwrap lg"><img class="bbposter" src="${esc(imgUrl(heroPic, 600))}" alt="" onerror="this.parentElement.style.display='none'"></div>` : ''}`;

  const rowsEl = $('#rows');
  rowsEl.insertAdjacentHTML('beforeend', `<div class="rowblock"><div class="rowhead"><h2>分类浏览</h2><span>不知道看什么就从这里进</span></div>
    <div class="chips">${['电影', '电视剧', '动漫', '综艺', '动作片', '喜剧片', '科幻片', '国产剧', '欧美剧'].map(c =>
      `<button onclick="location.hash='#/cat/${encodeURIComponent(c)}'">${c}</button>`).join('')}</div></div>`);
  const prog = progressList();
  if (prog.length) {
    rowsEl.insertAdjacentHTML('beforeend', railHTML('继续观看', '接着上次的进度', prog.map(p =>
      `<div class="card" onclick="resumePlay('${enc(p.name)}','${esc(p.sourceKey || '')}',${p.epIdx || 0})">
        <img loading="lazy" referrerpolicy="no-referrer" src="${esc(imgUrl(p.pic))}" alt="" onload="this.classList.add('loaded')" onerror="this.style.opacity=.15">
        <div class="cinfo"><div class="cname">${esc(p.name)}</div>
          <div class="cmeta">${esc(p.remarks || '')}</div>
          <div class="cbtns"><i class="play">▶</i></div></div>
        <div class="cprog"><b style="width:${Math.min(100, Math.round((p.time / (p.dur || 1)) * 100))}%"></b></div>
      </div>`).join('')));
  }

  const my = readJSON('agg_list', []);
  if (my.length) rowsEl.insertAdjacentHTML('beforeend', railHTML('我的片单', '你收藏的片子', my.map((g, i) => cardHTML(g, { i })).join('')));

  if (hot.length) {
    rowsEl.insertAdjacentHTML('beforeend', railHTML('豆瓣热门剧集', '实时榜单 · 点击自动搜源', hot.slice(0, 10).map((h, i) =>
      `<div class="rank" onclick="openDetail('${enc(h.name)}')"><div class="num">${i + 1}</div>${cardHTML(h, { i })}</div>`).join('')));
  }

  const latest = await latestList(first, 18);
  if (latest.length) rowsEl.insertAdjacentHTML('beforeend', railHTML('最新上线', first.name, latest.map((g, i) => cardHTML(g, { i })).join('')));

  enrichArt(view(), 16);
  observeRows();
  setTimeout(() => {
    document.querySelectorAll('.row:not(.in)').forEach(r => {
      const b = r.getBoundingClientRect();
      if (b.top < innerHeight && b.bottom > 0) r.classList.add('in');
    });
  }, 1500);
}

async function renderSearch(q) {
  shell(navHTML() + `<div class="page"><div class="pagehead"><h1>“${esc(q)}” 的搜索结果</h1>
    <p id="sstats">正在同时搜索 ${SOURCES.length} 个源…</p></div>
    <div id="sgrid"><div class="loading"><span class="spinner"></span>搜索中…</div></div></div>`, '');
  const gs = await searchAll(q);
  $('#sstats').textContent = `共 ${gs.length} 部作品，来自 ${new Set(gs.flatMap(g => g.sources.map(s => s.key))).size} 个源`;
  if (!gs.length) {
    $('#sgrid').innerHTML = `<div class="empty">没搜到 <b>${esc(q)}</b>。换个片名，或去「站点」里直接打开某个站。</div>`;
    return;
  }
  $('#sgrid').innerHTML = `<div class="grid">${gs.map((g, i) => cardHTML(g, { i })).join('')}</div>`;
  enrichArt(view(), 10);
}

/* 我的片单 */
function renderList() {
  const my = readJSON('agg_list', []);
  ensureSyncCode();
  shell(navHTML() + `<div class="page"><div class="pagehead"><h1>我的片单</h1><p>${my.length} 部</p></div>
    <div class="syncbar"><span>同步码</span><b>${esc(SYNC_CODE)}</b>
      <button onclick="copySync()">复制</button>
      <button onclick="changeSync()">换设备</button>
      <span style="opacity:.7">片单和进度会自动同步</span></div>
    ${my.length ? `<div class="grid">${my.map((g, i) => cardHTML(g, { i })).join('')}</div>` : '<div class="empty">还没有收藏。在片子上点「+」加入。</div>'}</div>`, 'list');
  enrichArt(view(), 10);
}

/* 详情 */
function fmtBw(bw) { return bw ? (bw / 1e6).toFixed(1) + ' Mbps' : '码率未知'; }
function qualityScore(i, g) {
  const q = QUALITY.get(g.key + '|' + g.sources[i].key);
  if (!q) return -1;
  return (q.bw || 0) + (q.h || 0) * 1000;
}
async function probeSource(src, item) {
  const eps = parseEps(item.vod_play_url);
  if (!eps.length) return null;
  const url = mediaUrl(eps[0].url, src);
  if (!/^https?:/i.test(url)) return null;
  const read = async u => {
    const r = await fetch(u, { mode: 'cors' });
    if (!r.ok) throw new Error('http ' + r.status);
    return (await r.text()).slice(0, 30000);
  };
  let t;
  try { t = await read(url); } catch (e) { try { t = await read(PROXIES[0](url)); } catch (e2) { return null; } }
  const bws = [...t.matchAll(/BANDWIDTH=(\d+)/g)].map(m => +m[1]);
  const res = [...t.matchAll(/RESOLUTION=(\d+)x(\d+)/g)].map(m => ({ w: +m[1], h: +m[2] }));
  const best = res.sort((a, b) => b.h - a.h)[0] || null;
  return { bw: bws.length ? Math.max(...bws) : 0, w: best ? best.w : 0, h: best ? best.h : 0 };
}
async function probeAllSources(g) {
  if (g._probed) return;
  g._probed = true;
  const idx = g.sources.map((s, i) => i);
  for (let i = 0; i < idx.length; i += 4) {
    await Promise.all(idx.slice(i, i + 4).map(async j => {
      const src = g.sources[j];
      const q = await probeSource(src, src.item);
      if (q) QUALITY.set(g.key + '|' + src.key, q);
    }));
  }
  if (CUR === g && location.hash.startsWith('#/detail/')) renderDetailView();
}

async function renderDetail(name) {
  shell(navHTML() + `<div class="page"><div class="loading"><span class="spinner"></span>正在加载 ${esc(name)}…</div></div>`, '');
  const gs = await searchAll(name);
  const g = gs.find(x => x.key === norm(name)) || gs[0];
  if (!g) { view().innerHTML = navHTML() + `<div class="page"><div class="empty">没找到 <b>${esc(name)}</b> 的片源。</div></div>`; return; }
  CUR = g; CURSRC = 0;
  renderDetailView();
  probeAllSources(g);
  const art = await tvArt(g.name).catch(() => '');
  if (art) {
    const p = $('.dposter'), b = $('.dherobg');
    if (p) p.src = art;
    if (b) b.style.backgroundImage = `url("${art}")`;
  }
}
function renderDetailView() {
  const g = CUR, src = g.sources[CURSRC];
  const eps = parseEps(src.item.vod_play_url);
  view().innerHTML = navHTML() + `
  <div class="dmodal">
    <button class="dclose" onclick="history.back()">×</button>
    <div class="dhero"><div class="dherobg" style="background-image:url('${esc(imgUrl(g.pic, 1280))}')"></div><div class="dherograd"></div></div>
    <div class="dbody">
      <div class="dposterwrap lg"><img class="dposter" referrerpolicy="no-referrer" src="${esc(imgUrl(g.pic, 600))}" alt="" onerror="this.style.opacity=.15"></div>
      <div class="dinfo">
        <h1>${esc(g.name)}</h1>
        <div class="dmeta">
          ${g.year ? `<span class="tag">${esc(g.year)}</span>` : ''}
          ${g.area ? `<span class="tag">${esc(g.area)}</span>` : ''}
          ${g.remarks ? `<span class="tag">${esc(g.remarks)}</span>` : ''}
          <span class="score">${g.sources.length} 个源可播</span>
        </div>
        <div class="dactions">
          <button class="btn white" onclick="playFromDetail(0)">▶ 播放</button>
          <button class="btn gray" onclick="toggleList('${enc(g.name)}')">${inList(g.name) ? '✓ 已在片单' : '+ 我的片单'}</button>
        </div>
        <p class="ddesc">${esc(strip(g.content) || '暂无简介。')}</p>
        <div class="blockhead"><h3>播放源</h3><span class="hint">${g._probed ? '按实测码率排序' : '正在检测各源码率…'}</span></div>
        <div class="srctabs">${g.sources.map((s, i) => i)
          .sort((a, b) => qualityScore(b, g) - qualityScore(a, g))
          .map(i => {
            const s = g.sources[i], q = QUALITY.get(g.key + '|' + s.key);
            return `<button class="${i === CURSRC ? 'on' : ''}" onclick="switchSrc(${i})">${esc(s.name)}` +
              (q ? `<span class="q ${q.bw >= 4000000 ? 'hot' : ''}">${q.h ? q.h + 'p' : ''}${q.bw ? ' · ' + fmtBw(q.bw) : ''}</span>` : '') +
              `<span style="opacity:.6">${parseEps(s.item.vod_play_url).length}</span></button>`;
          }).join('')}</div>
        <div class="blockhead"><h3>选集</h3><span class="hint">点集数直接播放</span></div>
        <div class="epgrid">${eps.map((e, i) => `<button onclick="playFromDetail(${i})">${esc(e.name)}</button>`).join('') || '<div class="empty">这个源暂无剧集</div>'}</div>
      </div>
    </div>
  </div>`;
}
function switchSrc(i) { CURSRC = i; renderDetailView(); }
function playFromDetail(epIdx) {
  const g = CUR, s = g.sources[CURSRC];
  location.hash = `#/play/${encodeURIComponent(g.name)}/${s.key}/${epIdx}`;
}
function openDetail(name) {
  let n = name;
  try { if (/%[0-9A-Fa-f]{2}/.test(n)) n = decodeURIComponent(n); } catch (e) {}
  location.hash = '#/detail/' + encodeURIComponent(n);
}
function resumePlay(name, srcKey, epIdx) {
  let n = name;
  try { if (/%[0-9A-Fa-f]{2}/.test(n)) n = decodeURIComponent(n); } catch (e) {}
  location.hash = `#/play/${encodeURIComponent(n)}/${srcKey || ''}/${epIdx || 0}`;
}

/* 播放器 */
async function renderPlay(name, srcKey, epIdx) {
  shell(navHTML() + `<div class="playerpage"><div class="loading"><span class="spinner"></span>准备播放…</div></div>`, '');
  const gs = await searchAll(name);
  const g = gs.find(x => x.key === norm(name)) || gs[0];
  if (!g) { view().innerHTML = navHTML() + `<div class="page"><div class="empty">片源不存在。</div></div>`; return; }
  let si = g.sources.findIndex(s => s.key === srcKey);
  if (si < 0) si = 0;
  CUR = g; CURSRC = si;
  renderPlayerView(+epIdx || 0);
}
const probeCache = new Map();
async function fetchTextSafe(u) {
  try { const r = await fetch(u, { mode: 'cors' }); if (r.ok) return await r.text(); } catch (e) {}
  return await px(u, 12000);
}
async function probeStream(url) {
  if (probeCache.has(url)) return probeCache.get(url);
  let ok = false;
  try {
    let text = await fetchTextSafe(url);
    if (!text.includes('#EXTM3U')) { probeCache.set(url, false); return false; }
    let base = url;
    if (text.includes('#EXT-X-STREAM-INF')) {
      const lines = text.split('\n').filter(l => l && !l.startsWith('#'));
      if (!lines.length) { probeCache.set(url, false); return false; }
      base = new URL(lines[0].trim(), url).href;
      text = await fetchTextSafe(base);
    }
    const segs = text.split('\n').filter(l => l && !l.startsWith('#'));
    if (!segs.length) { probeCache.set(url, false); return false; }
    const su = new URL(segs[0].trim(), base).href;
    const c = new AbortController();
    const t = setTimeout(() => c.abort(), 7000);
    const r = await fetch(su, { signal: c.signal, mode: 'cors' });
    clearTimeout(t);
    ok = r.ok || r.status === 206;
    try { r.body && r.body.cancel(); } catch (e) {}
  } catch (e) { ok = false; }
  probeCache.set(url, ok);
  return ok;
}

function renderPlayerView(idx) {
  AUTO_RETRIED = false;
  const g = CUR, s = g.sources[CURSRC];
  const eps = parseEps(s.item.vod_play_url);
  if (!eps.length) { toast('这个源没有可播地址'); return; }
  EP = Math.max(0, Math.min(idx, eps.length - 1));
  const ep = eps[EP];
  CUREP = ep;
  const url = mediaUrl(ep.url, s);
  DM_KEY = 'agg_dm:' + g.name + '|' + ep.name;
  DM = readJSON(DM_KEY, []);
  DM_OFF = +(localStorage.getItem('agg_dm_off:' + g.name) || 0);
  DM_ON = localStorage.getItem('agg_dm_on') !== '0';
  REMOTE_DM = [];
  const dmToken = ++DM_TOKEN;

  view().innerHTML = navHTML() + `
  <div class="playerpage">
    <div class="phead">
      <button class="pback" onclick="history.back()" aria-label="返回">
        <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M15 18l-6-6 6-6"/></svg>
      </button>
      <div><h1>${esc(g.name)}</h1><p>${esc(ep.name)} · ${esc(s.name)} · 第 ${EP + 1}/${eps.length} 集</p></div>
    </div>
    <div class="stage"><div id="art" class="artplayer-app"></div><div class="qbadge" id="qbadge">检测中…</div></div>
    <div class="pnote" id="pnote"></div>
    <div class="pbar lg">
      <span class="pline">线路</span>
      <button class="pbtn ${FORCE_PROXY ? '' : 'on'}" onclick="setRoute('auto')">自动</button>
      <button class="pbtn ${FORCE_PROXY ? 'on' : ''}" onclick="setRoute('proxy')">代理</button>
      <button class="pbtn" onclick="nextSource()">换源</button>
      <button class="pbtn" onclick="retryPlay()">重试</button>
      <button class="pbtn" onclick="copyUrl()">复制地址</button>
      <button class="pbtn" onclick="exportM3U()">导出 .m3u</button>
      <button class="pbtn ${SHARPEN ? 'on' : ''}" id="sharpbtn" onclick="toggleSharpen()">增强</button>
    </div>
    <div class="dmbar lg">
      <span>弹幕</span>
      <button class="pbtn ${DM_ON ? 'on' : ''}" id="dmtoggle" onclick="toggleDM()">${DM_ON ? '开' : '关'}</button>
      <span>偏移</span>
      <select id="dmoff" onchange="setDmOffset(this.value)">
        ${[-30,-20,-10,-5,0,5,10,20,30].map(v => `<option value="${v}" ${v === DM_OFF ? 'selected' : ''}>${v > 0 ? '+' + v : v}s</option>`).join('')}
      </select>
      <button class="pbtn" onclick="retryOnlineDm()">重新匹配</button>
      <button class="pbtn" onclick="openDmFilter()">过滤</button>
      <button class="pbtn" onclick="exportDM()">导出</button>
      <button class="pbtn" onclick="importDM()">导入</button>
      <span id="dmcount">在线 0 · 本地 ${DM.length}</span>
      <span id="dmstatus"></span>
    </div>
    <div class="punder">
      <div class="main">
        <div class="blockhead"><h3>选集</h3><span class="hint">${esc(s.name)}</span></div>
        <div class="eplist">${eps.map((e, i) => `<button class="${i === EP ? 'on' : ''}" onclick="jumpEp(${i})">${esc(e.name)}</button>`).join('')}</div>
        <div class="blockhead" style="margin-top:22px"><h3>换源</h3><span class="hint">同一个片子，换个线路</span></div>
        <div class="srctabs small">${g.sources.map((x, i) =>
          `<button class="${i === CURSRC ? 'on' : ''}" onclick="switchSrcPlay(${i})">${esc(x.name)}</button>`).join('')}</div>
      </div>
      <div class="side"><h3>简介</h3><p>${esc(strip(g.content) || '暂无简介。')}</p></div>
    </div>
  </div>`;

  saveProgress({ name: g.name, pic: g.pic, remarks: ep.name, sourceKey: s.key, epIdx: EP, time: 0, dur: 1, ts: Date.now() });
  probeStream(url).then(ok => {
    if (CUR !== g || CUREP !== ep) return;
    if (!ok && g.sources.length > 1 && SRC_TRIES < 3) {
      SRC_TRIES++; SRC_TRY_TS = Date.now();
      toast('当前源分片不可用，自动换源');
      nextSource();
      return;
    }
    mountArt(url);
    loadOnlineDanmaku(g.name, ep.name, dmToken);
  });
}

function makeLoader(forceProxy) {
  const Base = Hls.DefaultConfig.loader;
  return class extends Base {
    load(context, config, callbacks) {
      const via = u => PROXIES[0](u);
      const attempt = (url, retried) => {
        const ctx = Object.assign({}, context, { url });
        super.load(ctx, config, {
          onSuccess: (resp, stats, c, xhr) => callbacks.onSuccess(resp, stats, c || ctx, xhr),
          onProgress: callbacks.onProgress,
          onAbort: callbacks.onAbort,
          onTimeout: (e, c) => { if (!retried) return attempt(via(context.url), true); callbacks.onTimeout(e, c || ctx); },
          onError: (e, c) => { if (!retried) return attempt(via(context.url), true); callbacks.onError(e, c || ctx); }
        });
      };
      attempt(forceProxy ? via(context.url) : context.url, forceProxy || context.url.startsWith('http://'));
    }
  };
}

function epNo(name) {
  const t = String(name);
  let m = t.match(/第\s*(\d+)\s*[集话話期]/); if (m) return +m[1];
  m = t.match(/[Ee][Pp]?\s*(\d+)/); if (m) return +m[1];
  return 0;
}
function seasonNo(title) {
  const m = String(title).match(/第\s*([一二三四五六七八九十\d]+)\s*季/);
  if (!m) return 1;
  const s = m[1];
  if (/^\d+$/.test(s)) return +s;
  const map = { '一': 1, '二': 2, '三': 3, '四': 4, '五': 5, '六': 6, '七': 7, '八': 8, '九': 9, '十': 10 };
  if (s === '十') return 10;
  if (s.length === 2 && s[0] === '十') return 10 + (map[s[1]] || 0);
  if (s.length === 2 && s[1] === '十') return (map[s[0]] || 1) * 10;
  return map[s] || 1;
}
function baseTitle(t) { return String(t).replace(/[：:].*$/, '').trim() || String(t); }
function buildFileName(title, epName, year) {
  const n = epNo(epName);
  if (!n) return baseTitle(title) + (year ? '.' + year : '');
  const season = seasonNo(title);
  return `${baseTitle(title)}.S${String(season).padStart(2, '0')}E${String(n).padStart(2, '0')}.1080p`;
}
function parseComments(list) {
  const out = [];
  for (const c of list || []) {
    const p = String(c.p || '').split(',');
    const t = parseFloat(p[0]);
    if (!c.m || !isFinite(t)) continue;
    const mode = +p[1] || 1;
    const ci = parseInt(p[2] || '16777215', 10);
    const color = '#' + (isFinite(ci) ? ci : 16777215).toString(16).padStart(6, '0');
    out.push({ time: t, text: String(c.m).slice(0, 80), color, mode: mode === 5 ? 1 : mode === 4 ? 2 : 0, size: 25 });
  }
  return out;
}
function allDm() {
  return [...REMOTE_DM, ...DM].map(d => ({ ...d, time: d.time + DM_OFF }));
}
function updateDmCount() {
  const el = $('#dmcount');
  if (el) el.textContent = `在线 ${REMOTE_DM.length} · 本地 ${DM.length}`;
}
function setDmStatus(msg) {
  const el = $('#dmstatus');
  if (el) el.textContent = msg;
}
function reloadDm() {
  const p = ART && ART.plugins && ART.plugins.artplayerPluginDanmuku;
  if (p && p.load) { try { p.load(allDm()); } catch (e) {} }
  updateDmCount();
}
function scoreMatch(m, title) {
  let s = 0;
  const t = norm(m.animeTitle || ''), b = norm(baseTitle(title));
  if (t.includes(b)) s += 60;
  const type = (m.typeDescription || '') + (m.type || '');
  if (type.includes('电视剧')) s += 40;
  if (type.includes('电影')) s += 35;
  if (type.includes('动画') || type.includes('动漫')) s -= 50;
  if (m.shift === 0) s += 5;
  return s;
}
async function loadOnlineDanmaku(title, epName, token) {
  const key = title + '|' + epName;
  setDmStatus('在线弹幕匹配中…');
  if (dmCache.has(key)) {
    if (token === DM_TOKEN) { REMOTE_DM = dmCache.get(key); reloadDm(); setDmStatus('在线 ' + REMOTE_DM.length + ' 条（缓存）'); }
    return;
  }
  const fn = buildFileName(title, epName, CUR && CUR.year);
  const sleep = ms => new Promise(r => setTimeout(r, ms));
  let arr = [], hit = null;
  for (let round = 0; round < 4 && !arr.length; round++) {
    if (token !== DM_TOKEN) return;
    try {
      const r = await fetch(DM_API + '/api/v2/match', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ fileName: fn })
      });
      if (!r.ok) throw new Error('match ' + r.status);
      const d = await r.json();
      const cands = (d.matches || []).slice().sort((a, b) => scoreMatch(b, title) - scoreMatch(a, title)).slice(0, 2);
      for (const m of cands) {
        try {
          const r2 = await fetch(DM_API + '/api/v2/comment/' + m.episodeId + '?format=json');
          if (!r2.ok) continue;
          const d2 = await r2.json();
          const tmp = parseComments(d2.comments || []);
          if (tmp.length) { arr = tmp; hit = m; break; }
        } catch (e) { /* next */ }
      }
      if (!arr.length) setDmStatus('在线弹幕匹配中… 第 ' + (round + 2) + ' 次');
    } catch (e) {
      if (round === 3) { setDmStatus('在线弹幕获取失败'); return; }
    }
    if (!arr.length) await sleep(600);
  }
  if (token !== DM_TOKEN) return;
  if (!arr.length) { REMOTE_DM = []; reloadDm(); setDmStatus('这一集没找到在线弹幕'); return; }
  dmCache.set(key, arr);
  REMOTE_DM = arr; reloadDm();
  setDmStatus('在线 ' + arr.length + ' 条 · ' + (hit.animeTitle || ''));
}

function retryOnlineDm() {
  if (!CUR || !CUREP) return;
  dmCache.delete(CUR.name + '|' + CUREP.name);
  const t = ++DM_TOKEN;
  loadOnlineDanmaku(CUR.name, CUREP.name, t);
}

function updateQBadge() {
  const v = document.querySelector('#art video');
  const el = $('#qbadge');
  if (!v || !el) return;
  const w = v.videoWidth, h = v.videoHeight;
  let bw = 0;
  if (CUR_HLS && CUR_HLS.levels && CUR_HLS.levels.length) {
    const lv = CUR_HLS.levels[CUR_HLS.currentLevel >= 0 ? CUR_HLS.currentLevel : 0];
    if (lv && lv.bitrate) bw = lv.bitrate;
  }
  el.textContent = (w ? w + '×' + h : '—') + ' · ' + (bw ? fmtBw(bw) : '码率未知');
}

function mountArt(url) {
  setPNote('');
  const el = $('#art');
  if (!el) return;
  if (ART) { try { ART.destroy(false); } catch (e) {} ART = null; }
  if (!window.Artplayer) {
    el.innerHTML = '<div style="display:grid;place-items:center;height:100%;color:#b3b3b3;font-size:13px">播放器脚本未加载，刷新重试</div>';
    return;
  }
  if (url.startsWith('http://')) {
    el.innerHTML = '<div style="display:grid;place-items:center;height:100%;color:#b3b3b3;font-size:13px;text-align:center;padding:20px">该地址是 http，浏览器会拦截混合内容。<br>请用「复制地址」丢给 mpv / VLC。</div>';
    return;
  }
  const plugins = [];
  if (window.artplayerPluginDanmuku) {
    plugins.push(artplayerPluginDanmuku({
      danmuku: allDm(),
      speed: 5, opacity: 1, fontSize: 25, color: '#fff', mode: 0, margin: [10, '25%'],
      antiOverlap: true, visible: DM_ON, emitter: true, maxLength: 80, lockTime: 3,
      filter: d => !dmBlocked(d.text),
      beforeEmit: d => {
        DM.push({ time: d.time, text: d.text, color: d.color, mode: d.mode, size: d.size });
        writeJSON(DM_KEY, DM);
        updateDmCount();
        return true;
      }
    }));
  }
  ART = new Artplayer({
    container: el, url, type: 'm3u8', autoplay: true, theme: '#e50914', volume: .7,
    loader: makeLoader(FORCE_PROXY),
    setting: true, playbackRate: true, aspectRatio: true, fullscreen: true, fullscreenWeb: true,
    miniProgressBar: true, autoOrientation: true, pip: true, hotkey: true, lock: true,
    fastForward: true, autoPlayback: true, moreVideoAttr: { playsInline: true },
    plugins,
    customType: {
      m3u8(video, u, art) {
        if (!(window.Hls && Hls.isSupported())) {
          if (video.canPlayType('application/vnd.apple.mpegurl')) { video.src = u; }
          else toast('浏览器不支持 HLS');
          return;
        }
        let tries = 0;
        const attach = (isRetry) => {
          if (!video.isConnected) { setTimeout(start, 150); return; }
          if (video.__hls) { try { video.__hls.destroy(); } catch (e) {} video.__hls = null; }
          video.removeAttribute('src');
          try { video.load(); } catch (e) {}
          const h = new Hls({ maxBufferLength: 40, capLevelToPlayerSize: false });
          CUR_HLS = h; video.__hls = h;
          h.loadSource(u); h.attachMedia(video);
          video.play().catch(() => {});
          h.on(Hls.Events.MANIFEST_PARSED, () => {
            if (h.levels && h.levels.length > 1) h.currentLevel = h.levels.length - 1;
            updateQBadge();
            setTimeout(() => { try { art.play(); } catch (e) {} video.play().catch(() => {}); }, 60);
            if (!isRetry) {
              setTimeout(() => {
                if (video.isConnected && video.buffered.length === 0 && tries < 2) {
                  tries++;
                  attach(true);
                }
              }, 1500);
            }
          });
          h.on(Hls.Events.LEVEL_SWITCHED, updateQBadge);
          h.on(Hls.Events.ERROR, (_, d) => {
            if (!d.fatal) return;
            const isFrag = /frag/i.test(d.details || '');
            if (!isFrag && !FORCE_PROXY && !AUTO_RETRIED && !PROXY_BROKEN) {
              AUTO_RETRIED = true;
              toast('直连失败，自动切代理重试');
              setTimeout(() => { FORCE_PROXY = true; mountArt(u); }, 400);
              return;
            }
            if (FORCE_PROXY) PROXY_BROKEN = true;
            if (Date.now() - SRC_TRY_TS > 20000) SRC_TRIES = 0;
            if (SRC_TRIES < 3) {
              SRC_TRIES++; SRC_TRY_TS = Date.now();
              toast('当前源分片失败，自动换源');
              setTimeout(() => nextSource(), 400);
              return;
            }
            setPNote('这个源加载失败（' + (d.details || 'error') + '），点「换源」或「重试」');
            toast('播放失败：' + (d.details || 'error'));
          });
          art.on('destroy', () => { if (CUR_HLS === h) CUR_HLS = null; try { h.destroy(); } catch (e) {} });
        };
        setTimeout(() => attach(false), 400);
      }
    },
    controls: [{
      name: 'next', position: 'right', html: '<span style="font-size:12px;padding:0 6px">下一集</span>',
      tooltip: '下一集', click: () => jumpEp(EP + 1)
    }]
  });
  ART.on('video:loadedmetadata', () => { updateQBadge(); const v = document.querySelector('#art video'); if (v) v.classList.toggle('sharpen', SHARPEN); });
  setTimeout(() => { const v = document.querySelector('#art video'); if (v) v.classList.toggle('sharpen', SHARPEN); }, 400);
  setTimeout(updateQBadge, 1200);
  setTimeout(() => {
    const v = document.querySelector('#art video');
    if (v && v.readyState === 0 && !v.paused) setPNote('加载超时：这个源可能挂了，点「换源」或「重试」');
  }, 15000);
  ART.on('video:ended', () => jumpEp(EP + 1));
  ART.on('video:error', () => toast('视频加载失败，试试换源'));
  let lastSave = 0;
  ART.on('video:timeupdate', () => {
    if (!CUR || !CUREP) return;
    const t = ART.currentTime, d = ART.duration;
    if (!d || !isFinite(d)) return;
    const now = Date.now();
    if (now - lastSave < 4000) return;
    lastSave = now;
    saveProgress({ name: CUR.name, pic: CUR.pic, remarks: CUREP.name, sourceKey: CUR.sources[CURSRC].key,
      epIdx: EP, time: t, dur: d, ts: Date.now() });
  });
}

/* 弹幕过滤 / 画质增强 / 外部播放 */
function dmBlocked(text) {
  if (!DM_FILTER.words.length) return false;
  for (const w of DM_FILTER.words) {
    if (!w) continue;
    if (DM_FILTER.regex) {
      try { if (new RegExp(w).test(text)) return true; } catch (e) {}
    } else if (text.includes(w)) return true;
  }
  return false;
}
function openDmFilter() {
  let el = document.getElementById('dmfilter');
  if (!el) {
    el = document.createElement('div');
    el.id = 'dmfilter';
    el.className = 'fmodal';
    el.innerHTML = `<div class="fsheet">
      <h3>弹幕过滤</h3>
      <p>每行一个词，命中就屏蔽。勾选正则可写 \\d+ 之类。</p>
      <textarea id="dmwords" rows="6" placeholder="剧透&#10;广告&#10;前面的别走"></textarea>
      <label><input type="checkbox" id="dmregex"> 按正则匹配</label>
      <div class="factions"><button onclick="closeDmFilter()">取消</button><button class="primary" onclick="saveDmFilter()">保存</button></div>
    </div>`;
    el.addEventListener('click', e => { if (e.target === el) closeDmFilter(); });
    document.body.appendChild(el);
  }
  document.getElementById('dmwords').value = DM_FILTER.words.join('\n');
  document.getElementById('dmregex').checked = !!DM_FILTER.regex;
  el.classList.add('show');
}
function closeDmFilter() {
  const el = document.getElementById('dmfilter');
  if (el) el.classList.remove('show');
}
function saveDmFilter() {
  const words = document.getElementById('dmwords').value.split('\n').map(x => x.trim()).filter(Boolean);
  DM_FILTER = { words, regex: document.getElementById('dmregex').checked };
  localStorage.setItem('agg_dm_filter', JSON.stringify(DM_FILTER));
  closeDmFilter();
  reloadDm();
  toast('过滤规则已保存，共 ' + words.length + ' 条');
}
function toggleSharpen() {
  SHARPEN = !SHARPEN;
  try { sessionStorage.setItem('agg_sharpen', SHARPEN ? '1' : '0'); } catch (e) {}
  const v = document.querySelector('#art video');
  if (v) v.classList.toggle('sharpen', SHARPEN);
  const b = document.getElementById('sharpbtn');
  if (b) b.classList.toggle('on', SHARPEN);
  toast(SHARPEN ? '已开启锐化（低码率源可试）' : '已关闭锐化');
}
function exportM3U() {
  if (!CUR || !CUREP) return;
  const s = CUR.sources[CURSRC], eps = parseEps(s.item.vod_play_url);
  const url = mediaUrl(eps[EP].url, s);
  const body = '#EXTM3U\n#EXTINF:-1,' + CUR.name + ' ' + eps[EP].name + '\n' + url + '\n';
  const blob = new Blob([body], { type: 'audio/x-mpegurl' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = CUR.name + '-' + eps[EP].name + '.m3u';
  a.click(); URL.revokeObjectURL(a.href);
  toast('播放列表已导出，双击用 VLC / mpv 打开');
}

/* 弹幕 */
function toggleDM() {
  DM_ON = !DM_ON;
  localStorage.setItem('agg_dm_on', DM_ON ? '1' : '0');
  const p = ART && ART.plugins && ART.plugins.artplayerPluginDanmuku;
  if (p) { try { DM_ON ? p.show() : p.hide(); } catch (e) {} }
  const b = $('#dmtoggle');
  if (b) { b.textContent = DM_ON ? '开' : '关'; b.classList.toggle('on', DM_ON); }
}
function setDmOffset(v) {
  DM_OFF = +v;
  if (CUR) localStorage.setItem('agg_dm_off:' + CUR.name, String(DM_OFF));
  const p = ART && ART.plugins && ART.plugins.artplayerPluginDanmuku;
  if (p && p.load) { try { p.load(allDm()); } catch (e) {} }
}
function exportDM() {
  const blob = new Blob([JSON.stringify(DM, null, 1)], { type: 'application/json' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = (CUR ? CUR.name : 'danmaku') + '.json';
  a.click(); URL.revokeObjectURL(a.href);
  toast('已导出 ' + DM.length + ' 条');
}
function importDM() {
  const inp = document.createElement('input');
  inp.type = 'file'; inp.accept = '.json,application/json';
  inp.onchange = async () => {
    const f = inp.files[0]; if (!f) return;
    try {
      const arr = JSON.parse(await f.text());
      if (!Array.isArray(arr)) throw new Error('not array');
      const seen = new Set(DM.map(d => d.time + '|' + d.text));
      for (const d of arr) {
        if (!d || typeof d.text !== 'string' || typeof d.time !== 'number') continue;
        const k = d.time + '|' + d.text;
        if (seen.has(k)) continue;
        seen.add(k); DM.push(d);
      }
      DM.sort((a, b) => a.time - b.time);
      writeJSON(DM_KEY, DM);
      const p = ART && ART.plugins && ART.plugins.artplayerPluginDanmuku;
      if (p && p.load) { try { p.load(DM.map(d => ({ ...d, time: d.time + DM_OFF }))); } catch (e) {} }
      const c = $('#dmcount'); if (c) c.textContent = DM.length + ' 条';
      toast('导入完成，共 ' + DM.length + ' 条');
    } catch (e) { toast('导入失败：不是合法的弹幕 JSON'); }
  };
  inp.click();
}

/* 播放器操作 */
function setRoute(mode) {
  FORCE_PROXY = mode === 'proxy';
  AUTO_RETRIED = false;
  SRC_TRIES = 0;
  renderPlayerView(EP);
}
function nextSource() {
  if (!CUR || !CUR.sources || CUR.sources.length < 2) { toast('没有其他源'); return; }
  CURSRC = (CURSRC + 1) % CUR.sources.length;
  const eps = parseEps(CUR.sources[CURSRC].item.vod_play_url);
  renderPlayerView(Math.min(EP, Math.max(0, eps.length - 1)));
}
function setPNote(msg) {
  const el = document.getElementById('pnote');
  if (el) el.textContent = msg || '';
}
function retryPlay() { AUTO_RETRIED = false; SRC_TRIES = 0; renderPlayerView(EP); }
function copyUrl() {
  const s = CUR.sources[CURSRC], eps = parseEps(s.item.vod_play_url);
  navigator.clipboard.writeText(mediaUrl(eps[EP].url, s)).then(() => toast('地址已复制'), () => toast('复制失败'));
}
function jumpEp(i) {
  SRC_TRIES = 0;
  const s = CUR.sources[CURSRC], eps = parseEps(s.item.vod_play_url);
  if (i < 0 || i >= eps.length) { toast('已经是最后一集'); return; }
  history.replaceState(null, '', `#/play/${encodeURIComponent(CUR.name)}/${s.key}/${i}`);
  renderPlayerView(i);
}
function switchSrcPlay(i) {
  SRC_TRIES = 0;
  CURSRC = i;
  const s = CUR.sources[i], eps = parseEps(s.item.vod_play_url);
  renderPlayerView(Math.min(EP, Math.max(0, eps.length - 1)));
}

function renderCats() {
  shell(navHTML() + `<div class="page"><div class="pagehead"><h1>分类浏览</h1><p>按类型挑，点进去都是能播的源</p></div>
    ${CAT_GROUPS.map(([title, cats]) => `<div class="blockhead"><h3>${title}</h3></div>
      <div class="chips" style="margin-bottom:24px">${cats.map(c =>
        `<button onclick="location.hash='#/cat/${encodeURIComponent(c)}'">${c}</button>`).join('')}</div>`).join('')}
    </div>`, 'cats');
}
async function renderCat(name, page) {
  CAT_NAME = name;
  CAT_PAGE = page || 1;
  shell(navHTML() + `<div class="page"><div class="pagehead"><h1>${esc(name)}</h1>
    <p id="cstats">正在加载第 ${CAT_PAGE} 批…</p></div>
    <div id="cgrid"><div class="loading"><span class="spinner"></span>加载中…</div></div>
    <div style="display:flex;justify-content:center;margin-top:26px">
      <button class="btn gray" onclick="moreCat()">换一批</button>
    </div></div>`, 'cats');
  const gs = await fetchCategory(name, CAT_PAGE);
  $('#cstats').textContent = `${gs.length} 部 · 第 ${CAT_PAGE} 批 · 来自 ${new Set(gs.flatMap(g => g.sources.map(s => s.key))).size} 个源`;
  $('#cgrid').innerHTML = gs.length
    ? `<div class="grid">${gs.slice(0, 60).map((g, i) => cardHTML(g, { i })).join('')}</div>`
    : `<div class="empty">这个分类暂时没有数据，换一个试试。</div>`;
  enrichArt(view(), 10);
}
function moreCat() { renderCat(CAT_NAME, CAT_PAGE + 1); }

function renderDirect() {
  const last = readJSON('agg_4k_links', []);
  shell(navHTML() + `<div class="page"><div class="pagehead"><h1>4K 直链</h1>
    <p>支持有 CORS 的 m3u8 直链；追影的 4K 分片是 IP 绑定 + 无 CORS，站内播不了，请用本机 mpv/VLC</p></div>
    <div class="syncbar" style="display:block">
      <div style="margin-bottom:10px;color:var(--muted);font-size:12.5px">
        书签代码在 <b>D:\\purge\\zhuiying-bookmarklet.txt</b>，复制后新建书签，网址填这段代码。
      </div>
      <div style="display:flex;gap:8px;flex-wrap:wrap">
        <input id="m3u8in" placeholder="粘贴 m3u8 地址" style="flex:1;min-width:260px;background:#111;border:1px solid var(--line);color:#fff;border-radius:8px;padding:9px 12px;outline:none">
        <button class="pbtn on" onclick="play4kInput()">播放</button>
      </div>
    </div>
    ${last.length ? `<div class="blockhead"><h3>最近</h3></div><div class="chips">${last.map(u =>
      `<button onclick="location.hash='#/play4k/${encodeURIComponent(u)}'">${esc(u.slice(-48))}</button>`).join('')}</div>` : ''}
  </div>`, 'direct');
}
function play4kInput() {
  const u = (document.getElementById('m3u8in').value || '').trim();
  if (!/^https?:\/\//i.test(u)) { toast('请粘贴 http(s) m3u8 地址'); return; }
  const list = readJSON('agg_4k_links', []);
  if (!list.includes(u)) { list.unshift(u); writeJSON('agg_4k_links', list.slice(0, 20)); }
  location.hash = '#/play4k/' + encodeURIComponent(u);
}
function copyUrlText(u) {
  let t = u;
  try { t = decodeURIComponent(u); } catch (e) {}
  navigator.clipboard.writeText(t).then(() => toast('地址已复制'), () => toast('复制失败'));
}
function renderPlay4k(u) {
  shell(navHTML() + `<div class="playerpage">
    <div class="phead"><button class="pback" onclick="history.back()">‹</button>
      <div><h1>4K 直链</h1><p>${esc(u.slice(0, 90))}</p></div></div>
    <div class="stage"><div id="art" class="artplayer-app"></div><div class="qbadge" id="qbadge">4K</div></div>
    <div class="pbar lg">
      <button class="pbtn" onclick="copyUrlText('${enc(u)}')">复制地址</button>
      <button class="pbtn" onclick="location.hash='#/direct'">换一个</button>
    </div></div>`, 'direct');
  const proxied = 'https://danmu.nging.kdns.fr/zy/m3u8?url=' + encodeURIComponent(u);
  mountArt(proxied);
}

/* 站点 / 状态 */
function statusRank(st) {
  if (!st) return 3;
  return st.status === 'ok' ? 0 : st.status === 'restricted' ? 1 : 2;
}
function sortByHealth(list, getSt) {
  return [...list].sort((a, b) => {
    const sa = getSt(a), sb = getSt(b);
    const ra = statusRank(sa), rb = statusRank(sb);
    if (ra !== rb) return ra - rb;
    return (sa ? sa.ms : 999999) - (sb ? sb.ms : 999999);
  });
}

function renderSites() {
  const base = SITES.filter(s => s.category === 'online_video' || s.category === 'video_app');
  const getSt = s => STATUS && (STATUS.sites || []).find(x => x.id === s.id);
  const list = sortByHealth(base, getSt);
  shell(navHTML() + `<div class="page"><div class="pagehead"><h1>在线影视</h1>
    <p>${list.length} 个站点 · 可访问优先，按延迟从低到高</p></div>
    <div class="grid" style="grid-template-columns:repeat(auto-fill,minmax(260px,1fr))">
    ${list.map(s => {
      const st = getSt(s);
      return `<div class="scard" onclick="window.open('${esc(s.url)}','_blank','noopener')">
        <div class="nm"><span class="dot ${st ? dotCls(st.status) : 'unk'}"></span>${esc(s.name)}</div>
        <div class="sm">${esc(s.summary || '')}</div>
        <div class="ft">${st ? st.ms + ' ms · ' + esc(st.status) : '未检测'}</div>
      </div>`;
    }).join('')}</div></div>`, 'sites');
}
function renderStatus() {
  if (!STATUS) { shell(navHTML() + `<div class="page"><div class="empty">还没有检测数据。</div></div>`, 'status'); return; }
  const s = STATUS.summary || {};
  const t = new Date(STATUS.generated_at).toLocaleString('zh-CN', { hour12: false });
  shell(navHTML() + `<div class="page">
    <div class="pagehead"><h1>状态看板</h1><p>最后检测 ${esc(t)} · 每 10 分钟自动刷新</p></div>
    <div class="statgrid">
      <div class="stat ok"><div class="n">${s.sites_ok || 0}<span style="font-size:15px;color:var(--muted)">/${s.sites_total || 0}</span></div><div class="l">站点可访问</div></div>
      <div class="stat red"><div class="n">${s.sources_ok || 0}<span style="font-size:15px;color:var(--muted)">/${s.sources_total || 0}</span></div><div class="l">采集源可用</div></div>
      <div class="stat"><div class="n">${s.sources_1080 || 0}</div><div class="l">1080p 以上</div></div>
      <div class="stat"><div class="n">${s.sites_down || 0}</div><div class="l">站点不可达</div></div>
    </div>
    <div class="blockhead"><h3>采集源</h3></div>
    <div class="tblwrap"><table><thead><tr><th>状态</th><th>名称</th><th>接口</th><th>结果</th><th>画质</th><th>延迟</th></tr></thead><tbody>
      ${sortByHealth(STATUS.sources || [], x => x).map(x => `<tr>
        <td><span class="dot ${dotCls(x.status)}"></span>${esc(x.status)}</td>
        <td class="nm">${esc(x.name)}</td><td class="mono">${esc(x.api)}</td>
        <td>${x.count || 0}</td><td>${esc(x.res || '-')}</td><td>${x.ms} ms</td></tr>`).join('')}
    </tbody></table></div>
    <div class="blockhead"><h3>站点</h3></div>
    <div class="tblwrap"><table><thead><tr><th>状态</th><th>名称</th><th>地址</th><th>HTTP</th><th>延迟</th></tr></thead><tbody>
      ${sortByHealth(STATUS.sites || [], x => x).map(x => `<tr>
        <td><span class="dot ${dotCls(x.status)}"></span>${esc(x.status)}</td>
        <td class="nm">${esc(x.name)}</td><td class="mono">${esc(x.url)}</td>
        <td>${esc(String(x.http || ''))}</td><td>${x.ms} ms</td></tr>`).join('')}
    </tbody></table></div></div>`, 'status');
}

/* 启动 / 路由 */
async function boot() {
  const [a, b] = await Promise.all([
    fetch('data/sources.json').then(r => r.json()).catch(() => []),
    fetch('data/sites.json').then(r => r.json()).catch(() => [])
  ]);
  SOURCES = a; SITES = b;
  try { STATUS = await fetch('status.json?t=' + Date.now()).then(r => r.json()); } catch (e) { STATUS = null; }
  if (window.Hyalite) {
    try { Hyalite.watch(document.body, '.lg', { bevel: 18, thickness: 30, blur: 1.2, dispersion: 1.2, shade: .38, rim: 1.5, edge: .35, light: -140 }); } catch (e) {}
  }
  await pullSync();
  window.addEventListener('hashchange', route);
  window.addEventListener('scroll', () => {
    const nav = $('.nav');
    if (nav) nav.classList.toggle('solid', scrollY > 20 || (location.hash !== '' && location.hash !== '#/'));
  }, { passive: true });
  route();
}
async function route() {
  const h = location.hash.replace(/^#/, '') || '/';
  const p = h.split('/').filter(Boolean).map(decodeURIComponent);
  const go = () => {
    if (!p.length) return renderHome();
    if (p[0] === 'search' && p[1]) return renderSearch(p[1]);
    if (p[0] === 'detail' && p[1]) return renderDetail(p[1]);
    if (p[0] === 'play' && p[1]) return renderPlay(p[1], p[2] || '', +(p[3] || 0));
    if (p[0] === 'list') return renderList();
    if (p[0] === 'cats') return renderCats();
    if (p[0] === 'direct') return renderDirect();
    if (p[0] === 'play4k' && p[1]) return renderPlay4k(p[1]);
    if (p[0] === 'cat' && p[1]) return renderCat(p[1], +(p[2] || 1));
    if (p[0] === 'sites') return renderSites();
    if (p[0] === 'status') return renderStatus();
    return renderHome();
  };
  await go();
}
boot();
