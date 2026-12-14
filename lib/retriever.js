'use strict';

const { client, INDEX, accessFilter } = require('./es');
const { embedTexts } = require('./embeddings');
const { EMBEDDING_MODELS } = require('./config');
const { sideQuery, parseIntent } = require('./query');

const SIDE_LABELS = { advocate: '主张方', opponent: '反对方' };
const RRF_K = 60;

function classifySide(chunk) {
  const text = `${chunk.title || ''} ${chunk.text || ''}`;
  if (chunk.doc_type === 'policy') return 'opponent';
  if (chunk.doc_type === 'payment') return (chunk.delay_days || 0) > 0 ? 'opponent' : 'advocate';
  if (chunk.doc_type === 'risk') {
    if (/专精特新|扩招|扩产|行业地位稳固|营收复合增长/.test(text)) return 'advocate';
    return 'opponent';
  }
  if (chunk.doc_type === 'contract') {
    if (/复核|冲突|风险等级|超出政策|不属实|建议在放款前/.test(text)) return 'opponent';
    return 'advocate';
  }
  if (chunk.doc_type === 'email') {
    if (/逾期|不属实|审慎|放缓|偏弱|压力|延期|下调|回款变慢|资金紧张/.test(text)) return 'opponent';
    if (/从未逾期|回款一向准时|信用非常可靠|支持.*授信|行业惯例|续约|满意|准时率|增长/.test(text)) {
      return 'advocate';
    }
    return 'opponent';
  }
  return 'opponent';
}

async function searchBm25(query, role, size = 24) {
  const t0 = Date.now();
  const res = await client.search({
    index: INDEX,
    size,
    track_total_hits: false,
    query: {
      bool: {
        must: [
          {
            multi_match: {
              query,
              fields: ['title^2.5', 'text^2', 'context'],
              type: 'best_fields',
              operator: 'or',
              tie_breaker: 0.3,
            },
          },
        ],
        filter: [accessFilter(role)],
      },
    },
  });
  return {
    hits: (res.hits?.hits || []).map((hit, i) => ({
      id: hit._id,
      score: hit._score,
      source: hit._source,
      rank: i + 1,
    })),
    ms: Date.now() - t0,
  };
}

async function searchVector(field, vector, role, size = 24) {
  const t0 = Date.now();
  const res = await client.search({
    index: INDEX,
    size,
    track_total_hits: false,
    knn: {
      field,
      query_vector: vector,
      k: size,
      num_candidates: Math.max(100, size * 5),
      filter: { bool: { filter: [accessFilter(role)] } },
    },
    _source: true,
  });
  return {
    hits: (res.hits?.hits || []).map((hit, i) => ({
      id: hit._id,
      score: hit._score,
      source: hit._source,
      rank: i + 1,
    })),
    ms: Date.now() - t0,
  };
}

function channelWeight(channel, modelKeys) {
  if (channel === 'bm25') return 1;
  if (modelKeys.length !== 2) return 1;
  return channel === 'v4' ? 1 : 0.72;
}

function mergeHits(candidateMap, hits, side, channel, weight) {
  for (const hit of hits) {
    let item = candidateMap.get(hit.id);
    if (!item) {
      item = {
        chunk_id: hit.id,
        ...hit.source,
        rrf: 0,
        sides: {},
        ranks: {},
        scores: {},
        channels: [],
      };
      candidateMap.set(hit.id, item);
    }
    const contribution = weight / (RRF_K + hit.rank);
    item.rrf += contribution;
    item.sides[side] = item.sides[side] || { rrf: 0, ranks: {}, scores: {}, channels: [] };
    item.sides[side].rrf += contribution;
    item.sides[side].ranks[channel] = Math.min(item.sides[side].ranks[channel] ?? Infinity, hit.rank);
    item.sides[side].scores[channel] = Math.max(item.sides[side].scores[channel] ?? -Infinity, hit.score);
    if (!item.sides[side].channels.includes(channel)) item.sides[side].channels.push(channel);
    item.ranks[channel] = Math.min(item.ranks[channel] ?? Infinity, hit.rank);
    item.scores[channel] = Math.max(item.scores[channel] ?? -Infinity, hit.score);
    if (!item.channels.includes(channel)) item.channels.push(channel);
  }
}

function finalizeCandidates(candidateMap) {
  const all = [...candidateMap.values()].map((c) => {
    const side = classifySide(c);
    return { ...c, side, side_label: SIDE_LABELS[side] };
  });
  const sideTop = { advocate: [], opponent: [] };
  for (const side of Object.keys(sideTop)) {
    sideTop[side] = all
      .filter((c) => c.side === side)
      .sort((a, b) => b.rrf - a.rrf)
      .slice(0, 12);
  }
  const union = new Map();
  for (const c of all.sort((a, b) => b.rrf - a.rrf).slice(0, 18)) union.set(c.chunk_id, c);
  for (const items of Object.values(sideTop)) {
    for (const c of items) union.set(c.chunk_id, c);
  }

  const candidates = [...union.values()]
    .map((c) => {
      const sideEntries = Object.entries(c.sides).sort((a, b) => b[1].rrf - a[1].rrf);
      return {
        ...c,
        side_hits: sideEntries.map(([side]) => ({ side, label: SIDE_LABELS[side] })),
        rrf_norm: 0,
      };
    })
    .sort((a, b) => b.rrf - a.rrf);
  const maxRrf = candidates[0]?.rrf || 1;
  for (const c of candidates) c.rrf_norm = Number((c.rrf / maxRrf).toFixed(4));
  return candidates;
}

async function hybridRetrieve({ question, role, models, onEvent }) {
  const t0 = Date.now();
  const modelKeys = models.filter((key) => EMBEDDING_MODELS[key]);
  if (!modelKeys.length) throw new Error('至少选择一个 embedding 模型');

  const intent = parseIntent(question);
  const queries = {
    advocate: sideQuery(question, 'advocate', intent),
    opponent: sideQuery(question, 'opponent', intent),
  };

  const warnings = [];
  const embedInfo = {};
  const vectorsByModel = {};

  const embedResults = await Promise.all(
    modelKeys.map(async (key) => {
      try {
        const result = await embedTexts([queries.advocate, queries.opponent], key);
        return { key, result, error: null };
      } catch (error) {
        return { key, result: null, error };
      }
    })
  );
  for (const item of embedResults) {
    if (!item.error) {
      const { key, result } = item;
      vectorsByModel[key] = [result.vectors[0], result.vectors[1]];
      embedInfo[key] = { model: result.model, ms: result.ms };
      if (onEvent) {
        onEvent('trace', {
          tool: 'embed_query',
          label: `${EMBEDDING_MODELS[key].label} 查询向量`,
          detail: `2 条 / ${EMBEDDING_MODELS[key].dims} 维`,
          ms: result.ms,
        });
      }
    } else {
      warnings.push(`${EMBEDDING_MODELS[item.key].label} 查询向量不可用：${item.error.message || item.error}`);
    }
  }

  const tasks = [];
  for (const side of ['advocate', 'opponent']) {
    tasks.push({
      side,
      channel: 'bm25',
      promise: searchBm25(queries[side], role),
    });
    for (const key of Object.keys(vectorsByModel)) {
      tasks.push({
        side,
        channel: key,
        promise: searchVector(EMBEDDING_MODELS[key].field, vectorsByModel[key][side === 'advocate' ? 0 : 1], role),
      });
    }
  }

  const settled = await Promise.allSettled(tasks.map((task) => task.promise));
  const candidateMap = new Map();
  const channelStats = { bm25: { hits: 0, ms: 0 }, v4: { hits: 0, ms: 0 }, v3: { hits: 0, ms: 0 } };
  const searchInfo = {};
  for (let i = 0; i < settled.length; i += 1) {
    const task = tasks[i];
    const outcome = settled[i];
    if (outcome.status === 'rejected') {
      warnings.push(`${task.side === 'advocate' ? '主张方' : '反对方'} ${task.channel} 检索失败：${outcome.reason?.message || outcome.reason}`);
      continue;
    }
    const { hits, ms } = outcome.value;
    mergeHits(candidateMap, hits, task.side, task.channel, channelWeight(task.channel, modelKeys));
    channelStats[task.channel] = channelStats[task.channel] || { hits: 0, ms: 0 };
    channelStats[task.channel].hits += hits.length;
    channelStats[task.channel].ms = Math.max(channelStats[task.channel].ms, ms);
    searchInfo[`${task.side}:${task.channel}`] = { hits: hits.length, ms };
  }

  const candidates = finalizeCandidates(candidateMap);
  return {
    candidates,
    warnings,
    embedInfo,
    channelStats,
    searchInfo,
    queries,
    ms: Date.now() - t0,
  };
}

module.exports = { hybridRetrieve, SIDE_LABELS };
