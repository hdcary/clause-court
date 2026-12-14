'use strict';

const $ = (selector, root = document) => root.querySelector(selector);
const $$ = (selector, root = document) => [...root.querySelectorAll(selector)];

const state = {
  role: 'risk',
  embedding: 'both',
  rerank: 'llm',
  view: 'adopted',
  ready: false,
  busy: false,
  hasRun: false,
  source: null,
  finished: false,
  startedAt: 0,
  allItems: [],
  adoptedItems: [],
  chunkMap: new Map(),
  pairs: [],
  verdict: null,
  drawerToken: 0,
  lastFocus: null,
  toastTimer: null,
  replayTrials: null,
  replayChunks: new Map(),
  replayMeta: null,
  replayImports: null,
  importBusy: false,
  intakeFiles: [],
  intakeNotes: new Map(),
  indexName: 'clause-court-chunks',
};

const els = {};

const METRIC_MAP = {
  scanned: 'mScanned',
  candidates: 'mCandidates',
  adopted: 'mAdopted',
  contradictions: 'mContradictions',
  tools: 'mTools',
  elapsed: 'mElapsed',
};

const DOC_TYPE_LABELS = {
  contract: '合同',
  policy: '制度',
  payment: '回款',
  risk: '风控',
  email: '邮件',
  media: '舆情',
  internal: '内部',
  memo: '备忘',
};

const ROLE_LABELS = {
  claim: '主张',
  request: '申请',
  record: '记录',
  constraint: '约束',
};

const TRACE_ICONS = {
  embed_query: '⌁',
  hybrid_search: '⌕',
  rerank: '⇅',
  pair_candidates: '⁂',
  contradiction_verify: '⇄',
  judge: '§',
};

function init() {
  els.questionInput = $('#questionInput');
  els.runBtn = $('#runBtn');
  els.staleNote = $('#staleNote');
  els.warningStrip = $('#warningStrip');
  els.intentText = $('#intentText');
  els.indexPill = $('#indexPill');
  els.indexPillText = $('#indexPillText');
  els.llmPill = $('#llmPill');
  els.llmPillText = $('#llmPillText');
  els.roleSwitch = $('#roleSwitch');
  els.pipeline = $('#pipeline');
  els.liveDot = $('#liveDot');
  els.candidateCount = $('#candidateCount');
  els.channels = $('#channels');
  els.verdictCard = $('#verdictCard');
  els.conflictList = $('#conflictList');
  els.conflictMeta = $('#conflictMeta');
  els.evidenceList = $('#evidenceList');
  els.evidenceMeta = $('#evidenceMeta');
  els.advCount = $('#advCount');
  els.oppCount = $('#oppCount');
  els.traceList = $('#traceList');
  els.drawerBackdrop = $('#drawerBackdrop');
  els.drawer = $('#drawer');
  els.drawerClose = $('#drawerClose');
  els.drawerTitle = $('#drawerTitle');
  els.drawerEyebrow = $('#drawerEyebrow');
  els.drawerBody = $('#drawerBody');
  els.toast = $('#toast');
  els.viewButtons = $$('.view-toggle button');

  els.runBtn.disabled = true;
  bindEvents();
  initTheme();
  initIntake();
  updateIntentFromQuestion(els.questionInput.value);
  loadStatus();
}

function initTheme() {
  const api = window.ClauseCourtTheme;
  const buttons = $$('.theme-switch button');
  const sync = () => {
    const choice = api?.choice || document.documentElement.dataset.themeChoice || 'system';
    buttons.forEach((button) => {
      const active = button.dataset.themeChoice === choice;
      button.classList.toggle('active', active);
      button.setAttribute('aria-pressed', String(active));
    });
  };
  buttons.forEach((button) => {
    button.addEventListener('click', () => {
      api?.setChoice(button.dataset.themeChoice);
      sync();
    });
  });
  window.addEventListener('clause-theme-change', sync);
  sync();
}

function bindEvents() {
  els.runBtn.addEventListener('click', runTrial);
  els.questionInput.addEventListener('keydown', (event) => {
    if (event.key === 'Enter') {
      event.preventDefault();
      runTrial();
    }
  });
  els.questionInput.addEventListener('input', () => {
    updateIntentFromQuestion(els.questionInput.value);
    markStale();
  });

  $$('.preset').forEach((button) => {
    button.addEventListener('click', () => {
      if (state.busy) return;
      els.questionInput.value = button.dataset.q || '';
      $$('.preset').forEach((item) => item.classList.toggle('active', item === button));
      updateIntentFromQuestion(els.questionInput.value);
      markStale();
    });
  });

  $$('.switch[data-embedding]').forEach((button) => {
    button.addEventListener('click', () => {
      if (state.busy) return;
      state.embedding = button.dataset.embedding;
      $$('.switch[data-embedding]').forEach((item) => item.classList.toggle('active', item === button));
      markStale();
    });
  });

  $$('.switch[data-rerank]').forEach((button) => {
    button.addEventListener('click', () => {
      if (state.busy) return;
      state.rerank = button.dataset.rerank;
      $$('.switch[data-rerank]').forEach((item) => item.classList.toggle('active', item === button));
      markStale();
    });
  });

  $$('.role-switch button').forEach((button) => {
    button.addEventListener('click', () => {
      if (state.busy) return;
      state.role = button.dataset.role;
      $$('.role-switch button').forEach((item) => {
        const active = item === button;
        item.classList.toggle('active', active);
        item.setAttribute('aria-pressed', String(active));
      });
      markStale();
    });
  });

  els.viewButtons.forEach((button) => {
    button.addEventListener('click', () => {
      state.view = button.dataset.view;
      els.viewButtons.forEach((item) => item.classList.toggle('active', item === button));
      renderEvidence();
    });
  });

  els.evidenceList.addEventListener('click', (event) => {
    const card = event.target.closest('[data-chunk-id]');
    if (card) openDrawer(card.dataset.chunkId);
  });
  els.evidenceList.addEventListener('keydown', activateOnKey);
  els.conflictList.addEventListener('click', (event) => {
    const clause = event.target.closest('[data-chunk-id]');
    if (clause) openDrawer(clause.dataset.chunkId);
  });
  els.conflictList.addEventListener('keydown', activateOnKey);
  els.verdictCard.addEventListener('click', (event) => {
    const target = event.target.closest('[data-chunk-id]');
    if (target) openDrawer(target.dataset.chunkId);
  });
  els.drawerBody.addEventListener('click', (event) => {
    const target = event.target.closest('[data-chunk-id]');
    if (target) openDrawer(target.dataset.chunkId);
  });

  els.drawerClose.addEventListener('click', closeDrawer);
  els.drawerBackdrop.addEventListener('click', (event) => {
    if (event.target === els.drawerBackdrop) closeDrawer();
  });
  document.addEventListener('keydown', (event) => {
    if (event.key === 'Escape' && !els.drawerBackdrop.hidden) closeDrawer();
  });
}

function activateOnKey(event) {
  if (event.key !== 'Enter' && event.key !== ' ') return;
  const target = event.target.closest('[data-chunk-id]');
  if (!target) return;
  event.preventDefault();
  openDrawer(target.dataset.chunkId);
}

/* ── Material intake (recorded replay) ──────────────────── */

const INTAKE_STAGE_LABELS = { parse: '解析', chunk: '分块', embed: 'v4/v3 向量', index: '写入索引' };
const INTAKE_EXT_MAP = {
  '.pdf': 'pdf',
  '.docx': 'docx',
  '.pptx': 'pptx',
  '.png': 'png',
  '.txt': 'txt',
  '.md': 'txt',
  '.markdown': 'txt',
  '.csv': 'txt',
  '.log': 'txt',
  '.json': 'txt',
};

const sleep = (ms) => new Promise((resolve) => window.setTimeout(resolve, ms));

function initIntake() {
  els.intakeDrop = $('#intakeDrop');
  els.intakeInput = $('#intakeInput');
  els.intakeBtn = $('#intakeBtn');
  els.intakeCount = $('#intakeCount');
  els.intakeAccess = $('#intakeAccess');
  els.intakeProgress = $('#intakeProgress');
  els.intakeSummary = $('#intakeSummary');
  els.intakeSamples = $('#intakeSamples');

  els.intakeDrop.addEventListener('click', () => {
    if (!state.importBusy) els.intakeInput.click();
  });
  els.intakeDrop.addEventListener('keydown', (event) => {
    if ((event.key === 'Enter' || event.key === ' ') && !state.importBusy) {
      event.preventDefault();
      els.intakeInput.click();
    }
  });
  els.intakeInput.addEventListener('change', () => {
    setIntakeFiles(els.intakeInput.files || []);
  });
  for (const type of ['dragenter', 'dragover']) {
    els.intakeDrop.addEventListener(type, (event) => {
      event.preventDefault();
      els.intakeDrop.classList.add('drag');
    });
  }
  for (const type of ['dragleave', 'drop']) {
    els.intakeDrop.addEventListener(type, (event) => {
      event.preventDefault();
      els.intakeDrop.classList.remove('drag');
    });
  }
  els.intakeDrop.addEventListener('drop', (event) => {
    if (state.importBusy) return;
    const files = [...(event.dataTransfer?.files || [])];
    if (!files.length) return;
    setIntakeFiles(files);
  });
  els.intakeBtn.addEventListener('click', startImport);
  $$('.intake-sample').forEach((button) => {
    button.addEventListener('click', () => {
      if (state.importBusy || state.busy) return;
      const key = button.dataset.sample;
      const sample = state.replayImports?.[key];
      if (!sample) {
        showToast('该示例回放暂未载入，请稍后重试');
        return;
      }
      state.intakeFiles = [{ name: sample.fileName, size: sample.size, sampleKey: key }];
      els.intakeCount.textContent = `回放 1 个 · ${formatBytes(sample.size)}`;
      startImport();
    });
  });
}

function setIntakeFiles(rawFiles) {
  const files = [...rawFiles];
  if (!files.length) {
    state.intakeFiles = [];
    els.intakeCount.textContent = '';
    return;
  }
  const matched = [];
  let skipped = 0;
  for (const file of files) {
    const ext = `.${String(file.name || '').split('.').pop().toLowerCase()}`;
    const key = INTAKE_EXT_MAP[ext];
    const sample = key ? state.replayImports?.[key] : null;
    if (sample) matched.push({ name: sample.fileName, size: sample.size, sampleKey: key });
    else skipped += 1;
  }
  state.intakeFiles = matched;
  const total = matched.reduce((sum, file) => sum + (file.size || 0), 0);
  els.intakeCount.textContent = matched.length ? `回放 ${matched.length} 个 · ${formatBytes(total)}` : '';
  if (skipped) {
    showToast(
      `回放站点仅收录示例材料：PDF / DOCX / PPTX / PNG / TXT${matched.length ? '，其余文件已忽略' : ''}`
    );
  }
}

function startImport() {
  const files = state.intakeFiles;
  if (!files.length) {
    showToast('请先选择材料文件，或点击上方示例材料回放');
    return;
  }
  if (state.busy) {
    showToast('庭审回放中，请稍后再导入材料');
    return;
  }
  if (!state.ready || !state.replayImports) {
    showToast('回放数据尚未载入，请稍后重试');
    return;
  }
  if (state.importBusy) return;
  const keys = files.map((file) => file.sampleKey).filter((key) => state.replayImports[key]);
  if (!keys.length) {
    showToast('回放站点仅收录示例材料：PDF / DOCX / PPTX / PNG / TXT');
    return;
  }
  replayImport(keys);
}

async function replayImport(keys) {
  const started = performance.now();
  const imported = [];
  setIntakeBusy(true);
  resetIntakeProgress(
    keys.map((key) => {
      const sample = state.replayImports[key];
      return { name: sample.fileName, size: sample.size };
    })
  );
  try {
    for (let i = 0; i < keys.length; i += 1) {
      const sample = state.replayImports[keys[i]];
      for (const event of sample.events) {
        if (event.type === 'file') {
          updateIntakeFile({ ...event.data, file_index: i });
          await sleep(intakeReplayDelay(event));
        } else if (event.type === 'doc') {
          imported.push({ ...event.data, file_index: i });
        }
      }
    }
    finishIntake({
      imported,
      failed: [],
      elapsed_ms: performance.now() - started,
      replay: true,
    });
  } catch (err) {
    showToast(`回放失败：${err.message || err}`);
    setIntakeBusy(false);
  }
}

function intakeReplayDelay(event) {
  const stage = event.data?.stage;
  const status = event.data?.status;
  if (stage === 'parse') return status === 'running' ? 220 : 620;
  if (stage === 'chunk') return 420;
  if (stage === 'embed') return status === 'running' ? 300 : 720;
  if (stage === 'index') return status === 'running' ? 260 : 340;
  return 240;
}

function resetIntakeProgress(files) {
  state.intakeNotes.clear();
  els.intakeProgress.innerHTML = files
    .map(
      (file, index) => `
    <div class="intake-file" data-index="${index}">
      <div class="intake-file-head">
        <b class="intake-file-name">${escapeHtml(file.name || `文件 ${index + 1}`)}</b>
        <span class="intake-file-state">排队中</span>
      </div>
      <div class="intake-stages">
        ${Object.entries(INTAKE_STAGE_LABELS)
          .map(
            ([key, label]) => `
          <span class="intake-stage" data-stage="${key}">${label}</span>`
          )
          .join('')}
      </div>
      <div class="intake-file-note hidden"></div>
    </div>`
    )
    .join('');
  els.intakeProgress.classList.remove('hidden');
  els.intakeSummary.classList.add('hidden');
  els.intakeSummary.innerHTML = '';
}

function updateIntakeFile(data) {
  const row = els.intakeProgress.querySelector(`.intake-file[data-index="${data.file_index}"]`);
  if (!row) return;
  const stateEl = row.querySelector('.intake-file-state');
  const stageLabel = INTAKE_STAGE_LABELS[data.stage] || data.stage || '';
  const stageEl = row.querySelector(`.intake-stage[data-stage="${data.stage}"]`);

  if (data.status === 'error') {
    if (stageEl) {
      stageEl.classList.remove('running');
      stageEl.classList.add('error');
    }
    stateEl.className = 'intake-file-state error';
    stateEl.textContent = '失败';
    appendIntakeNote(row, data.error || '导入失败', 'error');
    return;
  }

  if (data.status === 'running') {
    if (stageEl) stageEl.classList.add('running');
    stateEl.className = 'intake-file-state running';
    stateEl.textContent = `${stageLabel}中…`;
    return;
  }

  if (stageEl) {
    stageEl.classList.remove('running');
    stageEl.classList.add('done');
  }
  stateEl.className = 'intake-file-state done';
  stateEl.textContent = data.stage === 'index' ? '已完成' : `${stageLabel}完成`;

  if (data.stage === 'parse') {
    const warnings = Array.isArray(data.warnings) ? data.warnings.filter(Boolean) : [];
    appendIntakeNote(row, `${data.method || '解析'} · ${formatInteger(data.chars)} 字${data.truncated ? ' · 已截断' : ''}`);
    for (const warning of warnings) appendIntakeNote(row, warning, 'warn');
  } else if (data.stage === 'chunk') {
    appendIntakeNote(row, `${data.title || '未命名'} · ${docTypeLabel(data.doc_type)} · ${data.chunks} 块`);
  } else if (data.stage === 'embed') {
    const models = Array.isArray(data.models) ? data.models : [];
    const dims = models.map((model) => `${model.label} ${model.dims}d`).join(' + ');
    appendIntakeNote(row, `${dims} · ${formatMs(data.ms)}`);
  } else if (data.stage === 'index') {
    appendIntakeNote(row, `已写入 ${state.indexName}`);
  }
}

function appendIntakeNote(row, text, kind) {
  const note = row.querySelector('.intake-file-note');
  const prev = note.dataset.text || '';
  const next = prev ? `${prev}\n${text}` : String(text);
  note.dataset.text = next;
  note.textContent = next;
  note.classList.remove('hidden');
  if (kind) note.classList.add(kind);
}

function finishIntake(data) {
  setIntakeBusy(false);
  const imported = Array.isArray(data.imported) ? data.imported : [];
  const failed = Array.isArray(data.failed) ? data.failed : [];
  const chunks = imported.reduce((sum, item) => sum + (item.chunks || 0), 0);
  const failHtml = failed.length ? ` · <span class="fail">${failed.length} 个失败</span>` : '';
  const prefix = data.replay ? '回放演示 · ' : '';
  els.intakeSummary.classList.remove('hidden');
  els.intakeSummary.innerHTML =
    `${prefix}已导入 <b>${imported.length} 篇 / ${chunks} 块</b>${failHtml} · 用时 ${formatMs(data.elapsed_ms || 0)}`;
  if (imported.length) showToast(`回放完成：材料导入 ${imported.length} 篇 / ${chunks} 块`);
  else if (failed.length) showToast('材料导入失败，请查看文件错误信息');
  else showToast('没有可导入的文件');
}

function setIntakeBusy(busy) {
  state.importBusy = busy;
  els.intakeBtn.disabled = busy || state.busy || !state.ready;
  els.intakeBtn.textContent = busy ? '回放导入中…' : '解析并向量化';
  els.intakeAccess.disabled = busy || Boolean(state.replayImports);
  els.runBtn.disabled = busy || state.busy || !state.ready;
}

function formatBytes(value) {
  const bytes = Number(value) || 0;
  if (bytes < 1024) return `${bytes}B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)}KB`;
  return `${(bytes / 1024 / 1024).toFixed(1)}MB`;
}

/* ── Status / replay data ───────────────────────────────── */

async function fetchJson(path) {
  const res = await fetch(path, { headers: { Accept: 'application/json' } });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res.json();
}

async function loadStatus() {
  els.indexPillText.textContent = '回放数据载入中…';
  els.llmPillText.textContent = '回放数据载入中…';
  try {
    const [trials, chunks, meta, imports] = await Promise.all([
      fetchJson('data/trials.json'),
      fetchJson('data/chunks.json'),
      fetchJson('data/meta.json'),
      fetchJson('data/import-demo.json').catch(() => null),
    ]);
    state.replayTrials = trials;
    state.replayChunks = new Map((Array.isArray(chunks) ? chunks : []).map((chunk) => [chunk.chunk_id, chunk]));
    state.replayMeta = meta;
    state.replayImports = imports?.samples || null;
    state.ready = true;

    if (state.replayImports) {
      els.intakeSamples.hidden = false;
      els.intakeAccess.disabled = true;
      els.intakeAccess.title = '回放站点固定使用录制时的可见范围（销售可见）';
    }

    const index = meta.index || {};
    state.indexName = index.index || 'clause-court-chunks';
    els.indexPill.classList.add('ok');
    els.indexPillText.textContent = `${index.index || 'clause-court-chunks'} · ${index.chunks} 块 / ${index.docs} 篇`;
    const llm = meta.llm || {};
    els.llmPill.classList.add('ok');
    els.llmPillText.textContent = `${llm.model || 'qwen3.6-flash'} · 庭审回放`;
  } catch (error) {
    state.ready = false;
    els.indexPill.classList.add('off');
    els.llmPill.classList.add('off');
    els.indexPillText.textContent = '回放数据载入失败';
    els.llmPillText.textContent = '回放数据载入失败';
    showWarning(`无法载入庭审回放数据：${error.message}`);
  }
  els.runBtn.disabled = !state.ready || state.busy || state.importBusy;
  els.intakeBtn.disabled = !state.ready || state.busy || state.importBusy;
}

/* ── Trial stream ───────────────────────────────────────── */

function runTrial() {
  let question = els.questionInput.value.trim();
  if (question.length < 4) {
    showToast('请输入至少 4 个字符的授信 / 账期问题');
    els.questionInput.focus();
    return;
  }
  if (!state.ready) {
    showToast('回放数据尚未载入，请稍后重试');
    return;
  }
  if (state.importBusy) {
    showToast('材料回放进行中，请稍后再开庭');
    return;
  }
  if (state.busy) return;

  const caseKey = matchReplayCase(question);
  if (!caseKey) {
    showToast('本站为庭审回放，仅收录两起预置案件，请从上方预置案件中选择。');
    return;
  }
  const replay = state.replayTrials?.[`${caseKey}|${state.role}|${state.embedding}|${state.rerank}`];
  if (!replay) {
    showToast('该视角 / 向量 / 重排组合暂未收录，请切换其他组合。');
    return;
  }
  question = replay.question;
  els.questionInput.value = question;

  state.hasRun = true;
  state.busy = true;
  state.finished = false;
  state.startedAt = performance.now();
  state.allItems = [];
  state.adoptedItems = [];
  state.chunkMap = new Map();
  state.pairs = [];
  state.verdict = null;
  state.view = 'adopted';
  hideStale();
  hideWarning();
  resetPipeline();
  resetChannels();
  resetMetrics();
  resetEvidenceToggle();
  showTrialLoading(question);
  setBusy(true);
  els.liveDot.classList.add('live');

  const source = createReplaySource(replay.events);
  state.source = source;

  source.addEventListener('init', (event) => {
    if (state.source !== source) return;
    const data = parseEvent(event);
    if (!data) return;
    updateIntent(data.intent);
    if (data.index) {
      els.indexPillText.textContent = `${data.index.name || 'clause-court-chunks'} · ${data.index.chunks} 块 / ${data.index.docs} 篇`;
    }
    addTrace({ tool: 'session', label: '开庭 · 回放', detail: `${data.role_label || roleLabel(state.role)} · ${teamLabel(data.models)}`, ms: 0 });
  });

  source.addEventListener('stage', (event) => {
    if (state.source !== source) return;
    const data = parseEvent(event);
    if (data) renderStage(data);
  });

  source.addEventListener('trace', (event) => {
    if (state.source !== source) return;
    const data = parseEvent(event);
    if (data) addTrace(data);
  });

  source.addEventListener('retrieval', (event) => {
    if (state.source !== source) return;
    const data = parseEvent(event);
    if (!data) return;
    renderChannels(data.channels, data.candidates);
    setMetric('candidates', data.candidates);
  });

  source.addEventListener('chunks', (event) => {
    if (state.source !== source) return;
    const data = parseEvent(event);
    if (!data) return;
    state.adoptedItems = Array.isArray(data.items) ? data.items : [];
    state.allItems = Array.isArray(data.all_items) && data.all_items.length
      ? data.all_items
      : state.adoptedItems;
    for (const chunk of state.allItems) state.chunkMap.set(chunk.chunk_id, chunk);
    for (const chunk of state.adoptedItems) state.chunkMap.set(chunk.chunk_id, chunk);
    renderEvidence();
    setMetric('adopted', state.adoptedItems.length);
    els.evidenceMeta.textContent = `${state.adoptedItems.length} 采用 / ${state.allItems.length} 全部`;
  });

  source.addEventListener('contradictions', (event) => {
    if (state.source !== source) return;
    const data = parseEvent(event);
    if (!data) return;
    state.pairs = Array.isArray(data.items) ? data.items : [];
    for (const pair of state.pairs) {
      for (const side of [pair.a, pair.b]) {
        if (side?.chunk_id && !state.chunkMap.has(side.chunk_id)) state.chunkMap.set(side.chunk_id, side);
      }
    }
    renderConflicts();
    setMetric('contradictions', state.pairs.length);
    if (typeof data.scanned === 'number') setMetric('scanned', data.scanned);
  });

  source.addEventListener('verdict', (event) => {
    if (state.source !== source) return;
    const data = parseEvent(event);
    if (!data) return;
    state.verdict = data;
    renderVerdict(data);
  });

  source.addEventListener('metrics', (event) => {
    if (state.source !== source) return;
    const data = parseEvent(event);
    if (!data) return;
    applyMetrics(data);
    finishStream(source);
  });

  source.addEventListener('done', () => {
    if (state.source !== source) return;
    finishStream(source);
  });

  source.addEventListener('end', () => {
    if (state.source !== source) return;
    finishStream(source);
  });

  source.addEventListener('error', (event) => {
    if (state.source !== source || state.finished) return;
    const data = parseEvent(event);
    if (data?.message) {
      failTrial(data.message, source);
    }
  });

  source.onerror = () => {
    if (state.source !== source || state.finished) return;
    failTrial('与服务器的流式连接中断，请重新开庭。', source);
  };
}

function finishStream(source) {
  if (state.source === source) {
    source.close();
    state.source = null;
  }
  state.finished = true;
  state.busy = false;
  els.liveDot.classList.remove('live');
  $$('.pipeline li.running').forEach((item) => {
    item.classList.remove('running');
    item.classList.add('done');
  });
  setBusy(false);
}

function failTrial(message, source) {
  if (state.source === source) {
    source.close();
    state.source = null;
  }
  state.finished = true;
  state.busy = false;
  els.liveDot.classList.remove('live');
  $$('.pipeline li.running').forEach((item) => {
    item.classList.remove('running');
    item.classList.add('error');
  });
  showWarning(message);
  showToast(message);
  setBusy(false);
  if (!state.verdict) {
    els.verdictCard.className = 'verdict-card reject';
    els.verdictCard.innerHTML = `
      <div class="verdict-idle">
        <div class="idle-seal" aria-hidden="true">§</div>
        <div>
          <div class="eyebrow">SESSION INTERRUPTED</div>
          <h2>审理中断</h2>
          <p>${escapeHtml(message)}</p>
        </div>
      </div>`;
  }
}

function matchReplayCase(question) {
  const text = String(question || '').replace(/\s+/g, '');
  if (/90\s*天/.test(text)) return 'case-200w-90d';
  if (/蓝桥|200\s*万|60\s*天/.test(text)) return 'case-200w-60d';
  return null;
}

function createReplaySource(events) {
  const handlers = new Map();
  const timers = [];
  let closed = false;
  const source = {
    addEventListener(type, handler) {
      if (!handlers.has(type)) handlers.set(type, []);
      handlers.get(type).push(handler);
    },
    close() {
      closed = true;
      timers.forEach((timer) => window.clearTimeout(timer));
      timers.length = 0;
    },
    onerror: null,
  };
  let delay = 0;
  for (const event of events) {
    delay += replayDelay(event);
    const timer = window.setTimeout(() => {
      if (closed) return;
      const fakeEvent = { data: JSON.stringify(event.data) };
      for (const handler of handlers.get(event.type) || []) {
        handler(fakeEvent);
      }
    }, delay);
    timers.push(timer);
  }
  return source;
}

function replayDelay(event) {
  switch (event.type) {
    case 'init': return 140;
    case 'stage': return event.data?.status === 'running' ? 520 : 380;
    case 'trace': return 320;
    case 'retrieval': return 720;
    case 'chunks': return 980;
    case 'contradictions': return 1050;
    case 'verdict': return 950;
    case 'metrics': return 320;
    case 'done':
    case 'end': return 100;
    default: return 120;
  }
}

function parseEvent(event) {
  if (!event?.data) return null;
  try {
    return JSON.parse(event.data);
  } catch {
    return null;
  }
}

function setBusy(busy) {
  state.busy = busy;
  els.runBtn.disabled = busy || !state.ready || state.importBusy;
  els.runBtn.classList.toggle('busy', busy);
  $('.run-btn-label', els.runBtn).textContent = busy ? '审理中…' : '开庭审理';
  els.questionInput.disabled = busy;
  if (els.intakeBtn) els.intakeBtn.disabled = busy || !state.ready || state.importBusy;
  $$('.preset, .switch, .role-switch button, .view-toggle button').forEach((button) => {
    button.disabled = busy;
  });
}

/* ── Trial loading / reset ──────────────────────────────── */

function showTrialLoading(question) {
  hideWarning();
  els.conflictList.innerHTML = `
    <div class="empty-block loading">
      <span class="empty-glyph">⇄</span>
      <p>正在扫描全部可见条款，寻找可审计的条款级矛盾…</p>
    </div>`;
  els.conflictMeta.textContent = '逐对审查中…';
  els.evidenceMeta.textContent = '逐块打分中…';
  els.advCount.textContent = '0';
  els.oppCount.textContent = '0';
  els.candidateCount.textContent = '—';
  els.evidenceList.innerHTML = Array.from({ length: 5 }, () => `
    <div class="evidence-card skeleton">
      <div class="sk-line" style="width:46%"></div>
      <div class="sk-line"></div>
      <div class="sk-line short"></div>
      <div class="sk-line" style="width:72%"></div>
    </div>`).join('');
  els.traceList.innerHTML = '<div class="trace-empty">正在建立工具轨迹…</div>';
  els.verdictCard.className = 'verdict-card loading';
  els.verdictCard.innerHTML = `
    <div class="verdict-idle">
      <div class="idle-seal" aria-hidden="true">§</div>
      <div>
        <div class="eyebrow">SESSION REPLAY · IN PROGRESS</div>
        <h2>正在回放庭审</h2>
        <p>正在回放针对「${escapeHtml(question)}」的真实庭审记录：混合召回条款、逐块重排、扫描矛盾，并还原带引用的裁决。</p>
        <div class="loading-lines" aria-hidden="true">
          <div class="loading-line"></div>
          <div class="loading-line"></div>
          <div class="loading-line"></div>
        </div>
      </div>
    </div>`;
  restartAnimation(els.verdictCard);
}

function resetPipeline() {
  $$('#pipeline li').forEach((item) => {
    item.classList.remove('running', 'done', 'error');
    const small = $('.stage-copy small', item);
    if (small) small.textContent = '等待';
  });
}

function resetChannels() {
  els.candidateCount.textContent = '—';
  $$('.channel').forEach((channel) => {
    const value = $('.channel-head b', channel);
    if (value) value.textContent = '—';
    const bar = $('.channel-bar i', channel);
    if (bar) bar.style.width = '0%';
  });
}

function resetMetrics() {
  Object.values(METRIC_MAP).forEach((id) => {
    const el = document.getElementById(id);
    if (el) el.textContent = '—';
  });
}

function resetEvidenceToggle() {
  els.viewButtons.forEach((button) => button.classList.toggle('active', button.dataset.view === 'adopted'));
  if (state.view !== 'adopted') state.view = 'adopted';
}

/* ── Stage / trace / channels ───────────────────────────── */

function renderStage(data) {
  if (!data?.key) return;
  const item = $(`#pipeline li[data-stage="${data.key}"]`);
  if (!item) return;
  item.classList.remove('running', 'done', 'error');
  if (data.status) item.classList.add(data.status);
  const small = $('.stage-copy small', item);
  if (small) {
    const detail = data.detail || (data.status === 'running' ? '进行中…' : data.status === 'done' ? '完成' : '等待');
    small.textContent = detail;
    small.title = detail;
  }
  if (data.status === 'running') els.liveDot.classList.add('live');
}

function addTrace(data) {
  if (!data?.tool) return;
  const empty = $('.trace-empty', els.traceList);
  if (empty) empty.remove();
  const elapsed = state.startedAt ? (performance.now() - state.startedAt) / 1000 : 0;
  const item = document.createElement('div');
  item.className = 'trace-item';
  const icon = TRACE_ICONS[data.tool] || '·';
  item.innerHTML = `
    <div class="trace-top">
      <span class="trace-icon" aria-hidden="true">${escapeHtml(icon)}</span>
      <span class="trace-tool">${escapeHtml(data.label || data.tool)}</span>
      <span class="trace-ms">+${elapsed.toFixed(1)}s</span>
    </div>
    <div class="trace-detail" title="${escapeHtml(data.detail || '')}">${escapeHtml(data.detail || data.tool)}</div>`;
  els.traceList.appendChild(item);
  els.traceList.scrollLeft = els.traceList.scrollWidth;
}

function renderChannels(channels, candidates) {
  const stats = channels || {};
  const maxHits = Math.max(1, ...Object.values(stats).map((item) => Number(item?.hits) || 0));
  for (const key of ['bm25', 'v4', 'v3']) {
    const channel = $(`.channel[data-channel="${key}"]`);
    if (!channel) continue;
    const data = stats[key] || { hits: 0, ms: 0 };
    const value = $('.channel-head b', channel);
    if (value) {
      value.textContent = data.hits ? `${data.hits} 命中` : '—';
      value.title = `${data.hits || 0} 次命中 · ${data.ms || 0}ms`;
    }
    const bar = $('.channel-bar i', channel);
    if (bar) bar.style.width = data.hits ? `${Math.max(6, (data.hits / maxHits) * 100)}%` : '0%';
  }
  els.candidateCount.textContent = Number.isFinite(Number(candidates)) ? String(candidates) : '—';
}

/* ── Evidence ───────────────────────────────────────────── */

function renderEvidence() {
  if (!state.allItems.length) return;
  const items = state.view === 'adopted' ? state.adoptedItems : state.allItems;
  const adv = items.filter((item) => item.side === 'advocate').length;
  const opp = items.filter((item) => item.side === 'opponent').length;
  els.advCount.textContent = String(adv);
  els.oppCount.textContent = String(opp);
  els.evidenceMeta.textContent = state.view === 'adopted'
    ? `${state.adoptedItems.length} 采用 / ${state.allItems.length} 全部`
    : `${state.allItems.length} 个分块 · 逐块打分`;

  if (!items.length) {
    els.evidenceList.innerHTML = '<div class="empty-block compact"><span class="empty-glyph">⌕</span><p>当前视图没有分块。</p></div>';
    return;
  }

  els.evidenceList.innerHTML = items.map((chunk, index) => evidenceCard(chunk, index)).join('');
}

function evidenceCard(chunk, index) {
  const scores = chunk.display_scores || {};
  const channels = Array.isArray(chunk.channels) ? chunk.channels : [];
  const bm25 = channels.includes('bm25') ? formatNumber(scores.bm25, 1) : '—';
  const v4 = channels.includes('v4') ? formatNumber(scores.v4, 3) : '—';
  const v3 = channels.includes('v3') ? formatNumber(scores.v3, 3) : '—';
  const rerank = Number.isFinite(Number(scores.rerank)) ? Number(scores.rerank) : Number(chunk.rerank?.score) || 0;
  const finalScore = Number.isFinite(Number(chunk.final_score)) ? Number(chunk.final_score) : Number(scores.final) || 0;
  const rrf = Number.isFinite(Number(scores.rrf)) ? Number(scores.rrf) : Math.round((chunk.rrf_norm || 0) * 100);
  const clause = chunk.clause_total ? `第 ${chunk.clause_index}/${chunk.clause_total} 条` : `条款 ${chunk.clause_index || '—'}`;
  return `
    <article class="evidence-card ${chunk.side === 'advocate' ? 'adv' : 'opp'}" style="--i:${index}" role="button" tabindex="0"
      data-chunk-id="${escapeHtml(chunk.chunk_id)}" aria-label="查看 ${escapeHtml(chunk.chunk_id)} 分块详情">
      <div class="evidence-top">
        <span class="side-dot ${chunk.side === 'advocate' ? 'adv' : 'opp'}" aria-hidden="true"></span>
        <span class="chunk-id">${escapeHtml(chunk.chunk_id)}</span>
        <span class="doc-type">${escapeHtml(docTypeLabel(chunk.doc_type))}</span>
        <span class="rank">#${index + 1}</span>
      </div>
      <h3 class="evidence-title" title="${escapeHtml(chunk.title || '')}">${escapeHtml(chunk.title || '未命名条款')}</h3>
      <p class="evidence-text">${escapeHtml(truncate(chunk.text || '', 120))}</p>
      <div class="score-chips">
        <span>BM25 ${escapeHtml(bm25)}</span>
        <span>v4 ${escapeHtml(v4)}</span>
        <span>v3 ${escapeHtml(v3)}</span>
        <span>RRF ${escapeHtml(String(rrf))}</span>
        <span class="final">FINAL ${finalScore.toFixed(1)}</span>
      </div>
      <div class="score-bars" aria-hidden="true">
        ${scoreBar('rerank', rerank)}
        ${scoreBar('final', finalScore)}
      </div>
      <div class="evidence-foot">
        <span>${escapeHtml(clause)}</span>
        <span>char ${Number(chunk.char_start) || 0}–${Number(chunk.char_end) || 0}</span>
      </div>
    </article>`;
}

function scoreBar(label, value) {
  const pct = Math.max(0, Math.min(100, Number(value) || 0));
  return `
    <div class="score-bar-row">
      <span>${escapeHtml(label)}</span>
      <div class="score-bar ${label === 'final' ? 'final' : ''}"><i style="width:${pct}%"></i></div>
      <b>${pct.toFixed(1)}</b>
    </div>`;
}

/* ── Conflicts ──────────────────────────────────────────── */

function renderConflicts() {
  if (!state.pairs.length) {
    els.conflictMeta.textContent = '0 对冲突';
    els.conflictList.innerHTML = `
      <div class="empty-block">
        <span class="empty-glyph">◎</span>
        <p>本次庭审未发现可审计的条款级硬冲突。可切换销售 / 风控视角，或调整问题后重新开庭。</p>
      </div>`;
    return;
  }
  const maxSeverity = Math.max(...state.pairs.map((pair) => Number(pair.severity_pct) || 0));
  els.conflictMeta.textContent = `${state.pairs.length} 对冲突 · 最高严重度 ${maxSeverity}%`;
  els.conflictList.innerHTML = state.pairs.map((pair, index) => conflictCard(pair, index)).join('');
}

function conflictCard(pair, index) {
  const severity = Number(pair.severity_pct ?? Math.round((pair.severity || 0) * 100));
  const confidence = Number(pair.confidence_pct ?? Math.round((pair.confidence || 0) * 100));
  const verifiedClass = pair.verified === false ? 'unverified' : '';
  const verifiedText = pair.verified === false
    ? 'LLM 未确认'
    : pair.verified
      ? 'LLM 已确认'
      : '规则判定';
  return `
    <article class="conflict-card" style="--i:${index}">
      <div class="conflict-head">
        <span class="conflict-index">${escapeHtml(pair.pair_id || `P${index + 1}`)}</span>
        <span class="conflict-type ${escapeHtml(pair.type || '')}">${escapeHtml(pair.type_label || '条款冲突')}</span>
        <span class="severity">严重度
          <span class="severity-bar"><i style="width:${Math.max(0, Math.min(100, severity))}%"></i></span>
          <b>${severity}</b>
        </span>
        <span class="verified ${verifiedClass}">${escapeHtml(verifiedText)}</span>
      </div>
      <div class="conflict-pair">
        ${clausePane('a', pair.a, '主张方')}
        <div class="vs-mark" aria-hidden="true">⇄</div>
        ${clausePane('b', pair.b, '反对方')}
      </div>
      <div class="conflict-foot">
        <p class="conflict-reason"><span class="reason-label">CONFLICT</span>${escapeHtml(pair.reason || '')}</p>
        <div class="conflict-signals">
          ${(pair.signals || []).map((signal) => `<span class="signal">${escapeHtml(signal)}</span>`).join('')}
          <span class="signal">置信 <strong>${confidence}%</strong></span>
          <span class="signal">${escapeHtml(pair.engine || 'rule')}</span>
        </div>
      </div>
    </article>`;
}

function clausePane(sideName, side, sideLabel) {
  if (!side) return '<div class="clause"><p class="clause-text">—</p></div>';
  const cropped = cropAroundSpan(side.text || '', side.span, 150);
  return `
    <div class="clause clause-${sideName}" role="button" tabindex="0" data-chunk-id="${escapeHtml(side.chunk_id)}"
      aria-label="查看 ${escapeHtml(side.chunk_id)} 条款">
      <div class="clause-meta">
        <span class="side-tag ${sideName === 'a' ? 'adv' : 'opp'}">${escapeHtml(sideLabel)} · ${escapeHtml(ROLE_LABELS[side.role] || '条款')}</span>
        <span>${escapeHtml(side.chunk_id)} · ${escapeHtml(docTypeLabel(side.doc_type))}</span>
      </div>
      <div class="clause-title">${escapeHtml(side.title || '未命名条款')}</div>
      <p class="clause-text">${highlightSpan(cropped.text, cropped.span)}</p>
    </div>`;
}

/* ── Verdict ────────────────────────────────────────────── */

function renderVerdict(verdict) {
  const decision = ['approve', 'conditional', 'reject'].includes(verdict.decision)
    ? verdict.decision
    : 'conditional';
  const label = verdict.decision_label || { approve: '批准', conditional: '有条件批准', reject: '驳回' }[decision];
  const confidence = Number.isFinite(Number(verdict.confidence))
    ? Math.round(Number(verdict.confidence) * 100)
    : 0;
  const limit = Number(verdict.approved_limit);
  const term = Number(verdict.approved_term_days);
  const engine = verdict.engine === 'llm' ? 'LLM 法官' : '规则引擎';
  const model = verdict.model || 'rules';

  const conditions = Array.isArray(verdict.conditions) ? verdict.conditions : [];
  const risks = Array.isArray(verdict.risks) ? verdict.risks : [];
  const missing = Array.isArray(verdict.missing_evidence) ? verdict.missing_evidence : [];
  const reasoning = Array.isArray(verdict.reasoning) ? verdict.reasoning : [];

  els.verdictCard.className = `verdict-card ${decision}`;
  els.verdictCard.innerHTML = `
    <div class="verdict-top">
      <span class="verdict-badge ${decision}">${escapeHtml(label)}</span>
      <span class="verdict-conf">CONFIDENCE <b>${confidence}%</b></span>
    </div>
    <h2 class="verdict-headline">${escapeHtml(verdict.headline || label)}</h2>
    <div class="verdict-figures">
      <div class="figure">
        <span>批准额度 / LIMIT</span>
        <b>${Number.isFinite(limit) ? formatInteger(limit) : '—'}<small>万</small></b>
      </div>
      <div class="figure">
        <span>批准账期 / TERM</span>
        <b>${Number.isFinite(term) ? formatInteger(term) : '—'}<small>天</small></b>
      </div>
      <div class="figure engine">
        <span>裁决引擎 / ENGINE</span>
        <b>${escapeHtml(engine)}<small> · ${escapeHtml(model)}</small></b>
      </div>
    </div>
    ${reasoning.length ? `<ul class="verdict-reasoning">${reasoning.map((line) => `<li>${escapeHtml(line)}</li>`).join('')}</ul>` : ''}
    <div class="verdict-grid">
      <section class="mini-panel">
        <h4>放款条件 / CONDITIONS</h4>
        <ul>${conditions.length
          ? conditions.map((item) => `<li>${escapeHtml(item.text || '')}${citeButtons(item.chunk_ids)}</li>`).join('')
          : '<li>—</li>'}</ul>
      </section>
      <section class="mini-panel risks">
        <h4>主要风险 / RISKS</h4>
        <ul>${risks.length
          ? risks.map((item) => `<li>${escapeHtml(item.text || '')}${citeButtons(item.chunk_ids)}</li>`).join('')
          : '<li>—</li>'}</ul>
      </section>
    </div>
    ${missing.length ? `
      <div class="verdict-missing">
        <h4>待补证据 / MISSING EVIDENCE</h4>
        <ul>${missing.map((item) => `<li>${escapeHtml(item.text || '')}${citeButtons(item.chunk_ids)}</li>`).join('')}</ul>
      </div>` : ''}
    ${verdict.warning ? `<div class="verdict-warning">⚠ ${escapeHtml(verdict.warning)}</div>` : ''}`;
  restartAnimation(els.verdictCard);
}

function citeButtons(ids) {
  if (!Array.isArray(ids) || !ids.length) return '';
  return ids
    .slice(0, 6)
    .map((id) => `<button class="cite" type="button" data-chunk-id="${escapeHtml(String(id))}" title="查看 ${escapeHtml(String(id))}">${escapeHtml(String(id))}</button>`)
    .join('');
}

/* ── Drawer ─────────────────────────────────────────────── */

async function openDrawer(chunkId) {
  if (!chunkId) return;
  state.drawerToken += 1;
  const token = state.drawerToken;
  state.lastFocus = document.activeElement;
  els.drawerBackdrop.hidden = false;
  requestAnimationFrame(() => els.drawerBackdrop.classList.add('open'));
  document.body.style.overflow = 'hidden';
  els.drawerEyebrow.textContent = 'EVIDENCE DETAIL';
  els.drawerTitle.textContent = '分块详情';
  els.drawerBody.innerHTML = '<div class="detail-loading">正在读取条款…</div>';
  window.setTimeout(() => els.drawerClose.focus(), 60);

  const cached = state.chunkMap.get(chunkId);
  if (cached?.text) {
    renderDrawer(cached);
  }
  try {
    const chunk = await fetchChunk(chunkId);
    if (token !== state.drawerToken) return;
    const merged = { ...(cached || {}), ...chunk, chunk_id: chunk.chunk_id || chunk._id || chunkId };
    state.chunkMap.set(chunkId, merged);
    renderDrawer(merged);
  } catch (error) {
    if (token !== state.drawerToken) return;
    if (!cached?.text) {
      els.drawerBody.innerHTML = `<div class="empty-block compact"><span class="empty-glyph">⌕</span><p>${escapeHtml(error.message)}</p></div>`;
    }
    showToast(error.message);
  }
}

function renderDrawer(chunk) {
  const id = chunk.chunk_id || chunk._id;
  const pair = state.pairs.find((item) => item.a?.chunk_id === id || item.b?.chunk_id === id);
  const isA = pair?.a?.chunk_id === id;
  const side = pair ? (isA ? pair.a : pair.b) : null;
  const other = pair ? (isA ? pair.b : pair.a) : null;
  const span = side?.span;
  const scores = chunk.display_scores || null;
  const channels = Array.isArray(chunk.channels) ? chunk.channels : [];
  const ranks = chunk.ranks || {};
  const adopted = state.adoptedItems.some((item) => item.chunk_id === id);

  els.drawerTitle.textContent = chunk.title || '分块详情';
  els.drawerEyebrow.textContent = `EVIDENCE DETAIL / ${id || '—'}`;

  const channelText = channels.length
    ? channels.map((key) => `${key}${ranks[key] ? `#${ranks[key]}` : ''}`).join(' · ')
    : '—';

  els.drawerBody.innerHTML = `
    <div class="detail-id">
      ${escapeHtml(id || '—')}
      <span class="detail-chip">${escapeHtml(docTypeLabel(chunk.doc_type))}</span>
      <span class="detail-chip">${escapeHtml(accessLabel(chunk.access_level))}</span>
      ${adopted ? '<span class="detail-chip">ADOPTED</span>' : ''}
    </div>
    <h3 class="detail-title">${escapeHtml(chunk.title || '未命名条款')}</h3>
    <p class="detail-text">${highlightSpan(chunk.text || '', span)}</p>
    <div class="detail-meta">
      <div><span>DOCUMENT</span><b>${escapeHtml(chunk.doc_id || '—')} · ${escapeHtml(chunk.title || '—')}</b></div>
      <div><span>CLAUSE</span><b>第 ${escapeHtml(String(chunk.clause_index ?? '—'))} / ${escapeHtml(String(chunk.clause_total ?? '—'))} 条</b></div>
      <div><span>DEPARTMENT</span><b>${escapeHtml(chunk.department || '—')}</b></div>
      <div><span>SOURCE / DATE</span><b>${escapeHtml(chunk.source || '—')} · ${escapeHtml(chunk.date || '—')}</b></div>
      <div><span>ACCESS LEVEL</span><b>${escapeHtml(accessLabel(chunk.access_level))}</b></div>
      <div><span>CHAR SPAN</span><b>${escapeHtml(String(chunk.char_start ?? '—'))} – ${escapeHtml(String(chunk.char_end ?? '—'))}</b></div>
      ${chunk.customer ? `<div><span>CUSTOMER</span><b>${escapeHtml(chunk.customer)}</b></div>` : ''}
      ${chunk.amount != null && Number.isFinite(Number(chunk.amount)) ? `<div><span>AMOUNT</span><b>${formatInteger(Number(chunk.amount))} 万</b></div>` : ''}
      ${chunk.delay_days != null && Number.isFinite(Number(chunk.delay_days)) ? `<div><span>DELAY</span><b>${escapeHtml(String(chunk.delay_days))} 天</b></div>` : ''}
    </div>
    ${pair ? `
      <div class="detail-section">
        <h3>Clause Conflict</h3>
        <div class="contradiction-note">
          <b>${escapeHtml(pair.type_label || '条款冲突')} · 严重度 ${escapeHtml(String(pair.severity_pct ?? Math.round((pair.severity || 0) * 100)))}%</b><br />
          ${escapeHtml(pair.reason || '')}
          ${other ? `<button class="counterpart" type="button" data-chunk-id="${escapeHtml(other.chunk_id)}">
            <span>COUNTERPART / ${escapeHtml(other.chunk_id)}</span>
            ${escapeHtml(other.title || '对侧条款')}
          </button>` : ''}
        </div>
      </div>` : ''}
    ${scores ? `
      <div class="detail-section">
        <h3>Score Breakdown</h3>
        <div class="score-table">
          ${scoreTableRow('BM25', scores.bm25, channels.includes('bm25'), 100, 1)}
          ${scoreTableRow('v4 cosine', scores.v4, channels.includes('v4'), 1, 3)}
          ${scoreTableRow('v3 cosine', scores.v3, channels.includes('v3'), 1, 3)}
          ${scoreTableRow('RRF', scores.rrf, true, 100, 1)}
          ${scoreTableRow('rerank', scores.rerank, true, 100, 1)}
          ${scoreTableRow('FINAL', scores.final, true, 100, 1)}
        </div>
      </div>
      ${chunk.rerank?.reason ? `
        <div class="detail-section">
          <h3>Rerank Reason</h3>
          <p>${escapeHtml(chunk.rerank.reason)}</p>
        </div>` : ''}
      ${chunk.rerank?.breakdown ? `
        <div class="detail-section">
          <h3>Rerank Signals</h3>
          <div class="detail-channels">
            ${Object.entries(chunk.rerank.breakdown).map(([key, value]) => `<span>${escapeHtml(key)} ${escapeHtml(formatNumber(value, 1))}</span>`).join('')}
          </div>
        </div>` : ''}
      <div class="detail-section">
        <h3>Recall Channels</h3>
        <div class="detail-channels"><span>${escapeHtml(channelText)}</span></div>
      </div>` : `
      <div class="detail-section">
        <h3>Recall Channels</h3>
        <div class="detail-channels"><span>${escapeHtml(channelText)}</span></div>
      </div>
      <div class="detail-section">
        <h3>Scoring</h3>
        <p>该冲突条款未进入最终采用集，因此没有逐块 rerank 分数；它仍被冲突审查扫描并在此展示原文。</p>
      </div>`}`;
}

function scoreTableRow(label, value, present, max, digits) {
  const numeric = Number(value);
  const hasValue = present && Number.isFinite(numeric);
  const pct = hasValue ? Math.max(0, Math.min(100, (numeric / (max || 1)) * 100)) : 0;
  return `
    <div class="score-table-row">
      <span>${escapeHtml(label)}</span>
      <div class="score-bar ${label === 'FINAL' ? 'final' : ''}"><i style="width:${pct}%"></i></div>
      <b>${hasValue ? escapeHtml(formatNumber(numeric, digits)) : '—'}</b>
    </div>`;
}

async function fetchChunk(chunkId) {
  const chunk = state.replayChunks.get(chunkId);
  if (!chunk) throw new Error('回放数据中不含该分块');
  const levels = state.role === 'sales' ? ['public', 'sales'] : ['public', 'sales', 'risk'];
  if (!levels.includes(chunk.access_level)) throw new Error('当前角色无权访问该分块');
  return chunk;
}

function closeDrawer() {
  if (els.drawerBackdrop.hidden) return;
  state.drawerToken += 1;
  els.drawerBackdrop.classList.remove('open');
  document.body.style.overflow = '';
  window.setTimeout(() => {
    if (!els.drawerBackdrop.classList.contains('open')) els.drawerBackdrop.hidden = true;
  }, 240);
  if (state.lastFocus && typeof state.lastFocus.focus === 'function') {
    state.lastFocus.focus();
  }
}

/* ── Metrics / helpers ──────────────────────────────────── */

function applyMetrics(metrics) {
  if (!metrics) return;
  for (const [key, id] of Object.entries(METRIC_MAP)) {
    if (key === 'elapsed') continue;
    if (Number.isFinite(Number(metrics[key]))) setMetric(key, Number(metrics[key]));
  }
  if (Number.isFinite(Number(metrics.elapsed))) {
    setText(METRIC_MAP.elapsed, formatMs(Number(metrics.elapsed)));
  }
  const warnings = Array.isArray(metrics.warnings) ? metrics.warnings : [];
  if (warnings.length) showWarning([...new Set(warnings)].join('；'));
  else hideWarning();
}

function setMetric(key, value) {
  const id = METRIC_MAP[key];
  if (!id) return;
  const el = document.getElementById(id);
  if (!el) return;
  const next = value == null ? '—' : String(value);
  if (el.textContent !== next) {
    el.textContent = next;
    el.classList.remove('flash');
    void el.offsetWidth;
    el.classList.add('flash');
    window.setTimeout(() => el.classList.remove('flash'), 700);
  }
}

function setText(id, value) {
  const el = document.getElementById(id);
  if (el) el.textContent = value;
}

function markStale() {
  if (!state.hasRun || state.busy) return;
  els.staleNote.classList.remove('hidden');
}

function hideStale() {
  els.staleNote.classList.add('hidden');
}

function showWarning(message) {
  if (!message) return;
  els.warningStrip.textContent = message;
  els.warningStrip.classList.remove('hidden');
}

function hideWarning() {
  els.warningStrip.classList.add('hidden');
  els.warningStrip.textContent = '';
}

function showToast(message) {
  if (!message) return;
  if (state.toastTimer) window.clearTimeout(state.toastTimer);
  els.toast.textContent = message;
  els.toast.classList.add('show');
  state.toastTimer = window.setTimeout(() => els.toast.classList.remove('show'), 3400);
}

function updateIntent(intent) {
  if (!intent) return;
  const parts = [];
  if (intent.customer) parts.push(intent.customer);
  if (intent.amount != null) parts.push(`金额 ${intent.amount} 万`);
  if (intent.term != null) parts.push(`账期 ${intent.term} 天`);
  els.intentText.textContent = parts.length ? parts.join(' · ') : '未识别';
}

function updateIntentFromQuestion(question) {
  const amount = /(\d+(?:\.\d+)?)\s*万/.exec(question)?.[1];
  const term = /(\d{1,3})\s*天/.exec(question)?.[1];
  const customer = /(蓝桥制造|恒远物流|星海电子)/.exec(question)?.[1];
  const parts = [];
  if (customer) parts.push(customer);
  if (amount) parts.push(`金额 ${Number(amount)} 万`);
  if (term) parts.push(`账期 ${Number(term)} 天`);
  els.intentText.textContent = parts.length ? parts.join(' · ') : '未识别';
}

function roleLabel(role) {
  return role === 'sales' ? '销售视角' : '风控视角';
}

function teamLabel(models) {
  if (!Array.isArray(models) || !models.length) return 'BM25 + vector';
  return models.map((model) => model.label || model.key).join(' + ');
}

function docTypeLabel(type) {
  return DOC_TYPE_LABELS[type] || type || '条款';
}

function accessLabel(level) {
  return { public: '公开', sales: '销售可见', risk: '风控可见' }[level] || level || '—';
}

function formatMs(ms) {
  const value = Number(ms);
  if (!Number.isFinite(value)) return '—';
  if (value < 1000) return `${Math.round(value)}ms`;
  return `${(value / 1000).toFixed(1)}s`;
}

function formatNumber(value, digits = 1) {
  const n = Number(value);
  if (!Number.isFinite(n)) return '—';
  return n.toFixed(digits);
}

function formatInteger(value) {
  const n = Number(value);
  if (!Number.isFinite(n)) return '—';
  return String(Math.round(n));
}

function truncate(text, max) {
  const raw = String(text || '');
  return raw.length > max ? `${raw.slice(0, max)}…` : raw;
}

function cropAroundSpan(text, span, max = 150) {
  const raw = String(text || '');
  if (!span || !Number.isFinite(span.start) || !Number.isFinite(span.end) || raw.length <= max) {
    return { text: truncate(raw, max), span };
  }
  let start = Math.max(0, span.start - Math.floor(max * 0.32));
  let end = Math.min(raw.length, start + max);
  if (end < span.end) {
    end = Math.min(raw.length, span.end + 20);
    start = Math.max(0, end - max);
  }
  const prefix = start > 0 ? '…' : '';
  const suffix = end < raw.length ? '…' : '';
  return {
    text: `${prefix}${raw.slice(start, end)}${suffix}`,
    span: {
      start: span.start - start + prefix.length,
      end: span.end - start + prefix.length,
    },
  };
}

function highlightSpan(text, span) {
  const raw = String(text || '');
  if (!span || !Number.isFinite(Number(span.start)) || !Number.isFinite(Number(span.end))) {
    return escapeHtml(raw);
  }
  const start = Math.max(0, Math.min(raw.length, Number(span.start)));
  const end = Math.max(start, Math.min(raw.length, Number(span.end)));
  if (end <= start) return escapeHtml(raw);
  return `${escapeHtml(raw.slice(0, start))}<mark>${escapeHtml(raw.slice(start, end))}</mark>${escapeHtml(raw.slice(end))}`;
}

function escapeHtml(value) {
  return String(value ?? '').replace(/[&<>"']/g, (char) => ({
    '&': '&amp;',
    '<': '&lt;',
    '>': '&gt;',
    '"': '&quot;',
    "'": '&#39;',
  }[char]));
}

function restartAnimation(element) {
  element.style.animation = 'none';
  void element.offsetWidth;
  element.style.animation = '';
}

init();
