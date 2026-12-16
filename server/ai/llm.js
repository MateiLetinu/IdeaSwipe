// Language model through Ollama
require('../paths'); // settings from .env (OLLAMA_MODEL, ...)
const { z } = require('zod');

const OLLAMA_URL = (process.env.OLLAMA_URL || 'http://localhost:11434').replace(/\/+$/, '');
const OLLAMA_MODEL = process.env.OLLAMA_MODEL || 'qwen3.5:9b';
const OPTIONS = { num_ctx: 8192, temperature: 0.2 };
// -1 = stay loaded while the app runs
const KEEP_ALIVE = (() => {
  const v = (process.env.OLLAMA_KEEP_ALIVE || '').trim();
  if (!v) return -1;
  return Number.isFinite(Number(v)) ? Number(v) : v;
})();

class OllamaError extends Error {}

async function post(pathname, body, timeoutMs) {
  let res;
  try {
    res = await fetch(`${OLLAMA_URL}${pathname}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch (e) {
    if (e.name === 'TimeoutError') throw new OllamaError(`Ollama did not answer within ${timeoutMs / 1000}s`);
    throw new OllamaError(`Ollama is not reachable at ${OLLAMA_URL} (${e.cause?.code || e.message}). Is Ollama running?`);
  }
  if (!res.ok) {
    const text = await res.text().catch(() => '');
    throw new OllamaError(`Ollama returned ${res.status}: ${text.slice(0, 300)}`);
  }
  return res.json();
}

const jsonSchemaOf = (schema) => {
  const { $schema, ...rest } = z.toJSONSchema(schema);
  return rest;
};

// Ask for JSON; retry once, then null
async function chatJSON(messages, schema, { timeoutMs = 120000, label = 'llm' } = {}) {
  const format = jsonSchemaOf(schema);
  let convo = messages;
  for (let attempt = 0; attempt < 2; attempt++) {
    const t0 = Date.now();
    const res = await post('/api/chat', {
      model: OLLAMA_MODEL,
      messages: convo,
      format,
      stream: false,
      think: false,
      keep_alive: KEEP_ALIVE,
      options: OPTIONS,
    }, timeoutMs);
    const content = res?.message?.content ?? '';
    let problem;
    try {
      const parsed = schema.safeParse(JSON.parse(content));
      if (parsed.success) {
        if (process.env.LLM_DEBUG) console.log(`[${label}] ${Date.now() - t0} ms`);
        return parsed.data;
      }
      problem = z.prettifyError(parsed.error);
    } catch (e) {
      problem = `Not valid JSON: ${e.message}`;
    }
    // Only shown with VERBOSE=1
    if (process.env.VERBOSE) console.warn(`[${label}] invalid model output (attempt ${attempt + 1}): ${problem.replace(/\s+/g, ' ').slice(0, 200)}`);
    convo = [
      ...messages,
      { role: 'assistant', content },
      { role: 'user', content: `Your answer was not valid: ${problem}\nAnswer again with only JSON that matches the required schema.` },
    ];
  }
  return null;
}

// Returns { ok, error?, models? }
async function status() {
  let tags;
  try {
    const res = await fetch(`${OLLAMA_URL}/api/tags`, { signal: AbortSignal.timeout(5000) });
    tags = await res.json();
  } catch (e) {
    return { ok: false, error: `Ollama is not reachable at ${OLLAMA_URL} (${e.cause?.code || e.message}). Start Ollama (or run "ollama serve").` };
  }
  const names = (tags.models || []).map((m) => m.name);
  const want = OLLAMA_MODEL.includes(':') ? OLLAMA_MODEL : `${OLLAMA_MODEL}:latest`;
  if (!names.includes(want)) {
    return { ok: false, models: names, error: `Model "${OLLAMA_MODEL}" is not in Ollama. Run: ollama pull ${OLLAMA_MODEL}` };
  }
  return { ok: true, models: names };
}

// Load the model onto the GPU
async function warmUp() {
  const s = await status();
  if (!s.ok) return s;
  const t0 = Date.now();
  try {
    await post('/api/chat', { model: OLLAMA_MODEL, messages: [], keep_alive: KEEP_ALIVE, options: OPTIONS }, 180000);
  } catch (e) {
    return { ok: false, error: e.message };
  }
  return { ok: true, ms: Date.now() - t0 };
}

// Take the model off the GPU
async function unload() {
  try {
    await post('/api/generate', { model: OLLAMA_MODEL, keep_alive: 0 }, 5000);
    return true;
  } catch {
    return false;
  }
}

module.exports = { chatJSON, status, warmUp, unload, OLLAMA_MODEL, OLLAMA_URL };
