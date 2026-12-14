'use strict';

const path = require('path');
const dotenv = require('dotenv');

const ROOT = path.resolve(__dirname, '..');

dotenv.config({ path: path.join(ROOT, '.env') });

const EMBED_DIMS = Number(process.env.CC_EMBED_DIMS || 1024);
const EMBED_BATCH = 10;

const EMBEDDING_MODELS = {
  v4: {
    key: 'v4',
    label: process.env.CC_EMBED_LABEL_V4 || 'text-embedding-v4',
    model: process.env.CC_EMBED_MODEL_V4 || 'text-embedding-v4',
    field: 'emb_v4',
    dims: EMBED_DIMS,
  },
  v3: {
    key: 'v3',
    label: process.env.CC_EMBED_LABEL_V3 || 'text-embedding-v3',
    model: process.env.CC_EMBED_MODEL_V3 || 'text-embedding-v3',
    field: 'emb_v3',
    dims: EMBED_DIMS,
  },
};

const LLM_BASE_URL = String(process.env.LLM_BASE_URL || '').replace(/\/+$/, '');
const LLM_API_KEY = process.env.LLM_API_KEY || '';
const LLM_MODEL = process.env.LLM_MODEL || 'qwen3.6-flash';
const LLM_TIMEOUT_MS = Number(process.env.CC_LLM_TIMEOUT_MS || process.env.LLM_TIMEOUT_MS || 22000);
const EMBED_TIMEOUT_MS = Number(process.env.CC_EMBED_TIMEOUT_MS || 30000);

module.exports = {
  ROOT,
  INDEX: process.env.CC_INDEX || 'clause-court-chunks',
  PORT: Number(process.env.CC_PORT || 3100),
  ES_URL: process.env.ES_URL,
  ES_USERNAME: process.env.ES_USERNAME || 'elastic',
  ES_PASSWORD: process.env.ES_PASSWORD || '',
  LLM_BASE_URL,
  LLM_API_KEY,
  LLM_MODEL,
  LLM_TIMEOUT_MS,
  EMBED_TIMEOUT_MS,
  EMBED_BATCH,
  EMBED_DIMS,
  EMBEDDING_MODELS,
  llmConfigured: Boolean(LLM_BASE_URL && LLM_API_KEY),
  embedConfigured: Boolean(LLM_BASE_URL && LLM_API_KEY),
};
