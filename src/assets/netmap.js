// State of the internet: a flat dotted world map with Cloudflare data centres (circles), Fastly data centres (diamonds)
// and AWS regions (squares)
// coloured by status. Land dots are the same ones the 3D globe uses (flat [lat, lon, lat, lon, ...]).
(() => {
  const box = document.querySelector('[data-netmap]');
  if (!box) return;
  const NS = 'http://www.w3.org/2000/svg';
  const el = (tag, attrs, parent) => {
    const n = document.createElementNS(NS, tag);
    for (const [k, v] of Object.entries(attrs)) n.setAttribute(k, v);
    parent?.appendChild(n);
    return n;
  };
  const data = JSON.parse(document.getElementById(box.dataset.src).textContent);

  // Equirectangular, cropped to where people live (78°N to 56°S) so the map isn't mostly ice
  const W = 1000, TOP = 78, BOTTOM = -56, H = Math.round(((TOP - BOTTOM) / 360) * W);
  const x = (lon) => ((lon + 180) / 360) * W;
  const y = (lat) => ((TOP - lat) / 360) * W;
  const svg = el('svg', { viewBox: `0 0 ${W} ${H}`, class: 'nm-svg', 'aria-hidden': 'true' }, box);
  const land = el('g', { class: 'nm-land' }, svg);
  const layer = el('g', { class: 'nm-points' }, svg);

  // problems drawn last so they sit on top of the green
  const order = { ok: 0, maint: 1, minor: 2, major: 3 };
  const points = [
    ...data.cf.map((p) => ({ ...p, provider: 'Cloudflare', label: p.name, sub: p.code })),
    ...(data.fastly ?? []).map((p) => ({ ...p, provider: 'Fastly', label: `Fastly ${p.name}`, sub: p.code })),
    ...data.aws.map((r) => ({ ...r, provider: 'AWS', label: `AWS ${r.name}`, sub: r.code })),
  ].sort((a, b) => order[a.level] - order[b.level]);

  for (const p of points) {
    const cx = x(p.lon), cy = y(p.lat), bad = p.level !== 'ok';
    const kind = { AWS: ' aws', Fastly: ' fastly' }[p.provider] ?? '';
    const g = el('g', { class: `nm-pt lvl-${p.level}${kind}${p.notice ? ' has-notice' : ''}`, tabindex: '0', role: 'img',
      'aria-label': `${p.label}: ${p.word}${p.notice ? ', with a Fastly notice' : ''}` }, layer);
    if (p.level === 'minor' || p.level === 'major') el('circle', { class: 'nm-halo', cx, cy, r: p.level === 'major' ? 9 : 6 }, g);
    // a notice is information, not a fault: a thin ring, never a red dot
    if (p.notice) el('circle', { class: 'nm-notice', cx, cy, r: 6 }, g);
    if (p.provider === 'AWS') { const s = bad ? 9 : 7; el('rect', { class: 'nm-dot', x: cx - s / 2, y: cy - s / 2, width: s, height: s, rx: 1.5 }, g); }
    else if (p.provider === 'Fastly') { const s = bad ? 4.6 : 3.6; el('path', { class: 'nm-dot', d: `M${cx},${cy - s}L${cx + s},${cy}L${cx},${cy + s}L${cx - s},${cy}Z` }, g); }
    else el('circle', { class: 'nm-dot', cx, cy, r: bad ? 3.6 : 2.6 }, g);
    g._p = p;
  }

  // tooltip, positioned in CSS pixels relative to the figure
  const tip = document.createElement('div');
  tip.className = 'tooltip';
  tip.setAttribute('role', 'status');
  box.appendChild(tip);
  let pinned = null;
  const show = (g) => {
    const p = g._p, r = g.getBoundingClientRect(), b = box.getBoundingClientRect();
    tip.replaceChildren();
    const t = document.createElement('div'); t.className = 't'; t.textContent = `${p.provider} · ${p.sub}`; tip.appendChild(t);
    const name = document.createElement('div'); name.className = 'nm-tip-name'; name.textContent = p.label; tip.appendChild(name);
    const st = document.createElement('div'); st.className = `nm-tip-st lvl-${p.level}`; st.textContent = p.word; tip.appendChild(st);
    const mine = (list) => (p.provider === 'Fastly' ? (list ?? []).filter((n) => n.codes.includes(p.code)) : []);
    const notes = [...mine(data.notices).map((n) => `${n.kind}: ${n.title}`), ...mine(data.recent).map((n) => `Recent report: ${n.title}`)];
    if (p.notice && !notes.length) notes.push('Fastly posted a note about this location today');
    for (const e of [...(p.events ?? []), ...notes].slice(0, 2)) { const d = document.createElement('div'); d.className = 'nm-tip-ev'; d.textContent = e; tip.appendChild(d); }
    tip.classList.add('on');
    // on phones the map scrolls sideways inside the figure, so work in scrolled coordinates
    const px = r.left + r.width / 2 - b.left + box.scrollLeft, py = r.top + r.height / 2 - b.top;
    let left = px + 14;
    if (left + tip.offsetWidth > box.scrollLeft + b.width) left = px - tip.offsetWidth - 14;
    tip.style.left = Math.max(box.scrollLeft, left) + 'px';
    tip.style.top = Math.min(Math.max(0, py - tip.offsetHeight / 2), b.height - tip.offsetHeight) + 'px';
  };
  const hide = () => { if (!pinned) tip.classList.remove('on'); };
  layer.addEventListener('pointerover', (e) => { const g = e.target.closest('.nm-pt'); if (g && !pinned) show(g); });
  layer.addEventListener('pointerout', hide);
  layer.addEventListener('focusin', (e) => { const g = e.target.closest('.nm-pt'); if (g) show(g); });
  layer.addEventListener('focusout', () => { pinned = null; hide(); });
  // tap on phones: pin the tooltip until the next tap elsewhere
  box.addEventListener('click', (e) => {
    const g = e.target.closest('.nm-pt');
    pinned = g || null;
    if (g) show(g); else tip.classList.remove('on');
  });

  // Everything / Problems only
  const btns = document.querySelectorAll('[data-nm-show]');
  btns.forEach((b) => b.addEventListener('click', () => {
    btns.forEach((o) => o.setAttribute('aria-pressed', String(o === b)));
    box.classList.toggle('only-bad', b.dataset.nmShow === 'bad');
  }));

  // phones: start the sideways-scrolling map on Europe/Africa rather than the Pacific
  if (box.scrollWidth > box.clientWidth) box.scrollLeft = (box.scrollWidth - box.clientWidth) * 0.45;

  // land dots load after the status dots, so the important part paints first
  fetch(box.dataset.dots).then((r) => r.json()).then((d) => {
    let path = '';
    for (let i = 0; i < d.length; i += 2) {
      const lat = d[i], lon = d[i + 1];
      if (lat > TOP || lat < BOTTOM) continue;
      // tiny squares in one path: thousands of dots, one DOM node
      path += `M${(x(lon) - 1.3).toFixed(1)},${(y(lat) - 1.3).toFixed(1)}h2.6v2.6h-2.6z`;
    }
    el('path', { d: path }, land);
  }).catch(() => {});
})();
