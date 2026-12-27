// Local weather with an animated icon: top right under the nav on every page, or inside the top bar
// on phones. CSS picks which one shows.
// 1. Rough location (city level, ~10 km) from the news relay's /geo, which reads Cloudflare's own IP lookup:
//    no "Allow location?" prompt, nothing stored.
// 2. Current conditions from Open-Meteo (free, no key), refreshed every 15 minutes while the page is open.
// If either step fails it simply stays hidden.
(() => {
  const chips = [...document.querySelectorAll('.wx')];
  if (!chips.length || !window.fetch) return;
  const relay = chips[0].dataset.relay;
  const KEY = 'wx-v1', TTL = 15 * 60e3;

  // WMO weather codes -> one of our animated icons + words
  const kind = (code, day) => {
    if (code === 0) return [day ? 'sun' : 'moon', day ? 'Sunny' : 'Clear'];
    if (code <= 2) return [day ? 'partly' : 'partly-night', 'Partly cloudy'];
    if (code === 3) return ['cloud', 'Cloudy'];
    if (code === 45 || code === 48) return ['fog', 'Foggy'];
    if (code >= 51 && code <= 57) return ['rain', 'Drizzle'];
    if ((code >= 61 && code <= 67) || (code >= 80 && code <= 82)) return ['rain', [65, 67, 82].includes(code) ? 'Heavy rain' : 'Rain'];
    if ((code >= 71 && code <= 77) || code === 85 || code === 86) return ['snow', 'Snow'];
    if (code >= 95) return ['storm', 'Thunderstorm'];
    return ['cloud', 'Cloudy'];
  };

  const paint = (w) => {
    const [icon, words] = kind(w.code, w.day);
    const where = w.city ? ` in ${w.city}` : '';
    for (const chip of chips) {
      const line = chip.classList.contains('wx-line');
      chip.querySelector('.wx-ico').className = `wx-ico wx-${icon}`;
      chip.querySelector('.wx-t').textContent = `${Math.round(w.temp)}°` + (line ? ` ${words}${where}` : w.city ? ` ${w.city}` : '');
      chip.title = `${words}${where}: ${Math.round(w.temp)}°C, feels like ${Math.round(w.feels)}°C · wind ${Math.round(w.wind)} km/h`;
      chip.setAttribute('aria-label', `Weather${where}: ${words}, ${Math.round(w.temp)} degrees Celsius`);
      chip.hidden = false;
    }
  };

  const load = async () => {
    try { const c = JSON.parse(sessionStorage.getItem(KEY)); if (c && Date.now() - c.at < TTL) return paint(c); } catch {}
    try {
      const g = await (await fetch(new URL('geo', relay), { cache: 'no-store' })).json();
      if (g.lat == null || g.lon == null) return;
      const q = `latitude=${g.lat}&longitude=${g.lon}&current=temperature_2m,apparent_temperature,weather_code,is_day,wind_speed_10m&timezone=auto`;
      const m = await (await fetch(`https://api.open-meteo.com/v1/forecast?${q}`)).json();
      const c = m.current; if (!c) return;
      const w = { at: Date.now(), city: g.city, temp: c.temperature_2m, feels: c.apparent_temperature, code: c.weather_code, day: c.is_day === 1, wind: c.wind_speed_10m };
      try { sessionStorage.setItem(KEY, JSON.stringify(w)); } catch {}
      paint(w);
    } catch { /* stay hidden */ }
  };
  load();
  setInterval(() => { try { sessionStorage.removeItem(KEY); } catch {} load(); }, TTL);
})();
