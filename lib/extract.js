'use strict';

const path = require('path');
const { PDFParse } = require('pdf-parse');
const mammoth = require('mammoth');
const WordExtractor = require('word-extractor');
const JSZip = require('jszip');
const { ocrImage } = require('./ocr');

const MAX_TEXT = 20000;
const IMAGE_EXTS = new Set(['.png', '.jpg', '.jpeg', '.webp', '.gif', '.bmp', '.tif', '.tiff']);
const TEXT_EXTS = new Set(['.txt', '.md', '.markdown', '.csv', '.log', '.json']);

function decodeXml(value) {
  return String(value)
    .replace(/&#x([0-9a-f]+);/gi, (_, hex) => String.fromCodePoint(parseInt(hex, 16)))
    .replace(/&#(\d+);/g, (_, dec) => String.fromCodePoint(Number(dec)))
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, '&');
}

function cleanText(raw) {
  return String(raw || '')
    .normalize('NFKC')
    .replace(/\r\n?/g, '\n')
    .replace(/\u0000/g, '')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

async function extractPptx(buffer) {
  const zip = await JSZip.loadAsync(buffer);
  const slides = Object.keys(zip.files)
    .filter((name) => /^ppt\/slides\/slide\d+\.xml$/.test(name))
    .sort((a, b) => Number(a.match(/(\d+)\.xml$/)[1]) - Number(b.match(/(\d+)\.xml$/)[1]));
  if (!slides.length) throw new Error('PPTX 中未找到幻灯片');
  const pages = [];
  for (const name of slides) {
    const xml = await zip.file(name).async('string');
    const texts = [...xml.matchAll(/<a:t[^>]*>([\s\S]*?)<\/a:t>/g)]
      .map((match) => decodeXml(match[1]).trim())
      .filter(Boolean);
    const joined = texts.join(' ').replace(/\s+/g, ' ').trim();
    if (joined) pages.push(`第 ${pages.length + 1} 页：${joined}`);
  }
  if (!pages.length) throw new Error('PPTX 中未提取到文字');
  return pages.join('\n\n');
}

async function extractFile({ buffer, originalname, mimetype }) {
  const ext = path.extname(String(originalname || '')).toLowerCase();
  const warnings = [];
  let text = '';
  let method = '';

  if (ext === '.pdf') {
    const parser = new PDFParse({ data: buffer });
    try {
      const result = await parser.getText();
      text = result.text;
    } finally {
      await parser.destroy().catch(() => {});
    }
    method = 'PDF 文本提取';
    if (cleanText(text).length < 20) {
      warnings.push('未提取到有效文本，可能是扫描版 PDF；建议转为图片后走 OCR 导入');
    }
  } else if (ext === '.docx') {
    const result = await mammoth.extractRawText({ buffer });
    text = result.value;
    method = 'DOCX 解析';
    for (const message of result.messages || []) {
      if (message.type === 'warning') warnings.push(String(message.message).slice(0, 160));
    }
  } else if (ext === '.doc') {
    const extractor = new WordExtractor();
    const doc = await extractor.extract(buffer);
    text = doc.getBody();
    method = 'DOC 解析';
  } else if (ext === '.pptx') {
    text = await extractPptx(buffer);
    method = 'PPTX 解析';
  } else if (ext === '.ppt') {
    throw new Error('旧版 .ppt 二进制格式暂不支持，请另存为 .pptx 后导入');
  } else if (IMAGE_EXTS.has(ext)) {
    const result = await ocrImage(buffer, mimetype);
    text = result.text;
    method = `图片 OCR（${result.model}）`;
  } else if (TEXT_EXTS.has(ext)) {
    text = buffer.toString('utf8');
    method = '纯文本读取';
  } else {
    throw new Error(`暂不支持的文件类型：${ext || '未知'}`);
  }

  const cleaned = cleanText(text).replace(/^\uFEFF/, '');
  if (!cleaned) throw new Error('未提取到文本内容');
  const truncated = cleaned.length > MAX_TEXT;

  return {
    text: cleaned.slice(0, MAX_TEXT),
    method,
    rawChars: cleaned.length,
    truncated,
    warnings,
  };
}

module.exports = { extractFile, cleanText, MAX_TEXT };
