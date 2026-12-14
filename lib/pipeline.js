'use strict';

const { getStats, loadVisibleChunks, INDEX } = require('./es');
const { EMBEDDING_MODELS, llmConfigured, LLM_MODEL } = require('./config');
const { normalizeQuestion, parseIntent } = require('./query');
const { hybridRetrieve } = require('./retriever');
const { rerankCandidates } = require('./reranker');
const { detectContradictions } = require('./contradictions');
const { buildVerdict } = require('./verdict');

const ROLE_LABELS = { risk: '风控视角', sales: '销售视角' };

function selectModels(embeddingMode) {
  if (embeddingMode === 'v4') return ['v4'];
  if (embeddingMode === 'v3') return ['v3'];
  if (embeddingMode === 'both' || !embeddingMode) return ['v4', 'v3'];
  throw new Error(`未知 embedding 模式：${embeddingMode}`);
}

function normalizeOptions({ question, role, embedding, rerank }) {
  const q = normalizeQuestion(question);
  if (!['risk', 'sales'].includes(role)) throw new Error('role 必须是 risk 或 sales');
  if (!['both', 'v4', 'v3'].includes(embedding || 'both')) throw new Error('embedding 必须是 both / v4 / v3');
  if (!['llm', 'heuristic'].includes(rerank || 'llm')) throw new Error('rerank 必须是 llm 或 heuristic');
  return {
    question: q,
    role,
    embedding: embedding || 'both',
    rerank: rerank || 'llm',
    models: selectModels(embedding || 'both'),
  };
}

async function runTrial(input, { onEvent } = {}) {
  const options = normalizeOptions(input);
  const { question, role, embedding, rerank, models } = options;
  const emit = (type, data) => {
    if (onEvent) onEvent(type, data);
  };
  const t0 = Date.now();
  const warnings = [];

  const stats = await getStats();
  if (!stats.exists) throw new Error(`索引 ${INDEX} 不存在，请先运行 npm run seed`);
  const intent = parseIntent(question);

  emit('init', {
    question,
    role,
    role_label: ROLE_LABELS[role],
    intent,
    embedding,
    rerank,
    models: models.map((key) => ({
      key,
      label: EMBEDDING_MODELS[key].label,
      dims: EMBEDDING_MODELS[key].dims,
      field: EMBEDDING_MODELS[key].field,
    })),
    index: { name: INDEX, chunks: stats.chunks, docs: stats.docs },
    llm: { configured: llmConfigured, model: LLM_MODEL },
    started_at: new Date().toISOString(),
  });

  emit('stage', { key: 'query', label: '解析问题与申请要素', status: 'done', detail: `金额 ${intent.amount ?? '—'} 万 · 账期 ${intent.term ?? '—'} 天` });

  emit('stage', { key: 'retrieve', label: '混合召回条款分块', status: 'running', detail: `BM25 + ${models.map((m) => EMBEDDING_MODELS[m].label).join(' + ')}` });
  const retrieval = await hybridRetrieve({ question, role, models, onEvent: emit });
  warnings.push(...retrieval.warnings);
  if (!retrieval.candidates.length) throw new Error('未召回任何条款分块，请检查索引与权限');
  emit('retrieval', {
    candidates: retrieval.candidates.length,
    channels: retrieval.channelStats,
    queries: retrieval.queries,
    ms: retrieval.ms,
    warnings: retrieval.warnings,
  });
  emit('trace', {
    tool: 'hybrid_search',
    label: '混合召回',
    detail: `${retrieval.candidates.length} 个分块候选 · BM25 / ${models.map((m) => m.toUpperCase()).join(' / ')}`,
    ms: retrieval.ms,
  });
  emit('stage', {
    key: 'retrieve',
    label: '混合召回条款分块',
    status: 'done',
    detail: `${retrieval.candidates.length} 个候选 · ${retrieval.ms}ms`,
    ms: retrieval.ms,
  });

  emit('stage', { key: 'rerank', label: '自定义证据重排', status: 'running', detail: rerank === 'llm' ? 'LLM 逐块打分' : '规则打分' });
  const rerankResult = await rerankCandidates({
    question,
    role,
    intent,
    candidates: retrieval.candidates,
    mode: rerank,
  });
  if (rerankResult.warning) warnings.push(rerankResult.warning);
  emit('trace', {
    tool: 'rerank',
    label: '证据重排',
    detail: `${rerankResult.mode === 'llm' ? 'LLM' : '启发式'} · ${rerankResult.items.length} 个分块 · 采用 ${rerankResult.adopted.length}`,
    ms: rerankResult.ms,
  });
  emit('chunks', {
    items: rerankResult.adopted,
    all_items: rerankResult.items,
    all_count: rerankResult.items.length,
    mode: rerankResult.mode,
    model: rerankResult.modelLabel,
    ms: rerankResult.ms,
    warning: rerankResult.warning,
  });
  emit('stage', {
    key: 'rerank',
    label: '自定义证据重排',
    status: 'done',
    detail: `${rerankResult.mode === 'llm' ? 'LLM' : '规则'} · 采用 ${rerankResult.adopted.length} 块 · ${rerankResult.ms}ms`,
    ms: rerankResult.ms,
  });

  emit('stage', { key: 'scan', label: '扫描可见条款与候选冲突', status: 'running', detail: '按权限过滤' });
  const allVisible = await loadVisibleChunks(role);
  const contradictionResult = await detectContradictions({ question, chunks: allVisible, onEvent: emit });
  if (contradictionResult.warning) warnings.push(contradictionResult.warning);
  emit('trace', {
    tool: 'contradiction_verify',
    label: '条款级冲突审查',
    detail: `${contradictionResult.pairs.length} 对冲突 · ${contradictionResult.model || '规则引擎'}`,
    ms: contradictionResult.llmMs || contradictionResult.ms,
  });
  emit('contradictions', {
    items: contradictionResult.pairs,
    scanned: contradictionResult.scanned,
    candidates: contradictionResult.candidates,
    ms: contradictionResult.ms,
    model: contradictionResult.model,
    warning: contradictionResult.warning,
  });
  emit('stage', {
    key: 'scan',
    label: '扫描可见条款与候选冲突',
    status: 'done',
    detail: `${contradictionResult.scanned} 块 · ${contradictionResult.pairs.length} 对冲突 · ${contradictionResult.ms}ms`,
    ms: contradictionResult.ms,
  });

  emit('stage', { key: 'verdict', label: '生成引用裁决', status: 'running', detail: '法官综合条款矛盾' });
  const verdict = await buildVerdict({ question, role, intent, chunks: rerankResult.adopted, pairs: contradictionResult.pairs });
  if (verdict.warning) warnings.push(verdict.warning);
  emit('trace', {
    tool: 'judge',
    label: '生成裁决',
    detail: `${verdict.engine === 'llm' ? 'LLM 裁决' : '规则裁决'} · ${verdict.decision_label} · 置信度 ${(verdict.confidence * 100).toFixed(0)}%`,
    ms: 0,
  });
  emit('verdict', verdict);
  emit('stage', { key: 'verdict', label: '生成引用裁决', status: 'done', detail: verdict.headline, ms: 0 });

  const llmCalls = (rerank === 'llm' ? 1 : 0) + (contradictionResult.model ? 1 : 0) + (verdict.engine === 'llm' ? 1 : 0);
  const esQueries = 2 + models.length * 2;
  const toolCalls = models.length + esQueries + llmCalls;
  const metrics = {
    scanned: allVisible.length,
    indexed: stats.chunks,
    candidates: retrieval.candidates.length,
    adopted: rerankResult.adopted.length,
    contradictions: contradictionResult.pairs.length,
    tools: toolCalls,
    embeddings: models.length,
    es_queries: esQueries,
    llm_calls: llmCalls,
    elapsed: Date.now() - t0,
    retrieval_ms: retrieval.ms,
    rerank_ms: rerankResult.ms,
    scan_ms: contradictionResult.ms,
    warnings: [...new Set(warnings)],
  };
  emit('metrics', metrics);

  const result = {
    question,
    role,
    role_label: ROLE_LABELS[role],
    intent,
    options: { embedding, rerank, models },
    index: { name: INDEX, chunks: stats.chunks, docs: stats.docs },
    retrieval: {
      candidates: retrieval.candidates.length,
      channels: retrieval.channelStats,
      queries: retrieval.queries,
      ms: retrieval.ms,
    },
    chunks: rerankResult.adopted,
    all_chunks: rerankResult.items,
    rerank: {
      mode: rerankResult.mode,
      model: rerankResult.modelLabel,
      ms: rerankResult.ms,
      warning: rerankResult.warning,
      total_candidates: rerankResult.items.length,
    },
    contradictions: contradictionResult.pairs,
    contradiction_meta: {
      scanned: contradictionResult.scanned,
      candidates: contradictionResult.candidates,
      model: contradictionResult.model,
      ms: contradictionResult.ms,
      warning: contradictionResult.warning,
    },
    verdict,
    metrics,
  };
  emit('done', { elapsed: metrics.elapsed, warnings: metrics.warnings });
  return result;
}

module.exports = { runTrial, normalizeOptions, ROLE_LABELS };
