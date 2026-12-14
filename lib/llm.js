'use strict';

const { LLM_BASE_URL, LLM_API_KEY, LLM_MODEL, LLM_TIMEOUT_MS, llmConfigured } = require('./config');

function extractJsonObject(text) {
  let s = String(text || '').trim();
  s = s.replace(/^```(?:json)?\s*/i, '').replace(/```\s*$/i, '').trim();
  const start = s.indexOf('{');
  const end = s.lastIndexOf('}');
  if (start === -1 || end === -1 || end <= start) throw new Error('LLM 输出不包含 JSON 对象');
  return JSON.parse(s.slice(start, end + 1));
}

async function callJson({ system, user, temperature = 0.2, maxTokens = 1600 }) {
  if (!llmConfigured) throw new Error('未配置 LLM_BASE_URL / LLM_API_KEY');
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), LLM_TIMEOUT_MS);
  const t0 = Date.now();
  try {
    const res = await fetch(`${LLM_BASE_URL}/chat/completions`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${LLM_API_KEY}`,
      },
      body: JSON.stringify({
        model: LLM_MODEL,
        messages: [
          { role: 'system', content: system },
          { role: 'user', content: user },
        ],
        temperature,
        max_tokens: maxTokens,
        response_format: { type: 'json_object' },
        enable_thinking: false,
      }),
      signal: controller.signal,
    });
    if (!res.ok) {
      const body = await res.text();
      throw new Error(`LLM HTTP ${res.status}: ${body.slice(0, 200)}`);
    }
    const data = await res.json();
    const content = data?.choices?.[0]?.message?.content;
    if (!content) throw new Error('LLM 返回内容为空');
    return {
      json: extractJsonObject(content),
      model: data?.model || LLM_MODEL,
      ms: Date.now() - t0,
    };
  } catch (err) {
    if (err.name === 'AbortError') throw new Error(`LLM 超时（>${LLM_TIMEOUT_MS}ms）`);
    throw err;
  } finally {
    clearTimeout(timer);
  }
}

module.exports = { callJson, llmConfigured, model: LLM_MODEL, timeoutMs: LLM_TIMEOUT_MS };
