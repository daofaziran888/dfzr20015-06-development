/**
 * 阶段复核领域逻辑（纯函数，不依赖存储 / DOM）
 *
 * 业务目标：回到同一片秧田时，把「生长监测的株高、叶片数」与
 * 「巡检员登记的作物阶段」对应起来，出具阶段复核结论。
 *
 * 硬性规则（与验收场景一一对应）：
 * 1. 只有同地块、同茬的测量才能进入同一次复核（scope = 地块编号 + 作物茬次）。
 * 2. 已撤回的测量只保留来源可查，不参与结论计算，也不得改写任何有效结论。
 * 3. 阶段缺失的测量一律显示「待确认」，不得借用同地块另一笔的阶段自动合格。
 * 4. 复核结论关联长势评定时，必须快照具体使用的株高 / 叶片数。
 * 5. 纠正获复核签认且原评分已有有效回执（已确认）→ 出具新评估并追到原评分；
 *    旧确认请求没有有效结果时 → 仍可继续办理「待纠正」阶段。
 * 6. 复核证实历史巡检使用了另一茬评分标准 → 可单独撤销该历史评分采用资格，
 *    并为同一批受影响样点生成「待重评」；正确标准且已确认的记录继续可用。
 */

// ---------------------------------------------------------------------------
// 基础常量与类型
// ---------------------------------------------------------------------------

export const STAGE_REVIEW_MODULE = 'stage_review'

export const STAGE_NAMES = ['苗期', '分蘖期', '拔节期', '抽穗期', '灌浆期', '成熟期'] as const
export type StageName = (typeof STAGE_NAMES)[number]

export const SCORE_LEVELS = ['优', '良', '一般', '差'] as const
export type ScoreLevel = (typeof SCORE_LEVELS)[number]

/** 复核结论口径 */
export const VERDICT = {
  CONSISTENT: '阶段一致',
  CORRECTED: '阶段纠正',
  PENDING_SUPPLEMENT: '有待补阶段',
} as const
export type ReviewVerdict = (typeof VERDICT)[keyof typeof VERDICT]

/** 单笔测量在复核中的状态 */
export const ITEM_STATE = {
  WITHDRAWN: 'withdrawn-source',
  MISSING_STAGE: 'stage-missing',
  CONSISTENT: 'consistent',
  MISMATCH: 'stage-mismatch',
} as const
export type MeasurementReviewState = (typeof ITEM_STATE)[keyof typeof ITEM_STATE]

export const ITEM_STATE_TEXT: Record<MeasurementReviewState, string> = {
  [ITEM_STATE.WITHDRAWN]: '已撤回·来源可查',
  [ITEM_STATE.MISSING_STAGE]: '待确认·阶段缺失',
  [ITEM_STATE.CONSISTENT]: '阶段对应一致',
  [ITEM_STATE.MISMATCH]: '登记阶段与指标不符',
}

export const CORRECTION_STATUS = {
  PENDING: '待纠正',
  RESOLVED: '已纠正',
} as const
export type CorrectionStatus = (typeof CORRECTION_STATUS)[keyof typeof CORRECTION_STATUS]

export const REEVAL_TASK_STATUS = {
  PENDING: '待重评',
  DONE: '已重评',
} as const
export type ReevaluationTaskStatus = (typeof REEVAL_TASK_STATUS)[keyof typeof REEVAL_TASK_STATUS]

export const ADOPTION_STATUS = {
  VALID: '有效',
  REVOKED: '已撤销',
} as const
export type AdoptionStatus = (typeof ADOPTION_STATUS)[keyof typeof ADOPTION_STATUS]

export const CONFIRM_STATE = {
  REQUESTED: 'requested', // 已发起，尚未拿到有效回执（断线 / 未送达）
  CONFIRMED: 'confirmed', // 已有有效结果与回执
  FAILED: 'failed', // 明确失败
} as const
export type ConfirmationState = (typeof CONFIRM_STATE)[keyof typeof CONFIRM_STATE]

/** 地块 + 茬次构成的复核范围 */
export interface PlotBatchScope {
  plotId: string
  batch: string
}

export function scopeKey(plotId: string, batch: string): string {
  return `${(plotId || '未标注地块').trim()}||${(batch || '未标注茬次').trim()}`
}

export function parseScopeKey(key: string): PlotBatchScope {
  const [plotId, batch] = key.split('||')
  return { plotId: plotId ?? '', batch: batch ?? '' }
}

/** 评分标准：按作物 / 茬次 / 阶段给出株高区间与叶片期望 */
export interface StageBand {
  min: number
  max: number
  leafExpectation: number
}

export interface ScoringStandard {
  id: string
  name: string
  crop: string
  batch: string
  batchLabel: string
  bands: Record<StageName, StageBand>
}

/**
 * 2026 早稻（头茬）现行评分标准 —— 阈值与 services/business-rules.ts 保持一致。
 */
export const CURRENT_RICE_STANDARD: ScoringStandard = {
  id: 'STD-RICE-2026-EARLY',
  name: '水稻 2026 早稻长势评分标准',
  crop: '水稻-南粳46',
  batch: '2026早稻',
  batchLabel: '2026年早稻（头茬）',
  bands: {
    苗期: { min: 0, max: 15, leafExpectation: 4 },
    分蘖期: { min: 15, max: 35, leafExpectation: 4 },
    拔节期: { min: 35, max: 80, leafExpectation: 8 },
    抽穗期: { min: 80, max: 110, leafExpectation: 8 },
    灌浆期: { min: 90, max: 120, leafExpectation: 8 },
    成熟期: { min: 90, max: 125, leafExpectation: 8 },
  },
}

/**
 * 上一茬（2025 晚稻）评分标准包 —— 阈值更宽、叶片期望更低。
 * 历史巡检若误用该标准，同一组株高叶数会得到偏高的评分，正是跨茬冲突来源。
 */
export const LEGACY_LATE_RICE_STANDARD: ScoringStandard = {
  id: 'STD-RICE-2025-LATE',
  name: '水稻 2025 晚稻长势评分标准（旧茬标准包）',
  crop: '水稻-南粳46',
  batch: '2025晚稻',
  batchLabel: '2025年晚稻（上一茬）',
  bands: {
    苗期: { min: 0, max: 12, leafExpectation: 3 },
    分蘖期: { min: 12, max: 30, leafExpectation: 3 },
    拔节期: { min: 30, max: 60, leafExpectation: 6 },
    抽穗期: { min: 60, max: 95, leafExpectation: 6 },
    灌浆期: { min: 85, max: 115, leafExpectation: 6 },
    成熟期: { min: 85, max: 120, leafExpectation: 6 },
  },
}

export const SCORING_STANDARDS: ScoringStandard[] = [
  CURRENT_RICE_STANDARD,
  LEGACY_LATE_RICE_STANDARD,
]

export function getScoringStandard(id?: string | null): ScoringStandard {
  if (!id) return CURRENT_RICE_STANDARD
  return SCORING_STANDARDS.find((item) => item.id === id) ?? CURRENT_RICE_STANDARD
}

export function isStageName(value: string | null | undefined): value is StageName {
  return !!value && (STAGE_NAMES as readonly string[]).includes(value.trim())
}

// ---------------------------------------------------------------------------
// 输入归一化（兼容 EntryRow 与纯夹具）
// ---------------------------------------------------------------------------

export interface MeasurementInput {
  id: number | string
  code: string // 登记编号 GROW-xxxx
  samplePoint: string // 样点编号
  plotId: string // 地块编号
  batch: string // 作物茬次
  stage: string | null // 登记阶段；空串 / 缺失 => null（阶段缺失）
  heightCm: number
  leafCount: number
  date: string
  status: string // 记录状态：草稿 / 待确认 / 已确认 / 已撤回
  owner: string
  note: string
  raw?: Record<string, string | number | boolean>
}

export interface InspectionScoreInput {
  id: number | string
  code: string // 登记编号 INSP-xxxx
  plotId: string
  batch: string
  samplePoint: string
  stage: string // 巡检登记的作物阶段
  score: string // 长势评分
  standardId: string // 使用的评分标准
  standardBatch: string // 评分标准所属茬次
  status: string
  registrationStageStatus: string // 阶段登记状态：正常 / 待纠正 …
  adoptionStatus: AdoptionStatus | string
  owner: string
  date: string
  note: string
}

export interface ReviewEvidence {
  id: string
  code?: string
  growthId?: number | string
  growthCode?: string
  samplePoint?: string
  plotId: string
  batch: string
  assertedStage: string // 签认核认的阶段
  inspector?: string // 巡田员
  signedBy: string // 复核签认人
  signedAt: string
  signOff: string // 签认结论，如「复核签认」
  note?: string
  targetInspectionId?: number | string // 该证据要求纠正的原巡检评分
  metrics?: { heightCm: number; leafCount: number }
}

export interface ConfirmationLike {
  requestId: string
  targetType: 'inspection' | 'assessment' | string
  targetId: number | string
  targetCode?: string
  state: ConfirmationState | string
  receiptNo: string | null
  score?: string
  stage?: string
}

function text(value: unknown): string {
  return value === null || value === undefined ? '' : String(value).trim()
}

function numberOrNull(value: unknown): number | null {
  const n = parseFloat(text(value))
  return Number.isFinite(n) ? n : null
}

/** 把生长监测 EntryRow 归一化为复核测量输入；阶段字段缺失保持 null，绝不猜测。 */
export function parseMeasurement(row: Record<string, unknown>): MeasurementInput | null {
  const height = numberOrNull(row['株高厘米'])
  const leaves = parseInt(text(row['叶片数量']), 10)
  if (height === null || Number.isNaN(leaves)) return null
  return {
    id: (row.id as number | string) ?? '',
    code: text(row['登记编号']),
    samplePoint: text(row['样点编号']),
    plotId: text(row['地块编号']),
    batch: text(row['作物茬次']),
    stage: text(row['登记阶段']) || null,
    heightCm: height,
    leafCount: leaves,
    date: text(row['测量日期']),
    status: text(row['status']),
    owner: text(row['负责人']),
    note: text(row['备注说明']),
    raw: row as MeasurementInput['raw'],
  }
}

/** 把田间巡检 EntryRow 归一化为评分输入。 */
export function parseInspection(row: Record<string, unknown>): InspectionScoreInput {
  return {
    id: (row.id as number | string) ?? '',
    code: text(row['登记编号']),
    plotId: text(row['地块编号']),
    batch: text(row['作物茬次']),
    samplePoint: text(row['样点编号']),
    stage: text(row['作物阶段']),
    score: text(row['长势评分']),
    standardId: text(row['评分标准']) || CURRENT_RICE_STANDARD.id,
    standardBatch: text(row['评分标准茬次']) || text(row['作物茬次']),
    status: text(row['status']),
    registrationStageStatus: text(row['阶段登记状态']) || '已核对',
    adoptionStatus: (text(row['采用资格']) || ADOPTION_STATUS.VALID) as AdoptionStatus,
    owner: text(row['负责人']),
    date: text(row['巡检日期']),
    note: text(row['备注说明']),
  }
}

export function isWithdrawnMeasurement(m: Pick<MeasurementInput, 'status'>): boolean {
  return m.status === '已撤回'
}

export function isStageMissing(m: Pick<MeasurementInput, 'stage'>): boolean {
  return !m.stage
}

/** 复核范围不一致错误：跨地块 / 跨茬的数据不允许进入同一次复核。 */
export class StageReviewScopeError extends Error {
  code = 'STAGE_REVIEW_SCOPE_MISMATCH'
  constructor(message: string) {
    super(message)
    this.name = 'StageReviewScopeError'
  }
}

export function assertSameScope(scope: PlotBatchScope, items: Array<{ plotId: string; batch: string }>, label = '测量'): void {
  const bad = items.find((item) => item.plotId !== scope.plotId || item.batch !== scope.batch)
  if (bad) {
    throw new StageReviewScopeError(
      `${label}存在非同地块或非同茬数据（${bad.plotId || '未标注地块'} / ${bad.batch || '未标注茬次'}）；只有同地块同茬的测量才能进入一次复核`,
    )
  }
}

// ---------------------------------------------------------------------------
// 评分标准计算
// ---------------------------------------------------------------------------

const SCORE_RANK: Record<ScoreLevel, number> = { 差: 0, 一般: 1, 良: 2, 优: 3 }

export interface StandardScore {
  score: ScoreLevel
  stage: StageName
  standardId: string
  standardName: string
  heightRatio: number
  band: StageBand
  heightCm: number
  leafCount: number
  reasons: string[]
}

/**
 * 按指定评分标准计算长势等级。规则与 evaluateGrowthVigor 同构，
 * 但阈值来自标准对象，因此可以显式比较「错误阶段 / 另一茬标准」的差异。
 */
export function scoreWithStandard(
  heightCm: number,
  leafCount: number,
  stage: string,
  standard: ScoringStandard = CURRENT_RICE_STANDARD,
): StandardScore {
  const stageName: StageName = isStageName(stage) ? stage : '拔节期'
  const band = standard.bands[stageName] ?? { min: 0, max: 999, leafExpectation: 4 }
  const ratio = band.max > 0 ? heightCm / band.max : 1
  const reasons: string[] = []

  let score: ScoreLevel
  if (ratio >= 0.9 && leafCount >= band.leafExpectation + 2) {
    score = '优'
    reasons.push(`株高 ${heightCm}cm 达到 ${stageName}区间上限 ${band.max}cm 的 90%，叶片 ${leafCount} 片不少于期望 ${band.leafExpectation + 2} 片`)
  } else if (ratio >= 0.75 && leafCount >= band.leafExpectation) {
    score = '良'
    reasons.push(`株高 ${heightCm}cm 位于 ${stageName}区间 ${band.min}-${band.max}cm 的 75% 以上，叶片 ${leafCount} 片达到期望 ${band.leafExpectation} 片`)
  } else if (ratio >= 0.5) {
    score = '一般'
    reasons.push(`株高 ${heightCm}cm 达到 ${stageName}区间上限的 50%，但叶片数或高度未达「良」门槛`)
  } else {
    score = '差'
    reasons.push(`株高 ${heightCm}cm 低于 ${stageName}区间 ${band.min}-${band.max}cm 的 50%，按${stageName}标准长势偏弱`)
  }

  return {
    score,
    stage: stageName,
    standardId: standard.id,
    standardName: standard.name,
    heightRatio: Math.round(ratio * 1000) / 1000,
    band,
    heightCm,
    leafCount,
    reasons,
  }
}

/** 兼容别名：按阶段评估长势 */
export const evaluateStageScore = scoreWithStandard

/** 判断指标是否落在某阶段标准区间内 */
export function bandFit(
  heightCm: number,
  leafCount: number,
  stage: StageName,
  standard: ScoringStandard = CURRENT_RICE_STANDARD,
): { heightInBand: boolean; leafMeetsExpectation: boolean; fit: boolean } {
  const band = standard.bands[stage]
  const heightInBand = heightCm >= band.min && heightCm <= band.max
  const leafMeetsExpectation = leafCount >= band.leafExpectation
  return { heightInBand, leafMeetsExpectation, fit: heightInBand && leafMeetsExpectation }
}

export interface StageInference {
  stage: StageName | null
  candidates: StageName[]
  bestScore: StandardScore | null
}

/** 仅依据株高 / 叶片数推断数据最支持的阶段（不使用任何登记阶段，避免借用）。 */
export function inferStageFromMetrics(
  heightCm: number,
  leafCount: number,
  standard: ScoringStandard = CURRENT_RICE_STANDARD,
): StageInference {
  const candidates = STAGE_NAMES.filter((stage) => {
    const band = standard.bands[stage]
    return heightCm >= band.min && heightCm <= band.max
  })
  if (candidates.length === 0) {
    return { stage: null, candidates: [], bestScore: null }
  }
  let bestStage = candidates[0]
  let best = scoreWithStandard(heightCm, leafCount, bestStage, standard)
  for (const stage of candidates.slice(1)) {
    const result = scoreWithStandard(heightCm, leafCount, stage, standard)
    if (SCORE_RANK[result.score] > SCORE_RANK[best.score]) {
      bestStage = stage
      best = result
    }
  }
  return { stage: bestStage, candidates, bestScore: best }
}

/** 兼容别名 */
export const determineStageFromMetrics = inferStageFromMetrics

// ---------------------------------------------------------------------------
// 单笔测量复核
// ---------------------------------------------------------------------------

export interface MeasurementReview {
  measurementId: string
  code: string
  samplePoint: string
  plotId: string
  batch: string
  date: string
  owner: string
  heightCm: number
  leafCount: number
  registeredStage: string | null
  rowStatus: string
  state: MeasurementReviewState
  stateText: string
  entersConclusion: boolean
  sourceTraceable: true
  withdrawn: boolean
  fitRegistered: boolean | null
  inferredStage: StageName | null
  scoreUnderRegistered: StandardScore | null
  scoreUnderDetermined: StandardScore | null
  usedInputs: { heightCm: number; leafCount: number }
  reason: string
}

export function reviewMeasurement(
  m: MeasurementInput,
  standard: ScoringStandard = CURRENT_RICE_STANDARD,
  determinedStage?: StageName | null,
): MeasurementReview {
  const usedInputs = { heightCm: m.heightCm, leafCount: m.leafCount }
  const base = {
    measurementId: String(m.id),
    code: m.code,
    samplePoint: m.samplePoint,
    plotId: m.plotId,
    batch: m.batch,
    date: m.date,
    owner: m.owner,
    heightCm: m.heightCm,
    leafCount: m.leafCount,
    usedInputs,
    sourceTraceable: true as const,
  }

  // 规则 2：已撤回测量不参与结论，但来源始终可查。
  if (isWithdrawnMeasurement(m)) {
    return {
      ...base,
      registeredStage: m.stage,
      rowStatus: m.status,
      state: ITEM_STATE.WITHDRAWN,
      stateText: ITEM_STATE_TEXT[ITEM_STATE.WITHDRAWN],
      entersConclusion: false,
      withdrawn: true,
      fitRegistered: null,
      inferredStage: null,
      scoreUnderRegistered: null,
      scoreUnderDetermined: null,
      reason: '测量已撤回：不得改写任何有效复核结论；原始来源仍可由现场人员查询',
    }
  }

  // 规则 3：阶段缺失 → 待确认，不借用同地块其他笔阶段。
  if (isStageMissing(m)) {
    const inferred = inferStageFromMetrics(m.heightCm, m.leafCount, standard)
    return {
      ...base,
      registeredStage: null,
      rowStatus: m.status,
      state: ITEM_STATE.MISSING_STAGE,
      stateText: ITEM_STATE_TEXT[ITEM_STATE.MISSING_STAGE],
      entersConclusion: false,
      withdrawn: false,
      fitRegistered: null,
      inferredStage: inferred.stage,
      scoreUnderRegistered: null,
      scoreUnderDetermined: null,
      reason: '登记阶段缺失，须由现场补登后再复核；不能借用同地块另一笔的阶段自动合格',
    }
  }

  const registered = m.stage as StageName
  const fit = bandFit(m.heightCm, m.leafCount, registered, standard)
  const scoreUnderRegistered = scoreWithStandard(m.heightCm, m.leafCount, registered, standard)
  const inferred = inferStageFromMetrics(m.heightCm, m.leafCount, standard)
  const targetStage = (determinedStage ?? inferred.stage) as StageName | null
  const scoreUnderDetermined = targetStage
    ? scoreWithStandard(m.heightCm, m.leafCount, targetStage, standard)
    : null

  const mismatch = !fit.fit
  return {
    ...base,
    registeredStage: m.stage,
    rowStatus: m.status,
    state: mismatch ? ITEM_STATE.MISMATCH : ITEM_STATE.CONSISTENT,
    stateText: mismatch ? ITEM_STATE_TEXT[ITEM_STATE.MISMATCH] : ITEM_STATE_TEXT[ITEM_STATE.CONSISTENT],
    entersConclusion: true,
    withdrawn: false,
    fitRegistered: fit.fit,
    inferredStage: inferred.stage,
    scoreUnderRegistered,
    scoreUnderDetermined,
    reason: mismatch
      ? `株高 ${m.heightCm}cm、叶片 ${m.leafCount} 片与登记阶段「${m.stage}」的标准区间不对应`
      : `株高 ${m.heightCm}cm、叶片 ${m.leafCount} 片与「${m.stage}」标准对应`,
  }
}

// ---------------------------------------------------------------------------
// 复核结论 / 纠正 / 冲突 / 跨茬发现
// ---------------------------------------------------------------------------

export interface ReviewInputSnapshot {
  measurementId: string
  code: string
  samplePoint: string
  stage: string | null
  heightCm: number
  leafCount: number
  date: string
  source: string
}

export interface Correction {
  inspectionId: string
  inspectionCode: string
  samplePoint: string
  fromStage: string
  toStage: StageName
  status: CorrectionStatus
  signedBy: string
  evidenceId: string
  sourceMeasurementId: string | null
  sourceMeasurementCode: string | null
  reason: string
}

export interface ConflictResolution {
  inspectionId: string
  inspectionCode: string
  correctionSigned: boolean
  confirmationState: ConfirmationState | 'none'
  originalHasValidReceipt: boolean
  branch: 'traced-new-assessment' | 'continue-pending-correction' | 'need-signoff'
  message: string
}

export interface CrossBatchFinding {
  inspectionId: string
  inspectionCode: string
  samplePoint: string
  score: string
  status: string
  standardId: string
  standardName: string
  standardBatch: string
  scopeBatch: string
  usesOtherBatchStandard: boolean
  scoreUnderScopeStandard: StandardScore | null
  cohortSamplePoints: string[]
  cohortInspectionIds: string[]
}

export interface StageReviewConclusion {
  id: string
  scope: PlotBatchScope
  createdAt: string
  verdict: ReviewVerdict
  determinedStage: StageName | null
  signedBy: string | null
  signedAt: string | null
  evidenceIds: string[]
  items: MeasurementReview[]
  inputSnapshots: ReviewInputSnapshot[]
  corrections: Correction[]
  conflicts: ConflictResolution[]
  crossBatchFindings: CrossBatchFinding[]
  missingStageCount: number
  withdrawnCount: number
  summary: string
}

export interface BuildReviewInput {
  id?: string
  createdAt?: string
  scope: PlotBatchScope
  measurements: MeasurementInput[]
  inspections?: InspectionScoreInput[]
  evidences?: ReviewEvidence[]
  confirmations?: ConfirmationLike[]
  /** 显式指定需要纠正的原巡检 id；缺省时取签认证据上的 targetInspectionId */
  targetInspectionIds?: Array<number | string>
  /** 本次复核的签认人（若证据本身已带签认，也视为获签） */
  signOff?: { signedBy: string; signedAt?: string; note?: string } | null
  standard?: ScoringStandard
}

/** 冲突分支判定（规则 5 的纯逻辑）。 */
export function resolveScoreConflict(args: {
  correctionSigned: boolean
  confirmation?: ConfirmationLike | null
}): Omit<ConflictResolution, 'inspectionId' | 'inspectionCode'> {
  const { correctionSigned, confirmation } = args
  if (!correctionSigned) {
    return {
      correctionSigned: false,
      confirmationState: 'none',
      originalHasValidReceipt: false,
      branch: 'need-signoff',
      message: '阶段纠正缺少复核签认，暂不能出具新评估',
    }
  }
  const hasReceipt = !!confirmation && confirmation.state === CONFIRM_STATE.CONFIRMED && !!confirmation.receiptNo
  if (hasReceipt && confirmation) {
    return {
      correctionSigned: true,
      confirmationState: CONFIRM_STATE.CONFIRMED,
      originalHasValidReceipt: true,
      branch: 'traced-new-assessment',
      message: `原评分确认已有有效回执 ${confirmation.receiptNo ?? ''}，应按纠正阶段出具新评估并追到原评分`,
    }
  }
  return {
    correctionSigned: true,
    confirmationState: (confirmation?.state as ConfirmationState) ?? 'none',
    originalHasValidReceipt: false,
    branch: 'continue-pending-correction',
    message: '旧确认请求没有有效结果（断线 / 未回执），不阻塞办理待纠正的阶段',
  }
}

function pickDeterminedStage(
  measurements: MeasurementInput[],
  evidences: ReviewEvidence[],
  standard: ScoringStandard,
): StageName | null {
  // 迟到但带复核签认的证据，其核认阶段优先（现场结论以签认为准）。
  const signedAsserted = evidences
    .filter((e) => e.signedBy && isStageName(e.assertedStage))
    .sort((a, b) => (a.signedAt || '').localeCompare(b.signedAt || ''))
  if (signedAsserted.length > 0) {
    return signedAsserted[signedAsserted.length - 1].assertedStage as StageName
  }
  const votes = new Map<StageName, number>()
  for (const m of measurements) {
    if (isWithdrawnMeasurement(m) || isStageMissing(m)) continue
    const inferred = inferStageFromMetrics(m.heightCm, m.leafCount, standard).stage
    if (inferred) votes.set(inferred, (votes.get(inferred) ?? 0) + 1)
  }
  let best: StageName | null = null
  let bestCount = 0
  for (const [stage, count] of votes) {
    if (count > bestCount) {
      best = stage
      bestCount = count
    }
  }
  return best
}

/**
 * 出具阶段复核结论（纯计算）。
 * 范围不一致直接抛 StageReviewScopeError； withdrawn / missing 项只展示不入围。
 */
export function buildStageReview(input: BuildReviewInput): StageReviewConclusion {
  const standard = input.standard ?? CURRENT_RICE_STANDARD
  const measurements = input.measurements ?? []
  const inspections = input.inspections ?? []
  const evidences = input.evidences ?? []
  const confirmations = input.confirmations ?? []

  assertSameScope(input.scope, measurements, '生长监测测量')
  assertSameScope(input.scope, inspections, '巡检评分')
  assertSameScope(input.scope, evidences, '复核证据')

  const signer = input.signOff?.signedBy?.trim() || evidences.find((e) => e.signedBy)?.signedBy || null
  const signedAt = input.signOff?.signedAt || evidences.filter((e) => e.signedAt).map((e) => e.signedAt).sort().pop() || null
  const correctionSigned = !!signer

  const determinedStage = pickDeterminedStage(measurements, evidences, standard)

  const items = measurements.map((m) => reviewMeasurement(m, standard, determinedStage))
  const entering = items.filter((item) => item.entersConclusion)
  const inputSnapshots: ReviewInputSnapshot[] = entering.map((item) => ({
    measurementId: item.measurementId,
    code: item.code,
    samplePoint: item.samplePoint,
    stage: item.registeredStage,
    heightCm: item.heightCm,
    leafCount: item.leafCount,
    date: item.date,
    source: item.code || `测量#${item.measurementId}`,
  }))

  const missingStageCount = items.filter((i) => i.state === ITEM_STATE.MISSING_STAGE).length
  const withdrawnCount = items.filter((i) => i.state === ITEM_STATE.WITHDRAWN).length

  // 纠正目标：显式传入 + 签认证据携带的 targetInspectionId。
  const targetIds = new Set<string>([
    ...(input.targetInspectionIds ?? []).map(String),
    ...evidences.map((e) => (e.targetInspectionId != null ? String(e.targetInspectionId) : '')),
  ].filter(Boolean))

  const corrections: Correction[] = []
  const conflicts: ConflictResolution[] = []
  if (determinedStage) {
    for (const inspection of inspections) {
      if (targetIds.size > 0 && !targetIds.has(String(inspection.id))) continue
      if (!isStageName(inspection.stage) || inspection.stage === determinedStage) continue
      const sampleMeasurement = measurements.find(
        (m) => m.samplePoint && inspection.samplePoint && m.samplePoint === inspection.samplePoint && !isWithdrawnMeasurement(m),
      )
      const evidence =
        evidences.find((e) => e.targetInspectionId != null && String(e.targetInspectionId) === String(inspection.id)) ??
        evidences.find((e) => e.samplePoint && inspection.samplePoint && e.samplePoint === inspection.samplePoint) ??
        evidences[0]
      const confirmation = confirmations
        .filter((c) => c.targetType === 'inspection' && String(c.targetId) === String(inspection.id))
        .sort((a, b) => (b.receiptNo ? 1 : 0) - (a.receiptNo ? 1 : 0))[0] ?? null
      const resolution = resolveScoreConflict({ correctionSigned, confirmation })
      corrections.push({
        inspectionId: String(inspection.id),
        inspectionCode: inspection.code,
        samplePoint: inspection.samplePoint,
        fromStage: inspection.stage,
        toStage: determinedStage,
        status: CORRECTION_STATUS.PENDING,
        // 纠正以「带复核签认的证据」上的签认人为准；没有证据签认时才用本次结论签认人。
        signedBy: evidence?.signedBy || signer || '',
        evidenceId: evidence?.id ?? '',
        sourceMeasurementId: sampleMeasurement ? String(sampleMeasurement.id) : null,
        sourceMeasurementCode: sampleMeasurement?.code ?? null,
        reason: `复核签认核认现场实际为「${determinedStage}」，原巡检登记「${inspection.stage}」标记为待纠正`,
      })
      conflicts.push({
        inspectionId: String(inspection.id),
        inspectionCode: inspection.code,
        ...resolution,
      })
    }
  }

  // 跨茬评分标准核查：标准所属茬次与复核范围茬次不一致即命中。
  const crossBatchFindings: CrossBatchFinding[] = inspections.map((inspection) => {
    const usesOther = !!inspection.standardBatch && inspection.standardBatch !== input.scope.batch
    const standardUsed = getScoringStandard(inspection.standardId)
    const linkedMeasurement = measurements.find(
      (m) => m.samplePoint && inspection.samplePoint && m.samplePoint === inspection.samplePoint,
    )
    const scoreUnderScopeStandard = linkedMeasurement
      ? scoreWithStandard(linkedMeasurement.heightCm, linkedMeasurement.leafCount, inspection.stage, standard)
      : null
    const cohort = inspections.filter((other) => other.standardId === inspection.standardId || (other.standardBatch && other.standardBatch === inspection.standardBatch))
    return {
      inspectionId: String(inspection.id),
      inspectionCode: inspection.code,
      samplePoint: inspection.samplePoint,
      score: inspection.score,
      status: inspection.status,
      standardId: inspection.standardId || standardUsed.id,
      standardName: standardUsed.name,
      standardBatch: inspection.standardBatch,
      scopeBatch: input.scope.batch,
      usesOtherBatchStandard: usesOther,
      scoreUnderScopeStandard,
      cohortSamplePoints: cohort.map((c) => c.samplePoint).filter(Boolean),
      cohortInspectionIds: cohort.map((c) => String(c.id)),
    }
  }).filter((finding) => finding.usesOtherBatchStandard)

  const verdict: ReviewVerdict =
    corrections.length > 0 ? VERDICT.CORRECTED : missingStageCount > 0 ? VERDICT.PENDING_SUPPLEMENT : VERDICT.CONSISTENT

  const usedHeightLeaves = inputSnapshots
    .map((s) => `${s.code || s.measurementId}（${s.heightCm}cm/${s.leafCount}叶）`)
    .join('、')
  const summaryParts = [
    `复核范围 ${input.scope.plotId} / ${input.scope.batch}`,
    `对应阶段结论：${determinedStage ?? '无法判定'}`,
    `纳入计算的株高叶数来源 ${inputSnapshots.length} 笔：${usedHeightLeaves || '无'}`,
  ]
  if (corrections.length) summaryParts.push(`待纠正登记 ${corrections.length} 笔（${corrections.map((c) => c.inspectionCode).join('、')}）`)
  if (crossBatchFindings.length) summaryParts.push(`发现跨茬评分标准 ${crossBatchFindings.length} 笔`)
  if (missingStageCount) summaryParts.push(`阶段缺失待补 ${missingStageCount} 笔（不自动借用阶段）`)
  if (withdrawnCount) summaryParts.push(`已撤回来源 ${withdrawnCount} 笔（仅保留可查）`)

  return {
    id: input.id ?? 'PREVIEW',
    scope: input.scope,
    createdAt: input.createdAt ?? '',
    verdict,
    determinedStage,
    signedBy: signer,
    signedAt,
    evidenceIds: evidences.map((e) => e.id),
    items,
    inputSnapshots,
    corrections,
    conflicts,
    crossBatchFindings,
    missingStageCount,
    withdrawnCount,
    summary: summaryParts.join('；') + '。',
  }
}

// ---------------------------------------------------------------------------
// 新评估 / 待重评任务 / 撤销
// ---------------------------------------------------------------------------

export interface AssessmentInput {
  measurementId: string
  code: string
  samplePoint: string
  heightCm: number
  leafCount: number
}

export interface GrowthAssessment {
  id: string
  code: string
  reviewId: string
  plotId: string
  batch: string
  samplePoint: string
  stageUsed: StageName
  standardId: string
  standardName: string
  score: ScoreLevel
  inputs: AssessmentInput[]
  derivedFromInspectionId: string | null
  derivedFromInspectionCode: string | null
  origin: 'stage-correction' | 'reevaluation'
  status: '待确认' | '已确认'
  operator: string
  createdAt: string
  note: string
}

export interface CreateAssessmentInput {
  id: string
  code: string
  reviewId: string
  scope: PlotBatchScope
  stage: StageName
  standard?: ScoringStandard
  measurements: MeasurementInput[]
  measurementIds: Array<number | string>
  targetInspection?: InspectionScoreInput | null
  origin?: GrowthAssessment['origin']
  operator: string
  createdAt: string
  note?: string
  status?: GrowthAssessment['status']
}

/** 依据复核结论与指定来源测量快照出具新评估（追原评分通过 derivedFrom* 体现）。 */
export function buildAssessment(input: CreateAssessmentInput): GrowthAssessment {
  const standard = input.standard ?? CURRENT_RICE_STANDARD
  const wanted = new Set(input.measurementIds.map(String))
  const sources = input.measurements.filter((m) => wanted.has(String(m.id)) && !isWithdrawnMeasurement(m))
  if (sources.length === 0) {
    throw new Error('没有可用的株高 / 叶片数来源：已撤回或缺失的测量不能用于出具评估')
  }
  // 以第一笔来源的指标落等级；多笔来源全部快照保留，保证可核对用了哪些株高叶数。
  const primary = sources[0]
  const scored = scoreWithStandard(primary.heightCm, primary.leafCount, input.stage, standard)
  return {
    id: input.id,
    code: input.code,
    reviewId: input.reviewId,
    plotId: input.scope.plotId,
    batch: input.scope.batch,
    samplePoint: primary.samplePoint || input.targetInspection?.samplePoint || '',
    stageUsed: input.stage,
    standardId: standard.id,
    standardName: standard.name,
    score: scored.score,
    inputs: sources.map((m) => ({
      measurementId: String(m.id),
      code: m.code,
      samplePoint: m.samplePoint,
      heightCm: m.heightCm,
      leafCount: m.leafCount,
    })),
    derivedFromInspectionId: input.targetInspection ? String(input.targetInspection.id) : null,
    derivedFromInspectionCode: input.targetInspection?.code ?? null,
    origin: input.origin ?? 'stage-correction',
    status: input.status ?? '已确认',
    operator: input.operator,
    createdAt: input.createdAt,
    note:
      input.note ??
      (input.targetInspection
        ? `按复核认定「${input.stage}」与标准 ${standard.id} 重新评定，追到原评分 ${input.targetInspection.code}`
        : `按「${input.stage}」与标准 ${standard.id} 重新评定`),
  }
}

export interface ReassessmentTask {
  id: string
  code: string
  plotId: string
  batch: string
  samplePoint: string
  sourceInspectionId: string
  sourceInspectionCode: string
  measurementId: string | null
  correctStandardId: string
  reason: string
  status: ReevaluationTaskStatus
  createdAt: string
  completedAt?: string
  assessmentId?: string
}

export interface AdoptionRevocation {
  id: string
  code: string
  inspectionId: string
  inspectionCode: string
  samplePoint: string
  operator: string
  reason: string
  revokedAt: string
  affectedTaskIds: string[]
}

/**
 * 为「同一批受影响样点」规划待重评任务：
 * 与被撤销评分共用同一错误评分标准（或同一错误标准茬次）的已登记样点，每点一个任务。
 */
export function planReassessmentTasks(args: {
  taskIdPrefix: (index: number) => string
  createdAt: string
  revokedInspection: InspectionScoreInput
  cohortInspections: InspectionScoreInput[]
  measurements: MeasurementInput[]
  reason?: string
}): ReassessmentTask[] {
  const { revokedInspection, cohortInspections, measurements, taskIdPrefix, createdAt, reason } = args
  return cohortInspections.map((inspection, index) => {
    const linked = measurements.find(
      (m) => m.samplePoint && inspection.samplePoint && m.samplePoint === inspection.samplePoint && !isWithdrawnMeasurement(m),
    )
    return {
      id: taskIdPrefix(index),
      code: taskIdPrefix(index),
      plotId: inspection.plotId,
      batch: inspection.batch,
      samplePoint: inspection.samplePoint,
      sourceInspectionId: String(inspection.id),
      sourceInspectionCode: inspection.code,
      measurementId: linked ? String(linked.id) : null,
      correctStandardId: CURRENT_RICE_STANDARD.id,
      reason: reason ?? `历史评分 ${revokedInspection.code} 被证实误用另一茬评分标准 ${revokedInspection.standardId}，同批样点需按现行标准重评`,
      status: REEVAL_TASK_STATUS.PENDING,
      createdAt,
    }
  })
}

// ---------------------------------------------------------------------------
// 通用模块注册表适配（与 src/domain/<module>.ts 的 validate / actionTarget 同构）
// ---------------------------------------------------------------------------

export const GENERIC_FIELDS = [
  '复核编号', '地块编号', '作物茬次', '样点编号', '登记阶段', '认定阶段',
  '株高叶数依据', '复核结论', '签认人', '当前状态', '备注说明',
]
export const GENERIC_REQUIRED_FIELDS = ['地块编号', '作物茬次', '认定阶段', '复核结论']
export const GENERIC_ACTION_RULES: Record<string, string> = {
  出具复核结论: '已结论',
  签认复核: '复核中',
  撤回复核: '已撤回',
}

/** 通用登记表单校验（专用工作流的强规则在 buildStageReview / 服务层）。 */
export function validate(values: Record<string, string>): string[] {
  return GENERIC_REQUIRED_FIELDS.filter((field) => !values[field]?.trim())
}

export function actionTarget(action: string): string | undefined {
  return GENERIC_ACTION_RULES[action]
}

// ---------------------------------------------------------------------------
// 业务动词别名（便于不同调用方按需求语言引用同一套规则）
// ---------------------------------------------------------------------------

/** 出具阶段复核结论（纯计算） */
export const reviewStage = buildStageReview
export const createStageReview = buildStageReview
export const conductStageReview = buildStageReview
/** 依据株高叶数判定阶段 */
export const determineStage = inferStageFromMetrics
export const judgeStageFromMetrics = inferStageFromMetrics
/** 按标准评估长势 */
export const assessStage = scoreWithStandard
export const evaluateStageScoreWithStandard = scoreWithStandard
/** 规划同批样点待重评任务 */
export const generateReassessmentTasks = planReassessmentTasks
