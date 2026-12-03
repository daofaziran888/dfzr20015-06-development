/**
 * 阶段复核工作流的初始场景种子。
 *
 * 场景：PLOT-A01 / 2026早稻（同地块同茬）
 * - GROW-0006（32cm/5叶，样点 SP-A01-T1）被原巡检 INSP-0006 登记为「拔节期」，
 *   按拔节标准只得「差」；巡检员已在手机上发起评分确认，点击后断线，
 *   确认台账里只有请求记录、没有回执。
 * - 第二位巡田员周敏迟到的 GROW-0007（31cm/5叶，SP-A01-T2，登记「分蘖期」）
 *   带有复核员陈岚的签认，核认现场其实仍为分蘖期，并把 INSP-0006 的阶段登记标为待纠正。
 * - GROW-0008（24cm/4叶，SP-A01-T3）阶段字段缺失，是「第三笔」，始终待补。
 * - GROW-0009 已撤回，仅保留来源可查。
 * - GROW-0010/0011 + INSP-0007/0008 误用 2025晚稻旧标准包，构成跨茬标准冲突；
 *   GROW-0012 + INSP-0009 使用 2026早稻正确标准且已确认，应继续可用。
 */
import type { ReviewEvidence } from '@/domain/stage_review'
import type { ScoreConfirmation, StageReviewDoc } from './stage-review-types'

export const STAGE_REVIEW_DOC_KEY = 'field-patrol:stage-review:v1'

/** 评分确认台账记录（工作流文档的一部分）。 */
export type { ScoreConfirmation, StageReviewDoc }

export const SCENARIO_REQUEST_ID = 'CONF-INSP-0006-BAJIE-20260812'

export const STAGE_REVIEW_EVIDENCE_SEED: ReviewEvidence[] = [
  {
    id: 'EV-20260814-T2',
    code: 'EV-0002',
    growthId: 7,
    growthCode: 'GROW-0007',
    samplePoint: 'SP-A01-T2',
    plotId: 'PLOT-A01',
    batch: '2026早稻',
    assertedStage: '分蘖期',
    inspector: '周敏（第二位巡田员）',
    signedBy: '陈岚（复核员）',
    signedAt: '2026-08-14 10:20:00',
    signOff: '复核签认',
    note: '迟到的分蘖期证据：现场核认仍为分蘖期（31cm/5叶），原 INSP-0006 的拔节登记应纠正为分蘖期',
    targetInspectionId: 6,
    metrics: { heightCm: 31, leafCount: 5 },
  },
]

export const STAGE_REVIEW_CONFIRMATIONS_SEED: ScoreConfirmation[] = [
  {
    requestId: SCENARIO_REQUEST_ID,
    targetType: 'inspection',
    targetId: 6,
    targetCode: 'INSP-0006',
    score: '差',
    stage: '拔节期',
    standardId: 'STD-RICE-2026-EARLY',
    state: 'requested',
    receiptNo: null,
    operator: '张三（巡检员）',
    device: '手机-田间端',
    requestedAt: '2026-08-12 16:42:00',
    updatedAt: '2026-08-12 16:43:05',
    attempts: 1,
    events: [
      { at: '2026-08-12 16:42:00', type: 'click-confirm', detail: '巡检员在手机上点击「拔节期评分确认」' },
      { at: '2026-08-12 16:43:05', type: 'disconnect', detail: '确认后网络中断，手机未拿到回执（无有效结果）' },
    ],
  },
]

export function createStageReviewDocSeed(): StageReviewDoc {
  return {
    version: 1,
    reviews: [],
    evidences: STAGE_REVIEW_EVIDENCE_SEED.map((item) => ({ ...item })),
    confirmations: STAGE_REVIEW_CONFIRMATIONS_SEED.map((item) => ({
      ...item,
      events: item.events.map((event) => ({ ...event })),
    })),
    corrections: [],
    assessments: [],
    revocations: [],
    tasks: [],
    seq: { review: 0, assessment: 0, task: 0, correction: 0, revocation: 0, receipt: 0 },
  }
}
