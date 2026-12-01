// Builds TREK for Dopame OS. `acdev build` runs this through the `build` script in package.json.
//
//   upstream/ (TREK, pinned)  --copy-->  build/work  --patches/-->  bun install + build
//   build/work/client/dist          --> dist/            (the app's web pages; index.html is the entry)
//   build/work/server/dist, assets  --> dist/trek/server (run by src/server.ts as a Bun child)
//   production node_modules         --> dist/trek/node_modules (host platform, better-sqlite3 -> bun:sqlite shim)
//
// Uses only Bun, git and tar, so it runs the same on a developer machine and in CI.
import { $ } from 'bun';
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import path from 'node:path';

const ROOT = path.resolve(import.meta.dir, '..');
const UPSTREAM = path.join(ROOT, 'upstream');
const BUILD = path.join(ROOT, 'build');
const WORK = path.join(BUILD, 'work');
const STAGE = path.join(BUILD, 'stage');
const OUT = path.join(ROOT, 'dist');
const TREK_TAG = 'v5.2.2';
const TREK_REPO = 'https://github.com/liketrek/TREK';
const FORCE = process.argv.includes('--clean'); // rebuild TREK even if upstream/ and patches/ are unchanged

const step = (s: string) => console.log(`[trek-build] ${s}`);
$.cwd(ROOT);
$.throws(true);

// 1. Upstream source. CI checks out without submodules, so fetch it if missing.
async function ensureUpstream() {
  if (existsSync(path.join(UPSTREAM, 'package.json'))) return;
  step('upstream/ is empty: fetching the submodule');
  try {
    await $`git submodule update --init --depth 1 upstream`.quiet();
  } catch {
    step(`git submodule failed; downloading ${TREK_TAG} tarball`);
    rmSync(UPSTREAM, { recursive: true, force: true });
    mkdirSync(UPSTREAM, { recursive: true });
    const res = await fetch(`${TREK_REPO}/archive/refs/tags/${TREK_TAG}.tar.gz`);
    if (!res.ok) throw new Error(`download failed: ${res.status}`);
    const tgz = path.join(BUILD, 'trek.tar.gz');
    mkdirSync(BUILD, { recursive: true });
    await Bun.write(tgz, res);
    await $`tar -xzf ${tgz} -C ${UPSTREAM} --strip-components=1`;
  }
}

// 2. A patched copy of upstream to build in (upstream/ itself is never modified).
async function prepareWork() {
  rmSync(WORK, { recursive: true, force: true });
  mkdirSync(WORK, { recursive: true });
  step('copying upstream -> build/work');
  for (const name of readdirSync(UPSTREAM)) {
    if (['.git', 'node_modules', 'wiki', 'docs', 'charts', 'plugin-sdk'].includes(name)) continue;
    cpSync(path.join(UPSTREAM, name), path.join(WORK, name), { recursive: true, filter: (src) => !src.includes(`${path.sep}node_modules`) });
  }
  const patches = readdirSync(path.join(ROOT, 'patches')).filter((f) => f.endsWith('.patch')).sort();
  // build/work lives inside this repo; give it its own .git so `git apply` resolves paths against it
  // (otherwise git silently skips every file that is "outside" the outer repo's matching path).
  git(['init', '-q']);
  git(['add', '-A']);
  git(['-c', 'user.name=build', '-c', 'user.email=build@localhost', 'commit', '-qm', 'upstream']);
  for (const p of patches) {
    step(`applying patches/${p}`);
    const file = path.join(ROOT, 'patches', p);
    git(['apply', '--whitespace=nowarn', file]);
    if (!git(['status', '--porcelain', '--untracked-files=all'])) throw new Error(`patch ${p} changed nothing`);
    git(['add', '-A']);
    git(['-c', 'user.name=build', '-c', 'user.email=build@localhost', 'commit', '-qm', p]);
  }
}

function git(args: string[]): string {
  const r = Bun.spawnSync(['git', ...args], { cwd: WORK, stdout: 'pipe', stderr: 'pipe' });
  if (r.exitCode !== 0) throw new Error(`git ${args.join(' ')} failed:\n${r.stderr.toString()}`);
  return r.stdout.toString().trim();
}

// 3. Install and build shared -> server -> client with Bun (`node` in their scripts runs as Bun).
async function buildTrek() {
  step('installing TREK dependencies (bun install)');
  await $`bun install --no-summary`.cwd(WORK);
  for (const ws of ['shared', 'server', 'client']) {
    step(`building ${ws}`);
    await $`bun --bun run build`.cwd(path.join(WORK, ws));
  }
}

// 4. A production-only dependency tree for the server.
async function stageServer() {
  rmSync(STAGE, { recursive: true, force: true });
  mkdirSync(STAGE, { recursive: true });
  const rootPkg = JSON.parse(readFileSync(path.join(WORK, 'package.json'), 'utf8'));
  const serverPkg = JSON.parse(readFileSync(path.join(WORK, 'server', 'package.json'), 'utf8'));
  const deps = { ...serverPkg.dependencies };
  delete deps['@trek/shared']; // copied in below as a real directory
  // Build-time only, never imported by dist/ at runtime.
  for (const d of ['typescript', 'tsx', 'tsconfig-paths', '@mikro-orm/cli']) delete deps[d];
  writeFileSync(
    path.join(STAGE, 'package.json'),
    JSON.stringify({ name: 'trek-runtime', private: true, version: serverPkg.version, dependencies: deps, overrides: rootPkg.overrides ?? {} }, null, 2),
  );
  // Native addons (@napi-rs/canvas for pdf.js) are installed for the build host: Linux x64 in CI and on
  // the acceptance machine (= Dopame OS), the developer's own platform locally.
  step(`installing production server dependencies for ${process.platform}-${process.arch}`);
  await $`bun install --production --no-summary`.cwd(STAGE);

  const nm = path.join(STAGE, 'node_modules');
  // Bun cannot load better-sqlite3's V8 addon: use the bun:sqlite facade.
  rmSync(path.join(nm, 'better-sqlite3'), { recursive: true, force: true });
  cpSync(path.join(ROOT, 'shims', 'better-sqlite3'), path.join(nm, 'better-sqlite3'), { recursive: true });
  // The workspace package as a real directory (a symlink would be rewritten to an absolute host path).
  const shared = path.join(nm, '@trek', 'shared');
  rmSync(shared, { recursive: true, force: true });
  mkdirSync(shared, { recursive: true });
  cpSync(path.join(WORK, 'shared', 'package.json'), path.join(shared, 'package.json'));
  cpSync(path.join(WORK, 'shared', 'dist'), path.join(shared, 'dist'), { recursive: true });
  // Postgres engine is unused on Dopame (SQLite only) but imported eagerly; keep it. Drop native
  // build leftovers that are never loaded.
  for (const junk of ['.cache', '.bin']) rmSync(path.join(nm, junk), { recursive: true, force: true });
  for (const f of readdirSync(path.join(shared, 'dist'))) if (/\.d\.[cm]?ts$/.test(f)) rmSync(path.join(shared, 'dist', f));
}

// 5. Assemble dist/: client pages at the root, the server tree under trek/.
function assemble() {
  rmSync(OUT, { recursive: true, force: true });
  step('assembling dist/');
  cpSync(path.join(WORK, 'client', 'dist'), OUT, {
    recursive: true,
    // The precompressed copies are for TREK's own static server; the Dopame runtime serves the originals.
    filter: (src) => !/\.(br|gz)$/.test(src),
  });
  // Service workers do not exist on Dopame; drop the registration so the page does not try.
  for (const f of ['registerSW.js', 'sw.js', 'sw-push.js']) rmSync(path.join(OUT, f), { force: true });
  // The Dopame bridge (src/page/dopame-bridge.js) runs first and starts TREK's entry module itself once the
  // server answers; external links go to the system browser.
  for (const f of readdirSync(path.join(ROOT, 'src', 'page'))) if (f.endsWith('.js')) cpSync(path.join(ROOT, 'src', 'page', f), path.join(OUT, f));
  const indexPath = path.join(OUT, 'index.html');
  let html = readFileSync(indexPath, 'utf8').replace(/<script[^>]*src="\/registerSW\.js"[^>]*><\/script>\s*/g, '');
  const entry = /<script type="module"([^>]*) src="(\/assets\/index-[^"]+\.js)"><\/script>/;
  if (!entry.test(html)) throw new Error('index.html: TREK entry module not found');
  html = html.replace(entry, '<script type="dopame-deferred-module"$1 src="$2"></script>');
  html = html.replace('<head>', '<head>\n    <script type="module" src="/dopame-bridge.js"></script>');
  writeFileSync(indexPath, html);

  const trek = path.join(OUT, 'trek');
  mkdirSync(path.join(trek, 'server'), { recursive: true });
  cpSync(path.join(WORK, 'server', 'dist'), path.join(trek, 'server', 'dist'), { recursive: true, filter: (s) => !s.endsWith('.map') });
  cpSync(path.join(WORK, 'server', 'assets'), path.join(trek, 'server', 'assets'), { recursive: true });
  cpSync(path.join(WORK, 'server', 'package.json'), path.join(trek, 'server', 'package.json'));
  cpSync(path.join(STAGE, 'node_modules'), path.join(trek, 'node_modules'), { recursive: true, verbatimSymlinks: true });
  cpSync(path.join(WORK, 'LICENSE'), path.join(trek, 'LICENSE'));
}

function du(dir: string): number {
  let n = 0;
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) n += du(p);
    else if (e.isFile()) n += statSync(p).size;
  }
  return n;
}

// What build/work was built from: the upstream version plus every patch. Unchanged -> reuse it.
async function sourceStamp(): Promise<string> {
  const h = new Bun.CryptoHasher('sha256');
  h.update(readFileSync(path.join(UPSTREAM, 'package.json')));
  for (const p of readdirSync(path.join(ROOT, 'patches')).sort()) h.update(p + readFileSync(path.join(ROOT, 'patches', p)));
  return h.digest('hex');
}

const t0 = Date.now();
await ensureUpstream();
const stamp = await sourceStamp();
const stampFile = path.join(BUILD, 'work.stamp');
const built = existsSync(path.join(WORK, 'client', 'dist', 'index.html')) && existsSync(stampFile) && readFileSync(stampFile, 'utf8') === stamp;
if (FORCE || !built) {
  await prepareWork();
  await buildTrek();
  writeFileSync(stampFile, stamp);
} else {
  step('upstream/ and patches/ unchanged: reusing build/work (pass --clean to rebuild)');
}
await stageServer();
assemble();
step(`done in ${((Date.now() - t0) / 1000).toFixed(0)} s, dist/ is ${(du(OUT) / 1048576).toFixed(0)} MB`);
