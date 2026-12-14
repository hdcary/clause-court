'use strict';

const { extractFile } = require('./extract');
const { chunkDocument } = require('./chunker');
const { embedMany } = require('./embeddings');
const { bulkIndexChunks, getStats } = require('./es');
const { EMBEDDING_MODELS, embedConfigured } = require('./config');
const { suggestMetadata } = require('./importMeta');

const MAX_FILES = 6;
const ACCESS_LEVELS = new Set(['public', 'sales', 'risk']);

function newDocId(index) {
  return `imp-${Date.now().toString(36)}-${index}-${Math.random().toString(36).slice(2, 7)}`;
}

async function importFiles(files, { accessLevel = 'sales', knownCustomers = [], onEvent = () => {} } = {}) {
  if (!Array.isArray(files) || !files.length) throw new Error('未收到文件');
  if (files.length > MAX_FILES) throw new Error(`单次最多导入 ${MAX_FILES} 个文件`);
  if (!embedConfigured) throw new Error('未配置 embedding 凭据，无法向量化导入');

  const level = ACCESS_LEVELS.has(accessLevel) ? accessLevel : 'sales';
  const startedAt = Date.now();
  const imported = [];
  const failed = [];
  let stage = 'parse';

  for (let i = 0; i < files.length; i += 1) {
    const file = files[i];
    const name = String(file.originalname || `file-${i + 1}`);
    const t0 = Date.now();
    stage = 'parse';
    onEvent('file', { file: name, file_index: i, stage, status: 'running' });

    try {
      const extracted = await extractFile({
        buffer: file.buffer,
        originalname: name,
        mimetype: file.mimetype,
      });
      onEvent('file', {
        file: name,
        file_index: i,
        stage,
        status: 'done',
        method: extracted.method,
        chars: extracted.text.length,
        raw_chars: extracted.rawChars,
        truncated: extracted.truncated,
        warnings: extracted.warnings,
      });

      const meta = suggestMetadata({ fileName: name, content: extracted.text, knownCustomers });
      const docId = newDocId(i);
      const doc = {
        id: docId,
        title: meta.title,
        content: extracted.text,
        doc_type: meta.doc_type,
        department: meta.department,
        source: meta.source,
        date: meta.date,
        customer: meta.customer ?? null,
        amount: meta.amount ?? null,
        delay_days: meta.delay_days ?? null,
        access_level: level,
      };

      stage = 'chunk';
      const chunks = chunkDocument(doc);
      if (!chunks.length) throw new Error('分块结果为空');
      onEvent('file', {
        file: name,
        file_index: i,
        stage,
        status: 'done',
        chunks: chunks.length,
        title: meta.title,
        doc_type: meta.doc_type,
      });

      stage = 'embed';
      onEvent('file', { file: name, file_index: i, stage, status: 'running', clauses: chunks.length });
      const modelKeys = Object.keys(EMBEDDING_MODELS);
      const embedded = await embedMany(
        chunks.map((chunk) => chunk.context),
        modelKeys
      );
      const vectorsByModel = Object.fromEntries(modelKeys.map((key) => [key, embedded[key].vectors]));
      onEvent('file', {
        file: name,
        file_index: i,
        stage,
        status: 'done',
        ms: Math.max(...modelKeys.map((key) => embedded[key].ms)),
        models: modelKeys.map((key) => ({
          label: EMBEDDING_MODELS[key].label,
          dims: EMBEDDING_MODELS[key].dims,
        })),
      });

      stage = 'index';
      onEvent('file', { file: name, file_index: i, stage, status: 'running' });
      await bulkIndexChunks(chunks, vectorsByModel);
      onEvent('file', { file: name, file_index: i, stage, status: 'done' });

      const summary = {
        doc_id: docId,
        file_index: i,
        file: name,
        title: meta.title,
        doc_type: meta.doc_type,
        access_level: level,
        method: extracted.method,
        chunks: chunks.length,
        chars: extracted.text.length,
        warnings: extracted.warnings,
        ms: Date.now() - t0,
      };
      imported.push(summary);
      onEvent('doc', summary);
    } catch (err) {
      const message = String((err && err.message) || err).slice(0, 300);
      failed.push({ file: name, error: message });
      onEvent('file', { file: name, file_index: i, stage, status: 'error', error: message });
    }
  }

  const stats = await getStats().catch(() => null);
  return { imported, failed, elapsed_ms: Date.now() - startedAt, stats };
}

module.exports = { importFiles, MAX_FILES };
