import { agentClock, ago, api, degUnit, fmtDur, fmtRate, h, pcDeg, t, tp } from '../main.js';
import { W } from '../registry.js';
import { every } from './helpers.js';

// ---------------------------------------------------------------- TrueNAS: a server's overview or its pools
// The agent reads each TrueNAS server (Settings › General › TrueNAS servers) through its API, read-only, only while this
// widget shows it, and the widget reads /api/truenas: the servers' names, the connections' states and what each server
// last said, never an address, a user, a key or a serial number. Show picks the view: the overview (uptime, CPU, memory,
// network and the pools' health), the pools (space, layout, errors and the last scrub), the alerts or the disks (their
// temperatures from the server's stored graph: nothing here wakes a disk).

const ERRORS = ['network', 'notLocal', 'auth', 'expired', 'role', 'pinChanged', 'tls', 'notTrueNas', 'version', 'config'];
const err = (kind) => t('w.truenas.err.' + (['dns', 'refused', 'timeout'].includes(kind) ? 'network' : ERRORS.includes(kind) ? kind : 'other'));

/** Bytes as TrueNAS shows them, in powers of 1024. */
function size(b) {
  if (b == null) return '—';
  const units = [['TB', 2 ** 40], ['GB', 2 ** 30], ['MB', 2 ** 20]];
  for (const [unit, n] of units) if (b >= n) return (b / n).toFixed(b / n >= 100 ? 0 : 1) + ' ' + tp(unit);
  return Math.round(b / 1024) + ' ' + tp('KB');
}

const pct = (used, total) => (used != null && total > 0 ? Math.max(0, Math.min(100, Math.round(used / total * 100))) : null);
/** A pool that needs a look: not ONLINE, unhealthy or warned about. */
const trouble = (p) => p.healthy === false || p.warning === true || (p.status && p.status !== 'ONLINE');
/** A pool with no status and no health: neither healthy nor in trouble (warning: false says nothing of its health). */
const unknown = (p) => !p.status && p.healthy == null && p.warning !== true;
const tone = (p) => (unknown(p) ? 'unk' : !trouble(p) ? 'ok' : p.status === 'DEGRADED' || p.warning ? 'warn' : 'err');

/** A ring with the used share in its middle, built element by element. */
function ring(value, cls) {
  const NS = 'http://www.w3.org/2000/svg', r = 15.5, c = 2 * Math.PI * r, v = value ?? 0;
  const svg = document.createElementNS(NS, 'svg');
  svg.setAttribute('viewBox', '0 0 36 36');
  for (const [part, dash] of [['tn-track', null], ['tn-fill', (c * v / 100).toFixed(2) + ' ' + c.toFixed(2)]]) {
    const circle = document.createElementNS(NS, 'circle');
    for (const [k, x] of [['cx', 18], ['cy', 18], ['r', r], ['class', part]]) circle.setAttribute(k, String(x));
    if (dash) circle.setAttribute('stroke-dasharray', dash);
    svg.append(circle);
  }
  const el = h('div', 'tn-ring ' + cls);
  el.append(svg, h('b', null, value == null ? '—' : value + '%'));
  return el;
}

function head(s, title, status) {
  const el = h('div', 'kp-head', h('span', 'mq-dot'), h('b', 'kp-name', title),
    h('span', 'kp-status', s.state === 'connected' ? status : s.state === 'error' ? t('w.offline')
      : s.state === 'connecting' ? t('panel.connecting') : t('w.klipper.off')));
  el.classList.add(s.state);
  return el;
}

/** The scan's line: a scrub or resilver under way, else when the last scrub finished. */
function scan(x) {
  if (!x) return null;
  if (x.state === 'SCANNING') return t(x.function === 'RESILVER' ? 'w.truenas.resilvering' : 'w.truenas.scrubbing', { pct: x.percent ?? 0 });
  if (x.function === 'SCRUB' && x.end) return t('w.truenas.scrubbed', { when: ago(x.end) });
  return null;
}

function meter(cls, label, value, sub) {
  return h('div', 'tn-meter ' + cls, h('span', 'tn-k', label), h('b', 'tn-v', value), h('span', 'tn-s', sub || ' '));
}

function overview(s) {
  const info = s.info || {};
  // the uptime counts on from when the agent read it, on the agent's clock
  const up = info.uptimeSec != null ? info.uptimeSec * 1000 + Math.max(0, agentClock() - (info.uptimeAt || agentClock())) : null;
  const rows = [head(s, info.hostname || s.name, info.version || '')];
  if (s.state === 'error') rows.push(h('div', 'st-error', err(s.errorKind)));
  if (s.state !== 'connected' && !s.info) return h('div', 'kp-card tn-card', ...rows);
  if (up != null) rows.push(h('div', 'kp-info', t('w.truenas.up', { dur: fmtDur(up) })));
  // the boot pool counts too: a degraded boot disk needs a look as much as a data pool, also on a server with no other
  // a pool whose state is unknown is named as such: the pill says healthy only when every pool is
  const pools = [...(s.pools || []), ...(s.boot ? [{ ...s.boot, name: t('w.truenas.boot') }] : [])];
  if (pools.length) {
    const bad = pools.filter((p) => !unknown(p) && trouble(p)), unk = pools.filter(unknown);
    const names = (list) => list.map((p) => p.name).join(', ');
    const cls = bad.length ? (bad.some((p) => tone(p) === 'err') ? 'err' : 'warn') : unk.length ? 'unk' : 'ok';
    const text = bad.length ? t('w.truenas.attention', { names: names(bad) }) : unk.length ? t('w.truenas.unknown', { names: names(unk) }) : t('w.truenas.healthy');
    rows.push(h('div', 'tn-health ' + cls, h('span', 'mq-dot'), h('span', null, text)));
  }
  const live = s.live || {};
  const mem = live.memTotal && live.memAvailable != null ? pct(live.memTotal - live.memAvailable, live.memTotal) : null;
  const [rx, rxUnit] = fmtRate(live.rx), [tx, txUnit] = fmtRate(live.tx);
  rows.push(h('div', 'tn-meters',
    meter('cpu', t('w.truenas.cpu'), live.cpu != null ? Math.round(live.cpu) + '%' : '—', live.cpuTemp != null ? pcDeg(live.cpuTemp) + '°' : null),
    meter('ram', t('w.truenas.memory'), mem != null ? mem + '%' : '—', live.arc != null ? t('w.truenas.arc', { size: size(live.arc) }) : null),
    meter('net', t('w.truenas.network'), live.rx != null ? '↓ ' + rx + ' ' + rxUnit : '—', live.tx != null ? '↑ ' + tx + ' ' + txUnit : null)));
  return h('div', 'kp-card tn-card', ...rows);
}

function pool(p, small) {
  const used = pct(p.used, p.size);
  const layout = p.disks > 1 ? t('w.truenas.disks', { layout: p.layout || '', n: p.disks }) : p.layout === 'DISK' || p.disks === 1 ? t('w.truenas.single') : p.layout;
  const tag = h('span', 'tn-tag ' + tone(p), p.status || '?');
  const lines = small
    ? [h('div', 'tn-pool-name', h('b', null, p.name), tag), h('div', 'kp-info', t('w.truenas.usedOf', { used: size(p.used), total: size(p.size) }))]
    : [h('div', 'tn-pool-name', h('b', null, p.name), tag),
      h('div', 'tn-l1', t('w.truenas.usedOf', { used: size(p.used), total: size(p.size) })),
      h('div', 'kp-info', [layout, scan(p.scan)].filter(Boolean).join(' · '))];
  if (p.errors > 0) lines.push(h('div', 'st-error', t('w.truenas.errors', { n: p.errors })));
  return h('div', 'tn-pool' + (small ? ' small' : ''), ring(used, tone(p)), h('div', 'tn-pool-text', ...lines));
}

function pools(s) {
  const info = s.info || {};
  const rows = [head(s, info.hostname || s.name, info.version || '')];
  if (s.state === 'error') rows.push(h('div', 'st-error', err(s.errorKind)));
  const list = (s.pools || []).map((p) => pool(p, false));
  if (s.boot) list.push(pool({ ...s.boot, name: t('w.truenas.boot') }, true));
  if (list.length) rows.push(h('div', 'tn-pools', ...list));
  return h('div', 'kp-card tn-card', ...rows);
}

/** The head and the connection's error; the card itself when the server has not answered yet. */
function frame(s, status) {
  const info = s.info || {};
  const rows = [head(s, info.hostname || s.name, status)];
  if (s.state === 'error') rows.push(h('div', 'st-error', err(s.errorKind)));
  return rows;
}

const LEVEL = { EMERGENCY: 'err', ALERT: 'err', CRITICAL: 'err', ERROR: 'err', WARNING: 'warn' };

function alerts(s) {
  const list = s.alerts;
  const rows = frame(s, list?.length ? String(list.length) : '');
  if (s.state !== 'connected') return h('div', 'kp-card tn-card', ...rows);
  // connected without alerts: the key's role may not read them
  if (!list) rows.push(h('div', 'tn-note', t('w.truenas.err.role')));
  else if (!list.length) rows.push(h('div', 'tn-health ok', h('span', 'mq-dot'), h('span', null, t('w.truenas.noAlerts'))));
  else rows.push(h('div', 'tn-list', ...list.map((a) => h('div', 'tn-alert ' + (LEVEL[a.level] || 'info'), h('span', 'mq-dot'),
    h('div', 'tn-alert-text', h('span', 'tn-msg', a.text || a.klass || '?'), a.at ? h('span', 'kp-info', ago(a.at)) : null)))));
  return h('div', 'kp-card tn-card', ...rows);
}

/** Warm and hot for a disk of this type, in °C: spinning disks run cooler than SSDs, NVMe drives hotter. */
const LIMITS = { HDD: [45, 55], SSD: [60, 70], NVME: [70, 80] };

function disks(s) {
  const list = s.disks;
  const rows = frame(s, '');
  if (s.state !== 'connected') return h('div', 'kp-card tn-card', ...rows);
  if (!list) { rows.push(h('div', 'tn-note', t('w.truenas.err.role'))); return h('div', 'kp-card tn-card', ...rows); }
  if (!list.length) { rows.push(h('div', 'tn-note', t('w.truenas.noDisks'))); return h('div', 'kp-card tn-card', ...rows); }
  const deg = (c) => (c == null ? '—' : pcDeg(c) + degUnit());
  rows.push(h('div', 'tn-list', ...list.map((d) => {
    // TrueNAS calls an NVMe drive an SSD: its device name tells it apart
    const [warm, hot] = LIMITS[/^nvme/.test(d.name) ? 'NVME' : String(d.type || '').toUpperCase()] || LIMITS.SSD;
    const cls = d.temp == null ? 'unk' : d.temp >= hot ? 'err' : d.temp >= warm ? 'warn' : 'ok';
    const sub = [d.model, d.size ? size(d.size) : null].filter(Boolean).join(' · ');
    return h('div', 'tn-disk',
      h('div', 'tn-disk-text', h('div', 'tn-pool-name', h('b', null, d.name), d.pool ? h('span', 'tn-tag unk', d.pool) : null),
        sub ? h('div', 'kp-info', sub) : null),
      h('div', 'tn-temp ' + cls, h('b', null, deg(d.temp)),
        d.min != null && d.max != null ? h('span', 'kp-info', t('w.truenas.lastHour', { min: pcDeg(d.min), max: deg(d.max) })) : null));
  })));
  return h('div', 'kp-card tn-card', ...rows);
}

W.truenas = {
  needs: ['tick'],
  create(box, { o }) {
    let data = null, failed = false, okAt = 0, lastKey = '';
    const load = () => api('/truenas', 'GET', 5000).then((r) => { data = r; failed = false; }, () => { failed = true; });
    const render = () => {
      // the times of the answer and of each read change on every poll: the minute stands in for them, so an unchanged
      // server is not rebuilt every 5 s, and the uptime and the scrub's age still move on
      const key = JSON.stringify([data, failed, o.show, o.server, Math.floor(Date.now() / 60000)],
        (k, v) => (k === 'at' || k === 'updated' || k === 'uptimeAt' ? undefined : v));
      if (key === lastKey) return;
      lastKey = key;
      if (!data) { box.replaceChildren(h('div', 'empty', t(failed ? 'w.unavailable' : 'w.loading'))); return; }
      if (!data.enabled) { box.replaceChildren(h('div', 'empty', t('w.truenas.turnOn'))); return; }
      const servers = data.servers || [];
      const want = String(o.server || '').trim().toLowerCase();
      const s = want ? servers.find((x) => x.name.toLowerCase() === want) : servers[0];
      if (!s) { box.replaceChildren(h('div', 'empty', t(want ? 'w.truenas.notFound' : 'w.truenas.none'))); return; }
      const card = { pools, alerts, disks }[o.show]?.(s) || overview(s);
      // a request that failed keeps the last answer on screen, and says how old it is
      box.replaceChildren(...[failed && okAt ? h('div', 'st-error', t('w.klipper.stale', { age: ago(okAt) })) : null, card].filter(Boolean));
    };
    const tick = every(5000, async () => { await load(); if (data && !failed) okAt = Date.now(); render(); });
    return { update: () => { tick(); render(); } };
  },
};
