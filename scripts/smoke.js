'use strict';

const BASE = process.env.CC_SMOKE_URL || `http://localhost:${process.env.CC_PORT || 3100}`;
const QUESTION = '蓝桥制造申请200万授信60天账期，能不能批？';

function assert(condition, message) {
  if (!condition) throw new Error(message);
}

async function getJson(path, timeout = 15000) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeout);
  try {
    const res = await fetch(`${BASE}${path}`, {
      headers: { Accept: 'application/json' },
      signal: controller.signal,
    });
    const body = await res.json();
    if (!res.ok || body.ok === false) throw new Error(body.error || `HTTP ${res.status}`);
    return body;
  } finally {
    clearTimeout(timer);
  }
}

async function main() {
  console.log(`Clause Court smoke · ${BASE}`);

  const health = await getJson('/api/health');
  assert(health.ok === true, 'health check did not return ok');
  console.log(`✓ health · index ${health.index}`);

  const status = await getJson('/api/status');
  assert(status.ok === true, 'status did not return ok');
  assert(status.index?.exists === true, `索引 ${status.index?.index || '?'} 不存在，请先 npm run seed`);
  assert(status.index.chunks > 0, '索引没有分块');
  assert(status.index.vectorFields?.includes('emb_v4'), '缺少 emb_v4 向量字段');
  assert(status.index.vectorFields?.includes('emb_v3'), '缺少 emb_v3 向量字段');
  assert(status.roles?.risk?.includes('risk'), '风控角色权限异常');
  assert(status.roles?.sales?.includes('risk') === false, '销售角色不应看到 risk 级证据');
  console.log(`✓ status · ${status.index.chunks} 分块 / ${status.index.docs} 篇 · ${status.index.vectorFields.join(' + ')}`);

  if (process.env.SMOKE_SKIP_TRIAL === '1') {
    console.log('✓ smoke complete（已跳过庭审）');
    return;
  }

  const params = new URLSearchParams({
    q: QUESTION,
    role: 'risk',
    embedding: 'both',
    rerank: 'heuristic',
    format: 'json',
  });
  const trial = await getJson(`/api/trial?${params}`, 120000);
  const result = trial.result;
  assert(Array.isArray(result.chunks) && result.chunks.length >= 10, '采用分块不足');
  assert(Array.isArray(result.all_chunks) && result.all_chunks.length >= result.chunks.length, '逐块打分结果缺失');
  assert(
    result.all_chunks.every((chunk) => chunk.display_scores && Number.isFinite(chunk.display_scores.final)),
    '存在没有 final 分数的分块'
  );
  assert(Array.isArray(result.contradictions) && result.contradictions.length >= 1, '未发现条款冲突');
  assert(['approve', 'conditional', 'reject'].includes(result.verdict?.decision), '裁决 decision 非法');
  assert(Array.isArray(result.verdict?.citations) && result.verdict.citations.length > 0, '裁决缺少引用');

  console.log(
    `✓ trial · ${result.chunks.length} 采用 / ${result.all_chunks.length} 打分 · ` +
      `${result.contradictions.length} 冲突 · ${result.verdict.decision_label} · ${Math.round(result.metrics.elapsed / 100) / 10}s`
  );
  console.log(`  headline: ${result.verdict.headline}`);
  console.log('✓ smoke complete');
}

main().catch((error) => {
  console.error(`✗ smoke failed: ${error.message}`);
  process.exit(1);
});
