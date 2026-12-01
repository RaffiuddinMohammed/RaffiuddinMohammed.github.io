// Keeps Outage watch live. The build bakes in the status from the last GitHub run (every 30 minutes); this asks
// the outage-live Worker (worker/outage-live) every minute and redraws the outage pill, the home page's live
// pill and, on the Outage watch page, the tiles and summary. The incident log, chart and RSS stay as built.
// Without JS, or if the Worker is down, the built-in status simply stays.
(() => {
  const src = document.querySelector('script[data-outage-live]')?.dataset.outageLive;
  if (!src || !window.fetch) return;
  const WORD = { major: 'Major problem', minor: 'Having issues', ok: 'Operational' };
  const HIST = '<svg class="oc-hist" viewBox="0 0 16 16" width="11" height="11" aria-hidden="true"><path d="M2.5 8a5.5 5.5 0 1 0 1.6-3.9M2 2v3h3M8 5v3.2l2.2 1.4" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/></svg>';
  const clock = (iso) => new Date(iso).toLocaleString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit', timeZone: 'Europe/London' }) + ' UK';
  const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; };
  let last = '';

  // the red/grey pill at the end of the news bar, on every page (markup mirrors outage-chip.njk)
  function chips(services, down, checked) {
    document.querySelectorAll('a.outage-chip').forEach((a) => {
      const past = a.dataset.past ?? '0';
      a.className = `outage-chip lvl-${down.length ? 'major' : 'past'}`;
      a.setAttribute('href', `/dashboards/outages/${down.length ? '#now' : '#incident-log'}`);
      const n = down.length, s = n === 1 ? '' : 's';
      if (n) {
        a.innerHTML = '<span class="st-dot" aria-hidden="true"></span>';
        a.append(el('span', 'oc-long', `${n} outage${s}`), el('span', 'oc-short', String(n)));
        a.title = `Reporting problems: ${down.map((x) => x.name).join(', ')} · checked ${clock(checked)}`;
        a.setAttribute('aria-label', `Outage watch: ${n} service${s} reporting problems`);
      } else {
        a.innerHTML = `<span class="st-dot" aria-hidden="true"></span>${HIST}`;
        a.append(el('span', 'oc-long', `${past} past outages · 30 days`), el('span', 'oc-short', past));
        a.title = `All ${services.length} services running normally now. ${past} incidents in the last 30 days · checked ${clock(checked)}`;
        a.setAttribute('aria-label', `Outage watch: all services running normally, ${past} past incidents in 30 days`);
      }
    });
  }

  // the "Live:" pill under the home page hero (markup mirrors index.njk)
  function homePill(services, down, checked) {
    const p = document.querySelector('a.live-pill'); if (!p) return;
    const worst = down.some((x) => x.level === 'major') ? 'major' : down.length ? 'minor' : 'ok';
    p.className = `live-pill lvl-${worst}`;
    const line = p.querySelector('.lp-body > span:first-child');
    if (line) {
      const names = down.map((x) => x.name);
      line.replaceChildren(el('b', null, 'Live:'), ` ${names.length ? `${names.join(', ')} ${names.length === 1 ? 'is' : 'are'} having problems · ` : ''}${services.length - down.length} of ${services.length} services up`);
    }
    const t = p.querySelector('time[data-ago]');
    if (t) { t.setAttribute('datetime', checked); t.textContent = 'just now'; } // site.js keeps it ticking
  }

  // the tiles and summary on /dashboards/outages/ (markup mirrors outages.njk)
  function page(services, down, checked) {
    const grid = document.querySelector('.status-grid'); if (!grid) return;
    for (const s of services) {
      const tile = grid.querySelector(`.status-tile[data-service="${CSS.escape(s.name)}"]`);
      if (!tile) continue;
      tile.classList.remove('lvl-ok', 'lvl-minor', 'lvl-major'); tile.classList.add(`lvl-${s.level}`);
      tile.dataset.level = s.level; tile.dataset.note = s.level === 'ok' ? '' : s.note || '';
      tile.querySelector('.st-word').textContent = WORD[s.level] ?? s.level;
      tile.querySelectorAll('.st-note').forEach((n) => n.remove());
      const more = tile.querySelector('.st-more');
      if (s.level !== 'ok' && s.note) tile.insertBefore(el('span', 'st-note', s.note), more);
      if (s.stale) tile.insertBefore(el('span', 'st-note muted', "Status page didn't answer; showing the last known state."), more);
    }
    const when = document.querySelector('.live-checked');
    if (when) { when.textContent = clock(checked); when.setAttribute('datetime', checked); }
    const count = document.querySelector('.status-count');
    if (count) {
      count.replaceChildren(...(down.length
        ? [el('b', null, `${down.length} of ${services.length}`), ' services we watch are reporting problems right now.']
        : [`All ${services.length} services we watch are running normally right now.`]));
    }
    document.dispatchEvent(new CustomEvent('outages:live')); // lets the page's filter script redraw "Problems right now"
  }

  async function refresh() {
    if (document.hidden) return;
    try {
      const r = await fetch(src, { cache: 'no-store' });
      if (!r.ok) return;
      const d = await r.json();
      // a service the Worker couldn't read at all has level null: keep what the page already shows for it
      const services = (d.services ?? []).map((s) => {
        if (s.level) return s;
        const tile = document.querySelector(`.status-tile[data-service="${CSS.escape(s.name)}"]`);
        return tile ? { name: s.name, level: tile.dataset.level, note: tile.dataset.note, stale: true } : null;
      }).filter((s) => s && s.level);
      if (services.length < 10 || !d.checked) return; // something is badly off: leave the built page alone
      const down = services.filter((s) => s.level !== 'ok');
      chips(services, down, d.checked);
      homePill(services, down, d.checked);
      const sig = JSON.stringify(services);
      if (sig !== last) { last = sig; page(services, down, d.checked); }
      else { const when = document.querySelector('.live-checked'); if (when) when.textContent = clock(d.checked); }
    } catch { /* offline or Worker down: keep the built status */ }
  }

  refresh();
  setInterval(refresh, 60e3);
  document.addEventListener('visibilitychange', () => { if (!document.hidden) refresh(); });
})();
