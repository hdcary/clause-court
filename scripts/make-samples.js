'use strict';

const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');
const JSZip = require('jszip');

const ROOT = path.resolve(__dirname, '..');
const OUT = path.join(ROOT, 'samples', 'import-demo');
const TMP = path.join(ROOT, 'tmp', 'sample-build');
const CHROME = process.env.CHROME_BIN || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';

const TXT_NAME = '供应商协调会会议记录.txt';
const DOCX_NAME = '蓝桥制造_尽调回访纪要.docx';
const PPTX_NAME = 'Q4_蓝桥制造_授信风险汇报.pptx';
const PDF_NAME = '授信政策补充通知_2026修订.pdf';
const PNG_NAME = '蓝桥制造_对公流水截图.png';

const TXT = `供应商协调会会议记录
时间：2026年11月28日 14:00
地点：蓝桥制造总部 3 层会议室
参会：销售部王磊、风控部陈静、财务部周敏、蓝桥制造采购总监李某

一、订单与账期
蓝桥制造确认 2026 年框架采购额 1,600 万元，其中四季度新增订单 420 万元。
客户提出将授信账期放宽至 90 天，我方当前合同约定为 60 天。

二、回款情况
财务部周敏说明：蓝桥制造 2025 年 9 月货款逾期 18 天，2026 年 3 月逾期 6 天，均已结清。
截至 2026 年 11 月 25 日，应收账款余额 38 万元，账龄均在 30 天以内。

三、增信与担保
客户表示本次申请 200 万元授信不再追加抵押，仅以现有合作订单作为还款来源。
风控部陈静提出：超过 100 万元授信原则上需要补充应收账款质押或股东连带责任保证。
会议结论：账期与额度需提交集团授信评审会复核，补充材料由销售部在一周内提交。

记录人：周敏
`;

const DOCX_PARAGRAPHS = [
  '蓝桥制造有限公司 尽职调查回访纪要',
  '回访时间：2026年12月2日',
  '回访部门：风控部',
  '一、经营情况',
  '蓝桥制造现有员工 286 人，厂区两班倒运行，当前产能利用率约 72%，较三季度下降 9 个百分点。',
  '二、存货与周转',
  '原材料库存约 1,850 万元，库存周转天数升至 58 天；下游回款周期平均 47 天。',
  '三、授信申请',
  '客户本次申请授信 200 万元，账期 90 天，未提供新增抵押物，拟以应收账款质押作为补充增信。',
  '四、历史信用',
  '经财务系统核对，2025 年 9 月货款逾期 18 天，2026 年 3 月逾期 6 天，均已结清；当前无对外担保。',
  '五、结论',
  '经营指标走弱，建议授信额度控制在 150 万元以内，账期不超过 45 天，并要求补充应收账款质押。',
  '回访人：陈静',
];

const PPT_SLIDES = [
  {
    title: 'Q4 蓝桥制造授信风险汇报',
    lines: ['风控部 · 2026年12月', '申请金额 200 万元 · 申请账期 90 天'],
  },
  {
    title: '经营与财务表现',
    lines: ['产能利用率 72%，环比下降 9 个百分点', '库存周转 58 天，应收账款余额 38 万元', '2025 年 9 月逾期 18 天，2026 年 3 月逾期 6 天'],
  },
  {
    title: '风险判断与建议',
    lines: ['合同未约定增信，客户拟以应收账款质押补充', '建议批准额度 150 万元，账期 45 天', '须提交集团授信评审会复核'],
  },
];

const PDF_HTML = `<!DOCTYPE html>
<html lang="zh-CN"><head><meta charset="utf-8">
<style>
  body { font-family: "PingFang SC", "Songti SC", serif; color: #1b1d22; margin: 64px 72px; line-height: 1.9; }
  .eyebrow { font: 11px/1.4 "SF Mono", monospace; letter-spacing: .22em; color: #8f6926; }
  h1 { font-size: 27px; margin: 10px 0 4px; letter-spacing: .06em; }
  .meta { color: #6b665c; font-size: 13px; border-bottom: 1px solid #d8cebc; padding-bottom: 16px; }
  h2 { font-size: 16px; margin: 26px 0 8px; }
  p { font-size: 14px; margin: 6px 0; text-align: justify; }
  table { width: 100%; border-collapse: collapse; font-size: 13px; margin-top: 10px; }
  th, td { border: 1px solid #d8cebc; padding: 7px 10px; text-align: left; }
  th { background: #f4efe5; }
  .foot { margin-top: 30px; color: #6b665c; font-size: 12px; }
</style></head>
<body>
  <div class="eyebrow">RISK POLICY / 2026</div>
  <h1>授信政策补充通知（2026 年修订）</h1>
  <div class="meta">发文部门：集团风控部 · 生效日期：2026年11月15日 · 编号：CC-POL-2026-11</div>
  <h2>一、单户额度上限</h2>
  <p>单一客户授信总额不得超过人民币 150 万元；制造业客户确需突破的，应提交集团授信评审会审议，并说明订单、回款与增信安排。</p>
  <h2>二、账期管理</h2>
  <p>标准账期不超过 45 天。账期超过 45 天的，必须提供应收账款质押、股东连带责任保证或等值抵押物，并纳入重点监控名单。</p>
  <h2>三、增信要求</h2>
  <table>
    <tr><th>授信金额</th><th>最低增信要求</th></tr>
    <tr><td>100 万元以内</td><td>应收账款质押或核心企业确认函</td></tr>
    <tr><td>100 万元至 150 万元</td><td>应收账款质押 + 股东连带责任保证</td></tr>
    <tr><td>超过 150 万元</td><td>足值抵押物，并提交集团评审会</td></tr>
  </table>
  <h2>四、逾期与例外</h2>
  <p>近 12 个月内出现两次以上逾期的客户，新增授信须经风控总监复核，且账期不得高于 45 天。</p>
  <div class="foot">本通知自发布之日起执行，由集团风控部负责解释。</div>
</body></html>`;

const PNG_HTML = `<!DOCTYPE html>
<html lang="zh-CN"><head><meta charset="utf-8">
<style>
  body { margin: 0; padding: 40px 44px; width: 872px; font-family: "PingFang SC", sans-serif; background: #f7f9fc; color: #17202c; }
  .bank { display: flex; justify-content: space-between; align-items: baseline; border-bottom: 3px solid #1f4e8c; padding-bottom: 12px; }
  .bank b { font-size: 24px; letter-spacing: .1em; color: #1f4e8c; }
  .bank span { color: #5c6b80; font-size: 12px; }
  h1 { font-size: 19px; margin: 22px 0 6px; }
  .meta { color: #46566b; font-size: 13px; line-height: 1.9; }
  table { width: 100%; border-collapse: collapse; margin-top: 18px; font-size: 13px; background: #fff; }
  th { background: #e8eef7; color: #1f4e8c; }
  th, td { border: 1px solid #c9d5e4; padding: 8px 10px; text-align: left; }
  .num { text-align: right; font-family: "SF Mono", Menlo, monospace; }
  .foot { margin-top: 16px; color: #6b7a8f; font-size: 11px; }
</style></head>
<body>
  <div class="bank"><b>招商联合银行</b><span>对公账户交易明细</span></div>
  <h1>蓝桥制造有限公司 · 账户流水</h1>
  <div class="meta">账号：6225 **** **** 0318　户名：蓝桥制造有限公司<br>查询区间：2026-09-01 至 2026-12-01　打印时间：2026-12-08 10:24</div>
  <table>
    <tr><th>交易日期</th><th>摘要</th><th>对方户名</th><th class="num">收入(元)</th><th class="num">支出(元)</th><th class="num">余额(元)</th></tr>
    <tr><td>2026-09-18</td><td>货款</td><td>远航供应链</td><td class="num">862,000.00</td><td class="num">—</td><td class="num">1,240,318.55</td></tr>
    <tr><td>2026-10-09</td><td>电费</td><td>市供电公司</td><td class="num">—</td><td class="num">96,450.00</td><td class="num">1,143,868.55</td></tr>
    <tr><td>2026-10-31</td><td>货款</td><td>恒睿装备</td><td class="num">512,300.00</td><td class="num">—</td><td class="num">1,656,168.55</td></tr>
    <tr><td>2026-11-12</td><td>工资代发</td><td>本行代发</td><td class="num">—</td><td class="num">1,382,000.00</td><td class="num">274,168.55</td></tr>
    <tr><td>2026-11-25</td><td>货款</td><td>蓝海贸易</td><td class="num">380,000.00</td><td class="num">—</td><td class="num">654,168.55</td></tr>
    <tr><td>2026-12-01</td><td>利息</td><td>贷款结息</td><td class="num">—</td><td class="num">18,260.00</td><td class="num">635,908.55</td></tr>
  </table>
  <div class="foot">注：2025 年 9 月曾有货款逾期 18 天记录，已结清。本截图仅用于条款法庭导入演示。</div>
</body></html>`;

function escapeXml(text) {
  return String(text)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

async function writeDocx(file) {
  const zip = new JSZip();
  zip.file('[Content_Types].xml', `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
<Default Extension="xml" ContentType="application/xml"/>
<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>
</Types>`);
  zip.file('_rels/.rels', `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/>
</Relationships>`);
  const body = DOCX_PARAGRAPHS.map(
    (text) => `<w:p><w:r><w:t xml:space="preserve">${escapeXml(text)}</w:t></w:r></w:p>`
  ).join('');
  zip.file('word/document.xml', `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>${body}<w:sectPr/></w:body></w:document>`);
  fs.writeFileSync(file, await zip.generateAsync({ type: 'nodebuffer' }));
}

async function writePptx(file) {
  const zip = new JSZip();
  const overrides = PPT_SLIDES.map(
    (_, i) => `<Override PartName="/ppt/slides/slide${i + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.slide+xml"/>`
  ).join('');
  zip.file('[Content_Types].xml', `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
<Default Extension="xml" ContentType="application/xml"/>
<Override PartName="/ppt/presentation.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.presentation.main+xml"/>
${overrides}
</Types>`);
  zip.file('_rels/.rels', `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="ppt/presentation.xml"/>
</Relationships>`);
  const sldIds = PPT_SLIDES.map((_, i) => `<p:sldId id="${256 + i}" r:id="rId${i + 1}"/>`).join('');
  zip.file('ppt/presentation.xml', `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<p:presentation xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main">
<p:sldIdLst>${sldIds}</p:sldIdLst><p:sldSz cx="12192000" cy="6858000"/></p:presentation>`);
  const rels = PPT_SLIDES.map(
    (_, i) => `<Relationship Id="rId${i + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slide" Target="slides/slide${i + 1}.xml"/>`
  ).join('');
  zip.file('ppt/_rels/presentation.xml.rels', `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${rels}</Relationships>`);
  PPT_SLIDES.forEach((slide, i) => {
    const paragraphs = [slide.title, ...slide.lines]
      .map((line) => `<a:p><a:r><a:t>${escapeXml(line)}</a:t></a:r></a:p>`)
      .join('');
    zip.file(`ppt/slides/slide${i + 1}.xml`, `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<p:sld xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main">
<p:cSld><p:spTree>
<p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr><p:grpSpPr/>
<p:sp><p:nvSpPr><p:cNvPr id="2" name="Content"/><p:cNvSpPr txBox="1"/><p:nvPr/></p:nvSpPr>
<p:spPr><a:xfrm><a:off x="914400" y="914400"/><a:ext cx="10000000" cy="5000000"/></a:xfrm></p:spPr>
<p:txBody><a:bodyPr/><a:lstStyle/>${paragraphs}</p:txBody></p:sp>
</p:spTree></p:cSld></p:sld>`);
  });
  fs.writeFileSync(file, await zip.generateAsync({ type: 'nodebuffer' }));
}

function runChrome(args) {
  execFileSync(CHROME, [
    '--headless=new',
    '--disable-gpu',
    '--no-sandbox',
    '--hide-scrollbars',
    '--user-data-dir=/tmp/clause-court-sample-chrome',
    ...args,
  ], { stdio: 'pipe', timeout: 120000 });
}

async function main() {
  fs.mkdirSync(OUT, { recursive: true });
  fs.mkdirSync(TMP, { recursive: true });

  fs.writeFileSync(path.join(OUT, TXT_NAME), TXT, 'utf8');
  await writeDocx(path.join(OUT, DOCX_NAME));
  await writePptx(path.join(OUT, PPTX_NAME));

  const pdfHtml = path.join(TMP, 'policy.html');
  fs.writeFileSync(pdfHtml, PDF_HTML, 'utf8');
  runChrome([`--print-to-pdf=${path.join(OUT, PDF_NAME)}`, '--no-pdf-header-footer', `file://${pdfHtml}`]);

  const pngHtml = path.join(TMP, 'statement.html');
  fs.writeFileSync(pngHtml, PNG_HTML, 'utf8');
  runChrome([`--screenshot=${path.join(OUT, PNG_NAME)}`, '--window-size=960,860', `file://${pngHtml}`]);

  for (const name of fs.readdirSync(OUT)) {
    const stat = fs.statSync(path.join(OUT, name));
    console.log(`✓ ${name} · ${(stat.size / 1024).toFixed(1)}KB`);
  }
}

main().catch((err) => {
  console.error('sample 生成失败:', err.message || err);
  process.exit(1);
});
