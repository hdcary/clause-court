'use strict';

const fs = require('fs');
const path = require('path');
const docs = require('./data/docs.json');
const { chunkDocuments } = require('./lib/chunker');
const { embedTexts } = require('./lib/embeddings');
const { ensureIndex, bulkIndexChunks, getStats, INDEX } = require('./lib/es');
const { EMBEDDING_MODELS } = require('./lib/config');

function countBy(list, key) {
  return list.reduce((acc, item) => {
    const k = item[key] ?? '∅';
    acc[k] = (acc[k] || 0) + 1;
    return acc;
  }, {});
}

async function main() {
  console.log('── Clause Court · 分块索引 ──');
  console.log(`目标索引: ${INDEX}（旧索引 context-court-docs 不会被修改）`);
  if (!Array.isArray(docs) || docs.length !== 36) {
    throw new Error(`文档数异常: ${docs?.length}`);
  }

  const chunks = chunkDocuments(docs);
  console.log(`✓ ${docs.length} 篇文档 → ${chunks.length} 个条款分块`);
  console.log('  doc_type:', countBy(chunks, 'doc_type'));

  fs.mkdirSync(path.join(__dirname, 'data'), { recursive: true });
  fs.writeFileSync(
    path.join(__dirname, 'data', 'chunks.preview.json'),
    JSON.stringify(chunks.map(({ chunk_id, doc_id, clause_index, text, char_start, char_end, access_level }) => ({
      chunk_id,
      doc_id,
      clause_index,
      text,
      char_start,
      char_end,
      access_level,
    })), null, 2) + '\n'
  );

  const vectorsByModel = {};
  for (const model of Object.values(EMBEDDING_MODELS)) {
    console.log(`→ 生成 ${model.label} 向量（${model.dims} 维）...`);
    const result = await embedTexts(chunks.map((c) => c.context), model.key, {
      onProgress: ({ done, total }) => {
        if (done === total || done % 20 === 0) console.log(`  ${done}/${total}`);
      },
    });
    vectorsByModel[model.key] = result.vectors;
    console.log(`  ✓ ${model.label}: ${result.vectors.length} 条，累计 ${result.ms}ms`);
  }

  const { created } = await ensureIndex({ recreate: true });
  console.log(`✓ 索引 ${created ? '已重建' : '已存在'}`);
  await bulkIndexChunks(chunks, vectorsByModel);

  const stats = await getStats();
  console.log(`✓ 写入 ${stats.chunks} 个分块，覆盖 ${stats.docs} 篇文档`);
  console.log(`✓ 向量字段: ${stats.vectorFields.join(', ')}`);
  console.log('── seed 完成 ──');
}

main()
  .then(() => process.exit(0))
  .catch((err) => {
    console.error('seed 失败:', err.message || err);
    process.exit(1);
  });
