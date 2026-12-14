'use strict';

const { callJson, llmConfigured } = require('./llm');

const TYPE_LABELS = {
  factual: '事实冲突',
  policy_vs_request: '制度 vs 申请',
  guarantee_gap: '增信缺口',
  narrative: '叙事冲突',
  temporal: '时序冲突',
};

const TYPE_ORDER = ['factual', 'policy_vs_request', 'guarantee_gap', 'narrative', 'temporal'];

function clamp01(value) {
  return Math.max(0, Math.min(1, value));
}

function toNumber(raw) {
  return raw == null ? null : Number(String(raw).replace(/,/g, ''));
}

function firstNumber(match) {
  if (!match) return null;
  for (let i = 1; i < match.length; i += 1) {
    if (match[i] != null) {
      const value = toNumber(match[i]);
      if (Number.isFinite(value)) return value;
    }
  }
  return null;
}

function firstNumberBy(text, regexes) {
  for (const re of regexes) {
    const value = firstNumber(text.match(re));
    if (value != null) return value;
  }
  return null;
}

function extractFacts(chunk) {
  const text = `${chunk.title} ${chunk.text}`;
  const overdueMatches = [...text.matchAll(/逾期[^。；]{0,24}?(\d{1,3})\s*天(?:\s*(?:和|、|与)\s*(\d{1,3})\s*天)?/g)];
  const overdueDays = [];
  for (const match of overdueMatches) {
    if (match[1]) overdueDays.push(Number(match[1]));
    if (match[2]) overdueDays.push(Number(match[2]));
  }
  const requestAmount = firstNumberBy(text, [
    /授信额度\s*(?:人民币)?\s*([\d,]+(?:\.\d+)?)\s*万/,
    /申请[^。；]{0,16}?([\d,]+(?:\.\d+)?)\s*万/,
    /请支持\s*([\d,]+(?:\.\d+)?)\s*万/,
  ]);
  const creditCap = firstNumberBy(text, [
    /单户授信总额不得超过[^。；]{0,8}?([\d,]+(?:\.\d+)?)\s*万/,
    /授信[^。；]{0,12}?不得超过\s*([\d,]+(?:\.\d+)?)\s*万/,
    /授信上限[^。；]{0,8}?([\d,]+(?:\.\d+)?)\s*万/,
    /建议授信不超过\s*([\d,]+(?:\.\d+)?)\s*万/,
  ]);
  const requestedTerm = firstNumberBy(text, [
    /账期\s*([0-9]{1,3})\s*天/,
    /([0-9]{1,3})\s*天账期/,
  ]);
  const termLimit = firstNumberBy(text, [
    /最长不超过\s*([0-9]{1,3})\s*天/,
    /账期[^。；]{0,14}?不得超过\s*([0-9]{1,3})\s*天/,
    /标准账期[^。；]{0,12}?([0-9]{1,3})\s*天/,
    /账期不得高于\s*([0-9]{1,3})\s*天/,
  ]);
  const hardCap = firstNumberBy(text, [
    /([0-9]{1,3})\s*天的绝对上限/,
    /任何情况下账期不得超过\s*([0-9]{1,3})\s*天/,
  ]);
  const noGuarantee = /不包含[^。；]{0,20}(?:担保|增信|抵押)|不含[^。；]{0,14}(?:担保|增信|抵押)|未提供[^。；]{0,12}(?:担保|增信|抵押)/.test(text);
  const guaranteeRequired = /必须提供[^。；]{0,26}(?:担保|增信|抵押)|须提供[^。；]{0,26}(?:担保|增信|抵押)|无担保[^。；]{0,18}(?:不予通过|不得)|并附加担保|须补充增信|须提供至少一项增信/.test(text);
  const blanketNoOverdue = /从未逾期|从未发生逾期|回款一向准时|回款准时/.test(text);
  const overdueConstraintTerm = firstNumberBy(text, [/账期不得高于\s*([0-9]{1,3})\s*天/]);
  const overdueCount = /两笔|两次|第二次|2\s*次/.test(text);
  const isConflictMemo = /复核|超出政策|与[^。；]{0,16}冲突|风险等级|建议在放款前/.test(text);
  return {
    requestAmount,
    creditCap,
    requestedTerm,
    termLimit,
    hardCap,
    noGuarantee,
    guaranteeRequired,
    blanketNoOverdue,
    overdueDays: [...new Set(overdueDays)].sort((a, b) => a - b),
    overdueConstraintTerm,
    overdueCount,
    isConflictMemo,
  };
}

function isRequestChunk(chunk, facts) {
  if (!['contract', 'email'].includes(chunk.doc_type)) return false;
  if (facts.isConflictMemo) return false;
  if (facts.overdueDays.length) return false;
  return facts.requestAmount != null || facts.requestedTerm != null;
}

function pickSpan(text, patterns) {
  for (const pattern of patterns) {
    const match = pattern.exec(text);
    if (match && match[0]) {
      return { start: match.index, end: match.index + match[0].length, text: match[0] };
    }
  }
  return null;
}

function sidePayload(chunk, span, role) {
  return {
    chunk_id: chunk.chunk_id,
    doc_id: chunk.doc_id,
    clause_index: chunk.clause_index,
    title: chunk.title,
    doc_type: chunk.doc_type,
    access_level: chunk.access_level,
    text: chunk.text,
    role,
    span,
  };
}

function makePair({ a, b, type, severity, confidence, reason, aRole, bRole, aSpan, bSpan, signals, priority = 0.8, dedupeKey }) {
  return {
    type,
    dedupe_key: dedupeKey || a.chunk_id,
    type_label: TYPE_LABELS[type],
    severity: Number(clamp01(severity).toFixed(3)),
    confidence: Number(clamp01(confidence).toFixed(3)),
    reason,
    a: sidePayload(a, pickSpan(a.text, aSpan), aRole),
    b: sidePayload(b, pickSpan(b.text, bSpan), bRole),
    signals,
    priority,
    engine: 'rule',
    verified: null,
    score: Number((severity * 0.62 + confidence * 0.27 + priority * 0.11).toFixed(4)),
  };
}

function buildCandidates(chunks) {
  const items = chunks.map((chunk) => ({ chunk, facts: extractFacts(chunk) }));
  const pairs = [];

  // 1. “从未逾期”主张 ⇄ 逾期记录
  const claims = items.filter(
    ({ chunk, facts }) => facts.blanketNoOverdue && !facts.overdueDays.length && !facts.isConflictMemo && chunk.doc_type !== 'policy'
  );
  const records = items.filter(
    ({ chunk, facts }) => facts.overdueDays.length > 0 && chunk.doc_type !== 'policy' && !facts.isConflictMemo
  );
  for (const claim of claims) {
    for (const record of records) {
      if (claim.chunk.chunk_id === record.chunk.chunk_id) continue;
      if (claim.chunk.doc_id === record.chunk.doc_id) continue;
      const days = record.facts.overdueDays;
      pairs.push(
        makePair({
          a: claim.chunk,
          b: record.chunk,
          type: 'factual',
          severity: 0.96,
          confidence: days.length > 1 ? 0.97 : 0.93,
          reason: `主张「从未逾期 / 回款准时」与记录「逾期 ${days.join(' / ')} 天回款」直接冲突。`,
          aRole: 'claim',
          bRole: 'record',
          aSpan: [/从未逾期|回款一向准时|无逾期/],
          bSpan: [/逾期[^。；]{0,16}?\d{1,3}\s*天(?:\s*(?:和|、|与)\s*\d{1,3}\s*天)?/],
          signals: ['从未逾期', `逾期 ${days.join('/')} 天`],
          priority: 1,
          dedupeKey: 'factual',
        })
      );
    }
  }

  // 2. 申请金额 ⇄ 授信上限
  const requests = items.filter(({ chunk, facts }) => isRequestChunk(chunk, facts) && facts.requestAmount != null);
  const caps = items.filter(({ facts }) => facts.creditCap != null);
  for (const request of requests) {
    for (const cap of caps) {
      if (request.chunk.chunk_id === cap.chunk.chunk_id) continue;
      if (request.facts.requestAmount <= cap.facts.creditCap) continue;
      const policyBonus = cap.chunk.doc_type === 'policy' ? 0.01 : 0;
      const applicationBonus = /申请书/.test(`${request.chunk.title} ${request.chunk.text}`) ? 0.04 : 0;
      pairs.push(
        makePair({
          a: request.chunk,
          b: cap.chunk,
          type: 'policy_vs_request',
          severity: 0.92 + policyBonus + applicationBonus,
          confidence: 0.95,
          reason: `申请授信 ${request.facts.requestAmount} 万，超过上限 ${cap.facts.creditCap} 万。`,
          aRole: 'request',
          bRole: 'constraint',
          aSpan: [/授信[^。；]{0,20}?[\d,]+(?:\.\d+)?\s*万/],
          bSpan: [
            /单户授信总额不得超过[^。；]{0,12}?[\d,]+(?:\.\d+)?\s*万/,
            /授信[^。；]{0,12}?不得超过[^。；]{0,8}?[\d,]+(?:\.\d+)?\s*万/,
            /建议授信不超过[^。；]{0,8}?[\d,]+(?:\.\d+)?\s*万/,
            /授信上限[^。；]{0,8}?[\d,]+(?:\.\d+)?\s*万/,
          ],
          signals: [`申请 ${request.facts.requestAmount} 万`, `上限 ${cap.facts.creditCap} 万`],
          priority: 0.92,
          dedupeKey: 'credit-cap',
        })
      );
    }
  }

  // 3. 申请账期 ⇄ 常规账期红线
  const termRequests = items.filter(
    ({ chunk, facts }) => isRequestChunk(chunk, facts) && facts.requestedTerm != null && facts.requestedTerm > 30
  );
  const termLimits = items.filter(({ chunk, facts }) => chunk.doc_type === 'policy' && facts.termLimit != null && facts.termLimit < 90);
  for (const request of termRequests) {
    for (const limit of termLimits) {
      if (request.facts.requestedTerm <= limit.facts.termLimit) continue;
      const applicationBonus = /申请书/.test(`${request.chunk.title} ${request.chunk.text}`) ? 0.01 : 0;
      pairs.push(
        makePair({
          a: request.chunk,
          b: limit.chunk,
          type: 'policy_vs_request',
          severity: 0.89 + applicationBonus,
          confidence: 0.93,
          reason: `申请账期 ${request.facts.requestedTerm} 天，超过常规上限 ${limit.facts.termLimit} 天。`,
          aRole: 'request',
          bRole: 'constraint',
          aSpan: [/账期\s*\d{1,3}\s*天/],
          bSpan: [/最长不超过\s*\d{1,3}\s*天/, /账期[^。；]{0,14}?不得超过\s*\d{1,3}\s*天/],
          signals: [`申请 ${request.facts.requestedTerm} 天`, `上限 ${limit.facts.termLimit} 天`],
          priority: 0.84,
          dedupeKey: 'term',
        })
      );
    }
  }

  // 4. 合同无增信 ⇄ 制度要求增信（合并账期红线信息）
  const noGuarantees = items.filter(
    ({ chunk, facts }) => chunk.doc_type === 'contract' && facts.noGuarantee && !facts.isConflictMemo
  );
  const guaranteeRules = items.filter(({ chunk, facts }) => chunk.doc_type === 'policy' && facts.guaranteeRequired);
  for (const contract of noGuarantees) {
    for (const rule of guaranteeRules) {
      const term = contract.facts.requestedTerm;
      const limit = rule.facts.termLimit;
      const termClause = term && limit ? `合同约定账期 ${term} 天且明示不含增信 / 抵押；` : '合同明示不含增信 / 抵押；';
      const limitClause = term && limit ? `制度要求超过 ${limit} 天须提供担保 / 增信。` : '制度要求提供担保 / 增信。';
      pairs.push(
        makePair({
          a: contract.chunk,
          b: rule.chunk,
          type: 'guarantee_gap',
          severity: term && limit ? 0.97 : 0.87,
          confidence: 0.95,
          reason: `${termClause}${limitClause}`,
          aRole: 'request',
          bRole: 'constraint',
          aSpan: [/不包含[^。；]{0,24}(?:担保|增信|抵押)[^。；]*/],
          bSpan: [/必须提供[^。；]{0,28}(?:担保|增信|抵押)[^。；]*/, /无担保[^。；]{0,20}(?:不予通过|不得)[^。；]*/],
          signals: term && limit ? [`账期 ${term} 天`, '不含担保', `超过 ${limit} 天须增信`] : ['不含担保', '须增信'],
          priority: 0.98,
          dedupeKey: 'guarantee-gap',
        })
      );
    }
  }

  // 5. 逾期约束账期 ⇄ 申请账期
  const overdueRules = items.filter(
    ({ chunk, facts }) => chunk.doc_type === 'policy' && facts.overdueConstraintTerm != null && (facts.overdueCount || facts.overdueDays.length)
  );
  for (const request of termRequests) {
    for (const rule of overdueRules) {
      if (request.facts.requestedTerm <= rule.facts.overdueConstraintTerm) continue;
      const applicationBonus = /申请书/.test(`${request.chunk.title} ${request.chunk.text}`) ? 0.01 : 0;
      pairs.push(
        makePair({
          a: request.chunk,
          b: rule.chunk,
          type: 'policy_vs_request',
          severity: 0.91 + applicationBonus,
          confidence: 0.94,
          reason: `客户近 12 个月两次逾期，按政策新增授信账期不得高于 ${rule.facts.overdueConstraintTerm} 天，申请账期 ${request.facts.requestedTerm} 天。`,
          aRole: 'request',
          bRole: 'constraint',
          aSpan: [/账期\s*\d{1,3}\s*天/],
          bSpan: [/账期不得高于\s*\d{1,3}\s*天/],
          signals: [`申请 ${request.facts.requestedTerm} 天`, `逾期后上限 ${rule.facts.overdueConstraintTerm} 天`],
          priority: 0.9,
          dedupeKey: 'term',
        })
      );
    }
  }

  // 6. 扩产叙事 ⇄ 开工率 / 库存 / 周转走弱（叙事冲突，非硬事实）
  const expansions = items.filter(
    ({ chunk, facts }) =>
      !facts.isConflictMemo &&
      /扩招|扩产|采购额预计增长/.test(chunk.text) &&
      ['risk', 'email'].includes(chunk.doc_type)
  );
  const weakOperations = items.filter(
    ({ chunk, facts }) =>
      ['risk', 'email'].includes(chunk.doc_type) &&
      /开工率[^。；]{0,10}(?:约\s*)?[5-7]\d\s*%|库存(?:偏高|积压)|周转天数[^。；]{0,14}(?:上升|增加)/.test(chunk.text) &&
      !facts.isConflictMemo
  );
  for (const expansion of expansions) {
    for (const weak of weakOperations) {
      if (expansion.chunk.doc_id === weak.chunk.doc_id) continue;
      const directExpansion = /扩招|扩产/.test(expansion.chunk.text);
      pairs.push(
        makePair({
          a: expansion.chunk,
          b: weak.chunk,
          type: 'narrative',
          severity: directExpansion ? 0.63 : 0.58,
          confidence: 0.72,
          reason: '扩产 / 增长叙事与开工率约 70%、库存偏高的经营现状存在叙事冲突，需核验真实产能利用率。',
          aRole: 'claim',
          bRole: 'record',
          aSpan: [/扩招|扩产|采购额预计增长[^。；]*/],
          bSpan: [/开工率[^。；]{0,12}[5-7]\d\s*%/, /库存(?:偏高|积压)|周转天数[^。；]{0,14}(?:上升|增加)/],
          signals: [directExpansion ? '扩招 / 扩产' : '采购额增长', '开工率约 70%'],
          priority: 0.6,
          dedupeKey: 'narrative-operating',
        })
      );
    }
  }

  const deduped = new Map();
  for (const pair of pairs.sort((a, b) => b.score - a.score)) {
    const key = `${pair.type}:${pair.dedupe_key}`;
    if (!deduped.has(key)) deduped.set(key, pair);
  }
  const selected = [...deduped.values()]
    .sort((a, b) => b.score - a.score)
    .slice(0, 6)
    .map((pair, index) => ({ ...pair, pair_id: `P${index + 1}` }));
  for (const pair of selected) {
    pair.type = TYPE_ORDER.includes(pair.type) ? pair.type : 'factual';
    pair.type_label = TYPE_LABELS[pair.type];
    pair.severity_pct = Math.round(pair.severity * 100);
    pair.confidence_pct = Math.round(pair.confidence * 100);
  }
  return selected;
}

async function verifyWithLlm(question, pairs) {
  if (!llmConfigured || !pairs.length) {
    return { pairs, ms: 0, warning: llmConfigured ? null : '未配置 LLM，矛盾对使用规则引擎判定', model: null };
  }
  const payload = pairs.map((p) => ({
    pair_id: p.pair_id,
    rule_type: p.type,
    rule_hint: p.reason,
    left: { chunk_id: p.a.chunk_id, role: p.a.role, text: p.a.text },
    right: { chunk_id: p.b.chunk_id, role: p.b.role, text: p.b.text },
  }));
  const prompt = `你是企业信贷「条款法庭」的条款级矛盾审查法官，只输出 JSON。
案件问题：${question}

以下候选冲突对由规则引擎召回：
${JSON.stringify(payload, null, 2)}

请逐对判断：两段条款是否构成可审计的条款级冲突（而非仅仅主题相关、同一事实的不同月份记录）。
输出 JSON：
{"results":[{"pair_id":"P1","contradiction":true,"type":"factual|policy_vs_request|guarantee_gap|narrative|temporal","severity":0.0,"confidence":0.0,"reason":"不超过70个汉字，必须引用双方关键事实"}]}
要求：
1. 每个 pair_id 都要返回，不得新增。
2. severity / confidence 为 0 到 1 的小数。
3. reason 必须点明左、右条款的冲突点，不得编造数字。
4. type 优先沿用 rule_type；只有明显不适用时才改类型。合同无增信 ⇄ 制度要求增信请用 guarantee_gap。`;
  const result = await callJson({
    system: '你是严谨的条款级冲突审查员，只能依据给出的条款文本判断，不能编造事实。只输出 JSON 对象。',
    user: prompt,
    temperature: 0.1,
    maxTokens: 1600,
  });
  const rows = Array.isArray(result.json?.results) ? result.json.results : [];
  const map = new Map(rows.map((row) => [String(row.pair_id), row]));
  const updated = pairs.map((pair) => {
    const row = map.get(pair.pair_id);
    if (!row) return { ...pair, engine: 'rule', verified: null };
    const contradiction = row.contradiction !== false;
    const type = TYPE_LABELS[row.type] ? row.type : pair.type;
    const severity = Number.isFinite(Number(row.severity)) ? clamp01(Number(row.severity)) : pair.severity;
    const confidence = Number.isFinite(Number(row.confidence)) ? clamp01(Number(row.confidence)) : pair.confidence;
    if (!contradiction && pair.score < 0.9) return { ...pair, verified: false, engine: 'rule' };
    return {
      ...pair,
      type,
      type_label: TYPE_LABELS[type],
      severity: Number(severity.toFixed(3)),
      confidence: Number((contradiction ? confidence : Math.min(confidence, 0.55)).toFixed(3)),
      severity_pct: Math.round(severity * 100),
      confidence_pct: Math.round((contradiction ? confidence : Math.min(confidence, 0.55)) * 100),
      reason: String(row.reason || pair.reason).slice(0, 160),
      engine: contradiction ? 'llm+rule' : 'rule',
      verified: contradiction,
    };
  });
  const sorted = updated.sort((a, b) => b.severity * 0.7 + b.confidence * 0.3 - (a.severity * 0.7 + a.confidence * 0.3));
  return { pairs: sorted, ms: result.ms, model: result.model, warning: null };
}

async function detectContradictions({ question, chunks, onEvent }) {
  const t0 = Date.now();
  const rulePairs = buildCandidates(chunks);
  if (onEvent) {
    onEvent('trace', {
      tool: 'pair_candidates',
      label: '条款对生成',
      detail: `${chunks.length} 个分块 → ${rulePairs.length} 个候选冲突`,
      ms: Date.now() - t0,
    });
  }
  let verified;
  try {
    verified = await verifyWithLlm(question, rulePairs);
  } catch (err) {
    verified = {
      pairs: rulePairs,
      ms: 0,
      model: null,
      warning: `LLM 冲突审查失败（${err.message}），已保留规则判定结果`,
    };
  }
  return {
    pairs: verified.pairs,
    ms: Date.now() - t0,
    llmMs: verified.ms,
    model: verified.model,
    warning: verified.warning,
    candidates: rulePairs.length,
    scanned: chunks.length,
  };
}

module.exports = { detectContradictions, buildCandidates, TYPE_LABELS };
