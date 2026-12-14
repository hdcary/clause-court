# 条款法庭 · Clause Court

一个围绕**条款级证据**构建的信贷审批演示系统。它在 Elasticsearch 中把合同、制度、回款、风控邮件切成可定位的条款分块，逐块计算 BM25、两套 embedding、RRF、自定义 rerank 与最终分，再把互相矛盾的条款摆到同一张证词桌上，生成带真实 `chunk_id` 引用的裁决。

> 这是与旧项目 **证据法庭 Context Court** 并行的新项目，端口 `3100`，索引 `clause-court-chunks`。旧项目代码、`3000` 端口服务与旧索引 `context-court-docs` 均未被覆盖或修改。

## 五项核心能力

| 能力 | 实现 |
| --- | --- |
| 条款级矛盾定位 | 规则引擎先提取金额、账期、担保、逾期、经营指标，再按事实冲突 / 制度 vs 申请 / 增信缺口 / 叙事冲突生成冲突对；LLM 逐对核验，冲突原文用 `span` 高亮 |
| 每个分块独立打分 | 每个候选分块同时保留 BM25、v4、v3、RRF、rerank、final 六个分数，并记录召回通道与排名 |
| 多 embedding 模型 | `text-embedding-v4` 与 `text-embedding-v3` 双 1024 维向量字段，可切换 `v4 + v3`、仅 `v4`、仅 `v3` |
| 自定义 rerank | 启发式规则打分或 LLM 逐块结构化打分；LLM 失败 / 漏块自动回退启发式，不中断庭审 |
| 多格式材料导入 | PDF / DOCX / DOC / PPTX / 图片 OCR / TXT / MD / CSV 解析 → 条款分块 → v4 + v3 向量化 → 写入索引，SSE 实时推送每个文件的解析、分块、向量、写入进度 |

## 架构

```text
浏览器 (public/)
   │  SSE / JSON
   ▼
Express (server.js, :3100)
   │
   ├─ lib/pipeline.js        编排：解析 → 召回 → 重排 → 冲突审查 → 裁决
   ├─ lib/retriever.js       BM25 × 2 侧 + v4/v3 kNN × 2 侧，RRF 融合
   ├─ lib/reranker.js        启发式 / LLM 逐块打分，采用集选择
   ├─ lib/contradictions.js  规则冲突对 + LLM 逐对核验 + span 定位
   ├─ lib/verdict.js         规则裁决兜底 + LLM 法官 + 引用校验
   └─ lib/es.js              索引、批量写入、权限过滤、分块读取
        │
        ▼
Elasticsearch
   index: clause-court-chunks
   fields: title / text / context (CJK BM25)
           emb_v4 (dense_vector 1024, cosine)
           emb_v3 (dense_vector 1024, cosine)
           chunk_id / doc_id / clause_index / clause_total
           char_start / char_end / access_level ...
```

## 快速开始

要求：Node.js >= 20、可访问的 Elasticsearch 9.x、百炼兼容 OpenAI 的 Chat / Embeddings 端点。

```bash
cd clause-court
npm install

# 1) 配置凭据：复制 .env.example 为 .env 并填值（本项目只读取这份 .env）
#    字段参考 .env.example，仅使用占位符，不要把真实 key 写入 README / 文档 / 站点

# 2) 重建本项目专属索引并写入 36 篇文档的 40 个条款分块
npm run seed

# 3) 启动
npm start
# http://localhost:3100

# 4) 冒烟验证（服务需已启动）
npm run smoke
# 只检查健康与索引：SMOKE_SKIP_TRIAL=1 npm run smoke
```

`seed` 只重建 `clause-court-chunks`，不会触碰旧项目的 `context-court-docs`。

## 环境变量

| 变量 | 默认值 | 说明 |
| --- | --- | --- |
| `ES_URL` | 无 | Elasticsearch 地址，必填 |
| `ES_USERNAME` | `elastic` | ES 用户名 |
| `ES_PASSWORD` | 无 | ES 密码，必填 |
| `LLM_BASE_URL` | 无 | 百炼兼容端点，例如 `https://dashscope.aliyuncs.com/compatible-mode/v1` |
| `LLM_API_KEY` | 无 | Chat 与 Embeddings 共用 |
| `LLM_MODEL` | `qwen3.6-flash` | 裁决 / 冲突核验 / rerank 模型 |
| `CC_PORT` | `3100` | 服务端口 |
| `CC_INDEX` | `clause-court-chunks` | 本项目专属索引；代码拒绝操作旧索引 |
| `CC_EMBED_DIMS` | `1024` | v4 / v3 向量维度；修改后必须重新 `npm run seed` |
| `CC_EMBED_MODEL_V4` / `_V3` | `text-embedding-v4` / `text-embedding-v3` | embedding 模型名 |
| `CC_LLM_TIMEOUT_MS` | `22000` | 单次 LLM 调用超时 |
| `CC_EMBED_TIMEOUT_MS` | `30000` | 单次 embedding 调用超时 |
| `CC_VISION_MODEL` | `qwen3.5-ocr` | 图片 OCR 视觉模型 |
| `CC_VISION_TIMEOUT_MS` | `60000` | 单次 OCR 调用超时 |

## 数据与分块

- 数据源：`data/docs.json`（36 篇演示材料：合同、制度、回款记录、风控报告、销售邮件、公开舆情）。
- 分块器：`lib/chunker.js` 按中文句号 / 分号切分，长句按逗号拆分，短句合并，目标 45–180 字。
- 每个分块保留：`chunk_id`（如 `doc-09-c01`）、`doc_id`、`clause_index / clause_total`、`char_start / char_end`、`access_level`、标题、正文、业务元数据。
- 向量由 `context = 标题 + 换行 + 条款正文` 生成；v4、v3 都存 1024 维，字段分别为 `emb_v4`、`emb_v3`。

替换演示材料时，保持 `docs.json` 的字段结构，重新运行 `npm run seed` 即可。

## 材料导入与向量化

界面顶部的「材料导入」区支持把外部材料直接进入同一套条款检索 / 冲突流程：

| 格式 | 解析方式 |
| --- | --- |
| `.pdf` | `pdf-parse` 抽取文本；扫描件会提示先做 OCR |
| `.docx` | `mammoth` 抽取正文与警告 |
| `.doc` | `word-extractor` 读取旧版二进制文档 |
| `.pptx` | `jszip` 直接读取每页 `<a:t>` 文本，按「第 N 页：」分段 |
| `.ppt` | 旧版二进制格式不支持，接口会返回明确提示（请另存为 `.pptx`） |
| `.png` / `.jpg` / `.webp` / `.tif` 等 | `qwen3.5-ocr` 视觉模型 OCR，返回文本 |
| `.txt` / `.md` / `.markdown` / `.csv` / `.log` / `.json` | 纯文本读取 |

导入流水线（每个文件独立推进，单文件失败不影响其余文件）：

```text
上传(multer 内存, ≤15MB/个, ≤6 个/次)
  → 解析(extract.js) → 元数据建议(importMeta.js：标题/类型/部门/客户/金额/逾期天数)
  → 条款分块(chunker.js) → v4 + v3 向量化(embeddings.js)
  → 写入 clause-court-chunks(bulk) → refresh → 更新索引统计
```

- 可见范围可选 `sales`（默认）/ `risk` / `public`，导入后的分块立即受角色权限过滤。
- 文档 ID 形如 `imp-<ts36>-<i>-<rand>`；`GET /api/import/docs` 可列出导入文档，`DELETE /api/import/doc/:id` 只允许删除 `imp-` 前缀文档。
- 示例材料在 `samples/import-demo/`（TXT / DOCX / PPTX / PDF / PNG），由 `node scripts/make-samples.js` 生成，可安全提交，不含任何凭据。

## 检索与融合

每个问题先抽取客户、金额、账期：

```text
蓝桥制造申请200万授信60天账期，能不能批？
→ amount=200, term=60, customer=蓝桥制造
```

然后生成主张方 / 反对方两条侧查询，分别执行：

1. BM25：`multi_match(title^2.5, text^2, context)`，每侧 24 条。
2. `emb_v4` kNN：每侧 24 条。
3. `emb_v3` kNN：每侧 24 条。

RRF 融合（k=60，v4 权重 1.0，v3 权重 0.72）：

```text
rrf += weight / (60 + rank)
```

合并后保留全局 Top 18，再各取主张方 / 反对方 RRF Top 12，去重形成 24 个候选。`rrf_norm` 为候选最高 RRF 归一化到 0–1。

## 分块独立打分

每个候选分块都会展示：

| 分数 | 含义 |
| --- | --- |
| `BM25` | 字面相关性原始分 |
| `v4` | `text-embedding-v4` 余弦相似度 |
| `v3` | `text-embedding-v3` 余弦相似度 |
| `RRF` | 多通道排名融合分（归一化 ×100） |
| `rerank` | 自定义重排分（0–100） |
| `final` | `rerank × 0.7 + rrf_norm × 100 × 0.3` |

启发式 rerank 公式：

```text
score = (rrf_norm × 0.42 + vector_norm × 0.28 + lexical × 0.20 + type_prior × 0.10) × 100 × length_penalty
```

- `lexical`：问题关键词命中率 + 金额 / 账期 / 客户命中加分。
- `type_prior`：合同、制度、逾期回款、风控证据的类型先验。
- `length_penalty`：过长 / 过短分块轻微降权。
- LLM rerank 返回 `{chunk_id, score, reason}`；漏掉的块用启发式分数补足并给出 warning。

采用集选择：主张方 / 反对方各取 Top 6，再按 final 分补齐至 12 个；证据栏可切换「采用 / 全部」查看全部 24 个已打分分块。

## 条款级冲突

规则引擎先扫描全部**当前角色可见**的条款，生成候选冲突对，再由 LLM 逐对核验。当前覆盖：

- `factual`：销售「从未逾期 / 回款准时」⇄ 财务逾期记录。
- `policy_vs_request`：申请金额 / 账期超过制度上限。
- `guarantee_gap`：合同明示无增信 ⇄ 制度要求担保 / 抵押。
- `narrative`：扩产 / 扩招叙事 ⇄ 开工率、库存、周转走弱。
- `temporal`：预留的时序冲突类型。

每对冲突包含：

```json
{
  "pair_id": "P1",
  "type": "factual",
  "severity_pct": 100,
  "confidence_pct": 97,
  "verified": true,
  "reason": "双方关键事实的冲突说明",
  "a": { "chunk_id": "doc-22-c01", "span": { "start": 42, "end": 62 } },
  "b": { "chunk_id": "doc-24-c01", "span": { "start": 20, "end": 55 } },
  "signals": ["从未逾期", "逾期 18/27 天"]
}
```

前端会按 `span` 在原文中高亮冲突片段，并可点击任一条款打开证据抽屉查看完整打分拆解。

## 裁决与引用

- 规则裁决先算兜底：额度压降到制度上限、账期压降到红线、补增信、事实冲突入尽调底稿。
- LLM 法官只能引用候选池里真实存在的 `chunk_id`；非法引用会被过滤。
- 若规则判定为 `conditional`，LLM 不能改成 `approve` 或 `reject`；若 LLM 返回 0 万 / 0 天，会回落到规则计算的可批准额度 / 账期。
- 输出包含 `decision`、`approved_limit`、`approved_term_days`、`headline`、`confidence`、`reasoning`、`conditions`、`risks`、`missing_evidence`、`citations`。
- LLM 未配置或调用失败时自动降级为规则裁决，并在 UI / `metrics.warnings` 标注。

## 权限

| 角色 | 可见 `access_level` |
| --- | --- |
| 风控 `risk` | `public` + `sales` + `risk` |
| 销售 `sales` | `public` + `sales` |

检索、全部条款扫描与 `/api/chunk/:id` 读取都在服务端做权限过滤。销售视角下，risk 级逾期明细 / 尽调报告不可见，裁决的 `missing_evidence` 会明确指出因权限缺失的证据。

## API

| 方法 | 路径 | 说明 |
| --- | --- | --- |
| GET | `/api/health` | 健康检查 |
| GET | `/api/status` | 索引、模型、角色权限状态 |
| GET | `/api/trial?...` | 默认 SSE 流式庭审；`format=json` 返回完整 JSON |
| GET | `/api/chunk/:id?role=risk\|sales` | 单个分块详情（服务端权限校验） |
| POST | `/api/import` | 多文件导入（multipart：`files` + `access_level`），SSE 推送进度 |
| GET | `/api/import/docs` | 列出已导入的 `imp-` 文档及分块数 |
| DELETE | `/api/import/doc/:id` | 删除指定导入文档（仅 `imp-` 前缀） |

`/api/trial` 参数：`q`、`role`、`embedding`（`both|v4|v3`）、`rerank`（`llm|heuristic`）。

SSE 事件顺序示例：

```text
init → stage → trace → retrieval → chunks → contradictions → verdict → metrics → done → end
```

导入 SSE 事件顺序：

```text
init → file(parse/chunk/embed/index 各阶段 running/done 或 error) → doc → stats → done → end
```

JSON 模式：

```bash
curl -sG http://localhost:3100/api/trial \
  --data-urlencode "q=蓝桥制造申请200万授信60天账期，能不能批？" \
  -d role=risk -d embedding=both -d rerank=llm -d format=json | jq '.result.verdict'
```

流式模式：

```bash
curl -N -G http://localhost:3100/api/trial \
  --data-urlencode "q=蓝桥制造申请200万授信60天账期，能不能批？" \
  -d role=risk -d embedding=both -d rerank=llm
```

## 界面

`public/` 是零构建的 HTML / CSS / JS：

- 案件输入、预置案件、角色切换、embedding / rerank 切换。
- 浅色 / 深色 / 跟随系统三档主题，本地记住偏好；跟随系统时实时响应系统外观变化。
- 五段流水线实时状态、召回通道命中数、工具调用轨迹。
- 裁决卡（结论、额度、账期、置信度、条件、风险、待补证据、引用）。
- 冲突对卡片：主张方 / 反对方原文、`span` 高亮、严重度、置信度、LLM 核验状态。
- 证据栏：逐块 BM25 / v4 / v3 / RRF / rerank / final 分与进度条，支持「采用 / 全部」。
- 证据抽屉：完整条款、元数据、字符区间、打分拆解、召回通道与排名、rerank 理由、对侧冲突条款跳转；打开时底层页面保持灰度可见。
- 材料导入区：拖拽 / 选择多文件、可见范围选择、逐文件四阶段（解析 / 分块 / 向量 / 写入）实时进度与错误提示。
- SSE 实时刷新；桌面三栏、平板两栏、手机单栏；无横向溢出。

## 目录

```text
clause-court/
├─ server.js                 Express + SSE
├─ seed.js                   重建专属索引并写入分块 / 向量
├─ data/docs.json            36 篇演示材料
├─ data/chunks.preview.json  分块预览
├─ lib/
│  ├─ config.js              配置与本项目 .env 加载
│  ├─ es.js                  索引 / 批量写入 / 权限过滤
│  ├─ chunker.js             条款分块
│  ├─ query.js               问题清洗与要素抽取
│  ├─ embeddings.js          v4 / v3 向量
│  ├─ retriever.js           BM25 + kNN + RRF
│  ├─ reranker.js            启发式 / LLM 重排
│  ├─ contradictions.js      规则冲突 + LLM 核验
│  ├─ verdict.js             规则兜底 + LLM 法官
│  ├─ llm.js                 百炼 Chat JSON 调用
│  ├─ extract.js             PDF / DOCX / DOC / PPTX / 图片 / 文本解析
│  ├─ ocr.js                 图片 OCR（视觉模型）
│  ├─ importMeta.js          导入材料元数据建议
│  ├─ importer.js            导入编排：解析 → 分块 → 向量 → 写入
│  └─ pipeline.js            庭审编排与 SSE 事件
├─ public/                   前端界面
├─ samples/import-demo/      可直接导入的示例材料（TXT/DOCX/PPTX/PDF/PNG）
├─ web/                      静态庭审回放站点（Qoder Site）
│  └─ data/                  录制的庭审事件、分块、元数据与导入回放
├─ scripts/smoke.js          冒烟测试
├─ scripts/record-replay.js  录制静态站点庭审回放数据
├─ scripts/make-samples.js   生成示例导入材料
├─ scripts/record-import-demo.js  录制静态站点导入回放数据
├─ .env.example              仅占位符
├─ .gitignore                排除 .env / node_modules / tmp 等
└─ README.md
```

## 静态回放站点

`web/` 是独立的静态庭审回放站点，可直接发布到 Qoder Site：

- 不含任何凭据，仅包含前端代码、`data/trials.json`（真实庭审事件回放）、`data/chunks.json`、`data/meta.json` 与 `data/import-demo.json`（五份示例材料的真实导入事件回放）。
- 收录两起预置案件 × 风控 / 销售视角 × `v4 + v3` / `v4` / `v3` × LLM / 启发式重排的完整庭审记录。
- 导入区在回放站点中同样可用：点击示例材料按钮或选择同格式文件，会按录制的事件逐阶段回放解析、分块、v4/v3 向量化与写入索引；不会发起真实上传。
- 重新录制：服务启动后运行 `node scripts/record-replay.js`（庭审）与 `node scripts/record-import-demo.js`（导入，录制后自动删除导入文档并校验索引恢复到 40 块 / 36 篇）。
- 已发布（默认私有）：`https://clause-court-v6cwm52ccb8.qoder.zone`。

## 安全说明

- 真实凭据只存在于本项目 `.env`（已被 `.gitignore` 排除），不复制进代码、README、文档或站点。
- `.env.example` 只包含占位符；请勿把真实 key 提交到版本库。
- Express 静态服务只暴露 `public/`；API 对分块访问做服务端角色校验。
- 响应头设置 CSP、`nosniff`、`Referrer-Policy`；SSE 不缓存。
- `web/` 回放站点不包含 `.env`、服务端代码或真实凭据；旧站点的可见性保持不变。

## 常见问题

**索引不存在 / 启动后无法开庭**
运行 `npm run seed`。UI 顶部的索引状态会显示 `clause-court-chunks · 40 块 / 36 篇`。

**embedding 报维度错误**
`CC_EMBED_DIMS` 必须与模型输出维度一致（默认 1024）。修改后重新 `npm run seed` 重建索引。

**LLM 超时 / 裁决降级**
检查 `LLM_BASE_URL`、`LLM_API_KEY` 与网络；UI 会显示 warning，并继续使用规则裁决。`rerank` 失败时自动回退启发式。

**销售视角冲突变少**
这是预期行为：risk 级证据被服务端过滤，销售视角只能看到 public / sales 条款，`missing_evidence` 会提示权限缺口。
