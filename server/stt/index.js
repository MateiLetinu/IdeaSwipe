// Runs speech-to-text in its own thread
const fs = require('fs');
const path = require('path');
const os = require('os');
const { Worker } = require('worker_threads');
const { STT_MODEL_DIR, STT_FILES } = require('./config');

function missingFiles() {
  return STT_FILES.filter((f) => !fs.existsSync(path.join(STT_MODEL_DIR, f)));
}

// onResult: { type, key, turn, text }
function createStt({ onResult, onFail = () => {} }) {
  const threads = Number(process.env.STT_THREADS) || Math.min(4, Math.max(1, os.cpus().length >> 1));
  const endSilence = Number(process.env.STT_END_SILENCE) || 0.8;
  let worker = null;
  let ok = false;
  let lastError = null;
  let restarts = 0;
  let stopping = false;
  let resolveReady;
  const ready = new Promise((r) => (resolveReady = r));

  function start() {
    const missing = missingFiles();
    if (missing.length) {
      lastError = `Speech model files are missing (${missing.join(', ')}). Run: npm run models`;
      resolveReady(false);
      return;
    }
    worker = new Worker(path.join(__dirname, 'worker.js'), { workerData: { modelDir: STT_MODEL_DIR, threads, endSilence } });
    worker.on('message', (m) => {
      if (m.type === 'ready') { ok = true; lastError = null; restarts = 0; resolveReady(true); }
      else if (m.type === 'error') { lastError = m.error; resolveReady(false); }
      else if (m.type === 'fail') onFail(m.key, m.error);
      else onResult(m);
    });
    worker.on('error', (e) => { lastError = e.message; });
    worker.on('exit', (code) => {
      ok = false;
      worker = null;
      if (stopping || code === 0 || lastError?.startsWith('Could not load')) { resolveReady(false); return; }
      // Crashed: start again
      if (++restarts <= 5) {
        console.error(`[stt] worker stopped (exit ${code}), restarting…`);
        setTimeout(start, 1000 * restarts);
      } else {
        lastError = 'The speech recognizer keeps crashing.';
        resolveReady(false);
      }
    });
  }
  start();

  return {
    ready,
    get ok() { return ok; },
    get error() { return lastError; },
    threads,
    // pcm: 16 kHz mono PCM16, little-endian
    feed(key, pcm) {
      if (!ok || !pcm?.byteLength) return;
      // Copy, so it can be transferred
      const copy = new Uint8Array(pcm.byteLength & ~1);
      copy.set(new Uint8Array(pcm.buffer, pcm.byteOffset, copy.byteLength));
      worker.postMessage({ type: 'audio', key, pcm: copy }, [copy.buffer]);
    },
    // Finish the sentence, drop the stream
    close(key) {
      if (ok) worker.postMessage({ type: 'close', key });
    },
    stop() {
      stopping = true;
      return worker?.terminate();
    },
  };
}

module.exports = { createStt, missingFiles };
