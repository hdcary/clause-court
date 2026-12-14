'use strict';

const {
  LLM_BASE_URL,
  LLM_API_KEY,
  EMBED_BATCH,
  EMBED_TIMEOUT_MS,
  EMBEDDING_MODELS,
  embedConfigured,
} = require('./config');

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function requestBatch(texts, profile) {
  if (!embedConfigured) throw new Error('未配置 LLM_BASE_URL / LLM_API_KEY，无法生成向量');
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), EMBED_TIMEOUT_MS);
  const t0 = Date.now();
  try {
    const res = await fetch(`${LLM_BASE_URL}/embeddings`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${LLM_API_KEY}`,
      },
      body: JSON.stringify({
        model: profile.model,
        input: texts,
        encoding_format: 'float',
      }),
      signal: controller.signal,
    });
    if (!res.ok) {
      const body = await res.text();
      const err = new Error(`Embedding HTTP ${res.status}: ${body.slice(0, 240)}`);
      err.status = res.status;
      throw err;
    }
    const data = await res.json();
    const rows = Array.isArray(data?.data) ? data.data.slice() : [];
    if (rows.length !== texts.length) {
      throw new Error(`Embedding 返回条数异常：期望 ${texts.length}，实际 ${rows.length}`);
    }
    rows.sort((a, b) => (a.index ?? 0) - (b.index ?? 0));
    const vectors = rows.map((row) => {
      const vector = row?.embedding;
      if (!Array.isArray(vector) || vector.length !== profile.dims) {
        throw new Error(
          `${profile.label} 向量维度异常：期望 ${profile.dims}，实际 ${Array.isArray(vector) ? vector.length : '非数组'}`
        );
      }
      return vector;
    });
    return { vectors, ms: Date.now() - t0, usage: data?.usage || null };
  } catch (err) {
    if (err.name === 'AbortError') throw new Error(`Embedding 超时（>${EMBED_TIMEOUT_MS}ms）`);
    throw err;
  } finally {
    clearTimeout(timer);
  }
}

async function embedTexts(texts, modelKey, { onProgress } = {}) {
  const profile = EMBEDDING_MODELS[modelKey];
  if (!profile) throw new Error(`未知 embedding 模型：${modelKey}`);
  const vectors = [];
  let totalMs = 0;
  for (let offset = 0; offset < texts.length; offset += EMBED_BATCH) {
    const batch = texts.slice(offset, offset + EMBED_BATCH);
    let lastErr;
    for (let attempt = 0; attempt < 3; attempt += 1) {
      try {
        const result = await requestBatch(batch, profile);
        vectors.push(...result.vectors);
        totalMs += result.ms;
        lastErr = null;
        break;
      } catch (err) {
        lastErr = err;
        const retryable = !err.status || err.status === 429 || err.status >= 500;
        if (!retryable || attempt === 2) throw err;
        await sleep(600 * (attempt + 1));
      }
    }
    if (lastErr) throw lastErr;
    if (onProgress) onProgress({ model: profile, done: Math.min(offset + batch.length, texts.length), total: texts.length });
  }
  return { vectors, ms: totalMs, model: profile.label };
}

async function embedMany(texts, modelKeys, options) {
  const out = {};
  await Promise.all(
    modelKeys.map(async (key) => {
      out[key] = await embedTexts(texts, key, options);
    })
  );
  return out;
}

function publicModelInfo() {
  return Object.values(EMBEDDING_MODELS).map((m) => ({
    key: m.key,
    label: m.label,
    model: m.model,
    field: m.field,
    dims: m.dims,
  }));
}

module.exports = { embedTexts, embedMany, publicModelInfo };
