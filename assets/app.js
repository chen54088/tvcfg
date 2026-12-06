/* 影视聚合 · 前端 */
const PROXIES = [
  u => 'https://libretv-6mu.pages.dev/proxy/' + encodeURIComponent(u),
  u => 'https://api.allorigins.win/raw?url=' + encodeURIComponent(u)
];
const $ = s => document.querySelector(s);
const view = () => $('#view');

let SOURCES = [], SITES = [], STATUS = null;
let ART = null, EP = 0, CUR = null, CURSRC = 0;
let FORCE_PROXY = localStorage.getItem('agg_proxy') === '1';
let AUTO_RETRIED = false;
const cache = new Map();

const enc = s => encodeURIComponent(String(s)).replace(/'/g, '%27');
const esc = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const strip = s => String(s || '').replace(/<[^>]+>/g, '').replace(/&nbsp;/g, ' ').trim();
const norm = s => String(s || '').toLowerCase().replace(/[\s·:：,，.。!！?？'"“”‘’\-—_()（）\[\]【】]/g, '');
const pic = u => {
  if (!u) return '';
  u = String(u).trim();
  if (u.startsWith('//')) u = 'https:' + u;
  if (u.startsWith('http://')) return PROXIES[0](u);
  return u;
};
const dotCls = s => s === 'ok' ? 'ok' : s === 'restricted' ? 'warn' : s === 'down' ? 'bad' : 'unk';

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
  if (!el) { el = document.createElement('div'); el.className = 'toast'; document.body.appendChild(el); }
  el.textContent = msg; el.classList.add('show');
  clearTimeout(el._t); el._t = setTimeout(() => el.classList.remove('show'), 2200);
}

/* ---------------- robust hls loaders ---------------- */
function makeLoader(forceProxy) {
  const Base = Hls.DefaultConfig.loader;
  return class extends Base {
    load(context, config, callbacks) {
      const self = this;
      const via = u => PROXIES[0](u);
      const firstUrl = forceProxy ? via(context.url) : context.url;
      const attempt = (url, retried) => {
        const ctx = Object.assign({}, context, { url });
        super.load(ctx, config, {
          onSuccess: (resp, stats, c, xhr) => callbacks.onSuccess(resp, stats, c || ctx, xhr),
          onProgress: callbacks.onProgress,
          onAbort: callbacks.onAbort,
          onTimeout: (e, c) => {
            if (!retried) return attempt(via(context.url), true);
            callbacks.onTimeout(e, c || ctx);
          },
          onError: (e, c) => {
            if (!retried) return attempt(via(context.url), true);
            callbacks.onError(e, c || ctx);
          }
        });
      };
      attempt(firstUrl, forceProxy || context.url.startsWith('http://'));
    }
  };
}

/* ---------------- data ---------------- */
async function boot() {
  const [a, b] = await Promise.all([
    fetch('data/sources.json').then(r => r.json()).catch(() => []),
    fetch('data/sites.json').then(r => r.json()).catch(() => [])
  ]);
  SOURCES = a; SITES = b;
  try { STATUS = await fetch('status.json?t=' + Date.now()).then(r => r.json()); } catch (e) { STATUS = null; }
  window.addEventListener('hashchange', route);
  window.addEventListener('scroll', () => {
    const nav = $('.nav'); if (nav) nav.classList.toggle('solid', scrollY > 30);
  }, { passive: true });
  route();
}

async function searchAll(q, opts = {}) {
  const ck = q + '|' + (opts.sources ? opts.sources.map(s => s.key).join(',') : 'all');
  const hit = cache.get(ck);
  if (hit && Date.now() - hit.t < 10 * 60 * 1000) return hit.groups;
  const srcs = opts.sources || SOURCES;
  const rows = await Promise.all(srcs.map(async s => {
    const sep = s.api.includes('?') ? '&' : '?';
    const url = s.api + sep + 'ac=videolist&wd=' + encodeURIComponent(q);
    const t0 = performance.now();
    try {
      const d = JSON.parse(await px(url));
      return { s, items: (d.list || []), ms: Math.round(performance.now() - t0) };
    } catch (e) { return { s, items: [], ms: Math.round(performance.now() - t0) }; }
  }));
  const map = new Map();
  for (const r of rows) {
    for (const it of r.items) {
      const k = norm(it.vod_name);
      if (!k) continue;
      let g = map.get(k);
      if (!g) {
        g = { key: k, name: it.vod_name, pic: it.vod_pic || '', year: it.vod_year || '',
              remarks: it.vod_remarks || '', area: it.vod_area || '', content: it.vod_content || '',
              sources: [] };
        map.set(k, g);
      }
      if (!g.pic && it.vod_pic) g.pic = it.vod_pic;
      if (!g.content && it.vod_content) g.content = it.vod_content;
      if (!g.area && it.vod_area) g.area = it.vod_area;
      if (!g.year && it.vod_year) g.year = it.vod_year;
      g.sources.push({ key: r.s.key, name: r.s.name, item: it, ms: r.ms });
    }
  }
  const groups = [...map.values()].sort((a, b) =>
    (b.sources.length - a.sources.length) || a.name.localeCompare(b.name, 'zh'));
  cache.set(ck, { t: Date.now(), groups });
  return groups;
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
function historyList() {
  try { return JSON.parse(localStorage.getItem('agg_history') || '[]'); } catch (e) { return []; }
}
function saveHistory(rec) {
  const list = historyList().filter(x => x.name !== rec.name);
  list.unshift(rec);
  localStorage.setItem('agg_history', JSON.stringify(list.slice(0, 12)));
}

/* ---------------- shell ---------------- */
function shell(inner, navOn) {
  view().innerHTML = inner;
  document.querySelectorAll('.navlinks button').forEach(b => b.classList.toggle('on', b.dataset.nav === navOn));
  $('.nav').classList.toggle('solid', scrollY > 30 || navOn !== 'home');
  scrollTo(0, 0);
}
function navHTML() {
  return `<header class="nav">
    <a class="logo" href="#/">影视<b>聚合</b><i></i></a>
    <div class="navlinks">
      <button data-nav="home" onclick="location.hash='#/'">首页</button>
      <button data-nav="sites" onclick="location.hash='#/sites'">站点</button>
      <button data-nav="status" onclick="location.hash='#/status'">状态</button>
    </div>
    <div class="navsearch">
      <input id="navq" placeholder="搜索电影、剧集、演员" autocomplete="off">
      <button onclick="navSearch()" aria-label="搜索">
        <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
          <circle cx="11" cy="11" r="7"/><path d="M20 20l-3.5-3.5"/></svg>
      </button>
    </div>
  </header>`;
}
function navSearch() {
  const q = ($('#navq') && $('#navq').value || '').trim();
  if (!q) return;
  location.hash = '#/search/' + encodeURIComponent(q);
}
document.addEventListener('keydown', e => {
  if (e.key === 'Enter' && document.activeElement && document.activeElement.id === 'navq') navSearch();
  if (e.key === 'Escape') { if (location.hash.startsWith('#/play/')) history.back(); }
});

/* ---------------- home ---------------- */
async function renderHome() {
  shell(navHTML() + `<div class="hero"><div class="hero-bg" id="herobg"></div>
      <div class="hero-inner" id="heroin"><div class="loading"><span class="spinner"></span>正在准备今日片单…</div></div></div>
    <div class="rows" id="rows"></div>`, 'home');

  const hist = historyList();
  const rowsEl = $('#rows');

  const keywords = ['怪奇物语', '最后生还者', '权力的游戏', '绝命毒师', '黑袍纠察队', '老友记'];
  const first = SOURCES[0];

  let hero = null, picks = [];
  try {
    const gs = await searchAll('怪奇物语', { sources: [first] });
    hero = gs[0] || null;
  } catch (e) {}
  if (!hero) {
    hero = { name: '怪奇物语', remarks: '全五季', year: '2016', area: '美国',
             content: '印第安纳州霍金斯镇，一个男孩在骑车回家的路上凭空消失。他的朋友、家人和当地警察开始寻找答案，却被卷入了秘密实验、超自然力量和一个小女孩的谜团。',
             pic: '', sources: [] };
  }

  searchAll(hero.name).then(all => {
    const full = all.find(x => x.key === norm(hero.name));
    const el = $('#herosrc');
    if (full && el && full.sources.length > 1) el.textContent = full.sources.length + ' 个源';
  }).catch(() => {});
  $('#herobg').style.backgroundImage = hero.pic ? `url("${pic(hero.pic)}")` : 'linear-gradient(120deg,#1a1f2e,#0b0d12)';
  $('#heroin').innerHTML = `
    <div class="kicker">本周精选</div>
    <h1>${esc(hero.name)}</h1>
    <div class="metaline">
      ${hero.year ? `<span>${esc(hero.year)}</span>` : ''}
      ${hero.area ? `<span>${esc(hero.area)}</span>` : ''}
      <span>${esc(hero.remarks || '')}</span>
      <span class="score" id="herosrc">${hero.sources.length > 1 ? hero.sources.length + ' 个源' : ''}</span>
    </div>
    <p class="desc">${esc(strip(hero.content) || '多源聚合，点开即播。')}</p>
    <div class="actions">
      <button class="btn primary" onclick="openDetail('${enc(hero.name)}')">
        <svg width="15" height="15" viewBox="0 0 24 24" fill="currentColor"><path d="M8 5v14l11-7z"/></svg>立即播放</button>
      <button class="btn ghost" onclick="openDetail('${enc(hero.name)}')">查看详情</button>
    </div>`;

  if (hist.length) {
    rowsEl.insertAdjacentHTML('beforeend', rowBlock('继续观看', '最近播放', hist.map(h => cardHTML(h.name, h.pic, h.remarks || '', 0, h.name)).join('')));
  }

  rowsEl.insertAdjacentHTML('beforeend', `<div class="rowblock"><div class="rowhead"><h2>热门搜索</h2><span>点一下直接搜</span></div>
    <div class="chips">${keywords.map(k => `<button onclick="location.hash='#/search/${enc(k)}'">${esc(k)}</button>`).join('')}</div></div>`);

  const latest = await latestList(first);
  if (latest.length) rowsEl.insertAdjacentHTML('beforeend', rowBlock('最新上线', first.name, latest.map(g => cardHTML(g.name, g.pic, g.remarks, 1, g.name)).join('')));

  const picked = await Promise.all(keywords.slice(0, 4).map(k => searchAll(k, { sources: [first] }).catch(() => [])));
  const seen = new Set(); picks = [];
  for (const arr of picked) for (const g of arr) {
    if (seen.has(g.key)) continue; seen.add(g.key); picks.push(g);
  }
  if (picks.length) rowsEl.insertAdjacentHTML('beforeend', rowBlock('美剧精选', '人工挑的，都是能直接看的', picks.slice(0, 24).map(g => cardHTML(g.name, g.pic, g.remarks, g.sources.length, g.name)).join('')));
}

async function latestList(src, n = 18) {
  const sep = src.api.includes('?') ? '&' : '?';
  try {
    const d = JSON.parse(await px(src.api + sep + 'ac=videolist&pg=1'));
    return (d.list || []).slice(0, n).map(it => ({
      name: it.vod_name, pic: it.vod_pic || '', remarks: it.vod_remarks || '', key: norm(it.vod_name), sources: [1]
    }));
  } catch (e) { return []; }
}

function rowBlock(title, hint, cards) {
  if (!cards) return '';
  return `<div class="rowblock"><div class="rowhead"><h2>${esc(title)}</h2><span>${esc(hint || '')}</span></div><div class="pgrid">${cards}</div></div>`;
}
function cardHTML(name, poster, remarks, nsrc, searchName) {
  const src = nsrc > 1 ? `<span class="psrc">${nsrc} 源</span>` : '';
  return `<div class="pcard" onclick="openDetail('${enc(searchName || name)}')">
    ${poster ? `<img loading="lazy" referrerpolicy="no-referrer" src="${esc(pic(poster))}" alt="" onerror="this.style.display='none'">` : ''}
    ${remarks ? `<span class="pbadge">${esc(remarks)}</span>` : ''}${src}
    <div class="playic"><i></i></div>
    <div class="pname">${esc(name)}</div></div>`;
}

/* ---------------- search ---------------- */
async function renderSearch(q) {
  shell(navHTML() + `<div class="page"><div class="pagehead"><h1>“${esc(q)}” 的搜索结果</h1>
    <p id="sstats">正在同时搜索 ${SOURCES.length} 个源…</p></div>
    <div id="sgrid"><div class="loading"><span class="spinner"></span>搜索中…</div></div></div>`, '');
  const gs = await searchAll(q);
  const total = gs.reduce((n, g) => n + g.sources.length, 0);
  $('#sstats').textContent = `共 ${gs.length} 部作品，来自 ${new Set(gs.flatMap(g => g.sources.map(s => s.key))).size} 个源`;
  if (!gs.length) {
    $('#sgrid').innerHTML = `<div class="empty">没搜到 <b>${esc(q)}</b>。换个片名，或去「站点」里直接打开某个站看看。</div>`;
    return;
  }
  $('#sgrid').innerHTML = `<div class="pgrid">${gs.map(g =>
    cardHTML(g.name, g.pic, g.remarks, g.sources.length, g.name)).join('')}</div>`;
}

/* ---------------- detail ---------------- */
async function renderDetail(name) {
  shell(navHTML() + `<div class="page"><div class="loading"><span class="spinner"></span>正在加载 ${esc(name)}…</div></div>`, '');
  const gs = await searchAll(name);
  let g = gs.find(x => x.key === norm(name)) || gs[0];
  if (!g) {
    view().innerHTML = navHTML() + `<div class="page"><div class="empty">没找到 <b>${esc(name)}</b> 的片源。</div></div>`;
    return;
  }
  CUR = g; CURSRC = 0;
  renderDetailView();
}

function renderDetailView() {
  const g = CUR, src = g.sources[CURSRC];
  const eps = parseEps(src.item.vod_play_url);
  view().innerHTML = navHTML() + `
  <div class="detail">
    <div class="dback" style="background-image:url('${esc(pic(g.pic))}')"></div>
    <div class="dwrap">
      <img class="dposter" referrerpolicy="no-referrer" src="${esc(pic(g.pic))}" alt="" onerror="this.style.opacity=0">
      <div class="dinfo">
        <h1>${esc(g.name)}</h1>
        <div class="dmeta">
          ${g.year ? `<span class="tag">${esc(g.year)}</span>` : ''}
          ${g.area ? `<span class="tag">${esc(g.area)}</span>` : ''}
          ${g.remarks ? `<span class="tag">${esc(g.remarks)}</span>` : ''}
          <span class="score">${g.sources.length} 个源可播</span>
        </div>
        <p class="ddesc">${esc(strip(g.content) || '暂无简介。')}</p>
        <div class="dactions">
          <button class="btn primary" onclick="playFromDetail(0)">
            <svg width="15" height="15" viewBox="0 0 24 24" fill="currentColor"><path d="M8 5v14l11-7z"/></svg>播放第一集</button>
          <button class="btn ghost" onclick="location.hash='#/search/${enc(g.name)}'">换个源</button>
        </div>
        <div class="blockhead"><h3>播放源</h3><span class="hint">${src.name} · ${eps.length} 集</span></div>
        <div class="srctabs">${g.sources.map((s, i) =>
          `<button class="${i === CURSRC ? 'on' : ''}" onclick="switchSrc(${i})">${esc(s.name)}<span style="opacity:.6">${parseEps(s.item.vod_play_url).length}</span></button>`).join('')}</div>
        <div class="blockhead"><h3>选集</h3><span class="hint">点集数直接播放</span></div>
        <div class="epgrid">${eps.map((e, i) => `<button onclick="playFromDetail(${i})">${esc(e.name)}</button>`).join('') || '<div class="empty">这个源暂无剧集</div>'}</div>
      </div>
    </div>
  </div>`;
  $('.nav').classList.add('solid');
}
function switchSrc(i) { CURSRC = i; renderDetailView(); }
function playFromDetail(epIdx) {
  const g = CUR, s = g.sources[CURSRC];
  location.hash = `#/play/${encodeURIComponent(g.name)}/${s.key}/${epIdx}`;
}

/* ---------------- player ---------------- */
async function renderPlay(name, srcKey, epIdx) {
  shell(navHTML() + `<div class="playerpage"><div class="loading"><span class="spinner"></span>准备播放…</div></div>`, '');
  const gs = await searchAll(name);
  let g = gs.find(x => x.key === norm(name)) || gs[0];
  if (!g) { view().innerHTML = navHTML() + `<div class="page"><div class="empty">片源不存在。</div></div>`; return; }
  let si = g.sources.findIndex(s => s.key === srcKey);
  if (si < 0) si = 0;
  CUR = g; CURSRC = si;
  renderPlayerView(+epIdx || 0);
}

function renderPlayerView(idx) {
  AUTO_RETRIED = false;
  const g = CUR, s = g.sources[CURSRC];
  const eps = parseEps(s.item.vod_play_url);
  if (!eps.length) { toast('这个源没有可播地址'); return; }
  EP = Math.max(0, Math.min(idx, eps.length - 1));
  const ep = eps[EP];
  const url = mediaUrl(ep.url, s);

  view().innerHTML = navHTML() + `
  <div class="playerpage">
    <div class="phead">
      <button class="pback" onclick="history.back()" aria-label="返回">
        <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M15 18l-6-6 6-6"/></svg>
      </button>
      <div><h1>${esc(g.name)}</h1><p>${esc(ep.name)} · ${esc(s.name)} · 第 ${EP + 1}/${eps.length} 集</p></div>
    </div>
    <div class="stage"><div id="art" class="artplayer-app"></div></div>
    <div class="pbar">
      <span class="pline">线路</span>
      <button class="pbtn ${FORCE_PROXY ? '' : 'on'}" onclick="setRoute('auto')">自动</button>
      <button class="pbtn ${FORCE_PROXY ? 'on' : ''}" onclick="setRoute('proxy')">代理</button>
      <button class="pbtn" onclick="retryPlay()">重试</button>
      <button class="pbtn" onclick="copyUrl()">复制地址</button>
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

  saveHistory({ name: g.name, pic: g.pic, remarks: ep.name, sourceKey: s.key, epIdx: EP, url, ts: Date.now() });
  mountArt(url);
}

function mountArt(url) {
  const el = $('#art');
  if (!el) return;
  if (ART) { try { ART.destroy(false); } catch (e) {} ART = null; }
  if (url.startsWith('http://')) {
    el.innerHTML = '<div style="display:grid;place-items:center;height:100%;color:#98a0b3;font-size:13px;text-align:center;padding:20px">该地址是 http，浏览器会拦截混合内容。<br>请用下方「复制地址」丢给 mpv / VLC。</div>';
    return;
  }
  if (!window.Artplayer) {
    el.innerHTML = '<div style="display:grid;place-items:center;height:100%;color:#98a0b3;font-size:13px">播放器脚本未加载，刷新重试</div>';
    return;
  }
  ART = new Artplayer({
    container: el, url, type: 'm3u8', autoplay: true, theme: '#e8b563', volume: .7,
    loader: makeLoader(FORCE_PROXY),
    setting: true, playbackRate: true, aspectRatio: true, fullscreen: true, fullscreenWeb: true,
    miniProgressBar: true, autoOrientation: true, pip: true, hotkey: true, lock: true,
    fastForward: true, autoPlayback: true, moreVideoAttr: { playsInline: true },
    customType: {
      m3u8(video, u, art) {
        if (window.Hls && Hls.isSupported()) {
          const h = new Hls({ maxBufferLength: 40 });
          h.loadSource(u); h.attachMedia(video);
          h.on(Hls.Events.ERROR, (_, d) => {
            if (!d.fatal) return;
            if (!FORCE_PROXY && !AUTO_RETRIED) {
              AUTO_RETRIED = true;
              toast('直连失败，自动切代理重试');
              setTimeout(() => { FORCE_PROXY = true; mountArt(u); }, 400);
              return;
            }
            toast('播放失败：' + (d.details || 'error') + '，试试换源或重试');
          });
          art.on('destroy', () => h.destroy());
        } else if (video.canPlayType('application/vnd.apple.mpegurl')) {
          video.src = u;
        } else { toast('浏览器不支持 HLS'); }
      }
    },
    controls: [{
      name: 'next', position: 'right', html: '<span style="font-size:12px;padding:0 6px">下一集</span>',
      tooltip: '下一集', click: () => jumpEp(EP + 1)
    }]
  });
  ART.on('video:ended', () => jumpEp(EP + 1));
  ART.on('video:error', () => toast('视频加载失败，试试换源'));
}
function setRoute(mode) {
  FORCE_PROXY = mode === 'proxy';
  localStorage.setItem('agg_proxy', FORCE_PROXY ? '1' : '0');
  AUTO_RETRIED = false;
  renderPlayerView(EP);
}
function retryPlay() {
  AUTO_RETRIED = false;
  renderPlayerView(EP);
}
function copyUrl() {
  const g = CUR, s = g.sources[CURSRC];
  const eps = parseEps(s.item.vod_play_url);
  const url = mediaUrl(eps[EP].url, s);
  navigator.clipboard.writeText(url).then(() => toast('地址已复制'), () => toast(url));
}

function jumpEp(i) {
  const g = CUR, s = g.sources[CURSRC];
  const eps = parseEps(s.item.vod_play_url);
  if (i < 0 || i >= eps.length) { toast('已经是最后一集'); return; }
  const ep = eps[i];
  saveHistory({ name: g.name, pic: g.pic, remarks: ep.name, sourceKey: s.key, epIdx: i, url: mediaUrl(ep.url, s), ts: Date.now() });
  history.replaceState(null, '', `#/play/${encodeURIComponent(g.name)}/${s.key}/${i}`);
  renderPlayerView(i);
}
function switchSrcPlay(i) {
  const g = CUR;
  CURSRC = i;
  const s = g.sources[i], eps = parseEps(s.item.vod_play_url);
  renderPlayerView(Math.min(EP, Math.max(0, eps.length - 1)));
}

/* ---------------- sites / status ---------------- */
const CATS = { online_video: '在线影视', video_app: '影视 APP', tvbox_config: 'TVBox 配置', player: '播放器',
  open_source: '开源项目', cloud_search: '网盘搜索', magnet_search: '磁力搜索', subtitles: '字幕' };
function renderSites() {
  const list = SITES.filter(s => s.category === 'online_video' || s.category === 'video_app');
  shell(navHTML() + `<div class="page"><div class="pagehead"><h1>在线影视</h1>
    <p>${list.length} 个站点 · 状态来自最近一次自动检测</p></div>
    <div class="pgrid" style="grid-template-columns:repeat(auto-fill,minmax(250px,1fr))">
    ${list.map(s => {
      const st = STATUS && (STATUS.sites || []).find(x => x.id === s.id);
      return `<div class="pcard" style="aspect-ratio:auto;min-height:150px;padding:18px"
        onclick="window.open('${esc(s.url)}','_blank','noopener')">
        <div style="display:flex;align-items:center;gap:8px;font-weight:700;font-size:15px">
          <span class="dot ${st ? dotCls(st.status) : 'unk'}"></span>${esc(s.name)}</div>
        <div style="color:var(--muted);font-size:12.5px;margin-top:8px;line-height:1.6;display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden">${esc(s.summary || '')}</div>
        <div style="position:absolute;left:18px;bottom:14px;font-size:11.5px;color:var(--muted)">
          ${st ? st.ms + ' ms · ' + esc(st.status) : '未检测'}</div>
      </div>`;
    }).join('')}</div></div>`, 'sites');
}
function renderStatus() {
  if (!STATUS) {
    shell(navHTML() + `<div class="page"><div class="empty">还没有检测数据，等 Actions 跑完再来。</div></div>`, 'status');
    return;
  }
  const s = STATUS.summary || {};
  const t = new Date(STATUS.generated_at).toLocaleString('zh-CN', { hour12: false });
  shell(navHTML() + `<div class="page">
    <div class="pagehead"><h1>状态看板</h1><p>最后检测 ${esc(t)} · 每 30 分钟自动刷新</p></div>
    <div class="statgrid">
      <div class="stat ok"><div class="n">${s.sites_ok || 0}<span style="font-size:15px;color:var(--muted)">/${s.sites_total || 0}</span></div><div class="l">站点可访问</div></div>
      <div class="stat gold"><div class="n">${s.sources_ok || 0}<span style="font-size:15px;color:var(--muted)">/${s.sources_total || 0}</span></div><div class="l">采集源可用</div></div>
      <div class="stat"><div class="n">${s.sources_1080 || 0}</div><div class="l">1080p 以上</div></div>
      <div class="stat bad"><div class="n">${s.sites_down || 0}</div><div class="l">站点不可达</div></div>
    </div>
    <div class="blockhead"><h3>采集源</h3></div>
    <div class="tblwrap"><table><thead><tr><th>状态</th><th>名称</th><th>接口</th><th>结果</th><th>画质</th><th>延迟</th></tr></thead><tbody>
      ${(STATUS.sources || []).map(x => `<tr>
        <td><span class="dot ${dotCls(x.status)}"></span>${esc(x.status)}</td>
        <td class="nm">${esc(x.name)}</td><td class="mono">${esc(x.api)}</td>
        <td>${x.count || 0}</td><td>${esc(x.res || '-')}</td><td>${x.ms} ms</td></tr>`).join('')}
    </tbody></table></div>
    <div class="blockhead"><h3>站点</h3></div>
    <div class="tblwrap"><table><thead><tr><th>状态</th><th>名称</th><th>地址</th><th>HTTP</th><th>延迟</th></tr></thead><tbody>
      ${(STATUS.sites || []).map(x => `<tr>
        <td><span class="dot ${dotCls(x.status)}"></span>${esc(x.status)}</td>
        <td class="nm">${esc(x.name)}</td><td class="mono">${esc(x.url)}</td>
        <td>${esc(String(x.http || ''))}</td><td>${x.ms} ms</td></tr>`).join('')}
    </tbody></table></div></div>`, 'status');
}

/* ---------------- router ---------------- */
function openDetail(name) { location.hash = '#/detail/' + encodeURIComponent(name); }

async function route() {
  const h = location.hash.replace(/^#/, '') || '/';
  const p = h.split('/').filter(Boolean).map(decodeURIComponent);
  if (!p.length) return renderHome();
  if (p[0] === 'search' && p[1]) return renderSearch(p[1]);
  if (p[0] === 'detail' && p[1]) return renderDetail(p[1]);
  if (p[0] === 'play' && p[1]) return renderPlay(p[1], p[2] || '', +(p[3] || 0));
  if (p[0] === 'sites') return renderSites();
  if (p[0] === 'status') return renderStatus();
  return renderHome();
}

boot();
