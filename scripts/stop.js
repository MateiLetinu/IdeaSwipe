// npm run stop: turn everything off
const P = require('../server/paths'); // also loads .env
const fs = require('fs');
const { spawnSync } = require('child_process');
const { unload, status, OLLAMA_MODEL } = require('../server/ai/llm');

const PORT = Number(process.env.PORT) || 3000;
const ADMIN_PORT = Number(process.env.ADMIN_PORT) || PORT + 1;

const readPid = (file) => {
  try { const n = Number(fs.readFileSync(P.runFile(file), 'utf8').trim()); return n > 0 ? n : null; } catch { return null; }
};
const alive = (pid) => { try { process.kill(pid, 0); return true; } catch { return false; } };

// Stop a process and its children
function killTree(pid) {
  if (process.platform === 'win32') {
    spawnSync('taskkill', ['/PID', String(pid), '/T', '/F'], { stdio: 'ignore' });
  } else {
    try { process.kill(-pid, 'SIGTERM'); } catch { try { process.kill(pid, 'SIGTERM'); } catch {} }
  }
}

(async () => {
  // 1. Save all meetings
  try {
    await fetch(`http://127.0.0.1:${ADMIN_PORT}/admin/stop`, { method: 'POST', signal: AbortSignal.timeout(3000) });
    console.log('Meetings saved.');
  } catch {}

  // 2. Stop the app
  let stopped = false;
  for (const file of ['dev.pid', 'server.pid']) {
    const pid = readPid(file);
    if (pid && alive(pid)) { killTree(pid); stopped = true; }
    try { fs.unlinkSync(P.runFile(file)); } catch {}
  }
  try { fs.unlinkSync(P.runFile('tunnel-url')); } catch {}
  console.log(stopped ? 'Idea Canvas stopped (server, tunnel and speech-to-text).' : 'Idea Canvas was not running.');

  // 3. Take the language model off the GPU.
  const s = await status();
  if (!s.ok && !s.models) console.log('Ollama is not running, so nothing is on the GPU.');
  else if (await unload()) console.log(`${OLLAMA_MODEL} unloaded: the GPU is free.`);
  else console.log(`Could not unload ${OLLAMA_MODEL}. Try: ollama stop ${OLLAMA_MODEL}`);
})();
