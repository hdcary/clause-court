'use strict';

const { callJson, llmConfigured } = require('./llm');

const DECISIONS = new Set(['approve', 'conditional', 'reject']);
const DECISION_LABELS = { approve: '批准', conditional: '有条件批准', reject: '驳回' };

function numberFrom(text, regexes) {
  for (const re of regexes) {
    const match = String(text || '').match(re);
    if (match) {
      const value = Number(String(match[1]).replace(/,/g, ''));
      if (Number.isFinite(value)) return value;
    }
  }
  return null;
}

function findPair(pairs, predicate) {
  return pairs.find(predicate) || null;
}

function pickByType(pairs) {
  const cap = findPair(
    pairs,
    (p) => p.type === 'policy_vs_request' && /不得超过|上限/.test(p.b.text) && /万/.test(p.b.text)
  );
  const term = findPair(
    pairs,
    (p) => p.type === 'policy_vs_request' && /账期/.test(p.b.text) && /天/.test(p.b.text)
  );
  const guarantee = findPair(pairs, (p) => p.type === 'guarantee_gap');
  const factual = findPair(pairs, (p) => p.type === 'factual');
  const narrative = findPair(pairs, (p) => p.type === 'narrative');
  return { cap, term, guarantee, factual, narrative };
}

function uniqueEvidence(items) {
  const seen = new Set();
  const out = [];
  for (const item of items) {
    if (!item || seen.has(item.chunk_id)) continue;
    seen.add(item.chunk_id);
    out.push(item);
  }
  return out;
}

function ruleVerdict({ intent, role, chunks, pairs }) {
  const { cap, term, guarantee, factual, narrative } = pickByType(pairs);
  const capValue = cap ? numberFrom(cap.b.text, [/不得超过[^。；]{0,10}?([\d,]+)\s*万/, /上限[^。；]{0,8}?([\d,]+)\s*万/]) : null;
  const termValue = term
    ? numberFrom(term.b.text, [/不得高于\s*([0-9]{1,3})\s*天/, /最长不超过\s*([0-9]{1,3})\s*天/, /不超过\s*([0-9]{1,3})\s*天/])
    : null;
  const guaranteeTerm = guarantee ? numberFrom(guarantee.b.text, [/超过\s*([0-9]{1,3})\s*天/]) : null;
  const effectiveTerm = termValue || guaranteeTerm;
  const requestedAmount = intent.amount ?? 200;
  const requestedTerm = intent.term ?? 60;
  const approvedLimit = capValue ? Math.min(requestedAmount, capValue) : requestedAmount;
  const approvedTerm = effectiveTerm ? Math.min(requestedTerm, effectiveTerm) : requestedTerm;
  const hardConflict = Boolean(cap || term || guarantee || factual);
  const decision = hardConflict ? 'conditional' : 'approve';
  const riskChunks = chunks
    .filter((c) => /逾期|评级|周转|开工率|库存|放缓|下调/.test(c.text) && c.side === 'opponent')
    .slice(0, 4);
  const conditions = [];
  if (cap) {
    conditions.push({
      text: `授信额度压降至 ${approvedLimit} 万元；超过部分单独提交集团风险委员会审议。`,
      chunk_ids: uniqueEvidence([cap.b, cap.a]).map((c) => c.chunk_id),
    });
  }
  if (term || guarantee) {
    conditions.push({
      text: `账期压降至 ${approvedTerm} 天；如保留超长账期，须先取得连带责任担保或足额抵押，并完成法务签署。`,
      chunk_ids: uniqueEvidence([guarantee?.b, guarantee?.a, term?.b, term?.a]).map((c) => c.chunk_id),
    });
  }
  conditions.push({
    text: '将“从未逾期”的销售表述与财务逾期记录差异纳入尽调底稿，并由风控总监复核后放款。',
    chunk_ids: uniqueEvidence([factual?.a, factual?.b]).map((c) => c.chunk_id),
  });
  if (role === 'sales') {
    conditions.push({
      text: '销售视角不可见 risk 级逾期明细与尽调报告，须由风控补充授权核验后再提交审批。',
      chunk_ids: [],
    });
  }

  const risks = [];
  if (factual) {
    risks.push({ text: `事实冲突：${factual.reason}`, chunk_ids: [factual.a.chunk_id, factual.b.chunk_id] });
  }
  for (const c of riskChunks) {
    risks.push({ text: `${c.title}：${c.text.slice(0, 70)}`, chunk_ids: [c.chunk_id] });
  }
  if (narrative) {
    risks.push({ text: `叙事待核验：${narrative.reason}`, chunk_ids: [narrative.a.chunk_id, narrative.b.chunk_id] });
  }

  const missing = [
    { text: '担保 / 抵押文件的权属证明、评估报告与法务签署页。', chunk_ids: [] },
    { text: '蓝桥制造近 6 个月银行流水、最新订单能见度与 2027 年采购承诺凭证。', chunk_ids: [] },
  ];
  if (role === 'sales') {
    missing.push({ text: 'risk 级回款明细与现场尽调报告因权限不可见，须申请跨级审批。', chunk_ids: [] });
  }

  const reasoning = [];
  if (cap) reasoning.push(`申请 ${requestedAmount} 万超过授信上限 ${capValue} 万。`);
  if (term || guarantee) reasoning.push(`申请 ${requestedTerm} 天账期超过 ${effectiveTerm || requestedTerm} 天红线，且合同未提供增信。`);
  if (factual) reasoning.push(factual.reason);
  reasoning.push(hardConflict ? '存在硬约束冲突，不能按原条件直接批准。' : '未发现硬约束冲突，可按申请条件批准。');

  const citationIds = new Set();
  for (const item of [...conditions, ...risks]) for (const id of item.chunk_ids) citationIds.add(id);
  for (const c of chunks.slice(0, 4)) citationIds.add(c.chunk_id);

  return {
    decision,
    decision_label: DECISION_LABELS[decision],
    approved_limit: approvedLimit,
    approved_term_days: approvedTerm,
    headline: hardConflict
      ? `有条件批准 ${approvedLimit} 万 / ${approvedTerm} 天，须补增信并上会复核`
      : `可按 ${approvedLimit} 万 / ${approvedTerm} 天批准，放款前完成常规复核`,
    confidence: role === 'sales' ? 0.78 : 0.87,
    reasoning,
    conditions,
    risks,
    missing_evidence: missing,
    citations: [...citationIds],
    engine: 'rule',
    model: null,
    warning: null,
  };
}

function sanitizeItems(items, validIds) {
  if (!Array.isArray(items)) return [];
  return items
    .map((item) => {
      const text = String(item?.text || '').trim();
      if (!text) return null;
      const ids = Array.isArray(item?.chunk_ids)
        ? item.chunk_ids.map((id) => String(id).trim()).filter((id) => validIds.has(id))
        : [];
      return { text: text.slice(0, 180), chunk_ids: ids };
    })
    .filter(Boolean)
    .slice(0, 6);
}

async function llmVerdict({ question, role, intent, chunks, pairs, fallback }) {
  const pool = [];
  const seen = new Set();
  for (const chunk of chunks) {
    if (seen.has(chunk.chunk_id)) continue;
    seen.add(chunk.chunk_id);
    pool.push(chunk);
  }
  for (const pair of pairs) {
    for (const side of [pair.a, pair.b]) {
      if (seen.has(side.chunk_id)) continue;
      seen.add(side.chunk_id);
      pool.push({ ...side, side_label: side === pair.a ? '主张方' : '反对方', display_scores: {} });
    }
  }
  const evidenceLines = pool
    .slice(0, 18)
    .map((c) => {
      const score = c.display_scores?.final ?? '—';
      return `- [${c.chunk_id}] ${c.side_label || c.a?.role || ''} | ${c.doc_type || ''} | ${c.title} | 分:${score} | ${String(c.text).slice(0, 130)}`;
    })
    .join('\n');
  const pairLines = pairs
    .map(
      (p) =>
        `- [${p.pair_id}][${p.type_label}][${p.verified === false ? 'LLM未确认' : '已确认'}] ` +
        `${p.a.chunk_id} ⇄ ${p.b.chunk_id}：${p.reason}`
    )
    .join('\n');

  const prompt = `你是企业信贷审批「条款法庭」的法官，只能依据提供的条款证据裁决，严禁编造数据或引用不存在的 chunk_id。只输出 JSON。
案件问题：${question}
角色视角：${role === 'risk' ? '风控（可见 public/sales/risk 全部证据）' : '销售（仅可见 public/sales，risk 级证据被过滤）'}
申请要素：金额 ${intent.amount ?? '未指明'} 万元；账期 ${intent.term ?? '未指明'} 天；客户 ${intent.customer || '未识别'}

【条款证据】
${evidenceLines}

【条款级矛盾对】
${pairLines || '- 未检测到'}

请输出 JSON：
{
  "decision":"approve|conditional|reject",
  "approved_limit": <万元数字>,
  "approved_term_days": <天数字>,
  "headline":"不超过34个汉字",
  "confidence": <0到1>,
  "reasoning":["..."],
  "conditions":[{"text":"...","chunk_ids":["<真实ID>"]}],
  "risks":[{"text":"...","chunk_ids":["<真实ID>"]}],
  "missing_evidence":[{"text":"...","chunk_ids":[]}]
}
要求：
1. 必须综合制度上限、账期红线、增信缺口、逾期事实与叙事冲突，不能只看销售主张。
2. 每个 condition/risk 至少引用 1 个真实存在的 chunk_id，且引用内容必须支撑该结论；没有证据就放进 missing_evidence。
3. conditions 至少 3 条；risks 至少 2 条；missing_evidence 至少 2 条。
4. 若存在硬冲突，不能按原申请条件直接批准；给出可执行的压降额度 / 账期与增信路径。
5. 若角色为销售，必须在 missing_evidence 指出 risk 级逾期明细 / 尽调报告因权限不可见。
6. 中文、简洁、可审计。`;

  const result = await callJson({
    system: '你是严谨的信贷证据法官，只能依据给定条款与矛盾对裁决。只输出 JSON 对象。',
    user: prompt,
    temperature: 0.15,
    maxTokens: 1800,
  });
  const json = result.json || {};
  const forcedConditional = fallback.decision === 'conditional' && json.decision !== 'conditional';
  let decision = DECISIONS.has(json.decision) ? json.decision : fallback.decision;
  if (fallback.decision === 'conditional') decision = 'conditional';
  if (fallback.decision === 'reject') decision = 'reject';
  const validIds = new Set(pool.map((c) => c.chunk_id));
  const conditions = sanitizeItems(json.conditions, validIds);
  const risks = sanitizeItems(json.risks, validIds);
  const missing = sanitizeItems(json.missing_evidence, validIds);
  const confidence = Number(json.confidence);
  const approvedLimit = Number(json.approved_limit);
  const approvedTerm = Number(json.approved_term_days);
  const citationIds = new Set();
  for (const item of [...conditions, ...risks, ...missing]) for (const id of item.chunk_ids) citationIds.add(id);
  for (const c of chunks.slice(0, 4)) citationIds.add(c.chunk_id);

  const llmHeadline = String(json.headline || '');
  const headline =
    decision === 'conditional' && (forcedConditional || !/\d/.test(llmHeadline))
      ? fallback.headline
      : llmHeadline || fallback.headline;
  return {
    decision,
    decision_label: DECISION_LABELS[decision],
    approved_limit: Number.isFinite(approvedLimit) && approvedLimit > 0
      ? Math.min(Math.max(0, Math.round(approvedLimit)), fallback.approved_limit)
      : fallback.approved_limit,
    approved_term_days: Number.isFinite(approvedTerm) && approvedTerm > 0
      ? Math.min(Math.max(0, Math.round(approvedTerm)), fallback.approved_term_days)
      : fallback.approved_term_days,
    headline: headline.slice(0, 60),
    confidence: Number.isFinite(confidence)
      ? Math.min(0.98, Math.max(0, Math.min(1, confidence)))
      : fallback.confidence,
    reasoning: Array.isArray(json.reasoning) && json.reasoning.length
      ? json.reasoning.map((s) => String(s).slice(0, 140)).slice(0, 6)
      : fallback.reasoning,
    conditions: conditions.length ? conditions : fallback.conditions,
    risks: risks.length ? risks : fallback.risks,
    missing_evidence: missing.length ? missing : fallback.missing_evidence,
    citations: [...citationIds],
    engine: 'llm',
    model: result.model,
    warning: null,
  };
}

async function buildVerdict({ question, role, intent, chunks, pairs }) {
  const fallback = ruleVerdict({ intent, role, chunks, pairs });
  if (!llmConfigured) return { ...fallback, warning: '未配置 LLM，裁决由规则引擎生成' };
  try {
    const result = await llmVerdict({ question, role, intent, chunks, pairs, fallback });
    return result;
  } catch (err) {
    return { ...fallback, warning: `LLM 裁决失败（${err.message}），已降级为规则裁决` };
  }
}

module.exports = { buildVerdict, DECISION_LABELS };
