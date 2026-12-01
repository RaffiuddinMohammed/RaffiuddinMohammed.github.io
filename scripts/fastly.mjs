// Fastly status for GitHub Actions: fetches the page with curl and parses it with fastly-core.mjs.
// Shared by fetch-netmap.mjs (data centres on the map) and fetch-outages.mjs (one row in Outage watch).
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { fastlyFrom, FASTLY_URL, FASTLY_UA } from './fastly-core.mjs';

export { FASTLY_URL };
const run = promisify(execFile);

async function page(path) {
  const { stdout } = await run('curl', ['-sSfL', '--max-time', '30', '--retry', '2', '-A', FASTLY_UA, FASTLY_URL + path], { maxBuffer: 20 * 1024 * 1024 });
  return stdout;
}

export const fastly = () => fastlyFrom(page);
