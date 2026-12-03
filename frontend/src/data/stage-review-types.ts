/**
 * 阶段复核工作流持久化文档类型。
 * 工作流制品（复核结论、确认台账、新评估、撤销记录、待重评任务）
 * 统一保存在 localStorage 的 field-patrol:stage-review:v1 键下；
 * 来源数据仍在 field-patrol:entries 的 growth / inspection 模块中。
 */
import type {
  AdoptionRevocation,
  GrowthAssessment,
  ReassessmentTask,
  ReviewEvidence,
  StageReviewConclusion,
} from '@/domain/stage_review'

export interface ConfirmationEvent {
  at: string
  type: 'click-confirm' | 'disconnect' | 'retry' | 'receipt' | 'reopen-recover' | string
  detail: string
}

/** 评分确认台账：以 requestId 为幂等键，断线重开后据此辨认哪次评分已完成。 */
export interface ScoreConfirmation {
  requestId: string
  targetType: 'inspection' | 'assessment' | string
  targetId: number | string
  targetCode?: string
  score?: string
  stage?: string
  standardId?: string
  state: 'requested' | 'confirmed' | 'failed' | string
  receiptNo: string | null
  operator?: string
  device?: string
  requestedAt: string
  updatedAt: string
  attempts: number
  events: ConfirmationEvent[]
}

export interface StageReviewDoc {
  version: number
  /** 已出具的阶段复核结论（追加保留，可追溯历次判定） */
  reviews: StageReviewConclusion[]
  /** 现场复核签认证据 */
  evidences: ReviewEvidence[]
  /** 评分确认 / 回执台账 */
  confirmations: ScoreConfirmation[]
  /** 阶段纠正办理记录（与结论中的 corrections 对应，落盘留存） */
  corrections: Array<{
    id: string
    reviewId: string
    inspectionId: string
    inspectionCode: string
    fromStage: string
    toStage: string
    status: string
    signedBy: string
    handledAt: string
    branch: string
  }>
  /** 关联结论后出具的新评估（含株高叶数快照与原评分追溯链） */
  assessments: GrowthAssessment[]
  /** 历史评分采用资格撤销记录 */
  revocations: AdoptionRevocation[]
  /** 同批受影响样点的待重评任务 */
  tasks: ReassessmentTask[]
  seq: {
    review: number
    assessment: number
    task: number
    correction: number
    revocation: number
    receipt: number
  }
}
