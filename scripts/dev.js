// npm run dev: start the server and tunnel
const P = require('../server/paths'); // also loads .env
const { spawn } = require('child_process');
const fs = require('fs');
const path = require('path');

const PORT = Number(process.env.PORT) || 3000;
const ADMIN_PORT = Number(process.env.ADMIN_PORT) || PORT + 1;
const VERBOSE = !!process.env.VERBOSE;
const CLOUDFLARED = [
  process.env.CLOUDFLARED,
  'C:\\Program Files (x86)\\cloudflared\\cloudflared.exe',
  'C:\\Program Files\\cloudflared\\cloudflared.exe',
].filter(Boolean).find((p) => fs.existsSync(p)) || 'cloudflared';

process.env.IDEA_QUIET = '1'; // only problems are printed
// Permanent or temporary address
const NAMED = process.env.TUNNEL_NAME && process.env.TUNNEL_HOSTNAME
  ? { name: process.env.TUNNEL_NAME, url: `https://${process.env.TUNNEL_HOSTNAME.replace(/^https?:\/\//, '').replace(/\/+$/, '')}` }
  : null;

// Fixed key in .env, else a new one
const SCREEN_KEY = process.env.SCREEN_KEY ||= require('crypto').randomBytes(12).toString('base64url');

const URL_FILE = P.runFile('tunnel-url'); // read by the laptop-only QR page
// For npm run stop
const PID_FILE = P.runFile('dev.pid');
fs.writeFileSync(PID_FILE, String(process.pid));
process.on('exit', () => { try { fs.unlinkSync(PID_FILE); } catch {} });

let server, tunnel, url = null, fails = 0, backoff = 3000, stopping = false;
const clearUrl = () => { url = null; try { fs.unlinkSync(URL_FILE); } catch {} };

function startServer() {
  server = spawn(process.execPath, ['--watch', path.join(P.ROOT, 'server', 'server.js')], { cwd: P.ROOT, stdio: 'inherit' });
  server.on('exit', () => { if (!stopping) setTimeout(startServer, 1000); });
}

function startTunnel() {
  clearUrl();
  if (VERBOSE) console.log(`[tunnel] starting Cloudflare ${NAMED ? `tunnel "${NAMED.name}"` : 'quick tunnel'}…`);
  const args = NAMED
    ? ['tunnel', '--no-autoupdate', 'run', '--url', `http://localhost:${PORT}`, NAMED.name]
    : ['tunnel', '--no-autoupdate', '--url', `http://localhost:${PORT}`];
  tunnel = spawn(CLOUDFLARED, args, { stdio: ['ignore', 'ignore', 'pipe'] });
  const me = tunnel;
  let buf = '';
  me.stderr.on('data', (d) => {
    buf += d;
    if (VERBOSE) process.stderr.write(d);
    // Connected, or address found
    const m = !url && (NAMED ? /Registered tunnel connection/.test(buf) && [NAMED.url] : buf.match(/https:\/\/[a-z0-9-]+\.trycloudflare\.com/));
    if (m) { buf = ''; ready(m[0]); }
    if (buf.length > 20000) buf = buf.slice(-5000);
  });
  me.on('error', (e) => console.log(`[tunnel] cloudflared not found (${e.message}). Install it, or the app runs on this laptop only.`));
  me.on('exit', (code) => {
    if (stopping || me !== tunnel) return;
    clearUrl();
    console.log(`[tunnel] stopped (exit ${code}), ${NAMED ? 'reconnecting' : 'getting a new address'} in ${backoff / 1000}s…`);
    setTimeout(startTunnel, backoff);
    backoff = Math.min(backoff * 2, 60000);
  });
}

let announced = false;
function ready(u) {
  url = u; fails = 0;
  fs.writeFileSync(URL_FILE, u);
  if (NAMED) {
    if (announced) { console.log('[tunnel] connected again (same address).'); return; }
    announced = true;
    console.log('\nIdea Canvas is running. Stop with: npm run stop (or Ctrl+C)\n');
    console.log(`  iPad     ${u}/screen#k=${SCREEN_KEY}`);
    console.log(`  Phones   ${u}/tap    (joins the running meeting)`);
    console.log(`           ${u}/join   (type the code)`);
    console.log(`\n  These addresses never change. QR code for the iPad: http://localhost:${ADMIN_PORT}/ipad\n`);
    console.log('  (The iPad link includes a key that lets that iPad run meetings. Phones never get it.)\n');
    return;
  }
  console.log(`\n${announced ? 'New address (the old one stopped working):' : 'Idea Canvas is running. Stop with: npm run stop (or Ctrl+C)'}\n`);
  announced = true;
  console.log(`  iPad     ${u}/screen#k=${SCREEN_KEY}`);
  console.log(`  Phones   ${u}/tap    (joins the running meeting)`);
  console.log(`           ${u}/join   (type the code)`);
  console.log(`\n  The address changes every start. QR code for the iPad: http://localhost:${ADMIN_PORT}/ipad\n`);
  console.log('  (The iPad link includes a key that lets that iPad run meetings. Phones never get it.)\n');
}

// Is the address still reachable?
// Local DNS can be outdated
const https = require('https');
const dns = require('dns');
const resolver = new dns.Resolver(); resolver.setServers(['1.1.1.1', '1.0.0.1']);
const lookup = (host, opts, cb) => resolver.resolve4(host, (e, a) => e ? cb(e) : opts.all ? cb(null, a.map((address) => ({ address, family: 4 }))) : cb(null, a[0], 4));
const alive = (u) => new Promise((ok) => {
  const req = https.request(`${u}/screen`, { method: 'HEAD', lookup, timeout: 10000 }, (r) => { r.resume(); ok(r.statusCode < 400); });
  req.on('timeout', () => req.destroy());
  req.on('error', () => ok(false));
  req.end();
});
setInterval(async () => {
  if (!url || !tunnel) return;
  if (await alive(url)) { fails = 0; backoff = 3000; return; }
  if (++fails >= 4) {
    console.log(`[tunnel] the address stopped answering (network change?), ${NAMED ? 'reconnecting' : 'getting a new one'}…`);
    fails = 0;
    const old = tunnel; tunnel = null; old.kill();
    startTunnel();
  }
}, 20000);

function stop() {
  if (stopping) return;
  stopping = true;
  console.log('\nStopping Idea Canvas…');
  clearUrl();
  tunnel?.kill();
  // Let the server save first
  setTimeout(() => { server?.kill(); process.exit(0); }, 2500);
}
process.on('SIGINT', stop);
process.on('SIGTERM', stop);

// Keep the laptop awake (Windows)
function keepAwake() {
  if (process.platform !== 'win32') return;
  const ps = `Add-Type -Name P -Namespace W -MemberDefinition '[DllImport("kernel32.dll")] public static extern uint SetThreadExecutionState(uint f);';`
    // 0x80000001: stay awake
    + ` [W.P]::SetThreadExecutionState(2147483649) | Out-Null;`
    + ` while (Get-Process -Id ${process.pid} -ErrorAction SilentlyContinue) { Start-Sleep -Seconds 20 }`;
  // Encoded to keep the quotes
  const enc = Buffer.from(ps, 'utf16le').toString('base64');
  const p = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-EncodedCommand', enc], { stdio: 'ignore', windowsHide: true });
  p.on('error', (e) => console.log(`[awake] could not keep the laptop awake (${e.message}); set sleep to Never when plugged in.`));
}

startServer();
startTunnel();
keepAwake();
