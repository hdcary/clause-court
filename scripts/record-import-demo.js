'use strict';

const fs = require('fs');
const path = require('path');

const BASE = process.env.CC_BASE_URL || 'http://127.0.0.1:3100';
const SAMPLES_DIR = path.join(__dirname, '..', 'samples', 'import-demo');
const OUT = path.join(__dirname, '..', 'web', 'data', 'import-demo.json');

const SAMPLES = [
  { key: 'txt', file: '供应商协调会会议记录.txt' },
  { key: 'docx', file: '蓝桥制造_尽调回访纪要.docx' },
  { key: 'pptx', file: 'Q4_蓝桥制造_授信风险汇报.pptx' },
  { key: 'png', file: '蓝桥制造_对公流水截图.png' },
  { key: 'pdf', file: '授信政策补充通知_2026修订.pdf' },
];

function parseSseBlock(block) {
  const lines = block.split('\n');
  let type = 'message';
  const dataLines = [];
  for (const line of lines) {
    if (line.startsWith('event:')) type = line.slice(6).trim();
    else if (line.startsWith('data:')) dataLines.push(line.slice(5).trim());
  }
  if (!dataLines.length) return null;
  return { type, data: JSON.parse(dataLines.join('\n')) };
}

async function importOne(sample) {
  const filePath = path.join(SAMPLES_DIR, sample.file);
  const buffer = fs.readFileSync(filePath);
  const form = new FormData();
  form.append('access_level', 'sales');
  form.append('files', new Blob([buffer]), sample.file);

  const res = await fetch(`${BASE}/api/import`, { method: 'POST', body: form });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);

  const events = [];
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buf = '';
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    buf += decoder.decode(value, { stream: true });
    let idx;
    while ((idx = buf.indexOf('\n\n')) >= 0) {
      const block = buf.slice(0, idx);
      buf = buf.slice(idx + 2);
      const evt = parseSseBlock(block);
      if (evt && evt.type !== 'init') events.push(evt);
    }
  }

  const doneEvt = events.find((e) => e.type === 'done');
  const docEvt = events.find((e) => e.type === 'doc');
  if (!doneEvt || doneEvt.data.failed?.length) {
    throw new Error(`导入失败: ${JSON.stringify(doneEvt?.data || events.filter((e) => e.type === 'error'))}`);
  }
  const doc = docEvt?.data;
  if (!doc?.doc_id) throw new Error('缺少 doc 事件');

  await fetch(`${BASE}/api/import/doc/${encodeURIComponent(doc.doc_id)}`, { method: 'DELETE' });

  events.forEach((e) => {
    if (e.data?.file) delete e.data.file_index;
  });

  return {
    fileName: sample.file,
    ext: path.extname(sample.file).toLowerCase(),
    size: buffer.length,
    events,
  };
}

(async () => {
  const before = await (await fetch(`${BASE}/api/status`)).json();
  console.log('baseline', JSON.stringify(before.index));

  const samples = {};
  for (const sample of SAMPLES) {
    console.log(`import ${sample.key}: ${sample.file}`);
    const recorded = await importOne(sample);
    samples[sample.key] = recorded;
    const done = recorded.events.find((e) => e.type === 'done').data;
    console.log(`  -> ${done.imported[0].chunks} chunks, ${done.elapsed_ms}ms`);
  }

  const after = await (await fetch(`${BASE}/api/status`)).json();
  console.log('after cleanup', JSON.stringify(after.index));
  if (after.index.chunks !== before.index.chunks || after.index.docs !== before.index.docs) {
    throw new Error('索引未恢复到基线，请检查残留导入文档');
  }

  const payload = {
    recorded_at: new Date().toISOString(),
    base: 'Clause Court 本机真实导入录制',
    access_level: 'sales',
    samples,
  };
  fs.mkdirSync(path.dirname(OUT), { recursive: true });
  fs.writeFileSync(OUT, JSON.stringify(payload, null, 2));
  console.log('saved', OUT, (fs.statSync(OUT).size / 1024).toFixed(1) + 'KB');
})().catch((err) => {
  console.error('FAILED', err.message);
  process.exit(1);
});
