// 把音乐页的 lyr 组件换成指向本地歌词页的 html 组件；保留原定义另存。
const fs = require('fs');
const path = require('path');

const cfgPath = path.join(process.env.APPDATA, 'PhoneBox', 'config.json');
const parkPath = path.join(process.env.APPDATA, 'PhoneBox', 'lyr-native-widget-parked.json');
const text = fs.readFileSync(cfgPath, 'utf8');

const needle = '"id": "lyr"';
const at = text.indexOf(needle);
if (at < 0) { console.error('没有找到 lyr 组件'); process.exit(2); }
if (text.indexOf(needle, at + 1) >= 0) { console.error('lyr 组件不唯一'); process.exit(3); }

// 找包住这个 id 的对象：从头扫一遍，记录当前位置最内层的 {
function inStringAt(s, i) { // 粗略判断 i 是否在字符串里
  let q = 0;
  for (let k = 0; k < i; k++) { const c = s[k]; if (c === '"' && s[k - 1] !== '\\') q++; }
  return q % 2 === 1;
}
let depth = 0, start = -1;
for (let i = 0; i < at; i++) {
  const c = text[i];
  if (c === '"' && text[i - 1] !== '\\') { // 跳过整段字符串
    let j = i + 1;
    while (j < text.length && !(text[j] === '"' && text[j - 1] !== '\\')) j++;
    i = j;
    continue;
  }
  if (c === '{') { depth++; start = i; }
  else if (c === '}') depth--;
}
if (start < 0) { console.error('找不到对象起始'); process.exit(4); }

// 从 start 找配对的 }
let d = 0, end = -1;
for (let i = start; i < text.length; i++) {
  const c = text[i];
  if (c === '"' && text[i - 1] !== '\\') {
    let j = i + 1;
    while (j < text.length && !(text[j] === '"' && text[j - 1] !== '\\')) j++;
    i = j;
    continue;
  }
  if (c === '{') d++;
  else if (c === '}') { d--; if (d === 0) { end = i; break; } }
}
if (end < 0) { console.error('找不到对象结尾'); process.exit(5); }

const original = text.slice(start, end + 1);
const parked = JSON.parse(original);
if (parked.id !== 'lyr') { console.error('取到的对象不是 lyr: ' + parked.id); process.exit(6); }

const eol = text.includes('\r\n') ? '\r\n' : '\n';
const lineStart = text.lastIndexOf('\n', start) + 1;
const indent = text.slice(lineStart, start).replace(/[^\s]/g, '');

const replacement = {
  id: 'lyr',
  type: 'html',
  x: parked.x, y: parked.y, w: parked.w, h: parked.h,
  options: {
    url: 'http://192.168.10.125:8782/',
    html: '',
    transparent: true,
    swipe: false,
  },
};
const body = JSON.stringify(replacement, null, 2).split('\n').map((l, i) => (i ? indent + l : l)).join(eol);
const next = text.slice(0, start) + body + text.slice(end + 1);

// 写之前确认整份还是合法 JSON，且新组件确实在里面
const check = JSON.parse(next);
const music = check.pages.find((p) => p.id === 'music');
const w = music && music.widgets.find((x) => x.id === 'lyr');
if (!w || w.type !== 'html' || w.options.url !== 'http://192.168.10.125:8782/') { console.error('替换后校验失败'); process.exit(7); }

fs.writeFileSync(parkPath, JSON.stringify(parked, null, 2), 'utf8');
fs.writeFileSync(cfgPath, next, 'utf8');
console.log('ok: lyr -> html ' + w.options.url);
console.log('原歌词组件已另存: ' + parkPath);
