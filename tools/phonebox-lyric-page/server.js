// 手机歌词框：给 PhoneBox 的 html 组件用的一页 + JSON。
// 歌词来源：优先网易云整首 LRC（能预排下一句），拿不到就用代理从 BrimDeck 抓到的时间轴（只会给到当前句）。
const http = require('http');
const https = require('https');
// 封面常常是播放器原始的 JPEG（QQ 音乐就是），node 自己不认，借 jpeg-js 取平均色；没装到也别让整页起不来
let jpeg = null;
try { jpeg = require('jpeg-js'); } catch (e) { /* 那就只能认 PNG 封面，字色退回默认青绿 */ }

const PORT = 8782;
const AGENT = 'http://127.0.0.1:8765';
const WIDGET = 'music/lyr';
// 微调：觉得手机上的歌词还是慢半拍就把它调大（毫秒），觉得抢拍就调成负数
const OFFSET_MS = 0;

function get(path) {
  return new Promise((resolve) => {
    const req = http.get(AGENT + path, (res) => {
      let body = '';
      res.setEncoding('utf8');
      res.on('data', (c) => { body += c; });
      res.on('end', () => {
        try { resolve(JSON.parse(body)); } catch (e) { resolve(null); }
      });
    });
    req.on('error', () => resolve(null));
    req.setTimeout(6000, () => { req.destroy(); resolve(null); });
  });
}

function httpJson(url, timeoutMs = 3500) {
  return new Promise((resolve) => {
    const req = https.get(url, {
      headers: { 'User-Agent': 'Mozilla/5.0', 'Referer': 'https://music.163.com/' },
      timeout: timeoutMs,
    }, (res) => {
      let body = '';
      res.setEncoding('utf8');
      res.on('data', (c) => { body += c; });
      res.on('end', () => { try { resolve(JSON.parse(body)); } catch (e) { resolve(null); } });
    });
    req.on('timeout', () => { req.destroy(); resolve(null); });
    req.on('error', () => resolve(null));
  });
}

const norm = (s) => String(s || '').replace(/[\s\u3000・,，.。()（）\[\]【】\-—_]/g, '').toLowerCase();
const chars = (s) => Array.from(s).length;

// BrimDeck 顶栏除了歌词还会显示「歌名, 歌手」「歌名 - 歌手」，这些不是歌词
function isTrackInfo(text, title, artist) {
  const n = norm(text), t = norm(title), a = norm(artist);
  if (!n) return false;
  if (t && n === t) return true;
  if (a && n === a) return true;
  if (t && a && n.includes(t) && n.includes(a)) return true;
  if (t && chars(t) >= 6 && n.includes(t)) return true;
  if (a && chars(a) >= 3 && n.includes(a)) return true;
  return false;
}

// 「曲：김도훈」「作词: 某某」这类署名行也不是歌词
const CREDIT = /^(?:曲|词|词曲|作词|作曲|编曲|编配|制作|制作人|监制|出品|发行|企划|统筹|混音|母带|录音|和声|配唱|吉他|贝斯|鼓|弦乐|键盘|音频编辑|录音师|翻唱|原唱|programming|op|sp)\s*[：:]/i;

// 在线歌词里夹的版权声明、歌词站水印这类整行噪声
const JUNK = /^[\[【（(]|版权所有|未经许可|请勿翻唱|歌词制作|歌词上传|本歌词|翻译\s*[:：]/i;

/** 在线 LRC 文本 -> 干净的时间轴 */
function lyricLines(txt) {
  return parseLrc(txt)
    .filter((y) => /[\p{L}\p{N}]/u.test(y.text))
    .filter((y) => !CREDIT.test(y.text.trim()))
    .filter((y) => !JUNK.test(y.text.trim()))
    .sort((a, b) => a.ms - b.ms);
}

// Windows 通知条飘到顶栏上的文本也是「powershell: …」「Windows.SystemToast.AutoPlay: …」这种 AppID 前缀，不是歌词
const TOAST = /^[A-Za-z][A-Za-z0-9_.\-]{1,63}:\s/;

// 暂停时 BrimDeck 顶栏会退回去显示播放器名字（「汽水音乐」这种），别把它当歌词
const APP_NAME = /^(汽水音乐|网易云音乐|qq音乐|酷狗音乐|酷我音乐|咪咕音乐|spotify|sodamusic|qqmusic|kugou|brimdeck|phonebox|windows|音乐|正在播放)$/i;

function parseLrc(text) {
  const out = [];
  for (const raw of String(text || '').split(/\r?\n/)) {
    const m = raw.match(/^\s*\[(\d{1,3}):(\d{1,2}(?:[.:]\d{1,3})?)\]\s*(.*)$/);
    if (!m) continue;
    const words = m[3].trim();
    if (!words) continue;
    out.push({ ms: Math.round((+m[1] * 60 + parseFloat(m[2].replace(':', '.'))) * 1000), text: words });
  }
  return out;
}

// ---- 在线整首歌词（网易云）：能拿到就能提前知道下一句，歌词才能「两句一组」预排 ----
const onlineCache = new Map();   // key -> { at, song }
const onlinePending = new Map(); // key -> Promise
const ONLINE_TTL = 15 * 60 * 1000;

// 歌名去掉括号里的版本名（「爱情主演(DJ浩然版)」→「爱情主演」），用来认同一首歌的不同版本
const CORE = (s) => norm(String(s || '').replace(/[（(\[【][^）)\]】]*[）)\]】]/g, ''));
const KARAOKE = /伴奏|纯音乐|instrumental|off\s*vocal|卡拉ok/i;

async function searchSongs(q) {
  const s = await httpJson('https://music.163.com/api/search/get?type=1&limit=15&s=' + encodeURIComponent(q));
  return (s && s.result && s.result.songs) || [];
}

/** 网易云里歌名对得上的几版歌词：[{ src, name, lines }]，都没有就 []。 */
async function neteaseLyrics(title, artist, durMs) {
  const out = [];
  try {
    const want = norm(title), wantCore = CORE(title);
    const wantKaraoke = KARAOKE.test(title);
    const queries = [[artist, title].filter(Boolean).join(' '), [artist, wantCore].filter(Boolean).join(' '), title];
    const cands = new Map();
    for (const q of queries) {
      if (!q) continue;
      for (const x of await searchSongs(q)) if (x && x.id && !cands.has(x.id)) cands.set(x.id, x);
    }
    // 歌名对上的都收，时长只用来排先后：现在两条线只要「歌词句子顺序」一样就能用，
    // 不再要求是同一版录音（播放器报的时长有时根本不准，硬卡时长会把整首歌的歌词全挡掉）
    const scored = [];
    for (const x of cands.values()) {
      const n = norm(x.name);
      if (n !== want && CORE(x.name) !== wantCore) continue;
      const d = Math.abs((Number(x.duration) || 0) - (Number(durMs) || 0));
      const bad = KARAOKE.test(x.name) && !wantKaraoke;
      scored.push({ x, score: (bad ? 5000 : 0) + (n === want ? 0 : 300) + d / 1000 });
    }
    scored.sort((a, b) => a.score - b.score);
    for (const { x } of scored.slice(0, 4)) {
      const l = await httpJson('https://music.163.com/api/song/lyric?id=' + x.id + '&lv=1&kv=0&tv=-1');
      const parsed = lyricLines((l && l.lrc && l.lrc.lyric) || '');
      if (parsed.length >= 4) out.push({ src: 'netease', name: x.name, lines: parsed });
      if (out.length >= 2) break;
    }
  } catch (e) { /* 拿不到就算了 */ }
  return out;
}

/** 酷狗：中文歌的歌词覆盖率比网易云高（网易云常常只有翻唱、没有词）。 */
async function kugouLyrics(title, artist, durMs) {
  const out = [];
  try {
    const kw = [artist, title].filter(Boolean).join(' - ');
    const s = await httpJson('https://krcs.kugou.com/search?ver=1&man=yes&client=mobi&duration=' +
      (Number(durMs) || 0) + '&keyword=' + encodeURIComponent(kw));
    const want = norm(title), wantCore = CORE(title);
    const list = ((s && s.candidates) || []).filter((c) => c && c.id && c.accesskey &&
      (norm(c.song) === want || CORE(c.song) === wantCore));
    for (const c of list.slice(0, 3)) {
      const d = await httpJson('https://lyrics.kugou.com/download?ver=1&client=pc&id=' + c.id +
        '&accesskey=' + c.accesskey + '&fmt=lrc&charset=utf8');
      const txt = d && d.content ? Buffer.from(String(d.content), 'base64').toString('utf8') : '';
      const parsed = lyricLines(txt);
      if (parsed.length >= 4) out.push({ src: 'kugou', name: c.song + ' - ' + c.singer, lines: parsed });
      if (out.length >= 2) break;
    }
  } catch (e) { /* 同上 */ }
  return out;
}

/** 整首歌的候选歌词（网易云 + 酷狗）。真正用哪一套，由「哪套跟正在唱的这一句对得上」决定。 */
async function onlineLyrics(title, artist, durMs) {
  const key = norm(title) + '|' + norm(artist) + '|' + Math.round((Number(durMs) || 0) / 1000);
  const c = onlineCache.get(key);
  if (c && Date.now() - c.at < ONLINE_TTL) return c.list;
  if (onlinePending.has(key)) return onlinePending.get(key);
  const task = (async () => {
    const list = [];
    try {
      for (const x of await neteaseLyrics(title, artist, durMs)) list.push(x);
      if (!list.length) for (const x of await kugouLyrics(title, artist, durMs)) list.push(x);
      // 网易云只有翻唱那版、对不上词的时候，也得有酷狗的整首可用
      else for (const x of await kugouLyrics(title, artist, durMs)) list.push(x);
    } catch (e) { /* 空手而归 */ }
    onlineCache.set(key, { at: Date.now(), list });
    onlinePending.delete(key);
    return list;
  })();
  onlinePending.set(key, task);
  return task;
}

/**
 * 在线歌词的时间戳属于它那一版录音，正在放的这版（DJ、翻唱、剪辑）常常整体差几秒。
 * 拿 BrimDeck 已经报过的句子当锚点：同一句真正亮起来的时刻减去在线歌词给的时间，取中位数当整体偏移；
 * 再用最新那句校验一次，对不上就宁可退回「上一句 + 当前句」，也不让歌词抢拍。
 */
function alignToSong(lines, seen, pos) {
  if (!lines.length || !seen.length) return null;
  const index = new Map(); // 一句词 -> 它在整首里出现的位置（副歌会重复，所以是一串）
  lines.forEach((l, i) => {
    const k = norm(l.text);
    if (!k) return;
    const list = index.get(k);
    if (list) list.push(i); else index.set(k, [i]);
  });
  // 每个「这句在在线歌词里的某个位置」都给出一个偏移假设，谁被最多的句子认领谁就赢
  const votes = [];
  for (const s of seen) {
    const t = norm(s.text);
    for (const i of index.get(t) || []) {
      const off = s.ms - lines[i].ms;
      if (Math.abs(off) <= 6000) votes.push({ off, t });
    }
  }
  if (!votes.length) return null;
  votes.sort((a, b) => a.off - b.off);
  // 采样本身有几百毫秒抖动，600ms 内的算一伙；同一句重复出现只能算一票
  const cands = [];
  const live = new Map();
  let from = 0;
  for (let to = 0; to < votes.length; to++) {
    live.set(votes[to].t, (live.get(votes[to].t) || 0) + 1);
    while (votes[to].off - votes[from].off > 600) {
      const n = live.get(votes[from].t) - 1;
      if (n > 0) live.set(votes[from].t, n); else live.delete(votes[from].t);
      from++;
    }
    cands.push({ from, to, votes: live.size });
  }
  cands.sort((a, b) => b.votes - a.votes);
  const last = seen[seen.length - 1];
  for (const g of cands.slice(0, 8)) {
    // 至少两句认领同一个偏移才算数，否则可能是这一版和在线那版节奏本来就不一样
    if (g.votes < 2) continue;
    const off = votes[g.from + ((g.to - g.from) >> 1)].off;
    // 校验：正在唱的这一句，按这个偏移算出来的时间要正好是它现在这一刻
    const idx = index.get(norm(last.text)) || [];
    let best = -1, bestGap = Infinity;
    for (const i of idx) {
      const gap = Math.abs(lines[i].ms + off - last.ms);
      if (gap < bestGap) { bestGap = gap; best = i; }
    }
    if (best < 0 || bestGap > 1200) continue;
    // 再校验一次整体：已经唱过的句子按这个偏移摆回去，大部分都要落在它真正亮起来的时刻附近，
    // 只是碰巧最后一句对得上（副歌重复）不算
    let hit = 0;
    for (const s of seen) {
      for (const i of index.get(norm(s.text)) || []) {
        if (Math.abs(lines[i].ms + off - s.ms) <= 1000) { hit++; break; }
      }
    }
    if (hit < Math.max(2, Math.ceil(seen.length * 0.9))) continue;
    // 再校验一次大的：播放位置要落在这句的时间段里（副歌重复两个位置时，靠这个挑对那一遍）
    if (pos > 0) {
      const start = lines[best].ms + off;
      const end = lines[best + 1] ? lines[best + 1].ms + off : start + 15000;
      if (pos < start - 1500 || pos > end + 800) continue;
    }
    return off;
  }
  return null;
}

// ---- 跟频谱同色：从封面图里取主色 ----
// 浙派的频谱卡片开了「跟封面取色」，这里用同一张封面算个平均色，歌词亮起来的颜色就跟频谱一致。
const zlib = require('zlib');

function decodePng(buf) {
  if (buf.length < 8 || buf.readUInt32BE(0) !== 0x89504e47) return null;
  let off = 8, w = 0, h = 0, bit = 8, color = 6, interlace = 0;
  const idat = [];
  let palette = null;
  while (off + 8 <= buf.length) {
    const len = buf.readUInt32BE(off);
    const type = buf.toString('ascii', off + 4, off + 8);
    const data = buf.slice(off + 8, off + 8 + len);
    if (type === 'IHDR') {
      w = data.readUInt32BE(0); h = data.readUInt32BE(4);
      bit = data[8]; color = data[9]; interlace = data[12];
    } else if (type === 'PLTE') palette = data;
    else if (type === 'IDAT') idat.push(data);
    else if (type === 'IEND') break;
    off += 12 + len;
  }
  if (!w || !h || bit !== 8 || interlace !== 0) return null;
  const ch = color === 6 ? 4 : color === 2 ? 3 : color === 4 ? 2 : color === 0 ? 1 : color === 3 ? 1 : 0;
  if (!ch) return null;
  let raw;
  try { raw = zlib.inflateSync(Buffer.concat(idat)); } catch (e) { return null; }
  const stride = w * ch;
  const out = Buffer.alloc(stride * h);
  let p = 0;
  for (let y = 0; y < h; y++) {
    const f = raw[p++];
    const row = raw.slice(p, p + stride); p += stride;
    const cur = out.slice(y * stride, (y + 1) * stride);
    const prev = y ? out.slice((y - 1) * stride, y * stride) : null;
    for (let x = 0; x < stride; x++) {
      const a = x >= ch ? cur[x - ch] : 0;
      const b = prev ? prev[x] : 0;
      const c = prev && x >= ch ? prev[x - ch] : 0;
      let v = row[x];
      if (f === 1) v += a;
      else if (f === 2) v += b;
      else if (f === 3) v += (a + b) >> 1;
      else if (f === 4) {
        const pp = a + b - c, pa = Math.abs(pp - a), pb = Math.abs(pp - b), pc = Math.abs(pp - c);
        v += (pa <= pb && pa <= pc) ? a : (pb <= pc ? b : c);
      }
      cur[x] = v & 255;
    }
  }
  return { w, h, ch, color, data: out, palette };
}

// 跟面板「Album colours」的谱条同色：面板的 averageColor() 是把封面缩到 16×16、跳过太暗(mx<30)和太灰(mx-mn<20)的点
// 取平均，再把最亮的通道拉到 220。这里照抄一遍，歌词字色就等于谱条那一档的颜色；拿不到封面时面板会退回默认青绿。
function coverColor(buf) {
  // 代理给的封面有时是 PNG、有时是播放器原始 JPEG（QQ 音乐就是 JPEG），面板是 <img> 所以两种都能画
  let img = null;
  if (buf.length > 8 && buf.readUInt32BE(0) === 0x89504e47) img = decodePng(buf);
  else {
    if (!jpeg) return null;
    try { const j = jpeg.decode(buf, { useTArray: true, formatAsRGBA: true }); img = { w: j.width, h: j.height, ch: 4, color: 6, data: j.data }; }
    catch (e) { img = null; }
  }
  if (!img) return null;
  const { w, h, ch, color, data, palette } = img;
  const S = 16;
  let r = 0, g = 0, b = 0, n = 0;
  for (let by = 0; by < S; by++) {
    for (let bx = 0; bx < S; bx++) {
      const x = Math.min(w - 1, Math.floor((bx + 0.5) * w / S));
      const y = Math.min(h - 1, Math.floor((by + 0.5) * h / S));
      const i = (y * w + x) * ch;
      let R, G, B, A = 255;
      if (color === 3 && palette) { const pi = data[i] * 3; R = palette[pi]; G = palette[pi + 1]; B = palette[pi + 2]; }
      else if (color === 0 || color === 4) { R = G = B = data[i]; if (color === 4) A = data[i + 1]; }
      else { R = data[i]; G = data[i + 1]; B = data[i + 2]; if (color === 6) A = data[i + 3]; }
      if (A < 128) continue;
      const mx = Math.max(R, G, B), mn = Math.min(R, G, B);
      if (mx < 30 || mx - mn < 20) continue; // 同面板：太暗、太灰的点不参与
      r += R; g += G; b += B; n++;
    }
  }
  if (!n) return null;
  r /= n; g /= n; b /= n;
  const k = 220 / (Math.max(r, g, b) || 1); // 同面板：亮度归一到 220
  return '#' + [r, g, b].map((v) => Math.round(Math.min(255, v * k)).toString(16).padStart(2, '0')).join('');
}

const tintCache = new Map(); // artId -> hex
async function tintFor(artId) {
  if (!artId) return null;
  if (tintCache.has(artId)) return tintCache.get(artId);
  const hex = await new Promise((resolve) => {
    http.get(AGENT + '/api/art?id=' + artId, (res) => {
      if (res.statusCode !== 200) { res.resume(); return resolve(null); }
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => {
        try {
          resolve(coverColor(Buffer.concat(chunks)));
        } catch (e) { resolve(null); }
      });
    }).on('error', () => resolve(null));
  });
  tintCache.set(artId, hex);
  if (tintCache.size > 40) tintCache.delete(tintCache.keys().next().value);
  return hex;
}

// 两句一组：整首歌词在手、并且「现在唱的是哪一句」能跟整首对上时，把这一句和它的下一句一起摆出来。
// 组的归属由「唱到哪一句」本身决定：这一句是第一句、或者上一组的两句都唱完了，就让它开新的一组，
// 所以新歌一开口就是「第一句 + 第二句」两行，不会先孤零零挂一句。谁是当前句永远以 BrimDeck 为准，
// 进度用这一句自己的时长推，扫描从这一句真正开口时才开始，绝不会比人声早。
const follow = new Map(); // song key -> { cands, pick, tried, idx, groupIdx, miss, last, starts }
function pairBlock(key, cands, cur) {
  if (!cands || !cands.length) return null;
  let st = follow.get(key);
  if (!st || st.cands !== cands) {
    st = { cands, pick: -1, tried: new Set(), idx: -1, groupIdx: -1, miss: 0, last: '', starts: {} };
    follow.set(key, st);
    if (follow.size > 40) follow.delete(follow.keys().next().value);
  }
  const want = norm(cur.text);
  if (!want) return null;
  // 换一套词：把这一首歌里没试过、并且含「正在唱的这句」的那套挑出来
  const reset = () => { st.idx = -1; st.groupIdx = -1; st.miss = 0; st.last = ''; st.starts = {}; };
  if (st.pick < 0) {
    const p = cands.findIndex((c, i) => !st.tried.has(i) && c.lines.some((l) => norm(l.text) === want));
    if (p < 0) return null;
    st.pick = p; st.tried.add(p); reset();
  }
  const lrc = cands[st.pick].lines;
  const hits = [];
  for (let i = 0; i < lrc.length; i++) if (norm(lrc[i].text) === want) hits.push(i);
  if (!hits.length) {
    if (++st.miss >= 2) { st.pick = -1; reset(); }   // 这套词里根本没有这句：换一套
    return null;
  }
  if (want !== st.last) {
    st.last = want;
    // 副歌会重复同一句：只往前找，别把已经唱过的那一遍认回来
    const i = hits.find((c) => c >= st.idx) ?? hits[hits.length - 1];
    if (st.idx >= 0 && i < st.idx && ++st.miss >= 2) { st.pick = -1; reset(); return null; } // 往回跳：不是这套词
    st.idx = i;
    if (!st.starts[i]) st.starts[i] = cur.ms;
  }
  if (st.idx < 0) return null;
  // 这一句既不是这一组的上一行、也不是下一行，就说明上一组已经唱完了（或刚开唱），让它开新的一组。
  // 组是按「唱到第几句」划的，不按整首歌词的行号：整首里多出来的行（前奏旁白、没人唱的那句）不会把配对挪位。
  if (st.groupIdx < 0 || (st.idx !== st.groupIdx && st.idx !== st.groupIdx + 1)) st.groupIdx = st.idx;
  const base = st.groupIdx;
  if (base < 0 || base + 1 >= lrc.length) return null;
  const dur = (a) => {
    const d = lrc[a + 1] ? lrc[a + 1].ms - lrc[a].ms : 0;
    return Math.max(1500, Math.min(15000, d || 5000));
  };
  const topMs = st.starts[base] ?? (cur.ms - dur(base));
  return {
    lines: [
      { ms: topMs, dur: dur(base), text: lrc[base].text },
      { ms: st.starts[base + 1] ?? (topMs + dur(base)), dur: dur(base + 1), text: lrc[base + 1].text },
    ],
    cur: st.idx - base,
  };
}

// BrimDeck 顶栏一次只露出当前那一句，这里把见过的行按顺序攒起来，换歌就清空。// 注意：同一个「当前句」会被反复采样，而且每次带的毫秒数还会上下抖 300ms 左右，
// 所以按「文本」去重（相同文本只留第一次出现的那条），不然时间轴里会堆满同一句。
let cache = { key: '', list: [] };

async function lyricJson() {
  const [media, lyr] = await Promise.all([get('/api/media'), get('/api/lyrics?widget=' + encodeURIComponent(WIDGET))]);
  const m = (media && media.media) || {};
  const title = m.title || '', artist = m.artist || '';
  const parsed = parseLrc(lyr && lyr.synced)
    .filter((l) => /[\p{L}\p{N}]/u.test(l.text))
    .filter((l) => !isTrackInfo(l.text, title, artist))
    .filter((l) => !CREDIT.test(l.text.trim()))
    .filter((l) => !TOAST.test(l.text.trim()))
    .filter((l) => !APP_NAME.test(l.text.trim()))
    .filter((l) => norm(l.text) !== norm(m.app));
  const key = norm(title) + '|' + norm(artist);
  // 换歌：立刻清空，并且在刚换歌的两三秒内先不接收歌词行——BrimDeck/代理那边的歌词往往比
  // 播放信息慢一拍，这时送来的还是上一首的最后一句，混进新歌里就会看到「上一首的歌词还挂着」
  if (cache.key !== key) {
    cache = { key, list: [], at: Date.now() };
  }
  const settling = Date.now() - (cache.at || 0) < 2500;
  for (const l of parsed) {
    if (settling) break;
    const known = cache.list.slice(-3).some((x) => x.text === l.text);
    if (known) continue;
    // 代理给的毫秒数其实是「采到这一句的那次时间」，偶尔还会比上一句小，这里强制单调递增，
    // 否则页面按时间找当前句会乱序
    const prevMs = cache.list.length ? cache.list[cache.list.length - 1].ms : 0;
    cache.list.push({ ms: Math.max(prevMs + 400, l.ms), text: l.text });
    if (cache.list.length > 80) cache.list.shift();
  }
  const seen = cache.list.slice();

  // 代理给的是缓存样本：ageMs 是这份样本已经过去了多久，播放中要把这段时间补上，否则画面永远落后半秒左右
  const age = Number(m.ageMs) || 0;
  const pos = (Number(m.posMs) || 0) + (m.playing ? age : 0) + OFFSET_MS;

  // 整首歌词在手、并且能和现在唱的这一句对上：两句一组，上面那句先扫、下面那句接着扫
  const songs = title ? await onlineLyrics(title, artist, m.durMs) : [];
  const cur = seen.length ? seen[seen.length - 1] : null;
  const pack = (songs.length && cur && m.playing) ? pairBlock(key, songs, cur) : null;
  const mode = pack ? 'pair' : 'slide';
  const lines = pack ? pack.lines : seen;
  // 歌词亮起来的颜色跟频谱一致（都取自封面）
  const tint = (await tintFor(m.artId)) || '#9fe8dd';

  return {
    status: (lyr && lyr.status) || 'error',
    title, artist, mode, key, tint,
    cur: pack ? pack.cur : 0,
    posMs: pos,
    ageMs: age,
    durMs: Number(m.durMs) || 0,
    playing: !!m.playing,
    playbackRate: Number(m.playbackRate) || 1,
    lines,
  };
}

const PAGE = `<!doctype html><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover">
<style>
 html,body{margin:0;height:100%;background:#0b0e13;overflow:hidden;
   font-family:'Microsoft YaHei','PingFang SC',system-ui;-webkit-font-smoothing:antialiased}
 /* 边框与频谱卡片一致：1px rgba(255,255,255,.08) + 半径 clamp(10px,7cqmin,20px) + 白 5% 底色 */
 #card{position:absolute;inset:0;box-sizing:border-box;
   border:1px solid rgba(255,255,255,.08);border-radius:clamp(10px,7vmin,20px);
   background:rgba(255,255,255,.05);
   display:flex;flex-direction:column;justify-content:center;align-items:center;
   gap:2.4vh;padding:1.6vh 4%;overflow:hidden}
 /* 整块不再是一片死黑：中间垫一层极淡的封面同色光晕 */
 #card::after{content:'';position:absolute;inset:-8%;pointer-events:none;
   background:radial-gradient(closest-side,var(--lit,#f2f7ff) 0%,rgba(0,0,0,0) 72%);
   opacity:.11}
 .row{position:relative;z-index:1;display:flex;justify-content:center;align-items:center;width:100%;max-width:100%}
 .row>span{max-width:100%;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;
   display:inline-block;color:transparent;-webkit-background-clip:text;background-clip:text;
   font-weight:700;letter-spacing:.02em;transition:opacity .5s ease;
   background-image:linear-gradient(90deg,var(--lit,#f2f7ff) 0 var(--p,0%),rgba(126,138,156,.45) var(--p,0%) 100%)}
 /* 已经唱完的那句：亮过一个小拍后压暗下去，别一直挂在全亮状态 */
 .row>span.done{opacity:.48}
 /* 正在唱的那句：一层同色柔光，跟频谱一个颜色的「在响」感 */
 .row>span.live{text-shadow:0 0 1.8vh var(--litSoft,rgba(159,232,221,.4))}
 /* 换一组歌词时轻轻上浮淡入，不要硬切 */
 @keyframes rowIn{from{opacity:0;transform:translateY(2vh)}to{opacity:1;transform:none}}
 .row.in{animation:rowIn .3s cubic-bezier(.22,.7,.3,1) both}
 /* 进度线前端那颗亮点：跟着低频轻轻涨一下，比另起一排小点更像「正在放」 */
 #head{position:absolute;bottom:.7vh;left:0;width:2.6vh;height:2.6vh;border-radius:50%;
   background:var(--lit,#f2f7ff);box-shadow:0 0 2.6vh var(--litSoft,rgba(159,232,221,.45));
   transform:translate(-50%,50%) scale(1);opacity:.7;pointer-events:none;will-change:transform,opacity}
 #t{margin-inline-end:17%}   /* 上面那句：偏左 */
 #b{margin-inline-start:17%}  /* 下面那句：偏右 */
 /* 只有一句歌词时（歌刚开口只知道这一句，或者上一句还没拿到）：那一句居中，另一行整行收起——
    空行留着的话，它占的高度和外边距会把这一句顶得偏下、还带着那 17% 的错位 */
 #card.solo .row.off{display:none}
 #card.solo #t{margin-inline-end:0}
 #card.solo #b{margin-inline-start:0}
 /* 拿不到歌词时的那句话：整块居中，字号跟歌词一档，别缩在底下 */
 #note{position:absolute;inset:0;display:flex;align-items:center;justify-content:center;
   padding:0 6%;box-sizing:border-box;text-align:center;
   font-size:16.9vh;font-weight:700;letter-spacing:.06em;line-height:1.2;
   color:var(--lit,#e8edf5);opacity:.72;transition:opacity .4s ease}
 #note.blank{opacity:0}
 /* 卡片底边一条整首歌的进度线：不抢歌词，但整块不再是静态的 */
 #bar{position:absolute;left:0;bottom:0;width:100%;height:3px;pointer-events:none;
   background:var(--lit,#f2f7ff);opacity:.5;box-shadow:0 0 12px var(--lit,#f2f7ff);
   transform-origin:0 50%;transform:scaleX(0)}
</style>
<div id="card"><div class="row" id="rt"><span id="t"></span></div><div class="row" id="rb"><span id="b"></span></div><div id="bar"></div><div id="head"></div></div>
<div id="note" class="blank"></div>
<script>
 const topEl=document.getElementById('t'), botEl=document.getElementById('b'), note=document.getElementById('note');
 const card=document.getElementById('card'), rowT=document.getElementById('rt'), rowB=document.getElementById('rb');
 const barEl=document.getElementById('bar'), headEl=document.getElementById('head');
 const ZOOM=1.35;           // 字号总缩放：还想更大就调这个（1.5 = 再大 50%）
 const FRAME_EST_MS=5000;   // 最后一句没有下一行时，按 5 秒把颜色推完

 let lines=[], anchor=null, mode='slide', shownKey='', lastPT=-1, lastPB=-1, curKey='', keyAt=0, curLine=0;
 let topDoneAt=0, lastDoneT=false;
 let songDur=0, lastBar=-1;
 let lastLiveT=false, lastLiveB=false;
 let lowNow=0;
 let headOff=false, lastHeadOff=false;

 // 「正在唱」的柔光：同色但带透明度，别糊成一团白
 function softOf(hex){
   const m=/^#?([0-9a-f]{6})$/i.exec(String(hex||''));
   if(!m) return 'rgba(159,232,221,.45)';
   const n=parseInt(m[1],16);
   return 'rgba('+(n>>16&255)+','+(n>>8&255)+','+(n&255)+',.45)';
 }
 function setLive(t,b){
   if(t!==lastLiveT){ lastLiveT=t; topEl.classList.toggle('live',t); }
   if(b!==lastLiveB){ lastLiveB=b; botEl.classList.toggle('live',b); }
 }
 function enterRows(){
   [topEl.parentElement, botEl.parentElement].forEach(function(r){
     r.classList.remove('in'); void r.offsetWidth; r.classList.add('in');
   });
 }
 // 低频：代理 150ms 一份，落下来慢一点，看着才像在呼吸
 async function beatLoop(){
   try{
     if(!document.hidden){
       const r=await fetch('/beat.json?t='+Date.now(),{cache:'no-store'});
       const b=await r.json();
       const v=Math.max(0,Math.min(1,Number(b.low)||0));
       lowNow=Math.max(v, lowNow*0.8);
     }
   }catch(e){}
   setTimeout(beatLoop,150);
 }
 beatLoop();

 // 字号上限就是原来最短那句的字号；英文字母窄，一句话字母再多也应该跟中文一样大，
 // 所以不再按字数缩，改成按「放不放得下」量：放不下才等比缩
 const MAX_FS=(12.5*ZOOM).toFixed(2)+'vh', MIN_FS=4.6;
 function applySize(){
   topEl.style.fontSize=MAX_FS; botEl.style.fontSize=MAX_FS;
   // 两行都靠 17% 的外边距错开，可用的宽度只有剩下的那部分；只有一句时那一句居中、占满整行
   const solo=card.classList.contains('solo');
   const row=(solo ? (rowT.classList.contains('off') ? rowB : rowT) : rowT);
   const avail=(row&&row.clientWidth||0)*(solo?1:0.83)-2;
   if(avail<=0) return;
   const widest=Math.max(topEl.scrollWidth, botEl.scrollWidth);
   if(widest<=avail) return;
   const fs=Math.max(MIN_FS, parseFloat(MAX_FS)*avail/widest);
   topEl.style.fontSize=fs.toFixed(2)+'vh'; botEl.style.fontSize=fs.toFixed(2)+'vh';
 }

 // 代理给的 posMs 很粗（还可能隔一两秒才变一次），这里用本地时钟把它插值成连续进度
 function syncTo(d){
   const pos=Number(d.posMs)||0, rate=Number(d.playbackRate)||1, playing=!!d.playing;
   const now=Date.now();
   if(!anchor){ anchor={pos,at:now,rate,playing}; return; }
   const predicted=anchor.pos + (anchor.playing ? (now-anchor.at)*anchor.rate : 0);
   const delta=pos-predicted;
   if(!playing || Math.abs(delta)>600){ anchor={pos,at:now,rate,playing}; return; } // 暂停/跳转：直接对齐
   anchor.pos=predicted+delta*0.5;   // 播放中：偏差较快纠回来，画面不跳
   anchor.at=now; anchor.rate=rate; anchor.playing=playing;
 }

 function position(){
   if(!anchor) return 0;
   return anchor.pos + (anchor.playing ? (Date.now()-anchor.at)*anchor.rate : 0);
 }

 function indexAt(pos){
   let at=-1;
   for(let i=0;i<lines.length;i++){ if(lines[i].ms<=pos) at=i; else break; }
   // 代理给的时间戳本身有几百毫秒抖动，刚进这一句时 pos 可能比 ms 小一点点，别因此把整块清空
   if(at<0 && lines.length && pos>=lines[0].ms-1200) at=0;
   return at;
 }

 function spanOf(i){
   const line=lines[i];
   if(!line) return FRAME_EST_MS;
   if(line.dur) return line.dur;                         // 整首歌词：这一句自己的时长
   const next=(lines[i+1]||{}).ms;
   return (next&&next>line.ms) ? (next-line.ms) : FRAME_EST_MS;
 }

 function progressAt(i,pos){
   const line=lines[i];
   if(!line || pos<line.ms) return 0;
   return Math.max(0,Math.min(1,(pos-line.ms)/spanOf(i)));
 }

 function setText(el,t){ if(el.textContent!==t) el.textContent=t; }

 function show(topText,botText){
   const key=mode+'|'+topText+'|'+botText;
   if(key===shownKey) return;
   const topChanged=topText!==topEl.textContent;
   shownKey=key;
   lastPT=-1; lastPB=-1;
   // 只有一句歌词（歌刚开口只知道这一句、或者拿不到它的上一句）：那一句居中，另一行整行收起
   const solo=!!(topText||botText) && !(topText&&botText);
   card.classList.toggle('solo',solo);
   rowT.classList.toggle('off',!topText);
   rowB.classList.toggle('off',!botText);
   if(topChanged){
     // 刚到上面那句是「刚唱完的」：先亮着，压暗交给 frame 里的小延迟，看起来才有交接的动效
     topDoneAt=Date.now()+240; lastDoneT=false;
     topEl.classList.remove('done');
   }
   setText(topEl,topText); setText(botEl,botText);
   applySize();
   if(topText||botText) enterRows();
 }

 function frame(){
   const pos=position();
   // 卡片底边的整首歌进度线（暂停就停在那，跳转跟着跳）
   if(songDur>0){
     const q=Math.round(Math.max(0,Math.min(1,pos/songDur))*500)/500;
     if(q!==lastBar){ lastBar=q; barEl.style.transform='scaleX('+q+')'; headEl.style.left=(q*100)+'%'; }
   }else if(lastBar!==0){ lastBar=0; barEl.style.transform='scaleX(0)'; headEl.style.left='0%'; }
   // 前端亮点跟着低频涨一点：一眼能看出「正在放」，但不多一个挂在旁边的图标
   if(headEl){
     if(headOff){
       if(!lastHeadOff){ lastHeadOff=true; headEl.style.opacity='0'; }
     }else{
       lastHeadOff=false;
       const s=Math.round((0.85+lowNow*0.7)*100)/100;
       headEl.style.transform='translate(-50%,50%) scale('+s+')';
       headEl.style.opacity=(0.55+lowNow*0.45).toFixed(2);
     }
   }
   // 两句一组：上面那句轮到它唱时就扫，扫完下面那句接着扫，两句都有动效；一组唱完才整组换
   if(mode==='pair' && lines.length===2){
     const A=lines[0]||{}, B=lines[1]||{};
     show(A.text||'', B.text||'');
     const pT = curLine===0 ? progressAt(0,pos) : 1;
     const pB = curLine===1 ? progressAt(1,pos) : 0;
     const pctT=Math.round(pT*1000)/10;
     if(pctT!==lastPT){ lastPT=pctT; topEl.style.setProperty('--p',pctT+'%'); }
     const pctB=Math.round(pB*1000)/10;
     if(pctB!==lastPB){ lastPB=pctB; botEl.style.setProperty('--p',pctB+'%'); }
     const doneT=curLine===1;   // 上面那句唱完了才压暗
     if(doneT!==lastDoneT){ lastDoneT=doneT; topEl.classList.toggle('done',doneT); }
     setLive(curLine===0, curLine===1);
     return;
   }
   const at=indexAt(pos);
   if(at<0){
     // 没有可显示的行（换歌/这首歌没歌词）：立刻清空，别把上一首的歌词留在屏幕上
     if(shownKey!==''){ shownKey=''; lastPT=-1; lastPB=-1; }
     if(lastDoneT){ lastDoneT=false; topEl.classList.remove('done'); }
     setLive(false,false);
     setText(topEl,''); setText(botEl,'');
     return;
   }
   const topIdx=at-1, botIdx=at;   // 只有当前句：上一句在上、当前句在下，一句一换
   show((lines[topIdx]||{}).text||'', (lines[botIdx]||{}).text||'');

   const pT = topIdx>=0 ? 1 : 0;
   const pctT=Math.round(pT*1000)/10;
   if(pctT!==lastPT){ lastPT=pctT; topEl.style.setProperty('--p',pctT+'%'); }

   const pB=progressAt(botIdx,pos), pctB=Math.round(pB*1000)/10;
   if(pctB!==lastPB){ lastPB=pctB; botEl.style.setProperty('--p',pctB+'%'); }

   // 刚唱完那句先亮一个小拍再压暗；正在唱的那句（下面那行）不压暗，不然歌尾会整块发灰
   const doneT = topIdx>=0 && Date.now()>=topDoneAt;
   if(doneT!==lastDoneT){ lastDoneT=doneT; topEl.classList.toggle('done',doneT); }
   setLive(false,true);   // 一句一换时只有下面那行在唱
 }

 // rAF 负责每帧推颜色；再叠一个定时器兜底——手机 WebView 里 iframe 一旦被当成不可见，
 // rAF 会被节流甚至停掉，那时歌词就会像「卡住」一样停在上一首
 function loop(){ frame(); requestAnimationFrame(loop); }
 setInterval(frame, 250);

 function noteText(d){
   // 纯音乐、查不到、代理没给：都只说明「这首没有歌词」，别再分那么细
   return '暂无歌词，请欣赏';
 }

 async function tick(){
   if(location.search.indexOf('demo=1')>=0){
     const pair=location.search.indexOf('pair=1')>=0;
     const q=new URLSearchParams(location.search);
     const pos=Number(q.get('pos'))||7800;   // 调画面用：?demo=1&pos=6000 从这一秒开始放
     if(!window.demoT0) window.demoT0=Date.now();
     if(q.get('none')){   // 调「拿不到歌词」那张画面用：?demo=1&none=1
       const d={status:'instrumental',mode:'slide',posMs:30000,durMs:181800,playing:true,playbackRate:1,title:'夜的钢琴曲',lines:[],
         tint:q.get('tint')||document.documentElement.style.getPropertyValue('--lit')||'#a9b3c4'};
       lines=[]; mode='slide'; anchor=null; syncTo(d);
       if(d.tint) document.documentElement.style.setProperty('--lit',d.tint);
       document.documentElement.style.setProperty('--litSoft', softOf(d.tint));
       note.textContent=noteText(d); note.className=''; headOff=true;
       return;
     }
     // 按真实时间往前走，才看得出扫描和压暗的节奏
     const ALL=[{ms:3840,text:'缘分却把它变改'},{ms:9200,text:'我给你千次万次的爱'},
                {ms:15000,text:'Never say goodbye love'},{ms:21490,text:'还我千般爱'}];
     let d;
     if(pair){
       // 和服务器同一个口径：找出当前句，连它的另一半一起给，cur 说哪一行在唱
       const now=pos+(Date.now()-window.demoT0);
       let at=0; for(let i=0;i<ALL.length;i++) if(ALL[i].ms<=now) at=i;
       const base=at-(at%2);
       const dur=(i)=>Math.max(1500,Math.min(15000,((ALL[i+1]||{}).ms||ALL[i].ms+5000)-ALL[i].ms));
       d={status:'ok',mode:'pair',cur:at-base,posMs:now,durMs:181800,playing:true,playbackRate:1,
         lines:[{ms:ALL[base].ms,dur:dur(base),text:ALL[base].text},
                {ms:ALL[base+1].ms,dur:dur(base+1),text:ALL[base+1].text}]};
     }else{
       d={status:'ok',mode:'slide',posMs:pos+(Date.now()-window.demoT0),durMs:181800,playing:true,playbackRate:1,lines:ALL};
     }
     lines=d.lines; mode=d.mode; curLine=d.cur||0; anchor=null; syncTo(d); note.className='blank'; return;
   }
   try{
     const r=await fetch('/lyric.json?t='+Date.now(),{cache:'no-store'});
     const d=await r.json();
     // 换歌：先把上一首的歌词、进度、提示全部抹掉，再吃新数据
     if(d.key!==curKey){
       curKey=d.key; lines=[]; anchor=null; shownKey=''; lastPT=-1; lastPB=-1; keyAt=Date.now();
       songDur=0; lastBar=-1; barEl.style.transform='scaleX(0)';
       setText(topEl,''); setText(botEl,'');
       note.textContent=''; note.className='blank';
     }
     if(d.mode!==mode){ mode=d.mode; shownKey=''; }
     if(d.tint) document.documentElement.style.setProperty('--lit', d.tint);
     document.documentElement.style.setProperty('--litSoft', softOf(d.tint));
     lines=d.lines||[]; curLine=Number(d.cur)||0;
     songDur=Number(d.durMs)||0;
     syncTo(d);
     // 歌词还在路上（刚换歌的头几秒）先别急着喊「没有歌词」，那是空档，不是这首真没有
     const quiet=keyAt && Date.now()-keyAt<5000;
     const msg=(!lines.length && !quiet && d.title) ? noteText(d) : '';
     note.textContent=msg; note.className=msg?'':'blank';
     headOff=!!msg;
   }catch(e){}
 }
 tick(); setInterval(tick,400);
 loop();
</script>`;

// 右边那三颗节拍点要跟频谱同源：代理的 /spectrum 每帧给 48 段响度（0~100），只取最低的几段当低频。
// 页面 150ms 问一次，这里缓存 100ms、并且同一时刻只发一个请求，永远用上一份结果立刻回，不让代理把页面拖慢。
let beat = { low: 0, at: 0 }, beatBusy = false;
function beatJson() {
  if (!beatBusy && Date.now() - beat.at > 100) {
    beatBusy = true;
    get('/api/spectrum').then((r) => {
      const b = r && Array.isArray(r.b) ? r.b : null;
      let low = 0;
      if (b && b.length) {
        const n = Math.min(8, b.length);
        let s = 0;
        for (let i = 0; i < n; i++) s += Number(b[i]) || 0;
        low = Math.max(0, Math.min(1, s / n / 100));
      }
      beat = { low: Math.round(low * 100) / 100, at: Date.now() };
    }).catch(() => { beat = { low: 0, at: Date.now() }; })
      .then(() => { beatBusy = false; });
  }
  return beat;
}

const server = http.createServer(async (req, res) => {
  const u = new URL(req.url, 'http://x');
  const p = u.pathname;
  const cors = {
    'Cache-Control': 'no-store',
    'Access-Control-Allow-Origin': '*',
  };
  if (p === '/lyric.json') {
    let body;
    try { body = JSON.stringify(await lyricJson()); } catch (e) { body = JSON.stringify({ status: 'error', mode: 'slide', lines: [] }); }
    res.writeHead(200, { ...cors, 'Content-Type': 'application/json; charset=utf-8' });
    return res.end(body);
  }
  if (p === '/beat.json') {
    res.writeHead(200, { ...cors, 'Content-Type': 'application/json; charset=utf-8' });
    return res.end(JSON.stringify(beatJson()));
  }
  if (p === '/' || p === '/lyric') {
    res.writeHead(200, { ...cors, 'Content-Type': 'text/html; charset=utf-8' });
    return res.end(PAGE);
  }
  res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
  res.end('not found');
});

// 直接 `node server.js` 才起服务；被测试脚本 require 时只导出函数，方便单独验对齐逻辑
module.exports = { parseLrc, onlineLyrics, neteaseLyrics, kugouLyrics, alignToSong, pairBlock, lyricJson };

if (require.main === module) {
  server.listen(PORT, '0.0.0.0', () => console.log('lyric page http://0.0.0.0:' + PORT));
}
