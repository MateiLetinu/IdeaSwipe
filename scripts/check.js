
//1. Ollama reachable   2. language model pulled (and answers with valid JSON)
//3. speech model files present   4. a test recording transcribes through the real worker
require('../server/paths'); // loads .env
const fs = require('fs');
const path = require('path');
const { z } = require('zod');
const { status, chatJSON, OLLAMA_MODEL, OLLAMA_URL } = require('../server/ai/llm');
const { createStt, missingFiles } = require('../server/stt');
const { STT_MODEL_DIR } = require('../server/stt/config');

let failed = 0;
const ok = (msg) => console.log(`  ✔ ${msg}`);
const bad = (msg, fix) => { failed++; console.log(`  ✖ ${msg}${fix ? `\n      ${fix}` : ''}`); };

async function checkOllama() {
  console.log(`\nLanguage model (Ollama at ${OLLAMA_URL})`);
  const s = await status();
  if (!s.ok && !s.models) return bad(s.error, 'Install Ollama from ollama.com and start it.');
  ok('Ollama is reachable');
  if (!s.ok) return bad(s.error, s.models.length ? `Models you have: ${s.models.join(', ')}` : '');
  ok(`model ${OLLAMA_MODEL} is available`);
  const t0 = Date.now();
  try {
    const r = await chatJSON(
      [{ role: 'user', content: 'Name one idea for making a school canteen nicer. Reply as JSON: {"title": "..."}' }],
      z.object({ title: z.string().min(1) }),
      { label: 'check', timeoutMs: 180000 },
    );
    if (r) ok(`answers with valid JSON in ${((Date.now() - t0) / 1000).toFixed(1)} s (incl. loading): "${r.title}"`);
    else bad('the model did not return valid JSON, even after a retry');
  } catch (e) {
    bad(e.message);
  }
}

async function checkSpeech() {
  console.log(`\nSpeech-to-text (${path.basename(STT_MODEL_DIR)})`);
  const missing = missingFiles();
  if (missing.length) return bad(`model files missing: ${missing.join(', ')}`, 'Run: npm run models');
  ok('model files present');

  const wavDir = path.join(STT_MODEL_DIR, 'test_wavs');
  const wav = path.join(wavDir, '0.wav');
  if (!fs.existsSync(wav)) return bad(`no test recording at ${wav}`);
  const expected = (() => {
    try { return fs.readFileSync(path.join(wavDir, 'trans.txt'), 'utf8').split(/\r?\n/).find((l) => l.startsWith('0.wav'))?.slice(6).trim(); } catch { return null; }
  })();

  // Same path as a meeting: 16 kHz PCM16 in 50 ms chunks into the worker thread.
  const { readWave } = require('sherpa-onnx-node');
  const w = readWave(wav);
  if (w.sampleRate !== 16000) return bad(`test recording is ${w.sampleRate} Hz, expected 16000`);
  const pcm = Buffer.alloc(w.samples.length * 2);
  w.samples.forEach((s, i) => pcm.writeInt16LE(Math.max(-32768, Math.min(32767, Math.round(s * 32767))), i * 2));

  const finals = [];
  let done;
  const finished = new Promise((r) => (done = r));
  const stt = createStt({
    onResult: (r) => { if (r.type === 'final') { finals.push(r.text); done(); } },
    onFail: (_, e) => { bad(`recognizer failed: ${e}`); done(); },
  });
  const t0 = Date.now();
  if (!(await stt.ready)) { await stt.stop(); return bad(stt.error); }
  ok(`recognizer loaded in ${((Date.now() - t0) / 1000).toFixed(1)} s (CPU, ${stt.threads} threads)`);

  const t1 = Date.now();
  for (let i = 0; i < pcm.length; i += 1600) stt.feed('check', pcm.subarray(i, i + 1600));
  stt.close('check');
  const timeout = setTimeout(done, 30000);
  await finished;
  clearTimeout(timeout);
  await stt.stop();

  const text = finals.join(' ').trim();
  const secs = w.samples.length / 16000;
  if (!text) return bad('the test recording came back empty');
  ok(`transcribed ${secs.toFixed(1)} s of audio in ${((Date.now() - t1) / 1000).toFixed(1)} s`);
  console.log(`      heard:    ${text}`);
  if (expected) console.log(`      expected: ${expected}`);
}

(async () => {
  await checkOllama();
  await checkSpeech();
  console.log(failed ? `\n${failed} problem${failed === 1 ? '' : 's'} found.\n` : '\nAll good: everything runs on this laptop.\n');
  process.exit(failed ? 1 : 0);
})();
