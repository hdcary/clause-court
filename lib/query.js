'use strict';

const CUSTOMERS = ['蓝桥制造', '恒远物流', '星海电子'];

function parseAmount(text) {
  const match = String(text).match(/(\d[\d,]*(?:\.\d+)?)\s*万(?:元)?/);
  return match ? Number(match[1].replace(/,/g, '')) : null;
}

function parseTerm(text) {
  const match = String(text).match(/(\d{1,3})\s*天/);
  return match ? Number(match[1]) : null;
}

function parseIntent(question) {
  const text = String(question || '').trim();
  return {
    amount: parseAmount(text),
    term: parseTerm(text),
    customer: CUSTOMERS.find((name) => text.includes(name)) || null,
    asksCap: /授信|额度|能批|批准|放宽/.test(text),
    asksTerm: /账期|回款|天/.test(text),
  };
}

function normalizeQuestion(raw) {
  const question = String(raw || '').trim().replace(/\s+/g, ' ');
  if (question.length < 4) throw new Error('问题太短，请描述授信金额或账期诉求');
  if (question.length > 200) throw new Error('问题最长 200 个字符');
  return question;
}

function sideQuery(question, side, intent = {}) {
  const customer = intent.customer || '';
  const amount = intent.amount ? `${intent.amount}万` : '';
  const term = intent.term ? `${intent.term}天` : '';
  const base = [customer, amount, term].filter(Boolean).join(' ') || question;
  if (side === 'advocate') {
    return `${base} 合作 履约 回款 正常 稳定 增长 支持 授信 额度 账期`;
  }
  return `授信上限 账期上限 担保 增信 逾期 回款 催收 预警 风险 制度 红线 ${base}`;
}

module.exports = { parseIntent, normalizeQuestion, sideQuery, CUSTOMERS };
