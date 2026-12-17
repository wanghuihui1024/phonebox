// Chinese lunar date and the day's 宜 / 忌, for the clock's date line.
//
// The lunar date comes from the browser's own Chinese calendar (`Intl` with `zh-CN-u-ca-chinese`): `relatedYear` is the
// Gregorian year the lunar year started in, `yearName` its 干支 (丙午) and `month` the lunar month, leap months
// included. No table of leap months is kept here, so there is no year range to fall off either end of.
//
// The almanac part is the 建除 twelve-value day. A day's value is its 地支 counted from the 地支 of the 节 that opened
// the solar month (子 from 大雪, 丑 from 小寒, 寅 from 立春, …, 亥 from 立冬), so the day and the month branch both come
// from the almanac itself: the branch of the day is its place in the 60-day cycle, the branch of the month is the 节
// the sun has passed, found from the sun's longitude. On a 建 day the two branches agree, the next day is 除, and so on
// (the almanac of 2026-12-17 gives 除 for that reason: 丑 day, 子 month). Each value has the works it is held to suit.

const GAN = '甲乙丙丁戊己庚辛壬癸';
const ZHI = '子丑寅卯辰巳午未申酉戌亥';
const DAY_MS = 86400000;
// 1899-12-22 was a 甲子 day: the first of the 60-day cycle every later 干支 counts from
const CYCLE_START = Date.UTC(1899, 11, 22);

const MONTH_NAMES = { 一: '正月', 二: '二月', 三: '三月', 四: '四月', 五: '五月', 六: '六月',
  七: '七月', 八: '八月', 九: '九月', 十: '十月', 十一: '冬月', 十二: '腊月' };
const DIGITS = ['', '一', '二', '三', '四', '五', '六', '七', '八', '九', '十'];

const VALUE_NAMES = ['建', '除', '满', '平', '定', '执', '破', '危', '成', '收', '开', '闭'];
// the works each 建除 value is held to suit and to spoil (the traditional reading of each value)
const WORKS = {
  建: { yi: ['出行', '上任', '会友', '祈福'], ji: ['动土', '开仓', '安葬'] },
  除: { yi: ['疗病', '扫舍', '除服', '解除'], ji: ['出行', '嫁娶', '求财'] },
  满: { yi: ['祈福', '祭祀', '开市', '交易'], ji: ['服药', '栽种', '安葬'] },
  平: { yi: ['修造', '修路', '涂泥'], ji: ['开渠', '栽种', '祈福'] },
  定: { yi: ['嫁娶', '订盟', '交易', '安床'], ji: ['诉讼', '出行'] },
  执: { yi: ['祈福', '祭祀', '修造', '捕捉'], ji: ['开市', '移徙', '出行'] },
  破: { yi: ['求医', '治病', '破屋坏垣'], ji: ['嫁娶', '开市', '动土'] },
  危: { yi: ['祭祀', '安床', '经营'], ji: ['登高', '行船', '出行'] },
  成: { yi: ['开市', '交易', '嫁娶', '入学'], ji: ['诉讼', '破土'] },
  收: { yi: ['纳财', '收账', '纳畜'], ji: ['开市', '出行', '安葬'] },
  开: { yi: ['开市', '交易', '嫁娶', '入学'], ji: ['安葬', '破土'] },
  闭: { yi: ['筑堤', '补垣', '塞穴'], ji: ['开市', '出行', '求医'] },
};

// the 12 节 that open a solar month: [sun's longitude, month in the year, a rough day, the month's 地支]
const JIE = [
  [285, 0, 6, '丑'], [315, 1, 4, '寅'], [345, 2, 6, '卯'], [15, 3, 5, '辰'],
  [45, 4, 6, '巳'], [75, 5, 6, '午'], [105, 6, 7, '未'], [135, 7, 8, '申'],
  [165, 8, 8, '酉'], [195, 9, 8, '戌'], [225, 10, 7, '亥'], [255, 11, 7, '子'],
];

let lunarFormat = null;
let dayCache = { key: '', line: '' };
const jieCache = new Map();

function dayName(n) {
  if (n <= 10) return '初' + DIGITS[n];
  if (n < 20) return '十' + DIGITS[n - 10];
  if (n === 20) return '二十';
  if (n < 30) return '廿' + DIGITS[n - 20];
  return '三十';
}

// the lunar date of a Gregorian date, or null where the browser's Intl has no Chinese calendar
function lunarDate(date) {
  try {
    lunarFormat ||= new Intl.DateTimeFormat('zh-CN-u-ca-chinese', { year: 'numeric', month: 'long', day: 'numeric' });
    const parts = {};
    for (const part of lunarFormat.formatToParts(date)) parts[part.type] = part.value;
    if (!parts.month) return null;
    const leap = parts.month.startsWith('闰');
    const month = parts.month.replace(/^闰/, '').replace(/月$/, '');
    const relatedYear = Number(parts.relatedYear);
    let year = parts.yearName || '';
    if (!year && relatedYear) year = GAN[(relatedYear - 4) % 10] + ZHI[(relatedYear - 4) % 12];
    return {
      year: year + '年',
      month: (leap ? '闰' : '') + (MONTH_NAMES[month] || month + '月'),
      day: dayName(Number(parts.day)),
    };
  } catch (_) {
    return null;
  }
}

// the sun's apparent longitude in degrees, good to a few thousandths of a degree (well under a minute of a 节's time)
function solarLongitude(time) {
  const n = time / DAY_MS + 2440587.5 - 2451545.0;
  const mean = 280.46 + 0.9856474 * n;
  const anomaly = ((357.528 + 0.9856003 * n) * Math.PI) / 180;
  return mean + 1.915 * Math.sin(anomaly) + 0.02 * Math.sin(2 * anomaly);
}

// when the sun reached a longitude in a given year, Newton steps from the rough day above
function jieTime(year, longitude, month, day) {
  let time = Date.UTC(year, month, day, 4);
  for (let i = 0; i < 8; i++) {
    let gap = longitude - solarLongitude(time);
    gap = ((((gap % 360) + 540) % 360) - 180);
    time += (gap / 0.9856474) * DAY_MS;
  }
  return time;
}

function jieOf(year) {
  let list = jieCache.get(year);
  if (!list) {
    list = JIE.map(([longitude, month, day, branch]) => ({ time: jieTime(year, longitude, month, day), branch }))
      .sort((a, b) => a.time - b.time);
    jieCache.set(year, list);
  }
  return list;
}

// the 地支 of the solar month the date falls in (in early January that is 大雪 of the year before)
function monthBranch(date) {
  const year = date.getFullYear();
  const time = date.getTime();
  let branch = '子';
  for (const jie of [...jieOf(year - 1), ...jieOf(year)]) if (jie.time <= time) branch = jie.branch;
  return branch;
}

// the date's place in the 60-day cycle: 0 is 甲子
function dayCycle(date) {
  return Math.floor((Date.UTC(date.getFullYear(), date.getMonth(), date.getDate()) - CYCLE_START) / DAY_MS) % 60;
}

// 农历年·月·日, the day's 建除 value, and the works that value is held to suit and to spoil
function almanac(date) {
  const lunar = lunarDate(date);
  if (!lunar) return null;
  const day = dayCycle(date);
  const value = VALUE_NAMES[(day % 12 - ZHI.indexOf(monthBranch(date)) + 24) % 12];
  const works = WORKS[value];
  return { ...lunar, value, yi: works.yi.slice(0, 3), ji: works.ji.slice(0, 3) };
}

// one line for the clock, computed once a day: 农历丙午年冬月初九 · 除日 · 宜 疗病·扫舍·除服 · 忌 出行·嫁娶·求财
// A clock half the panel's width has no room for all of that beside the date, so `short` drops the day's 建除 value and
// keeps two works on each side: 农历丙午年冬月初九 宜 疗病·扫舍 忌 出行·嫁娶
export function lunarLine(date = new Date(), short = false) {
  const key = `${date.getFullYear()}-${date.getMonth()}-${date.getDate()}${short ? 's' : ''}`;
  if (dayCache.key === key) return dayCache.line;
  const today = almanac(date);
  let line = '';
  if (today) {
    const day = `农历${today.year}${today.month}${today.day}`;
    line = short
      ? `${day}·${today.value}日 宜 ${today.yi.slice(0, 2).join('·')} 忌 ${today.ji.slice(0, 2).join('·')}`
      : `${day} · ${today.value}日 · 宜 ${today.yi.join('·')} · 忌 ${today.ji.join('·')}`;
  }
  dayCache = { key, line };
  return line;
}

export { almanac, dayCycle, lunarDate, monthBranch };
