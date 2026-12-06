// Dopame backend for TREK: runs the compiled TREK server (NestJS) as a Bun child process.
//
// - The child's listen(3000) must land on the app socket. The runtime preloads acde-listen.js
//   (listen(P) -> $ACDE_APP_SOCKETS/P.sock) into this process only, so we pass it on to the child.
// - All writable state (SQLite database, uploads, keys) goes to $ACDE_APP_DATA via TREK_DATA_ROOT
//   (patches/0001); the install directory is read-only.
// - The page is http://acde.local without TLS, so TREK's session cookie must not be Secure, and it must
//   carry an expiry: the web view drops browser-session cookies on reload (patches/0004).
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync } from 'node:fs';
import path from 'node:path';

const here = import.meta.dir; // .acde/backend/src with acdev 1.2.3 (.acde/backend with 0.1.3)
// scripts/build.ts puts the server tree in dist/trek, which the package ships as web/trek.
// It stays there rather than in backend.files: copying it would ship the 500 MB tree twice.
const candidates = [
  path.resolve(here, '..', '..', 'web', 'trek', 'server'), // acdev 1.2.3: backend/src -> web/trek
  path.resolve(here, '..', 'web', 'trek', 'server'), // acdev 0.1.3: backend -> web/trek
  path.resolve(here, '..', '..', 'dist', 'trek', 'server'),
  path.resolve(here, '..', 'dist', 'trek', 'server'),
];
const serverDir = candidates.find((d) => existsSync(path.join(d, 'dist', 'index.js')));
if (!serverDir) {
  console.error('[trek] server tree not found in', candidates);
  process.exit(1);
}
const dataRoot = process.env.ACDE_APP_DATA ?? path.resolve('.trek-data');
mkdirSync(dataRoot, { recursive: true });

const preload = path.join(here, 'acde-listen.js');
const preloadArgs = existsSync(preload) ? ['--preload', preload] : [];

const child = spawn(process.execPath, [...preloadArgs, path.join(serverDir, 'dist', 'index.js')], {
  cwd: serverDir,
  stdio: 'inherit',
  env: {
    ...process.env,
    NODE_ENV: 'production',
    PORT: process.env.PORT ?? '3000',
    TREK_DATA_ROOT: dataRoot,
    APP_URL: 'http://acde.local',
    ALLOWED_ORIGINS: 'http://acde.local',
    COOKIE_SECURE: 'false',
    // patches/0004: never issue browser-session cookies (they do not survive a reload here).
    TREK_NO_SESSION_COOKIES: '1',
  },
});

// Never leave TREK running without us: forward termination, and kill it if we exit for any reason.
const stop = (signal: NodeJS.Signals) => {
  if (child.exitCode === null) child.kill(signal);
};
process.on('SIGTERM', () => stop('SIGTERM'));
process.on('SIGINT', () => stop('SIGINT'));
process.on('exit', () => stop('SIGKILL'));
child.on('exit', (code, signal) => process.exit(code ?? (signal ? 1 : 0)));
