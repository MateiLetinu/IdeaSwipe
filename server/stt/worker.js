// Speech-to-text, one stream per meeting
const { parentPort, workerData } = require('worker_threads');
const path = require('path');
const sherpa = require('sherpa-onnx-node');

const RATE = 16000;
const dir = workerData.modelDir;

let rec;
try {
  rec = new sherpa.OnlineRecognizer({
    featConfig: { sampleRate: RATE, featureDim: 80 },
    modelConfig: {
      transducer: {
        encoder: path.join(dir, 'encoder.int8.onnx'),
        decoder: path.join(dir, 'decoder.int8.onnx'),
        joiner: path.join(dir, 'joiner.int8.onnx'),
      },
      tokens: path.join(dir, 'tokens.txt'),
      numThreads: workerData.threads,
      provider: 'cpu',
      debug: 0,
    },
    decodingMethod: 'greedy_search',
    enableEndpoint: 1,
    // Silence that ends a sentence (s)
    rule2MinTrailingSilence: workerData.endSilence,
    // Silence without speech
    rule1MinTrailingSilence: 2.4,
    // Longest sentence
    rule3MinUtteranceLength: 30,
  });
} catch (e) {
  parentPort.postMessage({ type: 'error', error: `Could not load the speech model: ${e.message}` });
  process.exit(1);
}

// key -> { stream, turn, last }
const streams = new Map();
let nextTurn = 1; // unique across streams

function get(key) {
  let s = streams.get(key);
  if (!s) {
    s = { stream: rec.createStream(), turn: nextTurn++, last: '' };
    streams.set(key, s);
  }
  return s;
}

const toFloat = (buf) => {
  const pcm = new Int16Array(buf.buffer, buf.byteOffset, buf.byteLength >> 1);
  const out = new Float32Array(pcm.length);
  for (let i = 0; i < pcm.length; i++) out[i] = pcm[i] / 32768;
  return out;
};

function decode(key, s, finishing) {
  while (rec.isReady(s.stream)) rec.decode(s.stream);
  const text = rec.getResult(s.stream).text.trim();
  if (finishing || rec.isEndpoint(s.stream)) {
    if (text) parentPort.postMessage({ type: 'final', key, turn: s.turn, text });
    else if (s.last) parentPort.postMessage({ type: 'partial', key, turn: s.turn, text: '' });
    rec.reset(s.stream);
    if (text || s.last) s.turn = nextTurn++;
    s.last = '';
  } else if (text !== s.last) {
    s.last = text;
    parentPort.postMessage({ type: 'partial', key, turn: s.turn, text });
  }
}

parentPort.on('message', (msg) => {
  try {
    if (msg.type === 'audio') {
      const s = get(msg.key);
      s.stream.acceptWaveform({ samples: toFloat(msg.pcm), sampleRate: RATE });
      decode(msg.key, s, false);
    } else if (msg.type === 'close') {
      // Finish the sentence, drop the stream
      const s = streams.get(msg.key);
      if (!s) return;
      s.stream.acceptWaveform({ samples: new Float32Array(RATE), sampleRate: RATE });
      s.stream.inputFinished();
      decode(msg.key, s, true);
      streams.delete(msg.key);
    }
  } catch (e) {
    parentPort.postMessage({ type: 'fail', key: msg.key, error: e.message });
    streams.delete(msg.key);
  }
});

parentPort.postMessage({ type: 'ready' });
