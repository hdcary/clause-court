'use strict';

const path = require('path');

const TYPE_RULES = [
  { type: 'contract', re: /合同|协议|订单|采购|供货|框架/g },
  { type: 'policy', re: /制度|管理办法|政策|规定|规范|红线|审批权限/g },
  { type: 'payment', re: /回款|付款|逾期|对账|发票|货款|账款|结算/g },
  { type: 'email', re: /邮件|发件人|收件人|主题[:：]|抄送|致[:：]/g },
  { type: 'risk', re: /舆情|尽调|回访|走访|征信|评级|风险|研报|法律意见|纪要/g },
];

const DEPT_RULES = [
  { dept: '财务部', re: /财务|回款|付款|货款|欠款|账款|发票/g },
  { dept: '法务部', re: /法务|律师|法律意见|担保/g },
  { dept: '销售部', re: /销售|客户经理|市场拓展/g },
  { dept: '风控部', re: /风控|尽调|征信|评级|回访|走访/g },
  { dept: '市场部', re: /舆情|媒体|行业研报/g },
];

function countMatches(text, re) {
  const m = String(text).match(re);
  return m ? m.length : 0;
}

function detectDocType(fileName, content) {
  const hay = `${fileName}\n${content.slice(0, 3000)}`;
  let best = 'material';
  let bestScore = 0;
  for (const rule of TYPE_RULES) {
    let score = countMatches(hay, rule.re);
    if (new RegExp(rule.re.source).test(fileName)) score += 5;
    if (score > bestScore) {
      bestScore = score;
      best = rule.type;
    }
  }
  return bestScore > 0 ? best : 'material';
}

function detectDepartment(content) {
  const labeled = content.match(/(?:部门|回访部门|所在部门)[:：]\s*([\u4e00-\u9fa5]{2,10}部)/);
  if (labeled) return labeled[1];

  const hay = content.slice(0, 3000);
  let best = '外部材料';
  let bestScore = 0;
  for (const rule of DEPT_RULES) {
    const score = countMatches(hay, rule.re);
    if (score > bestScore && score >= 2) {
      bestScore = score;
      best = rule.dept;
    }
  }
  return best;
}

function detectDate(content) {
  const m = String(content).match(/(20\d{2})\s*[-/年.]\s*(\d{1,2})\s*[-/月.]\s*(\d{1,2})\s*日?/);
  if (m) {
    const y = Number(m[1]);
    const mo = Number(m[2]);
    const d = Number(m[3]);
    const dt = new Date(Date.UTC(y, mo - 1, d));
    if (dt.getUTCFullYear() === y && dt.getUTCMonth() === mo - 1 && dt.getUTCDate() === d) {
      return `${y}-${String(mo).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
    }
  }
  return new Date().toISOString().slice(0, 10);
}

function detectAmount(content) {
  const m = String(content).match(/([0-9][0-9,]*(?:\.[0-9]+)?)\s*万元/);
  if (!m) return null;
  const v = Number(m[1].replace(/,/g, ''));
  return Number.isFinite(v) ? v : null;
}

function detectDelayDays(content) {
  const m = String(content).match(/(?:逾期|延迟|迟付|拖延)[^。；\n]{0,12}?([0-9]{1,3})\s*天/);
  if (!m) return null;
  const v = Number(m[1]);
  return Number.isInteger(v) ? v : null;
}

function detectCustomer(content, knownCustomers) {
  const sorted = [...(knownCustomers || [])].sort((a, b) => String(b).length - String(a).length);
  for (const name of sorted) {
    if (name && content.includes(name)) return name;
  }
  const m = content.match(/(?:客户|申请人|申请单位)[:：]\s*([\u4e00-\u9fa5A-Za-z0-9]{2,20})/);
  return m ? m[1] : null;
}

function suggestMetadata({ fileName, content, knownCustomers }) {
  const base = path.basename(String(fileName || '未命名材料'), path.extname(String(fileName || '')));
  const title =
    base
      .replace(/[_]+/g, ' ')
      .replace(/\s+/g, ' ')
      .trim()
      .slice(0, 80) || '未命名材料';

  return {
    title,
    doc_type: detectDocType(fileName, content),
    department: detectDepartment(content),
    source: `用户导入 · ${fileName}`,
    date: detectDate(content),
    customer: detectCustomer(content, knownCustomers),
    amount: detectAmount(content),
    delay_days: detectDelayDays(content),
  };
}

module.exports = { suggestMetadata };
