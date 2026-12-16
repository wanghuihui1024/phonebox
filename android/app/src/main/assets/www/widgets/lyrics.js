import { D, api, h, haptic, icon, media, mediaPosMs, scrollBehavior, seekMedia, t } from '../main.js';
import { W } from '../registry.js';

// ---------------------------------------------------------------- lyrics (LRCLIB, asked by the agent)

/** Timed lyrics in LRC form ("[01:02.50] words") as [{ ms, text }] in time order; lines without a time are left out. */
export function parseLrc(text) {
  const lines = [];
  for (const raw of String(text || '').split(/\r?\n/)) {
    const lead = raw.match(/^\s*(?:\[\d{1,3}:\d{1,2}(?:[.:]\d{1,3})?\]\s*)+/);
    if (!lead) continue;
    const stamps = [...lead[0].matchAll(/\[(\d{1,3}):(\d{1,2}(?:[.:]\d{1,3})?)\]/g)];
    const words = raw.slice(lead[0].length).trim();
    // a line sung twice carries two times: "[00:10.00][01:20.00] chorus"
    for (const m of stamps) lines.push({ ms: Math.round((+m[1] * 60 + parseFloat(m[2].replace(':', '.'))) * 1000), text: words });
  }
  return lines.sort((a, b) => a.ms - b.ms);
}

/** The index of the line being sung at `ms` (the last one that has started), or -1 before the first. */
export function lyricAt(lines, ms) {
  let lo = 0, hi = lines.length - 1, at = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (lines[mid].ms <= ms) { at = mid; lo = mid + 1; } else hi = mid - 1;
  }
  return at;
}

/** Per-player timing offsets from lines like "Apple Music=1000" (ms) as a Map of lower-case player name → clamped ms. */
export function parsePlayerOffsets(list) {
  const map = new Map();
  for (const raw of Array.isArray(list) ? list : []) {
    const at = String(raw).lastIndexOf('=');
    const value = String(raw).slice(at + 1).trim();
    const ms = Number(value);
    // "Spotify=" (no value) is skipped, not read as 0: Number('') is 0 and would replace the general offset
    if (at < 1 || value === '' || !Number.isFinite(ms)) continue;
    map.set(String(raw).slice(0, at).trim().toLowerCase(), Math.max(-5000, Math.min(5000, Math.round(ms))));
  }
  return map;
}

/** The offset for the player named `app`: its own line when it has one, else the widget's general offset. */
export function offsetFor(perPlayer, app, general) {
  const own = perPlayer.get(String(app || '').trim().toLowerCase());
  return own === undefined ? general : own;
}

// Synced lyrics: the words of the song playing on the computer, the line being sung lit and kept in the middle. Timed
// lyrics follow the position; plain ones are shown as a page, and so are timed ones when the player reports no position
// (a note says why). Where the words come from is the widget's own choice: LRCLIB (free, no account), which the agent asks
// once per song and only with "Look up lyrics on LRCLIB" on (off by default); or another program's music bar on the
// computer (BrimDeck, Windows), which shows the line being sung — the agent reads it as it changes and times it with the
// player's position, so the phone follows it as it follows timed lyrics.
W.lyrics = {
  needs: ['state', 'fast', 'media'],
  create(box, { o, page, w }) {
    const wq = 'widget=' + encodeURIComponent(`${page.id}/${w.id}`);
    const source = o.source === 'brimdeck' ? 'brimdeck' : 'lrclib';
    const list = h('div', 'ly-list');
    const note = h('div', 'ly-note');
    box.append(h('div', 'w-title', o.title || t('w.lyrics.title')), list, note,
      h('div', 'ly-credit', source === 'brimdeck' ? 'BrimDeck' : 'LRCLIB'));
    const offset = Math.max(-5000, Math.min(5000, Number(o.offset) || 0)); // ms: a positive value shows the lines earlier
    const perPlayer = parsePlayerOffsets(o.playerOffsets); // a lead that depends on the player (Apple Music needs one, others don't)
    const plainToo = o.plain !== false;
    let track = '', result = null, lines = [], rows = [], shown = -2, loading = false, retryAt = 0, timedShown = null, requestGen = 0;
    let askAt = 0; // when to ask the agent again for a music bar's line (it changes as the song goes)
    const trackKey = (m) => (m?.title && !m.phone ? [m.app, m.title, m.artist, m.album, m.durMs].join('\n') : ''); // the agent only knows the computer's songs
    // a player that reports no timeline (no length) gives no position to follow
    const hasPosition = () => Number(media?.durMs) > 0;
    const say = (text) => { note.textContent = text; note.hidden = !text; };
    const asPage = (texts) => texts.map((l) => h('div', 'ly-line' + (l.trim() ? '' : ' gap'), l.trim() || ' '));
    const paint = () => {
      rows = []; shown = -2; timedShown = null; seekable = null;
      box.classList.remove('timed', 'plain');
      if (!track) { list.replaceChildren(); say(t('w.lyrics.idle')); return; }
      if (loading || !result) { list.replaceChildren(); say(t('w.lyrics.loading')); return; }
      const s = result.status;
      if (s === 'off') { list.replaceChildren(); say(t('w.lyrics.off')); return; }
      // the agent found nothing to look up (a title that is all "(Official Video)", say): as with nothing playing
      if (s === 'idle') { list.replaceChildren(); say(t('w.lyrics.idle')); return; }
      // an error, or a status this version of the panel does not know
      if (s !== 'ok' && s !== 'notfound') { list.replaceChildren(); say(t('w.lyrics.error')); return; }
      if (s === 'notfound' || (s === 'ok' && !result.instrumental && !lines.length && !(plainToo && result.plain))) {
        list.replaceChildren(); say(t('w.lyrics.notFound')); return;
      }
      if (result.instrumental && !lines.length) { list.replaceChildren(); say(t('w.lyrics.instrumental')); return; }
      if (lines.length && hasPosition()) {
        box.classList.add('timed');
        timedShown = true;
        rows = lines.map((l) => h('div', 'ly-line' + (l.text ? '' : ' gap'), l.text || icon('music')));
        list.replaceChildren(...rows);
        say('');
        follow(true);
        return;
      }
      box.classList.add('plain');
      if (lines.length) {
        // timed lyrics, but nothing to time them with: the words as a page, and why they don't move
        timedShown = false;
        list.replaceChildren(...asPage(lines.map((l) => l.text)));
        say(t('w.lyrics.noPosition'));
      } else {
        list.replaceChildren(...asPage(String(result.plain).split(/\r?\n/)));
        say(t('w.lyrics.plain'));
      }
      list.scrollTop = 0;
    };
    // a tap on a line plays the song from that line (#744), when the computer's player lets the agent move its position
    const canSeek = () => !!(media && !media.phone && media.canSeek && Number(media.durMs) > 0 && trackKey(media) === track);
    const seekTo = (row) => {
      const i = rows.indexOf(row);
      if (i < 0 || !canSeek()) return;
      // the line is lit when the position plus the offset reaches it, so the song goes to its time minus the offset
      const ms = Math.round(Math.max(0, Math.min(Number(media.durMs), lines[i].ms - offsetFor(perPlayer, media.app, offset))));
      haptic();
      // like the media bar: the new position stays until the agent's next samples have caught up with it
      seekMedia(ms);
      api('/media/seek?ms=' + ms, 'POST').catch(() => {});
      follow(true);
    };
    list.addEventListener('click', (e) => seekTo(e.target.closest('.ly-line')));
    // a keyboard reaches the lines too: each is a button while the player can be moved
    list.addEventListener('keydown', (e) => {
      if ((e.key === 'Enter' || e.key === ' ') && e.target.classList?.contains('ly-line')) { e.preventDefault(); seekTo(e.target); }
    });
    let seekable = null;
    const markSeekable = () => {
      const on = canSeek();
      if (on === seekable) return;
      seekable = on;
      box.classList.toggle('seekable', on);
      // a line without words (a music gap) stays a tap target only: as a button it would have nothing to say
      for (const r of rows) {
        if (on && !r.classList.contains('gap')) { r.tabIndex = 0; r.setAttribute('role', 'button'); } else { r.removeAttribute('tabindex'); r.removeAttribute('role'); }
      }
    };
    const follow = (jump = false) => {
      if (!rows.length || !media) return;
      markSeekable();
      const pos = mediaPosMs(media) + offsetFor(perPlayer, media.app, offset);
      const at = lyricAt(lines, pos);
      if (at === shown && !jump) return;
      shown = at;
      rows.forEach((r, i) => { r.classList.toggle('now', i === at); r.classList.toggle('past', i < at); });
      const el = rows[Math.max(0, at)];
      const top = el.offsetTop - list.clientHeight / 2 + el.offsetHeight / 2;
      if (jump) list.scrollTop = top; else list.scrollTo?.({ top, behavior: scrollBehavior() });
    };
    const fetchFor = async (key, quiet = false) => {
      // only the newest request counts: after A → B → A, the first request for A must not overwrite the second's answer
      const gen = ++requestGen;
      // each widget keeps to its own option, even when another one on the page has the lookup on; a music bar needs no lookup
      if (source === 'lrclib' && o.lookup !== true) { loading = false; result = { status: 'off' }; lines = []; paint(); return; }
      // a quiet ask (the bar's line again, a second later) leaves what is shown alone until the answer says otherwise
      if (!quiet) { loading = true; result = null; lines = []; paint(); }
      let answer;
      try { answer = await api(`/lyrics?${wq}`, 'GET', 20_000); }
      catch (_) { answer = { status: 'error' }; }
      if (gen !== requestGen || key !== track) return; // a newer request (or another song) is under way
      loading = false;
      const next = answer && typeof answer === 'object' ? answer : { status: 'error' };
      if (next.status === 'error') retryAt = Date.now() + (source === 'brimdeck' ? 5_000 : 30_000);
      // the same words as now: nothing to redraw, and the lit line keeps following the position
      if (quiet && next.status === result?.status && next.synced === result?.synced && next.plain === result?.plain) { follow(); return; }
      result = next;
      lines = result.synced ? parseLrc(result.synced) : [];
      paint();
    };
    paint(); // nothing playing yet: the idle note until the first update brings a track
    return {
      update(kind) {
        const key = trackKey(media);
        if (key !== track) {
          track = key;
          if (key) fetchFor(key); else { result = null; lines = []; paint(); }
          return;
        }
        if (key && result?.status === 'error' && !loading && Date.now() > retryAt) { fetchFor(key); return; }
        // a music bar carries one line at a time and no timing: the words arrive as the song goes, so ask again for them
        if (key && source === 'brimdeck' && !loading && Date.now() >= askAt) {
          askAt = Date.now() + 800;
          fetchFor(key, true);
        }
        // the player started or stopped reporting a position: follow the lines, or show them as a page
        if (timedShown !== null && timedShown !== hasPosition()) { paint(); return; }
        if (kind === 'fast' || kind === 'state') follow();
      },
    };
  },
};
