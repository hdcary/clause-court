'use strict';

const { Client } = require('@elastic/elasticsearch');
const {
  INDEX,
  ES_URL,
  ES_USERNAME,
  ES_PASSWORD,
  EMBEDDING_MODELS,
} = require('./config');

const OLD_INDEX = 'context-court-docs';
if (!INDEX || INDEX === OLD_INDEX) {
  throw new Error(`拒绝操作旧索引 ${OLD_INDEX}，请在 .env 中设置独立的 CC_INDEX`);
}

const client = new Client({
  node: ES_URL,
  auth: { username: ES_USERNAME, password: ES_PASSWORD },
  maxRetries: 2,
  requestTimeout: 60000,
});

function baseProperties() {
  return {
    chunk_id: { type: 'keyword' },
    doc_id: { type: 'keyword' },
    title: { type: 'text', analyzer: 'cjk', fields: { keyword: { type: 'keyword', ignore_above: 512 } } },
    text: { type: 'text', analyzer: 'cjk' },
    context: { type: 'text', analyzer: 'cjk' },
    doc_type: { type: 'keyword' },
    department: { type: 'keyword' },
    source: { type: 'keyword' },
    date: { type: 'date' },
    customer: { type: 'keyword' },
    amount: { type: 'float' },
    delay_days: { type: 'integer' },
    access_level: { type: 'keyword' },
    clause_index: { type: 'integer' },
    clause_total: { type: 'integer' },
    char_start: { type: 'integer' },
    char_end: { type: 'integer' },
    token_count: { type: 'integer' },
  };
}

function vectorProperties() {
  const props = {};
  for (const model of Object.values(EMBEDDING_MODELS)) {
    props[model.field] = {
      type: 'dense_vector',
      dims: model.dims,
      index: true,
      similarity: 'cosine',
    };
  }
  return props;
}

async function indexExists() {
  return client.indices.exists({ index: INDEX });
}

async function ensureIndex({ recreate = false } = {}) {
  const exists = await indexExists();
  if (exists && !recreate) return { created: false };
  if (exists) await client.indices.delete({ index: INDEX });
  await client.indices.create({
    index: INDEX,
    settings: { number_of_shards: 1, number_of_replicas: 0 },
    mappings: {
      dynamic: false,
      _source: { excludes: Object.values(EMBEDDING_MODELS).map((m) => m.field) },
      properties: { ...baseProperties(), ...vectorProperties() },
    },
  });
  return { created: true };
}

function vectorFields() {
  return Object.values(EMBEDDING_MODELS).map((m) => m.field);
}

async function bulkIndexChunks(chunks, vectorsByModel) {
  const operations = [];
  for (let i = 0; i < chunks.length; i += 1) {
    const chunk = chunks[i];
    const doc = { ...chunk };
    for (const model of Object.values(EMBEDDING_MODELS)) {
      const vector = vectorsByModel?.[model.key]?.[i];
      if (!Array.isArray(vector) || vector.length !== model.dims) {
        throw new Error(`${chunk.chunk_id} 缺少 ${model.label} 向量`);
      }
      doc[model.field] = vector;
    }
    operations.push({ index: { _index: INDEX, _id: chunk.chunk_id } }, doc);
  }
  const res = await client.bulk({ refresh: false, operations }, { requestTimeout: 180000 });
  if (res.errors) {
    const first = (res.items || []).find((it) => it.index?.error);
    throw new Error(`bulk 写入失败: ${JSON.stringify(first?.index?.error || {}).slice(0, 500)}`);
  }
  await client.indices.refresh({ index: INDEX });
}

async function getStats() {
  const exists = await indexExists();
  if (!exists) return { index: INDEX, exists: false, chunks: 0, docs: 0 };
  const [count, agg, mapping] = await Promise.all([
    client.count({ index: INDEX }),
    client.search({
      index: INDEX,
      size: 0,
      aggs: { docs: { cardinality: { field: 'doc_id' } } },
    }),
    client.indices.getMapping({ index: INDEX }),
  ]);
  const props = mapping[INDEX]?.mappings?.properties || {};
  return {
    index: INDEX,
    exists: true,
    chunks: count.count,
    docs: agg.aggregations?.docs?.value ?? 0,
    vectorFields: vectorFields().filter((f) => Boolean(props[f])),
  };
}

async function getChunk(chunkId) {
  const res = await client.get({ index: INDEX, id: chunkId });
  return { _id: res._id, ...res._source };
}

async function listImportedDocs() {
  const res = await client.search({
    index: INDEX,
    size: 0,
    track_total_hits: false,
    query: { prefix: { doc_id: 'imp-' } },
    aggs: {
      docs: {
        terms: { field: 'doc_id', size: 100 },
        aggs: {
          chunks: { value_count: { field: 'chunk_id' } },
          latest: {
            top_hits: {
              size: 1,
              _source: ['title', 'doc_type', 'access_level', 'date', 'source'],
            },
          },
        },
      },
    },
  });
  return (res.aggregations?.docs?.buckets || []).map((bucket) => {
    const source = bucket.latest?.hits?.hits?.[0]?._source || {};
    return {
      doc_id: bucket.key,
      chunks: bucket.doc_count,
      title: source.title || bucket.key,
      doc_type: source.doc_type || 'material',
      access_level: source.access_level || 'sales',
      date: source.date || null,
      source: source.source || '',
    };
  });
}

async function deleteImportedDoc(docId) {
  if (!/^imp-/.test(String(docId || ''))) throw new Error('仅允许移除导入材料');
  const res = await client.deleteByQuery({
    index: INDEX,
    query: { term: { doc_id: docId } },
    refresh: true,
    conflicts: 'proceed',
  });
  return { deleted: res.deleted ?? 0 };
}


async function loadVisibleChunks(role) {
  const res = await client.search({
    index: INDEX,
    size: 200,
    track_total_hits: false,
    query: { bool: { filter: [accessFilter(role)] } },
    sort: [{ doc_id: 'asc' }, { clause_index: 'asc' }],
  });
  return (res.hits?.hits || []).map((hit) => ({ chunk_id: hit._id, ...hit._source }));
}

function visibleLevels(role) {
  return role === 'risk' ? ['public', 'sales', 'risk'] : ['public', 'sales'];
}

function accessFilter(role) {
  return { terms: { access_level: visibleLevels(role) } };
}

module.exports = {
  client,
  INDEX,
  ensureIndex,
  indexExists,
  bulkIndexChunks,
  getStats,
  getChunk,
  listImportedDocs,
  deleteImportedDoc,
  loadVisibleChunks,
  accessFilter,
  visibleLevels,
  vectorFields,
};
