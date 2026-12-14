'use strict';

const { LLM_BASE_URL, LLM_API_KEY } = require('./config');

const MODEL = process.env.CC_VISION_MODEL || process.env.OCR_MODEL || 'qwen3.5-ocr';
const TIMEOUT_MS = Number(process.env.CC_VISION_TIMEOUT_MS || process.env.OCR_TIMEOUT_MS || 60000);

const IMAGE_MIMES = new Set(['image/png', 'image/jpeg', 'image/webp', 'image/gif', 'image/bmp', 'image/tiff']);

function ocrConfigured() {
  return Boolean(LLM_BASE_URL && LLM_API_KEY);
}

async function ocrImage(buffer, mimeType) {
  if (!ocrConfigured()) throw new Error('未配置 LLM_BASE_URL / LLM_API_KEY，无法进行图片 OCR');
  const type = IMAGE_MIMES.has(mimeType) ? mimeType : 'image/png';
  const dataUrl = `data:${type};base64,${buffer.toString('base64')}`;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
  try {
    const res = await fetch(`${LLM_BASE_URL}/chat/completions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${LLM_API_KEY}` },
      body: JSON.stringify({
        model: MODEL,
        messages: [
          {
            role: 'user',
            content: [
              {
                type: 'text',
                text: '请提取图片中的全部文字，保持原始阅读顺序；表格用 Markdown 表格表示；只输出文字内容，不要解释。',
              },
              { type: 'image_url', image_url: { url: dataUrl } },
            ],
          },
        ],
        max_tokens: 2000,
        temperature: 0,
      }),
      signal: controller.signal,
    });
    if (!res.ok) {
      const body = await res.text();
      throw new Error(`OCR HTTP ${res.status}: ${body.slice(0, 200)}`);
    }
    const data = await res.json();
    const text = data?.choices?.[0]?.message?.content;
    if (!text || !String(text).trim()) throw new Error('OCR 未识别到文字');
    return { text: String(text), model: MODEL };
  } catch (err) {
    if (err.name === 'AbortError') throw new Error(`OCR 超时（>${TIMEOUT_MS}ms）`);
    throw err;
  } finally {
    clearTimeout(timer);
  }
}

module.exports = { ocrImage, ocrConfigured, model: MODEL };
