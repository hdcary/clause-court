'use strict';

const path = require('path');
const express = require('express');
const multer = require('multer');
const { PORT, INDEX, llmConfigured, LLM_MODEL } = require('./lib/config');
const { getStats, getChunk, visibleLevels, listImportedDocs, deleteImportedDoc } = require('./lib/es');
const { publicModelInfo } = require('./lib/embeddings');
const { runTrial, normalizeOptions } = require('./lib/pipeline');
const { importFiles, MAX_FILES } = require('./lib/importer');

const app = express();
app.disable('x-powered-by');
app.use(express.json({ limit: '256kb' }));
app.use((req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'same-origin');
  res.setHeader(
    'Content-Security-Policy',
    "default-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; script-src 'self'; connect-src 'self'; font-src 'self'"
  );
  next();
});
app.use(express.static(path.join(__dirname, 'public'), { extensions: ['html'] }));

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 15 * 1024 * 1024, files: MAX_FILES },
});

const docs = require('./data/docs.json');
const knownCustomers = [...new Set(docs.map((doc) => doc.customer).filter(Boolean))];

function fixFileName(name) {
  const value = String(name || '未命名材料');
  if (!/[\u00c0-\u00ff]/.test(value)) return value;
  const decoded = Buffer.from(value, 'latin1').toString('utf8');
  return decoded.includes('\uFFFD') ? value : decoded;
}

app.get('/api/health', (req, res) => {
  res.json({ ok: true, service: 'clause-court', index: INDEX });
});

app.get('/api/status', async (req, res) => {
  try {
    const stats = await getStats();
    res.setHeader('Cache-Control', 'no-store');
    res.json({
      ok: true,
      index: stats,
      embeddings: publicModelInfo(),
      llm: { configured: llmConfigured, model: LLM_MODEL },
      roles: { risk: visibleLevels('risk'), sales: visibleLevels('sales') },
      at: new Date().toISOString(),
    });
  } catch (err) {
    res.status(500).json({ ok: false, error: err.message || String(err) });
  }
});

app.get('/api/chunk/:id', async (req, res) => {
  try {
    const role = req.query.role === 'sales' ? 'sales' : 'risk';
    const chunk = await getChunk(req.params.id);
    const levels = visibleLevels(role);
    if (!levels.includes(chunk.access_level)) {
      return res.status(403).json({ ok: false, error: '当前角色无权访问该分块' });
    }
    res.setHeader('Cache-Control', 'no-store');
    res.json({ ok: true, chunk });
  } catch (err) {
    const status = err?.meta?.statusCode === 404 ? 404 : 500;
    res.status(status).json({ ok: false, error: err.message || String(err) });
  }
});

app.get('/api/import/docs', async (req, res) => {
  try {
    const items = await listImportedDocs();
    res.setHeader('Cache-Control', 'no-store');
    res.json({ ok: true, docs: items });
  } catch (err) {
    res.status(500).json({ ok: false, error: err.message || String(err) });
  }
});

app.delete('/api/import/doc/:id', async (req, res) => {
  try {
    const result = await deleteImportedDoc(req.params.id);
    res.json({ ok: true, ...result });
  } catch (err) {
    res.status(400).json({ ok: false, error: err.message || String(err) });
  }
});

app.post('/api/import', (req, res) => {
  upload.array('files', MAX_FILES)(req, res, async (err) => {
    if (err) {
      const message =
        err.code === 'LIMIT_FILE_SIZE'
          ? '单个文件超过 15MB'
          : err.code === 'LIMIT_FILE_COUNT'
            ? `单次最多导入 ${MAX_FILES} 个文件`
            : `上传失败：${err.message || err}`;
      return res.status(400).json({ ok: false, error: message });
    }

    const files = (req.files || []).map((file) => ({ ...file, originalname: fixFileName(file.originalname) }));
    if (!files.length) return res.status(400).json({ ok: false, error: '请选择要导入的材料文件' });

    res.status(200);
    res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
    res.setHeader('Cache-Control', 'no-cache, no-transform');
    res.setHeader('Connection', 'keep-alive');
    res.setHeader('X-Accel-Buffering', 'no');
    res.flushHeaders?.();

    let closed = false;
    const send = (type, data) => {
      if (closed) return;
      res.write(`event: ${type}\ndata: ${JSON.stringify(data)}\n\n`);
    };
    const heartbeat = setInterval(() => {
      if (!closed) res.write(': ping\n\n');
    }, 15000);
    res.on('close', () => {
      if (!res.writableEnded) closed = true;
      clearInterval(heartbeat);
    });

    try {
      send('init', {
        files: files.map((file) => ({
          name: file.originalname,
          size: file.size,
          ext: path.extname(file.originalname).toLowerCase(),
        })),
        access_level: req.body?.access_level || 'sales',
        models: publicModelInfo(),
      });

      const result = await importFiles(files, {
        accessLevel: req.body?.access_level,
        knownCustomers,
        onEvent: send,
      });

      if (result.stats) send('stats', { index: result.stats });
      send('done', {
        imported: result.imported,
        failed: result.failed,
        elapsed_ms: result.elapsed_ms,
      });
    } catch (error) {
      send('error', { message: error.message || String(error) });
    } finally {
      clearInterval(heartbeat);
      if (!closed) {
        res.write('event: end\ndata: {}\n\n');
        res.end();
      }
    }
  });
});

app.get('/api/trial', async (req, res) => {
  const input = {
    question: req.query.q || req.query.question,
    role: req.query.role === 'sales' ? 'sales' : 'risk',
    embedding: req.query.embedding || 'both',
    rerank: req.query.rerank || 'llm',
  };

  if (req.query.format === 'json') {
    try {
      normalizeOptions(input);
      const result = await runTrial(input);
      res.setHeader('Cache-Control', 'no-store');
      res.json({ ok: true, result });
    } catch (err) {
      res.status(400).json({ ok: false, error: err.message || String(err) });
    }
    return;
  }

  res.status(200);
  res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
  res.setHeader('Cache-Control', 'no-cache, no-transform');
  res.setHeader('Connection', 'keep-alive');
  res.setHeader('X-Accel-Buffering', 'no');
  res.flushHeaders?.();

  let closed = false;
  const send = (type, data) => {
    if (closed) return;
    res.write(`event: ${type}\ndata: ${JSON.stringify(data)}\n\n`);
  };
  const heartbeat = setInterval(() => {
    if (!closed) res.write(': ping\n\n');
  }, 15000);
  req.on('close', () => {
    closed = true;
    clearInterval(heartbeat);
  });

  try {
    normalizeOptions(input);
    await runTrial(input, { onEvent: send });
  } catch (err) {
    send('error', { message: err.message || String(err) });
  } finally {
    clearInterval(heartbeat);
    if (!closed) {
      res.write('event: end\ndata: {}\n\n');
      res.end();
    }
  }
});

app.use((req, res) => {
  res.status(404).json({ ok: false, error: 'not found' });
});

app.use((err, req, res, next) => {
  if (res.headersSent) return next(err);
  res.status(500).json({ ok: false, error: err.message || String(err) });
});

const server = app.listen(PORT, () => {
  console.log('── Clause Court ──');
  console.log(`  本地地址: http://localhost:${PORT}`);
  console.log(`  索引: ${INDEX}`);
  console.log(`  LLM: ${llmConfigured ? LLM_MODEL : '未配置（将使用规则回退）'}`);
});

function shutdown(signal) {
  console.log(`\n收到 ${signal}，正在停止 Clause Court...`);
  server.close(() => process.exit(0));
  setTimeout(() => process.exit(0), 3000).unref();
}
process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));

module.exports = app;
