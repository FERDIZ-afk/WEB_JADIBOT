// Maintenance panel: saklar admin, gerbang API member, keadaan bertahan
// restart, dan halaman member yang menenangkan (bot tetap aktif).
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { randomBytes, randomUUID, scryptSync } from 'node:crypto';
import { cp, mkdtemp, mkdir, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { readFileSync } from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const sourceRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function fixtureUser(username, role, password) {
  const salt = randomBytes(16).toString('hex');
  const passwordHash = scryptSync(password, salt, 64, { N: 32768, r: 8, p: 1, maxmem: 64 * 1024 * 1024 }).toString('hex');
  return { id: randomUUID(), username, email: `${username}@example.test`, displayName: username, avatar: 'avatar-01', role, salt, passwordHash, verified: true, createdAt: new Date().toISOString() };
}
async function unusedPort() {
  const server = net.createServer();
  await new Promise((resolve, reject) => server.listen(0, '127.0.0.1', resolve).once('error', reject));
  const { port } = server.address();
  await new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
  return port;
}
async function jsonRequest(base, route, { method = 'GET', body, cookie } = {}) {
  const headers = { Origin: base, Accept: 'application/json' };
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  if (cookie) headers.Cookie = cookie;
  const response = await fetch(`${base}${route}`, { method, headers, ...(body === undefined ? {} : { body: JSON.stringify(body) }), signal: AbortSignal.timeout(5000) });
  const payload = await response.json();
  return { status: response.status, payload, cookie: response.headers.get('set-cookie')?.split(';')[0] || null };
}

test('maintenance: member ditolak API saat ON, admin lolos, keadaan bertahan restart', { timeout: 60_000 }, async () => {
  const admin = fixtureUser('fixtureadmin', 'admin', 'FixtureAdmin-Only-Password!');
  const member = fixtureUser('fixturemember', 'member', 'FixtureMember-Only-Password!');
  const temp = await mkdtemp(path.join(os.tmpdir(), 'readsw-maintenance-test-'));
  const root = path.join(temp, 'project');
  const dataDir = path.join(root, 'runtime-data');
  await mkdir(root, { recursive: true });
  await cp(path.join(sourceRoot, 'server'), path.join(root, 'server'), { recursive: true });
  await cp(path.join(sourceRoot, 'public'), path.join(root, 'public'), { recursive: true });
  await cp(path.join(sourceRoot, 'package.json'), path.join(root, 'package.json'));
  await symlink(path.join(sourceRoot, 'node_modules'), path.join(root, 'node_modules'), 'dir');
  await mkdir(dataDir, { recursive: true });
  await writeFile(path.join(dataDir, 'store.json'), JSON.stringify({ users: [admin, member], pendingRegistrations: [], bots: [], sessions: [], pairingLogs: [], loginHistory: [] }));
  const port = await unusedPort();
  const base = `http://127.0.0.1:${port}`;
  const env = { ...process.env, HOST: '127.0.0.1', PORT: String(port), PANEL_DATA_DIR: 'runtime-data', SESSION_SECRET: randomBytes(48).toString('base64url'), NODE_ENV: 'test' };
  let child = null;
  const start = async () => {
    child = spawn(process.execPath, [path.join(root, 'server/index.js')], { cwd: root, env, stdio: 'ignore' });
    for (let attempt = 0; attempt < 100; attempt += 1) {
      if (child.exitCode !== null) throw new Error(`fixture server exited ${child.exitCode}`);
      try { const r = await fetch(`${base}/api/health`, { signal: AbortSignal.timeout(500) }); if (r.ok) return; } catch { /* tunggu */ }
      await wait(100);
    }
    throw new Error('fixture server tidak siap');
  };
  const stopChild = async () => {
    if (child && child.exitCode === null) {
      child.kill('SIGTERM');
      await Promise.race([new Promise((resolve) => child.once('exit', resolve)), wait(3000)]);
      if (child.exitCode === null) child.kill('SIGKILL');
    }
  };
  try {
    await start();
    const adminLogin = await jsonRequest(base, '/api/auth/login', { method: 'POST', body: { identifier: 'fixtureadmin', password: 'FixtureAdmin-Only-Password!' } });
    const memberLogin = await jsonRequest(base, '/api/auth/login', { method: 'POST', body: { identifier: 'fixturemember', password: 'FixtureMember-Only-Password!' } });
    assert.equal(adminLogin.status, 200);
    assert.equal(memberLogin.status, 200);

    const statusOff = await jsonRequest(base, '/api/maintenance/status');
    assert.equal(statusOff.payload.enabled, false, 'default Maintenance mati');

    const memberAdmin = await jsonRequest(base, '/api/admin/maintenance', { cookie: memberLogin.cookie });
    assert.equal(memberAdmin.status, 403, 'member ditolak halaman Maintenance admin');
    const memberPut = await jsonRequest(base, '/api/admin/maintenance', { method: 'PUT', cookie: memberLogin.cookie, body: { enabled: true } });
    assert.equal(memberPut.status, 403, 'member tidak bisa mengubah saklar');

    const adminView = await jsonRequest(base, '/api/admin/maintenance', { cookie: adminLogin.cookie });
    assert.equal(adminView.status, 200);
    assert.equal(adminView.payload.stats.total, 2, 'statistik total akun akurat');
    assert.equal(adminView.payload.stats.botStopped, 2, 'bot berhenti akurat');
    assert.ok(adminView.payload.users.some((u) => u.username === 'fixturemember'), 'daftar user memuat member');

    const on = await jsonRequest(base, '/api/admin/maintenance', { method: 'PUT', cookie: adminLogin.cookie, body: { enabled: true } });
    assert.equal(on.payload.maintenance.enabled, true);

    const memberBot = await jsonRequest(base, '/api/bot', { cookie: memberLogin.cookie });
    assert.equal(memberBot.status, 503, 'API member ditolak saat Maintenance ON');
    assert.equal(memberBot.payload.maintenance, true);
    const memberMe = await jsonRequest(base, '/api/me', { cookie: memberLogin.cookie });
    assert.equal(memberMe.status, 200, 'sesi member tetap berlaku saat ON');
    const adminBot = await jsonRequest(base, '/api/bot', { cookie: adminLogin.cookie });
    assert.equal(adminBot.status, 200, 'admin tetap lolos saat ON');

    const stored = JSON.parse(await readFile(path.join(dataDir, 'maintenance.json'), 'utf8'));
    assert.equal(stored.enabled, true, 'keadaan tersimpan di server');
    assert.equal(stored.updatedBy, 'fixtureadmin');

    await stopChild();
    await start();
    const statusAfterRestart = await jsonRequest(base, '/api/maintenance/status');
    assert.equal(statusAfterRestart.payload.enabled, true, 'keadaan bertahan panel restart');

    const off = await jsonRequest(base, '/api/admin/maintenance', { method: 'PUT', cookie: adminLogin.cookie, body: { enabled: false } });
    assert.equal(off.payload.maintenance.enabled, false, 'admin bisa mematikan lagi sesudah restart');
    const memberBotAfter = await jsonRequest(base, '/api/bot', { cookie: memberLogin.cookie });
    assert.equal(memberBotAfter.status, 200, 'member kembali bisa memakai API sesudah OFF tanpa login ulang');
  } finally {
    await stopChild();
    await rm(temp, { recursive: true, force: true });
  }
});

test('halaman Maintenance member menenangkan: bot tetap aktif, tombol Owner WhatsApp', () => {
  const html = readFileSync(path.join(sourceRoot, 'public/index.html'), 'utf8');
  const js = readFileSync(path.join(sourceRoot, 'public/app.js'), 'utf8');
  assert.ok(html.includes('id="maintenance-nav"'), 'menu Maintenance harus ada di taskbar');
  assert.ok(html.includes('id="maintenance-view"'), 'halaman Maintenance member harus ada');
  assert.ok(html.includes('bot kamu tetap aktif dan terus jalan'), 'teks harus menenangkan bot tetap aktif');
  assert.ok(html.includes('belum bisa masuk ke web-nya selagi ada perbaikan'), 'teks harus jujur web belum bisa dimasuki');
  assert.ok(html.includes('Owner WhatsApp'), 'tombol Owner WhatsApp harus ada');
  assert.ok(html.includes('https://wa.me/6289688206739'), 'tombol Owner memakai nomor admin utama panel');
  assert.ok(html.includes('id="maintenance-toggle"'), 'saklar Maintenance admin harus ada');
  assert.ok(html.includes('id="maintenance-search"'), 'pencarian user harus ada');
  assert.ok(js.includes("showLockedNotice('Maintenance')"), 'member yang mencoba membuka Maintenance saat OFF mendapat pemberitahuan khusus admin');
  assert.ok(js.includes('/api/maintenance/status'), 'status Maintenance diperiksa realtime');
});

test('daftar Maintenance realtime: online paling atas, lalu bot berjalan, label role berwarna beda', () => {
  const js = readFileSync(path.join(sourceRoot, 'public/app.js'), 'utf8');
  const css = readFileSync(path.join(sourceRoot, 'public/style.css'), 'utf8');
  assert.ok(js.includes("const rank = (user) => (user.panelActive ? 0 : user.workerStatus === 'running' ? 1 : 2);"), 'urutan online > bot berjalan > sisanya');
  assert.ok(js.includes('maintenanceRenderSignature'), 'daftar hanya digambar ulang bila berubah supaya scroll/pencarian tidak terganggu');
  assert.ok(js.includes("if (activeWorkspacePage === 'maintenance' && document.visibilityState === 'visible') void loadMaintenanceAdmin();\n    }, 3000);"), 'halaman Maintenance admin menyegar tiap 3 detik tanpa refresh');
  assert.ok(js.includes("maintenance-role ${user.isMainAdmin ? 'is-main-admin'"), 'label role punya kelas warna per peran');
  assert.ok(css.includes('.maintenance-role.is-main-admin{color:#53bdeb}'), 'Admin Utama biru');
  assert.ok(css.includes('.maintenance-role.is-admin{color:#3ee69a}'), 'Admin hijau');
  assert.ok(css.includes('.maintenance-role.is-member{color:#e8f2ec}'), 'Member netral terang');
  assert.ok(css.includes('html[data-theme="light"] .maintenance-role.is-main-admin{color:#0277bd}'), 'Admin Utama terbaca di tema terang');
  assert.ok(css.includes('html[data-theme="light"] .maintenance-role.is-admin{color:#15803d}'), 'Admin terbaca di tema terang');
});

test('popup user di daftar Maintenance: foto/nama membuka popup yang sama, role langsung berubah', () => {
  const js = readFileSync(path.join(sourceRoot, 'public/app.js'), 'utf8');
  assert.ok(js.includes('attachUserPopup(avatar, user);\n    attachUserPopup(identity, user);'), 'foto dan nama baris Maintenance memasang popup user');
  assert.ok(js.includes('maintenanceUsersCache = maintenanceUsersCache.map((item) => ('), 'perubahan role menyegarkan cache daftar Maintenance');
  assert.ok(js.includes("if (activeWorkspacePage === 'maintenance') void loadMaintenanceAdmin();"), 'statistik Maintenance ikut menyegar sesudah ubah role');
  assert.ok(js.includes("if (menu.parentElement !== document.body) document.body.append(menu);"), 'popup tinggal di body supaya penyegaran realtime tidak menutupnya');
});
