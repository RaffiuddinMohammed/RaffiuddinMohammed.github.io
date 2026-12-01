// Fastly has no status API, so this reads its public status page (www.fastlystatus.com, a StatusCast page) as HTML.
// Shared by fetch-netmap.mjs (data centres on the map) and fetch-outages.mjs (one row in Outage watch).
// If Fastly redesigns the page, parse() throws and both callers keep their last good copy.
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

const run = promisify(execFile);
export const FASTLY_URL = 'https://www.fastlystatus.com';
// The page refuses unknown clients (HTTP 403), so this presents as an ordinary browser
const UA = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36';

async function page(path) {
  const { stdout } = await run('curl', ['-sSfL', '--max-time', '30', '--retry', '2', '-A', UA, FASTLY_URL + path], { maxBuffer: 20 * 1024 * 1024 });
  return stdout;
}

const decode = (s) => s.replace(/&#x([0-9a-f]+);/gi, (_, h) => String.fromCodePoint(parseInt(h, 16)))
  .replace(/&#(\d+);/g, (_, d) => String.fromCodePoint(+d)).replace(/&amp;/g, '&').replace(/&quot;/g, '"').replace(/&#39;|&apos;/g, "'").trim();
const RANK = { ok: 0, maint: 1, minor: 2, major: 3 };

// Today's icon per data centre. "informational" means Fastly posted a notice that mentions it, not that anything is wrong.
const ICON = {
  available: ['ok', 'Operational'], informational: ['ok', 'Operational'], maintenance: ['maint', 'Maintenance'],
  degradedperformance: ['minor', 'Degraded'], degraded: ['minor', 'Degraded'], partialoutage: ['minor', 'Degraded'],
  unavailable: ['major', 'Unavailable'], serviceunavailable: ['major', 'Unavailable'], majoroutage: ['major', 'Unavailable'],
};

function pops(html) {
  const rows = [...html.matchAll(/<tr data-id="(\d+)" data-pid="(\d*)"[\s\S]*?<\/tr>/g)];
  const names = Object.fromEntries(rows.map((r) => [r[1], decode(r[0].match(/aria-label="Incidents for ([^"]+)"/)?.[1] ?? '')]));
  const byCode = {};
  for (const [row, , pid] of rows) {
    const m = decode(row.match(/aria-label="Incidents for ([^"]+)"/)?.[1] ?? '').match(/^(.*?)\s*\(([A-Z]{3})\)$/);
    if (!m) continue;
    // first dated cell is today; the rest are the previous six days
    const icon = row.match(/data-start="[^"]+"[\s\S]*?component-([a-z]+)/)?.[1] ?? 'available';
    const [level, word] = ICON[icon] ?? ['minor', icon];
    const p = { code: m[2], name: m[1], region: names[pid] || 'Other', level, word, notice: icon === 'informational' };
    const was = byCode[p.code]; // a city can sit under more than one tab: keep the worst state
    if (!was || RANK[level] > RANK[was.level]) byCode[p.code] = { ...p, notice: p.notice || !!was?.notice };
    else was.notice ||= p.notice;
  }
  return Object.values(byCode);
}

function posts(html) {
  return html.split('class="row incident-body').slice(1).map((r) => {
    const cls = r.slice(0, 300);
    const type = cls.match(/incident-type-([a-z]+)/)?.[1];
    const status = cls.match(/incident-status-([a-z]+)/)?.[1];
    const worst = cls.match(/incident-mostsevere-status-([a-z]+)/)?.[1];
    const date = r.match(/(\d{2} \w+ \d{4}), (\d{2}:\d{2})/);
    const comps = [...r.matchAll(/aria-label="Component Name">([^<]+)</g)].map((c) => decode(c[1]));
    return {
      id: r.match(/href="\/incident\/(\d+)"/)?.[1], title: decode(r.match(/<h2 class="incident-title"[^>]*>([\s\S]*?)<\/h2>/)?.[1] ?? ''),
      type, status, worst, start: date ? new Date(`${date[1]} ${date[2]} UTC`).toISOString() : null,
      codes: [...new Set(comps.map((c) => c.match(/\(([A-Z]{3})\)$/)?.[1]).filter(Boolean))],
    };
  }).filter((p) => p.id && p.title && p.start);
}

// Fetch and sort Fastly's posts into real incidents (degraded or unavailable, plus "Retrospective" write-ups of them)
// and notices (security advisories, migrations, planned maintenance) that don't mean anything is broken.
export async function fastly() {
  const [home, list] = await Promise.all([page('/'), page('/incidents')]);
  const map = pops(home);
  if (map.length < 50) throw new Error(`only ${map.length} data centres found, the page layout may have changed`);
  const seen = new Set();
  const all = [...posts(home), ...posts(list)].filter((p) => !seen.has(p.id) && seen.add(p.id));
  if (!all.length) throw new Error('no posts found, the page layout may have changed');
  const url = (p) => `${FASTLY_URL}/incident/${p.id}`;
  const isIncident = (p) => /degraded|unavailable|outage/.test(`${p.type} ${p.worst}`) || /^retrospective/i.test(p.title);
  const incidents = all.filter(isIncident).map((p) => ({
    id: `fastly-${p.id}`, provider: 'Fastly', codes: p.codes, title: p.title.replace(/^Retrospective:\s*/i, ''),
    impact: /unavailable|outage/.test(p.worst) ? 'major' : 'minor', start: p.start,
    // StatusCast only shows when a post was opened; a closed one ended at some point we can't see
    end: p.status === 'closed' ? p.start : null, endUnknown: p.status === 'closed', url: url(p),
  }));
  const notices = all.filter((p) => !isIncident(p) && p.status !== 'closed').map((p) => ({
    title: p.title, kind: p.type === 'scheduledmaintenance' ? 'Maintenance' : 'Notice',
    when: p.start, upcoming: p.status === 'future', codes: p.codes, url: url(p),
  }));
  return { pops: map, incidents, notices };
}
