'use strict';

const fs = require('fs');
const path = require('path');

const BASE = process.env.CC_BASE || 'http://127.0.0.1:3100';
const OUT_DIR = path.join(__dirname, '..', 'web', 'data');

const CASES = [
  { key: 'case-200w-60d', question: '蓝桥制造申请200万授信60天账期，能不能批？' },
  { key: 'case-200w-90d', question: '蓝桥制造申请200万授信，账期能不能放宽到90天？' },
];
const ROLES = ['risk', 'sales'];
const EMBEDDINGS = ['both', 'v4', 'v3'];
const RERANKS = ['llm', 'heuristic'];

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function readSse(url) {
  const res = await fetch(url, { headers: { Accept: 'text/event-stream' } });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  const events = [];
  while (true) {
    const { value, done } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    let split;
    while ((split = buffer.indexOf('\n\n')) >= 0) {
      const block = buffer.slice(0, split);
      buffer = buffer.slice(split + 2);
      if (!block || block.startsWith(':')) continue;
      let type = 'message';
      const dataLines = [];
      for (const line of block.split('\n')) {
        if (line.startsWith('event:')) type = line.slice(6).trim();
        else if (line.startsWith('data:')) dataLines.push(line.slice(5).trimStart());
      }
      if (!dataLines.length) continue;
      try {
        events.push({ type, data: JSON.parse(dataLines.join('\n')) });
      } catch {
        events.push({ type, data: { raw: dataLines.join('\n') } });
      }
    }
  }
  return events;
}

async function recordTrial(caseItem) {
  const trials = {};
  const total = ROLES.length * EMBEDDINGS.length * RERANKS.length;
  let index = 0;
  for (const role of ROLES) {
    for (const embedding of EMBEDDINGS) {
      for (const rerank of RERANKS) {
        index += 1;
        const key = `${caseItem.key}|${role}|${embedding}|${rerank}`;
        const params = new URLSearchParams({
          q: caseItem.question,
          role,
          embedding,
          rerank,
          format: 'sse',
        });
        const url = `${BASE}/api/trial?${params.toString()}`;
        let events = null;
        let lastError = null;
        for (let attempt = 1; attempt <= 2 && !events; attempt += 1) {
          try {
            process.stdout.write(`[${index}/${total}] ${key} ... `);
            const started = Date.now();
            const captured = await readSse(url);
            const ok = captured.some((event) => event.type === 'verdict')
              && captured.some((event) => event.type === 'metrics');
            if (!ok) throw new Error(`incomplete stream (${captured.length} events)`);
            events = captured;
            console.log(`ok ${captured.length} events ${Date.now() - started}ms`);
          } catch (error) {
            lastError = error;
            console.log(`failed: ${error.message}`);
            if (attempt < 2) await sleep(1500);
          }
        }
        if (!events) {
          console.log(`  !! giving up ${key}: ${lastError?.message}`);
          continue;
        }
        trials[key] = {
          case_key: caseItem.key,
          question: caseItem.question,
          role,
          embedding,
          rerank,
          recorded_at: new Date().toISOString(),
          events,
        };
      }
    }
  }
  return trials;
}

async function recordChunks() {
  const previewPath = path.join(__dirname, '..', 'data', 'chunks.preview.json');
  const preview = JSON.parse(fs.readFileSync(previewPath, 'utf8'));
  const chunks = [];
  for (const item of preview) {
    const res = await fetch(`${BASE}/api/chunk/${encodeURIComponent(item.chunk_id)}?role=risk`);
    const data = await res.json();
    if (data.ok && data.chunk) chunks.push(data.chunk);
    else console.log(`chunk failed: ${item.chunk_id} ${data.error || res.status}`);
  }
  return chunks;
}

async function main() {
  fs.mkdirSync(OUT_DIR, { recursive: true });

  const statusRes = await fetch(`${BASE}/api/status`);
  const status = await statusRes.json();
  if (!status.ok) throw new Error(status.error || 'status failed');
  fs.writeFileSync(
    path.join(OUT_DIR, 'meta.json'),
    JSON.stringify({
      recorded_at: new Date().toISOString(),
      index: status.index,
      embeddings: status.embeddings,
      llm: status.llm,
      roles: status.roles,
    }, null, 2)
  );

  const chunks = await recordChunks();
  fs.writeFileSync(path.join(OUT_DIR, 'chunks.json'), JSON.stringify(chunks));
  console.log(`chunks: ${chunks.length}`);

  const trials = {};
  for (const caseItem of CASES) {
    const recorded = await recordTrial(caseItem);
    Object.assign(trials, recorded);
  }
  fs.writeFileSync(path.join(OUT_DIR, 'trials.json'), JSON.stringify(trials));
  const count = Object.keys(trials).length;
  console.log(`done: ${count}/24 trials recorded`);
  if (count < 24) process.exitCode = 1;
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
