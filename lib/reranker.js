'use strict';

const { callJson, llmConfigured, model: LLM_MODEL } = require('./llm');
const { EMBEDDING_MODELS } = require('./config');
const { SIDE_LABELS } = require('./retriever');

const KEY_TERMS = [
  '授信',
  '额度',
  '账期',
  '逾期',
  '担保',
  '增信',
  '抵押',
  '回款',
  '上限',
  '红线',
  '风险',
  '申请',
  '批准',
  '放宽',
  '合同',
  '政策',
  '制度',
  '复审',
];

function clamp(value, min, max) {
  return Math.max(min, Math.min(max, value));
}

function typePrior(chunk) {
  if (chunk.side === 'advocate') {
    if (chunk.doc_type === 'contract') return 1;
    if (chunk.doc_type === 'payment') return (chunk.delay_days || 0) === 0 ? 1 : 0.5;
    if (chunk.doc_type === 'email') return 0.9;
    if (chunk.doc_type === 'risk') return 0.7;
    return 0.25;
  }
  if (chunk.doc_type === 'policy') return 1;
  if (chunk.doc_type === 'risk') return 0.95;
  if (chunk.doc_type === 'payment') return (chunk.delay_days || 0) > 0 ? 1 : 0.4;
  if (chunk.doc_type === 'email') return 0.85;
  return 0.45;
}

function lexicalScore(question, intent, chunk) {
  const text = `${chunk.title} ${chunk.text}`;
  const terms = KEY_TERMS.filter((term) => question.includes(term));
  const hits = terms.filter((term) => text.includes(term));
  let score = terms.length ? (hits.length / Math.max(2, terms.length)) * 0.72 : 0.3;
  if (intent.amount && new RegExp(`${intent.amount}\\s*万`).test(text)) score += 0.18;
  if (intent.term && new RegExp(`${intent.term}\\s*天`).test(text)) score += 0.18;
  if (intent.customer && text.includes(intent.customer)) score += 0.12;
  return { score: clamp(score, 0, 1), hits };
}

function channelLabel(chunk) {
  const parts = [];
  if (chunk.channels.includes('bm25')) parts.push(`BM25#${chunk.ranks.bm25}`);
  if (chunk.channels.includes('v4')) parts.push(`v4#${chunk.ranks.v4}`);
  if (chunk.channels.includes('v3')) parts.push(`v3#${chunk.ranks.v3}`);
  return parts.join(' · ');
}

function buildHeuristic(question, intent, chunk, vectorMax) {
  const lexical = lexicalScore(question, intent, chunk);
  const vectorRaw = Math.max(chunk.scores.v4 || 0, chunk.scores.v3 || 0);
  const vector = vectorMax ? vectorRaw / vectorMax : 0;
  const prior = typePrior(chunk);
  const length = chunk.text.length;
  const lengthPenalty = length > 170 ? 0.9 : length < 22 ? 0.82 : 1;
  const score =
    (chunk.rrf_norm * 0.42 + vector * 0.28 + lexical.score * 0.2 + prior * 0.1) *
    100 *
    lengthPenalty;
  const hitText = lexical.hits.length ? `｜命中 ${lexical.hits.slice(0, 3).join('/')}` : '';
  return {
    score: Number(clamp(score, 0, 100).toFixed(1)),
    reason: `${channelLabel(chunk)}${hitText}｜${chunk.side_label}`,
    mode: 'heuristic',
    breakdown: {
      rrf: Number((chunk.rrf_norm * 100).toFixed(1)),
      vector: Number((vector * 100).toFixed(1)),
      lexical: Number((lexical.score * 100).toFixed(1)),
      stance: Number((prior * 100).toFixed(1)),
    },
  };
}

function attachScores(candidates, heuristicMap) {
  const items = candidates.map((chunk) => {
    const heuristic = heuristicMap.get(chunk.chunk_id);
    const rerank = chunk.rerank || heuristic;
    const final = Number((rerank.score * 0.7 + chunk.rrf_norm * 100 * 0.3).toFixed(1));
    const display = {
      bm25: Number((chunk.scores.bm25 || 0).toFixed(1)),
      v4: Number((chunk.scores.v4 || 0).toFixed(3)),
      v3: Number((chunk.scores.v3 || 0).toFixed(3)),
      rrf: Number((chunk.rrf_norm * 100).toFixed(1)),
      rerank: rerank.score,
      final,
    };
    return {
      ...chunk,
      rerank,
      display_scores: display,
      final_score: final,
    };
  });
  return items.sort((a, b) => b.final_score - a.final_score || b.rerank.score - a.rerank.score);
}

function selectAdopted(items, limit = 12) {
  const bySide = { advocate: [], opponent: [] };
  for (const item of items) bySide[item.side].push(item);
  const picked = [];
  const seen = new Set();
  for (const side of ['advocate', 'opponent']) {
    for (const item of bySide[side].slice(0, 6)) {
      if (!seen.has(item.chunk_id)) {
        seen.add(item.chunk_id);
        picked.push(item);
      }
    }
  }
  for (const item of items) {
    if (picked.length >= limit) break;
    if (!seen.has(item.chunk_id)) {
      seen.add(item.chunk_id);
      picked.push(item);
    }
  }
  return picked.sort((a, b) => b.final_score - a.final_score);
}

async function llmRerank(question, role, intent, candidates) {
  const pool = candidates.slice();
  const lines = pool.map((chunk) => {
    return `- ${chunk.chunk_id} | ${chunk.side_label} | ${chunk.doc_type} | ${chunk.title} | ${chunk.text.slice(0, 150)}`;
  });
  const prompt = `你是企业信贷「条款法庭」的证据重排器，只输出 JSON。
案件问题：${question}
角色视角：${role === 'risk' ? '风控（可见 risk 级证据）' : '销售（risk 级证据不可见）'}
申请要素：金额 ${intent.amount ?? '未指明'} 万元，账期 ${intent.term ?? '未指明'} 天，客户 ${intent.customer || '未识别'}

请针对该问题评估下列条款分块作为庭审证据的价值（0-100）。考虑：是否直接回答授信/账期能否批准、是否包含制度红线、是否构成事实冲突、是否只是背景信息。
${lines.join('\n')}

只输出 JSON 对象：
{"results":[{"chunk_id":"<原样返回>","score":0,"reason":"不超过28个汉字"}]}
要求覆盖全部 ${pool.length} 个 chunk_id，不得编造新的 ID。`;
  const result = await callJson({
    system: '你是严谨的检索重排器，只能依据给出的条款文本评分，不能编造事实。只输出 JSON 对象。',
    user: prompt,
    temperature: 0.1,
    maxTokens: 1800,
  });
  const rows = Array.isArray(result.json?.results) ? result.json.results : [];
  const scoreMap = new Map();
  for (const row of rows) {
    const id = String(row?.chunk_id || '').trim();
    if (!id) continue;
    const score = Number(row?.score);
    if (!Number.isFinite(score)) continue;
    scoreMap.set(id, {
      score: Number(clamp(score, 0, 100).toFixed(1)),
      reason: String(row?.reason || 'LLM 重排').slice(0, 48),
    });
  }
  const missing = [];
  const heuristicMap = new Map();
  const vectorMax = Math.max(...candidates.map((c) => Math.max(c.scores.v4 || 0, c.scores.v3 || 0)), 0);
  for (const chunk of candidates) {
    heuristicMap.set(chunk.chunk_id, buildHeuristic(question, intent, chunk, vectorMax));
    const hit = scoreMap.get(chunk.chunk_id);
    if (hit) {
      chunk.rerank = { ...hit, mode: 'llm', model: result.model };
    } else {
      missing.push(chunk.chunk_id);
      chunk.rerank = { ...heuristicMap.get(chunk.chunk_id), mode: 'heuristic-fallback' };
    }
  }
  return {
    items: attachScores(candidates, heuristicMap),
    mode: 'llm',
    model: result.model,
    ms: result.ms,
    missing,
    warning: missing.length ? `${missing.length} 个分块未获得 LLM 分数，已用启发式补足` : null,
  };
}

function heuristicRerank(question, intent, candidates) {
  const t0 = Date.now();
  const vectorMax = Math.max(...candidates.map((c) => Math.max(c.scores.v4 || 0, c.scores.v3 || 0)), 0);
  const heuristicMap = new Map();
  for (const chunk of candidates) {
    heuristicMap.set(chunk.chunk_id, buildHeuristic(question, intent, chunk, vectorMax));
    chunk.rerank = heuristicMap.get(chunk.chunk_id);
  }
  return {
    items: attachScores(candidates, heuristicMap),
    mode: 'heuristic',
    model: 'rules',
    ms: Date.now() - t0,
    missing: [],
    warning: null,
  };
}

async function rerankCandidates({ question, role, intent, candidates, mode }) {
  let result;
  if (mode === 'llm' && llmConfigured) {
    try {
      result = await llmRerank(question, role, intent, candidates);
    } catch (err) {
      const fallback = heuristicRerank(question, intent, candidates);
      result = {
        ...fallback,
        warning: `LLM 重排失败（${err.message}），已降级为启发式重排`,
        fallbackFrom: 'llm',
      };
    }
  } else {
    result = heuristicRerank(question, intent, candidates);
    if (mode === 'llm' && !llmConfigured) result.warning = '未配置 LLM，已使用启发式重排';
  }
  const adopted = selectAdopted(result.items, 12);
  return {
    ...result,
    adopted,
    modelLabel: result.mode === 'llm' ? `${result.model}` : 'rules + rrf',
    llmModel: LLM_MODEL,
    embeddingLabels: Object.values(EMBEDDING_MODELS).map((m) => m.label),
  };
}

module.exports = { rerankCandidates, SIDE_LABELS };
