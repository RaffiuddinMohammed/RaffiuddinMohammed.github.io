import { HtmlBasePlugin } from '@11ty/eleventy';

export default function (cfg) {
  cfg.addPlugin(HtmlBasePlugin); // rewrites links when the site lives under a sub-path
  cfg.addPassthroughCopy('src/assets');

  // Small site logos (favicons) for services, news sources and story domains
  const SOURCE_DOMAINS = { 'CNBC': 'cnbc.com', 'Yahoo Finance': 'finance.yahoo.com', 'MarketWatch': 'marketwatch.com', 'Investing.com': 'investing.com',
    'BBC Business': 'bbc.co.uk', 'BBC': 'bbc.co.uk', 'Cointelegraph': 'cointelegraph.com', 'Reuters': 'reuters.com', 'Financial Times': 'ft.com' };
  const SERVICE_DOMAINS = { 'Microsoft 365': 'microsoft.com', 'Google Cloud': 'cloud.google.com', 'npm': 'npmjs.com', 'AWS': 'aws.amazon.com', 'Claude': 'claude.ai', 'Zoom': 'zoom.us', 'Discord': 'discord.com', 'Shopify': 'shopify.com', 'Twilio': 'twilio.com', 'Docker': 'docker.com' };
  cfg.addFilter('favicon', (domain) => domain ? `https://www.google.com/s2/favicons?domain=${encodeURIComponent(domain)}&sz=64` : '');
  cfg.addFilter('sourceDomain', (name) => SOURCE_DOMAINS[name] || '');
  cfg.addFilter('serviceDomain', (name, url) => SERVICE_DOMAINS[name] || String(url || '').replace(/^https?:\/\/(?:www\.|status\.)?/, '').replace(/(?:-?status)?\.(?:com|io|org)$/, '').replace(/^/, '') + '.com');
  cfg.addPassthroughCopy('src/google*.html'); // Search Console ownership file: must stay byte-for-byte
  cfg.ignores.add('src/google*.html'); // ...so copy it, don't render it as a page
  cfg.addGlobalData('built', () => new Date().toISOString());
  // JSON for <script type="application/json"> blocks; escapes "<" so a headline can't close the tag
  cfg.addFilter('json', (v) => JSON.stringify(v).replace(/</g, '\\u003c'));
  // the globe's time slider only needs the date and the countries of each archived day
  cfg.addFilter('globeDays', (days) => (days ?? []).map(({ date, places }) => ({ date, places })));
  cfg.addFilter('monthName', (ym) => new Date(ym + '-01T00:00:00Z').toLocaleDateString('en-GB', { month: 'short', year: 'numeric', timeZone: 'UTC' }));
  // Old market data is hidden, not shown as if it were current. 5 days covers a long weekend (Easter, Christmas)
  cfg.addFilter('isRecent', (day, days = 5) => Boolean(day) && Date.now() - Date.parse(day.slice(0, 10) + 'T21:00:00Z') < days * 864e5);
  // Entries dated from `from` to `to` days from now, in UK time
  const ukDay = (n = 0) => new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/London' }).format(Date.now() + n * 864e5);
  const dayLabel = (d) => new Date(d + 'T12:00:00Z').toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short', timeZone: 'UTC' });
  cfg.addFilter('fromToday', (list, from = 0, to = 366) => (list ?? []).filter((d) => d.date >= ukDay(from) && d.date <= ukDay(to)));
  cfg.addFilter('dayLabel', dayLabel);
  cfg.addFilter('dayFromNow', (n) => dayLabel(ukDay(n)));
  cfg.addFilter('num', (v) => Number(v ?? 0).toLocaleString('en-GB'));
  cfg.addFilter('when', (iso) => iso
    ? new Date(iso).toLocaleString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit', timeZone: 'Europe/London' }) + ' UK'
    : 'not yet');
  cfg.addFilter('day', (d) => new Date(d + 'T00:00:00Z').toLocaleDateString('en-GB', { day: 'numeric', month: 'long', timeZone: 'UTC' }));
  cfg.addFilter('ago', (iso) => {
    const h = Math.round((Date.now() - Date.parse(iso)) / 36e5);
    return h < 1 ? 'just now' : h < 24 ? `${h}h ago` : `${Math.round(h / 24)}d ago`;
  });
  // outage log helpers
  cfg.addFilter('incidentsFor', (incidents, name) => (incidents ?? []).filter((i) => i.service === name));
  cfg.addFilter('rejectLevel', (services, level) => (services ?? []).filter((s) => s.level !== level));
  cfg.addFilter('atLevel', (services, level) => (services ?? []).filter((s) => s.level === level));
  cfg.addFilter('incidentCounts', (list) => Object.entries((list ?? []).reduce((m, i) => ((m[i.service] = (m[i.service] ?? 0) + 1), m), {}))
    .sort((a, b) => b[1] - a[1]).map(([label, value]) => ({ label, value })));
  cfg.addFilter('serviceLinks', (rows) => rows.map((r) => ({ ...r, href: `#service=${encodeURIComponent(r.label)}` })));
  // RSS: one entry when an incident starts and another when it is resolved, newest first
  cfg.addFilter('outageEvents', (list, n) => (list ?? [])
    .flatMap((i) => [{ ...i, kind: 'start', at: i.start }, ...(i.end && !i.endUnknown ? [{ ...i, kind: 'end', at: i.end }] : [])])
    .sort((a, b) => Date.parse(b.at) - Date.parse(a.at)).slice(0, n));
  // State of the internet: incidents per city/region over the last `days`, most first (one incident can hit several cities)
  cfg.addFilter('netRanking', (nm, days = 30) => {
    const from = Date.now() - days * 864e5;
    // Cloudflare and Fastly both name sites by airport code, so the key carries the provider too
    const names = Object.fromEntries([...(nm?.cloudflare ?? []).map((p) => [`Cloudflare:${p.code}`, `${p.name.split(',')[0]} · Cloudflare`]),
      ...(nm?.fastly ?? []).map((p) => [`Fastly:${p.code}`, `${p.name} · Fastly`]),
      ...(nm?.aws ?? []).map((r) => [`AWS:${r.code}`, `${r.name} · AWS`])]);
    const counts = {};
    for (const h of nm?.history ?? []) if (Date.parse(h.end ?? h.start) > from)
      // one count per incident per place, even when a city has two sites (Fastly's LAX + BUR are both "Los Angeles")
      for (const k of new Set(h.codes.map((c) => names[`${h.provider}:${c}`]).filter(Boolean))) counts[k] = (counts[k] ?? 0) + 1; // skips retired codes
    return Object.entries(counts).sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).map(([label, value]) => ({ label, value }));
  });
  cfg.addFilter('recentFor', (history, provider, days) => (history ?? [])
    .filter((h) => h.provider === provider && Date.parse(h.start) > Date.now() - days * 864e5).map(({ title, codes }) => ({ title, codes })));
  cfg.addFilter('netCount', (list, level) => (list ?? []).filter((p) => (level === 'bad' ? p.level === 'minor' || p.level === 'major' : p.level === level)).length);
  // "45 min", "2 h 15 min", "3 days 4 h" (src/dashboards/outages.njk repeats this in JS for the live "ongoing for" clock)
  const span = (start, end) => {
    const m = Math.max(1, Math.round((Date.parse(end) - Date.parse(start)) / 6e4));
    if (m < 60) return `${m} min`;
    if (m < 2880) return `${Math.floor(m / 60)} h` + (m % 60 ? ` ${m % 60} min` : '');
    const d = Math.floor(m / 1440), h = Math.floor((m % 1440) / 60);
    return `${d} days` + (h ? ` ${h} h` : '');
  };
  cfg.addFilter('lasted', span);
  // CV tenure chart: "Oct 2021 – present" -> { months, label: "5 yrs 2 mos" }
  cfg.addFilter('tenure', (dates) => {
    const [a, b] = String(dates).split(/\s*[–-]\s*/);
    const at = (t) => (/present/i.test(t) ? new Date() : new Date(`1 ${t} UTC`));
    const s = at(a), e = at(b || a);
    const months = Math.max(1, (e.getUTCFullYear() - s.getUTCFullYear()) * 12 + e.getUTCMonth() - s.getUTCMonth() + 1);
    const y = Math.floor(months / 12), m = months % 12;
    return { months, label: [y && `${y} yr${y > 1 ? 's' : ''}`, m && `${m} mo${m > 1 ? 's' : ''}`].filter(Boolean).join(' ') };
  });
  cfg.addFilter('ongoingFor', (start) => span(start, new Date().toISOString()));
  // End time: just the clock when it ended on the same UK day it started
  cfg.addFilter('endedAt', (end, start) => {
    const day = (iso) => new Date(iso).toLocaleDateString('en-GB', { timeZone: 'Europe/London' });
    return day(end) === day(start)
      ? new Date(end).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit', timeZone: 'Europe/London' }) + ' UK'
      : new Date(end).toLocaleString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit', timeZone: 'Europe/London' }) + ' UK';
  });
  // The ongoing incident behind a tile that isn't OK (oldest first, so "ongoing for" is the full time)
  cfg.addFilter('ongoingIncident', (incidents, name) => (incidents ?? [])
    .filter((i) => i.service === name && !i.end).sort((a, b) => Date.parse(a.start) - Date.parse(b.start))[0]);
  return { dir: { input: 'src', output: '_site' }, pathPrefix: process.env.PATH_PREFIX || '/' };
}
