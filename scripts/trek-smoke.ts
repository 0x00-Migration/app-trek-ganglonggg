// Smoke test for TREK core features against a running backend.
// usage: bun trek-smoke.ts http://localhost:3313
const B = process.argv[2] ?? 'http://localhost:3313';
let cookie = '';
let csrf = '';
async function api(method: string, path: string, body?: unknown) {
  const headers: Record<string, string> = { 'content-type': 'application/json', origin: B };
  if (cookie) headers.cookie = cookie;
  if (csrf) headers['x-csrf-token'] = csrf;
  const r = await fetch(B + '/api' + path, { method, headers, body: body ? JSON.stringify(body) : undefined });
  for (const c of r.headers.getSetCookie()) {
    const kv = c.split(';')[0];
    const name = kv.split('=')[0];
    cookie = cookie.split('; ').filter((x) => x && !x.startsWith(name + '=')).concat(kv).join('; ');
    if (/csrf/i.test(name)) csrf = decodeURIComponent(kv.slice(name.length + 1));
  }
  const text = await r.text();
  let json: any;
  try { json = JSON.parse(text); } catch { json = text; }
  if (!r.ok) throw new Error(`${method} ${path} -> ${r.status}: ${text.slice(0, 300)}`);
  return json;
}
const ok = (m: string) => console.log('PASS', m);

const email = `t${Date.now()}@example.test`;
await api('POST', '/auth/register', { username: 'tester' + Date.now(), email, password: 'Str0ng-Passw0rd!x' });
await api('POST', '/auth/login', { email, password: 'Str0ng-Passw0rd!x' });
const me = await api('GET', '/auth/me');
ok('1 register+login as ' + (me.user?.email ?? JSON.stringify(me).slice(0, 80)));

const trip = await api('POST', '/trips', { title: 'Kyoto', start_date: '2027-03-01', end_date: '2027-03-03' });
const tripId = trip.trip?.id ?? trip.id;
const days = await api('GET', `/trips/${tripId}/days`);
const dayList = days.days ?? days;
const dayId = dayList[0].id;
const place = await api('POST', `/trips/${tripId}/places`, { name: 'Fushimi Inari', lat: 34.9671, lng: 135.7727 });
const placeId = place.place?.id ?? place.id;

// WebSocket: second "window" joins the trip and should see the next change live.
const { token } = await api('POST', '/auth/ws-token');
const ws = new WebSocket(B.replace(/^http/, 'ws') + '/ws?token=' + token);
const got: any[] = [];
await new Promise<void>((res, rej) => { ws.onopen = () => res(); ws.onerror = (e) => rej(e); setTimeout(() => rej(new Error('ws open timeout')), 5000); });
ws.onmessage = (m) => got.push(JSON.parse(String(m.data)));
ws.send(JSON.stringify({ type: 'join', tripId: String(tripId) }));
await Bun.sleep(300);

await api('POST', `/trips/${tripId}/days/${dayId}/assignments`, { place_id: placeId });
const asg = await api('GET', `/trips/${tripId}/days/${dayId}/assignments`);
ok(`2 trip ${tripId} day ${dayId} has ${(asg.assignments ?? asg).length} place(s)`);

await api('POST', `/trips/${tripId}/budget`, { name: 'Hotel', category: 'Accommodation', total_price: 320, currency: 'EUR' });
const budget = await api('GET', `/trips/${tripId}/budget`);
await api('POST', `/trips/${tripId}/reservations`, { title: 'Ryokan', type: 'hotel', day_id: dayId });
const res = await api('GET', `/trips/${tripId}/reservations`);
ok(`3 budget items=${(budget.items ?? budget).length} reservations=${(res.reservations ?? res).length}`);

await Bun.sleep(800);
ws.close();
const types = got.map((m) => m.type);
if (got.length === 0) throw new Error('4 FAIL: no websocket events received');
ok('4 websocket events: ' + [...new Set(types)].join(', '));
