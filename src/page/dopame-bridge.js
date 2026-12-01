// Dopame OS bridge for the TREK page. scripts/build.ts puts this before TREK's own entry module and turns that
// entry into <script type="dopame-deferred-module">, so this script decides when TREK starts.
//
// 1. Starting up: on the first launch the TREK server also runs ~350 database migrations before it answers.
//    Until /api/health does, show a startup screen instead of TREK's "cannot reach the server" state.
// 2. Links: the runtime has no browser windows. window.open() returns null and target=_blank links go nowhere.
//    External http(s)/mailto/tel links go to the system (default browser / mail app) through acde:open; links
//    inside TREK open in this window.
import { open as openWith } from 'acde:open';

const ORIGIN = location.origin;
const EXTERNAL = /^(https?:|mailto:|tel:)/i;

function toUrl(raw) {
  try {
    return new URL(String(raw), location.href);
  } catch {
    return null;
  }
}

function openExternal(url) {
  openWith({ kind: 'open-link', url: url.href }).catch((err) => console.warn('[dopame] could not open link', url.href, err));
}

// --- 2. links ---------------------------------------------------------------------------------------------
const nativeOpen = window.open?.bind(window);
window.open = function dopameOpen(raw, target, features) {
  const url = raw == null || raw === '' ? null : toUrl(raw);
  if (url && url.origin !== ORIGIN && EXTERNAL.test(url.href)) {
    openExternal(url);
    return null;
  }
  if (url && url.origin === ORIGIN) {
    location.assign(url.href);
    return window;
  }
  return nativeOpen ? nativeOpen(raw, target, features) : null;
};

document.addEventListener(
  'click',
  (e) => {
    if (e.defaultPrevented || e.button !== 0) return;
    const a = e.target instanceof Element ? e.target.closest('a[href]') : null;
    if (!a) return;
    const url = toUrl(a.getAttribute('href'));
    if (!url || url.origin === ORIGIN || !EXTERNAL.test(url.href)) return;
    e.preventDefault();
    openExternal(url);
  },
  true,
);

// --- 1. starting up ---------------------------------------------------------------------------------------
function startupScreen() {
  const el = document.createElement('div');
  el.id = 'dopame-startup';
  el.setAttribute('role', 'status');
  el.setAttribute('aria-live', 'polite');
  el.style.cssText =
    'position:fixed;inset:0;z-index:2147483000;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:14px;background:#09090b;color:#f4f4f5;font:15px/1.5 system-ui,sans-serif;text-align:center;padding:24px';
  const title = document.createElement('div');
  title.style.cssText = 'font-size:22px;font-weight:600';
  title.textContent = 'TREK';
  const msg = document.createElement('div');
  msg.id = 'dopame-startup-text';
  msg.textContent = 'Starting TREK… The first launch also prepares the database.';
  const bar = document.createElement('div');
  bar.style.cssText = 'width:220px;height:4px;border-radius:2px;background:#27272a;overflow:hidden';
  const fill = document.createElement('div');
  fill.style.cssText = 'width:40%;height:100%;background:#a5b4fc;border-radius:2px;animation:dopame-slide 1.2s ease-in-out infinite';
  bar.append(fill);
  const style = document.createElement('style');
  style.textContent = '@keyframes dopame-slide{0%{transform:translateX(-100%)}100%{transform:translateX(250%)}}';
  el.append(style, title, msg, bar);
  (document.body || document.documentElement).append(el);
  return el;
}

async function serverReady() {
  try {
    const r = await fetch('/api/health', { cache: 'no-store' });
    return r.ok;
  } catch {
    return false;
  }
}

function startTrek() {
  for (const old of document.querySelectorAll('script[type="dopame-deferred-module"]')) {
    const s = document.createElement('script');
    s.type = 'module';
    if (old.hasAttribute('crossorigin')) s.crossOrigin = old.getAttribute('crossorigin');
    s.src = old.getAttribute('src');
    old.replaceWith(s);
  }
  // Menus, shortcuts, quick switcher, opening map files, downloads (src/page/dopame-features.js).
  import('/dopame-features.js').catch((err) => console.error('[dopame] features failed to load', err));
}

async function boot() {
  if (await serverReady()) return startTrek();
  if (!document.body) await new Promise((r) => document.addEventListener('DOMContentLoaded', r, { once: true }));
  const screen = startupScreen();
  const started = Date.now();
  while (!(await serverReady())) {
    await new Promise((r) => setTimeout(r, 1000));
    if (Date.now() - started > 120_000) {
      const t = document.getElementById('dopame-startup-text');
      if (t) t.textContent = 'TREK is taking longer than usual to start. It keeps trying; you can also close and reopen the app.';
    }
  }
  screen.remove();
  startTrek();
}

boot();
