// Outage watch sources: how each service's public status page is read and turned into a level + note.
// No Node-only imports, so the same rules run in two places and can never disagree:
//   - scripts/fetch-outages.mjs (GitHub Actions, every 30 min): builds the page and the 30-day incident log
//   - worker/outage-live (Cloudflare, about every minute): live tiles and the outage pill in the browser
// sources({ getJSON, getBytes, fastly, since, history }):
//   getJSON(url) → parsed JSON, getBytes(url) → Uint8Array, fastly() → fastly-core result,
//   since = oldest incident to keep (ms), history = false skips the extra incident-list calls the live view doesn't need.
import { FASTLY_URL } from './fastly-core.mjs';

// Services on Atlassian Statuspage share one JSON API: current state + their last 50 incidents
export const STATUSPAGE = [
  ['GitHub', 'www.githubstatus.com'],
  ['Cloudflare', 'www.cloudflarestatus.com'],
  ['OpenAI', 'status.openai.com'],
  ['Atlassian', 'status.atlassian.com'],
  ['Stripe', 'www.stripestatus.com'],
  ['Reddit', 'www.redditstatus.com'],
  ['Dropbox', 'status.dropbox.com'],
  ['Figma', 'status.figma.com'],
  ['Vercel', 'www.vercel-status.com'],
  ['npm', 'status.npmjs.org'],
  ['DigitalOcean', 'status.digitalocean.com'],
  ['Akamai', 'www.akamaistatus.com'],
  ['Claude', 'status.claude.com'],
  ['Zoom', 'www.zoomstatus.com'],
  ['Discord', 'discordstatus.com'],
  ['Shopify', 'www.shopifystatus.com'],
  ['Twilio', 'status.twilio.com'],
  ['Docker', 'www.dockerstatus.com'],
];

const LEVEL = { none: 'ok', minor: 'minor', major: 'major', critical: 'major', maintenance: 'ok' };
const AWS_URL = 'https://health.aws.amazon.com/health/status';

// The AWS feed is UTF-16 JSON with a byte-order mark
function utf16(buf) {
  if (buf[0] === 0xfe && buf[1] === 0xff) return new TextDecoder('utf-16be').decode(buf.subarray(2));
  if (buf[0] === 0xff && buf[1] === 0xfe) return new TextDecoder('utf-16le').decode(buf.subarray(2));
  return new TextDecoder('utf-8').decode(buf);
}

export function sources({ getJSON, getBytes, fastly, since, history = true }) {
  async function statuspage([name, host]) {
    // history: summary (status + open incidents) + the last 50 incidents. Live: the two tiny endpoints that
    // carry the same status and open incidents, without the per-component detail (saves CPU in the Worker).
    const [sum, inc] = history
      ? await Promise.all([getJSON(`https://${host}/api/v2/summary.json`), getJSON(`https://${host}/api/v2/incidents.json`)])
      : await Promise.all([getJSON(`https://${host}/api/v2/status.json`), getJSON(`https://${host}/api/v2/incidents/unresolved.json`)])
        .then(([st, un]) => [{ status: st.status, incidents: un.incidents }, null])
        // OpenAI's page (incident.io) copies the Statuspage API but has no unresolved.json; its summary is small anyway
        .catch(async () => [await getJSON(`https://${host}/api/v2/summary.json`), null]);
    const open = sum.incidents ?? [];
    return {
      service: { name, level: LEVEL[sum.status.indicator] ?? 'minor', note: open[0]?.name ?? sum.status.description, url: `https://${host}` },
      incidents: (inc?.incidents ?? [])
        .filter((i) => Date.parse(i.created_at) > since && i.impact !== 'none')
        .map((i) => ({ service: name, title: i.name, impact: i.impact === 'critical' ? 'major' : i.impact,
          start: i.created_at, end: i.resolved_at ?? null, url: i.shortlink ?? `https://${host}` })),
    };
  }

  // Google Cloud publishes every incident with start/end
  async function google() {
    const all = await getJSON('https://status.cloud.google.com/incidents.json');
    const open = all.filter((i) => !i.end);
    return {
      service: { name: 'Google Cloud', level: open.some((i) => i.severity === 'high') ? 'major' : open.length ? 'minor' : 'ok',
        note: open[0]?.external_desc ?? 'All services operational', url: 'https://status.cloud.google.com' },
      incidents: history ? all.filter((i) => Date.parse(i.begin) > since).map((i) => ({ service: 'Google Cloud', title: i.external_desc,
        impact: i.severity === 'high' ? 'major' : 'minor', start: i.begin, end: i.end ?? null,
        url: `https://status.cloud.google.com/${i.uri ?? ''}` })) : [],
    };
  }

  // Microsoft 365 and Slack only publish what is happening now, so their history is the log we build ourselves
  async function microsoft() {
    const rows = await getJSON('https://status.cloud.microsoft/api/posts/m365Consumer');
    const bad = rows.filter((r) => r.Status && r.Status !== 'Operational');
    return {
      service: { name: 'Microsoft 365', level: bad.some((r) => /outage|interruption/i.test(r.Status)) ? 'major' : bad.length ? 'minor' : 'ok',
        note: bad[0]?.Title || bad[0]?.Status || 'All services operational', url: 'https://status.cloud.microsoft' },
      active: bad.map((r) => ({ service: 'Microsoft 365', title: r.Title || `${r.ServiceDisplayName}: ${r.Status}`,
        impact: /outage|interruption/i.test(r.Status) ? 'major' : 'minor', url: 'https://status.cloud.microsoft', observed: true })),
    };
  }

  async function slack() {
    const s = await getJSON('https://slack-status.com/api/v2.0.0/current');
    const act = s.active_incidents ?? [];
    return {
      service: { name: 'Slack', level: act.some((i) => i.type === 'outage') ? 'major' : act.length ? 'minor' : 'ok',
        note: act[0]?.title ?? 'All services operational', url: 'https://slack-status.com' },
      active: act.map((i) => ({ service: 'Slack', title: i.title, impact: i.type === 'outage' ? 'major' : 'minor', url: i.url ?? 'https://slack-status.com', observed: true })),
    };
  }

  // Fastly has no API; fastly-core.mjs reads its status page. Notices (advisories, migrations) never count as problems.
  async function fastlyRow() {
    const f = await fastly();
    const open = f.incidents.filter((i) => !i.end);
    const bad = f.pops.filter((p) => p.level === 'minor' || p.level === 'major');
    const level = open.some((i) => i.impact === 'major') || bad.some((p) => p.level === 'major') ? 'major' : open.length || bad.length ? 'minor' : 'ok';
    return {
      service: { name: 'Fastly', level, url: FASTLY_URL,
        note: open[0]?.title ?? (bad.length ? `${bad.length} data centre${bad.length > 1 ? 's' : ''} degraded` : 'All services operational') },
      incidents: f.incidents.filter((i) => Date.parse(i.start) > since)
        .map(({ title, impact, start, end, endUnknown, url }) => ({ service: 'Fastly', title, impact, start, end, endUnknown, url })),
    };
  }

  // AWS Health only lists open events (resolved ones drop off), so like M365/Slack its history is our own log.
  // status 3 = disruption, lower = degraded/informational. An event with no update for a week is a long-running
  // regional problem (UAE + Bahrain since March 2026), not news: it is named in the note but doesn't turn the tile amber.
  async function aws() {
    const text = utf16(await getBytes('https://health.aws.amazon.com/public/currentevents'));
    const events = JSON.parse(text.trim() || '[]');
    const lastUpdate = (e) => Math.max(Number(e.date) || 0, ...(e.event_log ?? []).map((l) => Number(l.timestamp) || 0)) * 1000;
    const fresh = events.filter((e) => Date.now() - lastUpdate(e) < 7 * 864e5);
    const longRunning = events.filter((e) => !fresh.includes(e));
    const title = (e) => `${e.service_name}${e.region_name ? ` (${e.region_name})` : ''}: ${e.summary}`;
    return {
      service: { name: 'AWS', url: AWS_URL,
        level: fresh.some((e) => String(e.status) === '3') ? 'major' : fresh.length ? 'minor' : 'ok',
        note: fresh[0] ? title(fresh[0]) : longRunning.length
          ? `Operational, apart from long-running disruption in ${longRunning.map((e) => e.region_name).join(' and ')}` : 'All services operational' },
      active: fresh.map((e) => ({ service: 'AWS', title: title(e), impact: String(e.status) === '3' ? 'major' : 'minor', url: AWS_URL, observed: true })),
    };
  }

  // One job per service, in a fixed order with its name (so a failed job can still be named)
  return [
    ['Microsoft 365', microsoft], ['AWS', aws],
    ...STATUSPAGE.map((sp) => [sp[0], () => statuspage(sp)]),
    ['Fastly', fastlyRow], ['Google Cloud', google], ['Slack', slack],
  ];
}
