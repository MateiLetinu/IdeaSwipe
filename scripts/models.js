// npm run models: download the speech model
const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');
const { Readable } = require('stream');
const { pipeline } = require('stream/promises');
const { STT_MODEL_NAME, STT_MODEL_DIR, MODELS_DIR, STT_FILES } = require('../server/stt/config');

const URL = `https://github.com/k2-fsa/sherpa-onnx/releases/download/asr-models/${STT_MODEL_NAME}.tar.bz2`;

async function main() {
  if (STT_FILES.every((f) => fs.existsSync(path.join(STT_MODEL_DIR, f)))) {
    console.log(`Speech model already present: ${STT_MODEL_DIR}`);
    return;
  }
  fs.mkdirSync(MODELS_DIR, { recursive: true });
  const archive = path.join(MODELS_DIR, `${STT_MODEL_NAME}.tar.bz2`);
  const part = archive + '.part';

  if (!fs.existsSync(archive)) {
    console.log(`Downloading ${URL}`);
    const res = await fetch(URL);
    if (!res.ok || !res.body) throw new Error(`Download failed: HTTP ${res.status}`);
    const total = Number(res.headers.get('content-length')) || 0;
    let got = 0, lastPct = -1;
    const body = Readable.fromWeb(res.body);
    body.on('data', (c) => {
      got += c.length;
      const pct = total ? Math.floor((100 * got) / total) : -1;
      if (pct !== lastPct && pct % 5 === 0) {
        lastPct = pct;
        process.stdout.write(`\r  ${(got / 1e6).toFixed(0)} MB${total ? ` of ${(total / 1e6).toFixed(0)} MB (${pct}%)` : ''}   `);
      }
    });
    await pipeline(body, fs.createWriteStream(part));
    fs.renameSync(part, archive);
    process.stdout.write('\n');
  }

  console.log('Unpacking…');
  const tar = process.platform === 'win32' ? path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'tar.exe') : 'tar';
  const r = spawnSync(tar, ['-xjf', archive, '-C', MODELS_DIR], { stdio: 'inherit' });
  if (r.status !== 0) throw new Error(`tar failed (exit ${r.status}${r.error ? `, ${r.error.message}` : ''})`);

  const missing = STT_FILES.filter((f) => !fs.existsSync(path.join(STT_MODEL_DIR, f)));
  if (missing.length) throw new Error(`Unpacked, but these files are missing in ${STT_MODEL_DIR}: ${missing.join(', ')}`);
  fs.unlinkSync(archive);
  console.log(`Speech model ready: ${STT_MODEL_DIR}`);
}

main().catch((e) => {
  console.error(`\nCould not get the speech model: ${e.message}`);
  process.exit(1);
});
