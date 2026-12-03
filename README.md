# 田间巡检记录助手

农技员在田间进行作物长势巡检、病虫害调查和农事记录，支持离线拍摄、GPS定位标记和恢复草稿，返回工作站后同步上传巡检成果。

界面使用 Vue 3 + Vite + TypeScript。业务数据由
`frontend/src/data/` 下的本地数据层提供：首次打开用示例数据播种，之后的登记、筛选与状态流转
结果都持久化在浏览器 `localStorage` 里，刷新或重开浏览器都还在。dev server 已关掉自动打开页面，
启动后按终端打印的地址手工打开。

## 目录结构

```text
.
├── frontend/                 Vue 3 + Vite + TypeScript 前端（唯一运行单元）
│   ├── src/views/WorkbenchView.vue|tsx  全部通用模块共享工作台
│   ├── src/views/StageReviewView.vue     阶段复核专用工作台（/stage_review）
│   ├── src/domain/           每个模块独立数据计算与状态逻辑（含 stage_review.ts）
│   ├── src/api/local-service.ts   本地数据服务：列表、筛选、动作流转、导出
│   ├── src/api/stage-review-service.ts  阶段复核编排：结论 / 确认回执 / 新评估 / 撤销 / 待重评
│   ├── src/data/             模块元数据 / 示例数据 / localStorage 持久化
│   └── vite.config.ts        dev server 配置（open: false，无 /api 代理）
├── .gitignore
└── docker-compose.yml
```

## 启动

```bash
cd frontend
npm ci
npm run dev
```

前端默认监听 `http://127.0.0.1:5173/`，dev server 不会自动打开浏览器，需要自己访问。

生产构建：

```bash
cd frontend
npm run build
```

## 业务模块

| 模块 | 目录 | 业务对象 | 主要字段 |
| --- | --- | --- | --- |
| 地块档案 | `plot` | 地块 | 地块编号、种植作物、播种日期 |
| 田间巡检 | `inspection` | 巡检记录 | 巡检日期、作物阶段、长势评分 |
| 病虫害记录 | `pest` | 虫害记录 | 发现日期、病虫种类、发生程度 |
| 植保措施 | `treatment` | 防治记录 | 药剂名称、施药用量、施用日期 |
| 施肥管理 | `fertilizer` | 施肥记录 | 肥料名称、施肥方式、用量公斤 |
| 灌溉记录 | `irrigation` | 浇灌记录 | 灌溉方式、水量立方、灌溉日期 |
| 生长监测 | `growth` | 监测数据 | 株高厘米、叶片数量、果穗状态 |
| 播种记录 | `sowing` | 播种档案 | 种子品种、播种方式、播种密度 |
| 土壤检测 | `soil` | 检测报告 | 取样地点、pH值、有机质 |
| 收割测产 | `harvest` | 测产记录 | 地块编号、理论亩产、实际亩产 |
| 离线草稿 | `draft` | 草稿箱 | 草稿类型、创建时间、最后编辑 |
| 同步队列 | `sync_queue` | 待同步 | 记录类型、数据大小、创建时间 |
| 设备管理 | `equipment` | 设备档案 | 设备名称、设备型号、购置日期 |
| 任务派发 | `task_assign` | 巡检任务 | 任务内容、执行人员、截止日期 |
| GPS标点 | `marker` | 坐标标记 | 经度坐标、纬度坐标、标记描述 |
| 影像相册 | `photo_album` | 照片记录 | 拍摄时间、拍摄地点、影像描述 |
| 总结报告 | `report` | 巡检报告 | 报告周期、覆盖地块、问题汇总 |
| 离线缓存 | `offline_cache` | 缓存数据 | 数据模块、缓存时间、数据大小 |
| 阶段复核 | `stage_review` | 复核结论 | 地块+茬次、株高叶数依据、认定阶段、签认人、待纠正/待重评 |

## 阶段复核（阶段判定）

手机上的长势评分按作物阶段适用不同评分标准；同一秧田多笔记录阶段登记不一致时，需要新增的**阶段复核**入口把
生长监测的 `株高厘米 / 叶片数量` 与巡检员登记的 `作物阶段` 对应起来，出具阶段复核结论。

- 入口：左侧导航「阶段复核」（路由 `/stage_review`，专用视图 `src/views/StageReviewView.vue`）；
  「田间巡检」「生长监测」工作台顶部也有复核入口横幅。
- 纯领域规则：`src/domain/stage_review.ts`（同名 hyphen 别名 `src/domain/stage-review.ts`，
  统一出口 `src/services/stage-review.ts`）；落盘编排：`src/api/stage-review-service.ts`；
  工作流文档持久化在 localStorage `field-patrol:stage-review:v1`，来源仍读写
  `field-patrol:entries` 的 `growth` / `inspection` 模块。
- 规则口径：
  1. 只有**同地块同茬**（`地块编号 + 作物茬次`）的测量能进入一次复核，跨范围直接报错；
  2. **已撤回**测量只在来源清单中可查（含原始登记编号 / 负责人 / 备注），不参与结论计算、不改写有效结论；
  3. **阶段缺失**测量显示「待确认·阶段缺失」，不借用同地块另一笔的阶段自动合格，补登后才进入复核；
  4. 结论与新评估都快照具体使用的株高、叶片数（`inputs` / `inputSnapshots`）；
  5. 纠正获复核签认且原评分已有有效回执（`confirmations` 台账 + 回执号）→ 出具新评估并以
     `derivedFromInspectionId/Code` 追到原评分；旧请求无有效结果（断线 / 无回执）→ 不阻塞，
     继续办理「待纠正」；确认以 `requestId` 幂等，重开后凭台账辨认已完成的是哪次评分；
  6. 复核证实历史巡检误用**另一茬评分标准**（如 `STD-RICE-2025-LATE`）时，负责人可单独
     `revokeScoreAdoption` 撤销该评分采用资格，并为同一标准批次的样点生成 `待重评` 任务；
     已确认且采用正确标准的记录保持「有效」并可继续使用。
- 示例场景已播种在 `PLOT-A01 / 2026早稻`：`GROW-0006`（32cm/5叶，登记拔节期，对应 `INSP-0006`
  拔节评分「差」，确认请求断线无回执）、`GROW-0007`（31cm/5叶分蘖期，复核员陈岚签认，
  标原登记为待纠正）、`GROW-0008`（24cm/4叶，阶段缺失的第三笔，仍待补）、`GROW-0009`（已撤回）、
  `GROW-0010/0011` + `INSP-0007/0008`（误用 2025 晚稻标准）、`GROW-0012` + `INSP-0009`
  （2026 早稻正确标准，继续可用）。页面「重置演示场景」可回到初始冲突状态。
- 验收测试：`src/__tests__/stage-review.test.ts`（领域 + 服务 20 例）、
  `stage-review-view.test.ts`（组件走查 2 例）、`stage-review-compat.test.ts`（导入出口 4 例）、
  `app-routing.test.ts`（路由与入口接线 2 例）。

## 约定

- 所有模块共享 `frontend/src/views/WorkbenchView.vue|tsx`，读写统一走
  `frontend/src/api/local-service.ts`。
- 字段、状态、动作与流转目标集中在 `frontend/src/data/modules.ts`；示例数据在
  `frontend/src/data/seed.ts`。
- 状态流转由 `local-service.ts` 统一落盘，模块级字段校验和动作规则在
  `frontend/src/domain/<模块>.ts`，共享页面不写业务判断。
- 想回到初始数据：清掉浏览器里 `field-patrol:entries` 这一项，或调用 `resetModule(模块)`。

## 工作台使用

移动入口 /desk/index.html。使用 HTTPS 或 localhost 首次在线打开。草稿存于 localStorage，确认的日志存于 IndexedDB。支持定位、离线重开及 JSON 导出，数据按设备及站点保留。
