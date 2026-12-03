/**
 * 阶段复核应用服务：在本地数据层（localStorage）之上编排
 * 生长监测 / 田间巡检来源 → 阶段复核结论 → 新评估 / 待纠正 / 撤销采用资格 / 待重评。
 *
 * 领域规则全部在 @/domain/stage_review 纯函数中；本文件只负责读来源、落盘、
 * 幂等与状态流转，供 StageReviewView 与测试调用。
 */
import { listRows, resetRows, saveRows } from '@/data/local-store'
import { createStageReviewDocSeed, SCENARIO_REQUEST_ID, STAGE_REVIEW_DOC_KEY } from '@/data/stage-review-seed'
import type { ScoreConfirmation, StageReviewDoc } from '@/data/stage-review-types'
import {
  ADOPTION_STATUS,
  CONFIRM_STATE,
  CORRECTION_STATUS,
  CURRENT_RICE_STANDARD,
  REEVAL_TASK_STATUS,
  buildAssessment,
  buildStageReview,
  parseInspection,
  parseMeasurement,
  planReassessmentTasks,
  resolveScoreConflict,
  type GrowthAssessment,
  type InspectionScoreInput,
  type MeasurementInput,
  type StageReviewConclusion,
} from '@/domain/stage_review'

// ---------------------------------------------------------------------------
// 工作流文档持久化
// ---------------------------------------------------------------------------

function cloneDoc(doc: StageReviewDoc): StageReviewDoc {
  return JSON.parse(JSON.stringify(doc)) as StageReviewDoc
}

function readDoc(): StageReviewDoc {
  const fallback = createStageReviewDocSeed()
  if (typeof window === 'undefined' || !window.localStorage) {
    return fallback
  }
  const raw = window.localStorage.getItem(STAGE_REVIEW_DOC_KEY)
  if (!raw) {
    window.localStorage.setItem(STAGE_REVIEW_DOC_KEY, JSON.stringify(fallback))
    return fallback
  }
  try {
    const parsed = JSON.parse(raw) as StageReviewDoc
    return { ...fallback, ...parsed, seq: { ...fallback.seq, ...(parsed.seq ?? {}) } }
  } catch {
    window.localStorage.setItem(STAGE_REVIEW_DOC_KEY, JSON.stringify(fallback))
    return fallback
  }
}

let docCache: StageReviewDoc | null = null

export function getStageDoc(): StageReviewDoc {
  if (docCache === null) docCache = readDoc()
  return docCache
}

export function saveStageDoc(doc: StageReviewDoc = getStageDoc()): void {
  docCache = doc
  if (typeof window !== 'undefined' && window.localStorage) {
    window.localStorage.setItem(STAGE_REVIEW_DOC_KEY, JSON.stringify(doc))
  }
}

/** 模拟「重开」：丢弃内存缓存，下次读取从 localStorage 重新加载。 */
export function reloadStageReviewDoc(): StageReviewDoc {
  docCache = null
  return getStageDoc()
}

/** 回到任务初始场景（同时重置 growth / inspection 来源种子）。 */
export function resetStageReviewDemo(): StageReviewDoc {
  resetRows('growth')
  resetRows('inspection')
  const seed = createStageReviewDocSeed()
  docCache = seed
  saveStageDoc(seed)
  return cloneDoc(seed)
}

// ---------------------------------------------------------------------------
// 时间与编号
// ---------------------------------------------------------------------------

function nowText(now?: string): string {
  if (now) return now
  const d = new Date()
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`
}

function nextSeq(doc: StageReviewDoc, key: keyof StageReviewDoc['seq']): number {
  doc.seq[key] += 1
  return doc.seq[key]
}

function receiptNo(doc: StageReviewDoc): string {
  const n = nextSeq(doc, 'receipt')
  return `RCV-${new Date().getFullYear()}-${String(n).padStart(4, '0')}`
}

export interface ServiceResult<T = unknown> {
  ok: boolean
  message: string
  data?: T
}

// ---------------------------------------------------------------------------
// 来源快照
// ---------------------------------------------------------------------------

export interface ScopeSummary {
  plotId: string
  batch: string
  key: string
  measurementCount: number
  inspectionCount: number
}

export interface ScopeSnapshot {
  plotId: string
  batch: string
  measurements: MeasurementInput[]
  inspections: InspectionScoreInput[]
  evidences: StageReviewDoc['evidences']
  confirmations: ScoreConfirmation[]
}

function loadMeasurements(): MeasurementInput[] {
  return listRows('growth')
    .map((row) => parseMeasurement(row as Record<string, unknown>))
    .filter((m): m is MeasurementInput => m !== null)
}

function loadInspections(): InspectionScoreInput[] {
  return listRows('inspection').map((row) => parseInspection(row as Record<string, unknown>))
}

export function listReviewScopes(): ScopeSummary[] {
  const measurements = loadMeasurements()
  const inspections = loadInspections()
  const map = new Map<string, ScopeSummary>()
  const ensure = (plotId: string, batch: string): ScopeSummary => {
    const key = `${plotId || '未标注地块'}||${batch || '未标注茬次'}`
    let item = map.get(key)
    if (!item) {
      item = { plotId: plotId || '未标注地块', batch: batch || '未标注茬次', key, measurementCount: 0, inspectionCount: 0 }
      map.set(key, item)
    }
    return item
  }
  for (const m of measurements) ensure(m.plotId, m.batch).measurementCount += 1
  for (const i of inspections) ensure(i.plotId, i.batch).inspectionCount += 1
  return [...map.values()].sort((a, b) => a.key.localeCompare(b.key, 'zh-CN'))
}

export function getScopeSnapshot(plotId: string, batch: string): ScopeSnapshot {
  const doc = getStageDoc()
  const inScope = <T extends { plotId: string; batch: string }>(item: T) => item.plotId === plotId && item.batch === batch
  return {
    plotId,
    batch,
    measurements: loadMeasurements().filter(inScope),
    inspections: loadInspections().filter(inScope),
    evidences: doc.evidences.filter(inScope),
    confirmations: doc.confirmations.filter((c) => {
      const target = loadInspections().find((i) => String(i.id) === String(c.targetId))
      return target ? target.plotId === plotId && target.batch === batch : false
    }),
  }
}

/**
 * 实时预览复核结论（不落盘）。页面表格与跨茬核查都基于它，
 * 保证「看到的判定」和「出具的结论」是同一套纯规则。
 */
export function previewStageReview(
  plotId: string,
  batch: string,
  options: { signedBy?: string; signed?: boolean; now?: string } = {},
): StageReviewConclusion {
  const snapshot = getScopeSnapshot(plotId, batch)
  return buildStageReview({
    id: 'PREVIEW',
    createdAt: options.now ?? nowText(),
    scope: { plotId, batch },
    measurements: snapshot.measurements,
    inspections: snapshot.inspections,
    evidences: snapshot.evidences,
    confirmations: snapshot.confirmations,
    signOff: options.signed === false ? null : { signedBy: options.signedBy?.trim() || '复核员', signedAt: options.now ?? nowText() },
    standard: CURRENT_RICE_STANDARD,
  })
}

// ---------------------------------------------------------------------------
// 出具阶段复核结论
// ---------------------------------------------------------------------------

export interface IssueReviewRequest {
  plotId: string
  batch: string
  /** 本次复核签认人；为空且无已签认证据时结论不带签认 */
  signedBy?: string
  /** 是否带复核签认（默认 true，场景证据本身已签认） */
  signed?: boolean
  operator?: string
  now?: string
}

export function issueStageReview(req: IssueReviewRequest): ServiceResult<StageReviewConclusion> {
  try {
    const doc = getStageDoc()
    const snapshot = getScopeSnapshot(req.plotId, req.batch)
    const at = nowText(req.now)
    const seq = nextSeq(doc, 'review')
    const id = `REV-${String(seq).padStart(4, '0')}`

    const conclusion = buildStageReview({
      id,
      createdAt: at,
      scope: { plotId: req.plotId, batch: req.batch },
      measurements: snapshot.measurements,
      inspections: snapshot.inspections,
      evidences: snapshot.evidences,
      confirmations: snapshot.confirmations,
      signOff: req.signed === false ? null : { signedBy: req.signedBy?.trim() || '陈岚（复核员）', signedAt: at },
      standard: CURRENT_RICE_STANDARD,
    })

    doc.reviews.push(conclusion)

    // 把「待纠正」标记回写到巡检来源行（阶段登记状态），并落一条纠正办理记录。
    const inspectionRows = listRows('inspection')
    let rowsChanged = false
    for (const correction of conclusion.corrections) {
      const index = inspectionRows.findIndex((row) => String(row.id) === correction.inspectionId)
      if (index >= 0 && inspectionRows[index]['阶段登记状态'] !== CORRECTION_STATUS.PENDING) {
        inspectionRows[index] = { ...inspectionRows[index], '阶段登记状态': CORRECTION_STATUS.PENDING, '阶段复核结论': id }
        rowsChanged = true
      } else if (index >= 0) {
        inspectionRows[index] = { ...inspectionRows[index], '阶段复核结论': id }
        rowsChanged = true
      }
      const conflict = conclusion.conflicts.find((c) => c.inspectionId === correction.inspectionId)
      doc.corrections.push({
        id: `COR-${String(nextSeq(doc, 'correction')).padStart(4, '0')}`,
        reviewId: id,
        inspectionId: correction.inspectionId,
        inspectionCode: correction.inspectionCode,
        fromStage: correction.fromStage,
        toStage: correction.toStage,
        status: CORRECTION_STATUS.PENDING,
        signedBy: correction.signedBy,
        handledAt: at,
        branch: conflict?.branch ?? 'continue-pending-correction',
      })
    }
    if (rowsChanged) saveRows('inspection', inspectionRows)

    saveStageDoc(doc)
    return { ok: true, message: `阶段复核结论 ${id} 已出具：${conclusion.verdict}，认定阶段「${conclusion.determinedStage ?? '待定'}」`, data: conclusion }
  } catch (error) {
    return { ok: false, message: error instanceof Error ? error.message : '阶段复核出具失败' }
  }
}

/** 取某范围最新一条已出具结论。 */
export function latestReview(plotId: string, batch: string): StageReviewConclusion | null {
  const reviews = getStageDoc().reviews.filter((r) => r.scope.plotId === plotId && r.scope.batch === batch)
  return reviews.length ? reviews[reviews.length - 1] : null
}

// ---------------------------------------------------------------------------
// 评分确认台账（断线重开幂等辨认）
// ---------------------------------------------------------------------------

export function registerConfirmation(input: Omit<ScoreConfirmation, 'attempts' | 'events' | 'updatedAt'> & { events?: ScoreConfirmation['events'] }): ScoreConfirmation {
  const doc = getStageDoc()
  const existing = doc.confirmations.find((c) => c.requestId === input.requestId)
  if (existing) return existing
  const at = input.requestedAt || nowText()
  const record: ScoreConfirmation = {
    ...input,
    state: input.state ?? CONFIRM_STATE.REQUESTED,
    attempts: 0,
    updatedAt: at,
    events: input.events ?? [{ at, type: 'click-confirm', detail: '评分确认请求已登记' }],
  }
  doc.confirmations.push(record)
  saveStageDoc(doc)
  return record
}

export interface CompleteConfirmationOptions {
  operator?: string
  now?: string
  /** 模拟断线失败：只记录失败事件，不出回执 */
  fail?: boolean
}

/**
 * 完成（或重试完成）一次评分确认。
 * 幂等：已确认且有回执的请求再次调用时原样返回，不重复办理、不重复落状态。
 */
export function completeScoreConfirmation(requestId: string, options: CompleteConfirmationOptions = {}): ServiceResult<ScoreConfirmation> {
  const doc = getStageDoc()
  const record = doc.confirmations.find((c) => c.requestId === requestId)
  if (!record) {
    return { ok: false, message: `没有找到确认请求 ${requestId}，重开后无法辨认该次评分` }
  }
  const at = nowText(options.now)

  if (record.state === CONFIRM_STATE.CONFIRMED && record.receiptNo) {
    return {
      ok: true,
      message: `该评分此前已完成确认，回执号 ${record.receiptNo}；重开后辨认到的正是这次评分，未重复办理`,
      data: record,
    }
  }

  record.attempts += 1
  record.updatedAt = at
  record.operator = options.operator ?? record.operator

  if (options.fail) {
    record.state = CONFIRM_STATE.FAILED
    record.events.push({ at, type: 'disconnect', detail: '确认请求再次断线，仍无有效回执' })
    saveStageDoc(doc)
    return { ok: true, message: '已记录断线：该确认请求仍无有效结果，可继续办理待纠正阶段', data: record }
  }

  record.state = CONFIRM_STATE.CONFIRMED
  record.receiptNo = receiptNo(doc)
  record.events.push({ at, type: record.attempts > 1 ? 'retry' : 'receipt', detail: `确认成功，收到回执 ${record.receiptNo}` })

  // 回执到达后把目标巡检评分落为「已确认」（与通用状态流转口径一致）。
  if (record.targetType === 'inspection') {
    const rows = listRows('inspection')
    const index = rows.findIndex((row) => String(row.id) === String(record.targetId))
    if (index >= 0 && rows[index].status !== '已确认') {
      rows[index] = { ...rows[index], status: '已确认', pending: false }
      saveRows('inspection', rows)
    }
  } else if (record.targetType === 'assessment') {
    const assessment = doc.assessments.find((a) => a.id === String(record.targetId))
    if (assessment) assessment.status = '已确认'
  }

  saveStageDoc(doc)
  return { ok: true, message: `评分确认完成，回执号 ${record.receiptNo}`, data: record }
}

export interface ReopenRecoveryResult {
  completed: ScoreConfirmation[]
  pending: ScoreConfirmation[]
  repairedRows: number
}

/**
 * 重开恢复核对：从持久化台账辨认哪些评分已经完成（有回执），
 * 并修复「台账已确认但来源行仍停在待确认」的不一致。
 */
export function recoverOnReopen(now?: string): ReopenRecoveryResult {
  const doc = getStageDoc()
  const at = nowText(now)
  const completed = doc.confirmations.filter((c) => c.state === CONFIRM_STATE.CONFIRMED && !!c.receiptNo)
  const pending = doc.confirmations.filter((c) => !(c.state === CONFIRM_STATE.CONFIRMED && !!c.receiptNo))
  let repairedRows = 0

  const rows = listRows('inspection')
  let changed = false
  for (const confirmation of completed) {
    if (confirmation.targetType !== 'inspection') continue
    const index = rows.findIndex((row) => String(row.id) === String(confirmation.targetId))
    if (index >= 0 && rows[index].status !== '已确认') {
      rows[index] = { ...rows[index], status: '已确认', pending: false }
      changed = true
      repairedRows += 1
      confirmation.events.push({ at, type: 'reopen-recover', detail: `重开核对：凭回执 ${confirmation.receiptNo} 辨认该评分已完成，补正来源状态` })
    }
  }
  if (changed) saveRows('inspection', rows)
  saveStageDoc(doc)
  return { completed, pending, repairedRows }
}

/** 已完成评分清单（重开后辨认「已经完成的是哪次评分」）。 */
export function listCompletedScorings(): ScoreConfirmation[] {
  return getStageDoc()
    .confirmations.filter((c) => c.state === CONFIRM_STATE.CONFIRMED && !!c.receiptNo)
    .sort((a, b) => (b.updatedAt || '').localeCompare(a.updatedAt || ''))
}

// ---------------------------------------------------------------------------
// 纠正办理：签认 + 原确认状态 → 新评估追原评分 / 继续待纠正
// ---------------------------------------------------------------------------

export interface ProcessCorrectionRequest {
  reviewId?: string
  inspectionId?: number | string
  operator?: string
  now?: string
  /** 显式指定新评估使用的来源测量；默认取纠正样点对应的那笔测量 */
  measurementIds?: Array<number | string>
}

export interface ProcessCorrectionResult {
  branch: 'traced-new-assessment' | 'continue-pending-correction' | 'need-signoff'
  message: string
  assessment?: GrowthAssessment
}

function findReview(reviewId?: string): StageReviewConclusion | null {
  const doc = getStageDoc()
  if (reviewId) return doc.reviews.find((r) => r.id === reviewId) ?? null
  return doc.reviews[doc.reviews.length - 1] ?? null
}

/**
 * 办理一条阶段纠正的冲突：
 * - 纠正获签且原评分已有有效回执 → 出具新评估，derivedFrom 追到原评分；
 * - 旧请求无有效结果 → 只推进「待纠正」，不被旧请求阻塞。
 */
export function processCorrection(req: ProcessCorrectionRequest): ServiceResult<ProcessCorrectionResult> {
  const review = findReview(req.reviewId)
  if (!review) {
    return { ok: false, message: '请先出具阶段复核结论，再关联长势评定' }
  }
  const correction = req.inspectionId != null
    ? review.corrections.find((c) => String(c.inspectionId) === String(req.inspectionId))
    : review.corrections[0]
  if (!correction) {
    return { ok: false, message: '该复核结论没有需要办理的阶段纠正' }
  }

  const doc = getStageDoc()
  const confirmation = doc.confirmations
    .filter((c) => c.targetType === 'inspection' && String(c.targetId) === correction.inspectionId)
    .sort((a, b) => (b.receiptNo ? 1 : 0) - (a.receiptNo ? 1 : 0))[0] ?? null
  const resolution = resolveScoreConflict({ correctionSigned: !!review.signedBy, confirmation })

  if (resolution.branch === 'continue-pending-correction' || resolution.branch === 'need-signoff') {
    // 旧请求无有效结果：待纠正登记已在出具结论时落盘，这里确保可继续办理并回传分支。
    const record = doc.corrections.find((c) => c.reviewId === review.id && c.inspectionId === correction.inspectionId)
    if (record) {
      record.branch = resolution.branch
      record.status = CORRECTION_STATUS.PENDING
    }
    saveStageDoc(doc)
    return {
      ok: true,
      message: resolution.message,
      data: { branch: resolution.branch, message: resolution.message },
    }
  }

  // 分支一：原评分已确认且纠正获签 → 出具（或复用）追到原评分的新评估。
  const snapshot = getScopeSnapshot(review.scope.plotId, review.scope.batch)
  const measurementIds = req.measurementIds?.length
    ? req.measurementIds
    : correction.sourceMeasurementId != null
      ? [correction.sourceMeasurementId]
      : snapshot.measurements.filter((m) => m.samplePoint === correction.samplePoint).map((m) => m.id)
  if (measurementIds.length === 0) {
    return { ok: false, message: '找不到该纠正样点对应的株高 / 叶片数来源，无法出具新评估' }
  }

  const dedupeKey = `${review.id}|${correction.inspectionId}|${[...measurementIds].map(String).sort().join(',')}`
  const existing = doc.assessments.find((a) => a.note?.includes(`dedupe:${dedupeKey}`) || (a.reviewId === review.id && a.derivedFromInspectionId === correction.inspectionId))
  if (existing) {
    return { ok: true, message: `新评估 ${existing.code} 已出具并追到原评分 ${existing.derivedFromInspectionCode ?? correction.inspectionCode}（幂等复用，未重复生成）`, data: { branch: 'traced-new-assessment', message: '已完成', assessment: existing } }
  }

  const at = nowText(req.now)
  const seq = nextSeq(doc, 'assessment')
  const assessment = buildAssessment({
    id: `AST-${String(seq).padStart(4, '0')}`,
    code: `AST-${String(seq).padStart(4, '0')}`,
    reviewId: review.id,
    scope: review.scope,
    stage: correction.toStage,
    measurements: snapshot.measurements,
    measurementIds,
    targetInspection: snapshot.inspections.find((i) => String(i.id) === correction.inspectionId) ?? null,
    origin: 'stage-correction',
    operator: req.operator ?? review.signedBy ?? '巡视人',
    createdAt: at,
    note: `dedupe:${dedupeKey}；按复核认定「${correction.toStage}」标准重新评定，追到原评分 ${correction.inspectionCode}`,
    status: '已确认',
  })
  doc.assessments.push(assessment)

  const correctionRecord = doc.corrections.find((c) => c.reviewId === review.id && c.inspectionId === correction.inspectionId)
  if (correctionRecord) {
    correctionRecord.branch = 'traced-new-assessment'
    correctionRecord.status = CORRECTION_STATUS.RESOLVED
  }
  // 来源巡检的阶段登记同步为纠正后阶段（保留待纠正痕迹由复核文档追溯）。
  const rows = listRows('inspection')
  const index = rows.findIndex((row) => String(row.id) === correction.inspectionId)
  if (index >= 0) {
    rows[index] = { ...rows[index], '作物阶段': correction.toStage, '阶段登记状态': CORRECTION_STATUS.RESOLVED, '阶段复核结论': review.id }
    saveRows('inspection', rows)
  }
  saveStageDoc(doc)

  return {
    ok: true,
    message: `已按「${correction.toStage}」出具新评估 ${assessment.code}（${assessment.score}），使用株高叶数 ${assessment.inputs.map((i) => `${i.heightCm}cm/${i.leafCount}叶`).join('、')}，并追到原评分 ${assessment.derivedFromInspectionCode}`,
    data: { branch: 'traced-new-assessment', message: resolution.message, assessment },
  }
}

/** 巡视人手动把某条复核结论关联到长势评定（允许在旧请求无回执时也先出评定）。 */
export function createCorrectedAssessment(req: {
  reviewId: string
  inspectionId?: number | string
  measurementIds: Array<number | string>
  operator?: string
  now?: string
}): ServiceResult<GrowthAssessment> {
  const review = findReview(req.reviewId)
  if (!review) return { ok: false, message: '复核结论不存在' }
  const correction = req.inspectionId != null
    ? review.corrections.find((c) => String(c.inspectionId) === String(req.inspectionId))
    : review.corrections[0]
  const snapshot = getScopeSnapshot(review.scope.plotId, review.scope.batch)
  const doc = getStageDoc()
  const at = nowText(req.now)
  const seq = nextSeq(doc, 'assessment')
  const target = correction
    ? snapshot.inspections.find((i) => String(i.id) === correction.inspectionId) ?? null
    : null
  const stage = correction?.toStage ?? review.determinedStage ?? '分蘖期'
  try {
    const assessment = buildAssessment({
      id: `AST-${String(seq).padStart(4, '0')}`,
      code: `AST-${String(seq).padStart(4, '0')}`,
      reviewId: review.id,
      scope: review.scope,
      stage,
      measurements: snapshot.measurements,
      measurementIds: req.measurementIds,
      targetInspection: target,
      origin: 'stage-correction',
      operator: req.operator ?? '巡视人',
      createdAt: at,
    })
    doc.assessments.push(assessment)
    saveStageDoc(doc)
    return { ok: true, message: `新评估 ${assessment.code} 已关联复核结论 ${review.id}`, data: assessment }
  } catch (error) {
    return { ok: false, message: error instanceof Error ? error.message : '出具评估失败' }
  }
}

// ---------------------------------------------------------------------------
// 跨茬标准：单独撤销采用资格 + 同批样点待重评
// ---------------------------------------------------------------------------

export interface RevokeAdoptionRequest {
  inspectionId: number | string
  operator: string
  reason?: string
  now?: string
}

export function revokeScoreAdoption(req: RevokeAdoptionRequest): ServiceResult<{ revocationId: string; taskIds: string[] }> {
  const doc = getStageDoc()
  const inspections = loadInspections()
  const target = inspections.find((i) => String(i.id) === String(req.inspectionId))
  if (!target) return { ok: false, message: `没有找到巡检评分 #${req.inspectionId}` }

  const rows = listRows('inspection')
  const rowIndex = rows.findIndex((row) => String(row.id) === String(req.inspectionId))
  const alreadyRevoked = rowIndex >= 0 && rows[rowIndex]['采用资格'] === ADOPTION_STATUS.REVOKED
  const existingRevocation = doc.revocations.find((r) => r.inspectionId === String(target.id))
  if (alreadyRevoked && existingRevocation) {
    return {
      ok: true,
      message: `历史评分 ${target.code} 的采用资格已撤销（${existingRevocation.code}），同批待重评任务不重复生成`,
      data: { revocationId: existingRevocation.id, taskIds: existingRevocation.affectedTaskIds },
    }
  }

  const at = nowText(req.now)
  const reason = req.reason?.trim() || `阶段复核证实 ${target.code} 使用了另一茬评分标准 ${target.standardId}（标准茬次 ${target.standardBatch}），负责人单独撤销该历史评分的采用资格`

  // 同一批受影响样点：共用同一错误标准 / 同一错误标准茬次的巡检。
  const cohort = inspections.filter(
    (i) => i.plotId === target.plotId && i.batch === target.batch && (i.standardId === target.standardId || (!!i.standardBatch && i.standardBatch === target.standardBatch)),
  )
  const measurements = loadMeasurements()

  // 幂等：已存在任务的样点不重复生成。
  const newCohort = cohort.filter((i) => !doc.tasks.some((t) => t.sourceInspectionId === String(i.id)))
  const taskPrefixes = newCohort.map(() => {
    const seq = nextSeq(doc, 'task')
    return `RET-${String(seq).padStart(4, '0')}`
  })
  const tasks = planReassessmentTasks({
    taskIdPrefix: (index) => taskPrefixes[index],
    createdAt: at,
    revokedInspection: target,
    cohortInspections: newCohort,
    measurements,
    reason,
  })
  doc.tasks.push(...tasks)

  const revocationSeq = nextSeq(doc, 'revocation')
  const revocationId = `REVOKE-${String(revocationSeq).padStart(4, '0')}`
  const affectedTaskIds = [
    ...doc.tasks.filter((t) => cohort.some((c) => String(c.id) === t.sourceInspectionId)).map((t) => t.id),
  ]
  doc.revocations.push({
    id: revocationId,
    code: revocationId,
    inspectionId: String(target.id),
    inspectionCode: target.code,
    samplePoint: target.samplePoint,
    operator: req.operator || '负责人',
    reason,
    revokedAt: at,
    affectedTaskIds,
  })

  if (rowIndex >= 0) {
    rows[rowIndex] = {
      ...rows[rowIndex],
      '采用资格': ADOPTION_STATUS.REVOKED,
      '撤销人': req.operator || '负责人',
      '撤销时间': at,
      '撤销原因': reason,
    }
    saveRows('inspection', rows)
  }
  saveStageDoc(doc)

  return {
    ok: true,
    message: `已撤销 ${target.code} 的采用资格，并为同一批 ${cohort.length} 个受影响样点生成 ${tasks.length} 笔新的待重评任务（已有任务不重复）`,
    data: { revocationId, taskIds: affectedTaskIds },
  }
}

/** 办理一笔待重评任务：按现行正确标准用原样点株高叶数出具重评评估。 */
export function completeReassessmentTask(taskId: string, options: { operator?: string; now?: string } = {}): ServiceResult<GrowthAssessment> {
  const doc = getStageDoc()
  const task = doc.tasks.find((t) => t.id === taskId)
  if (!task) return { ok: false, message: `没有找到待重评任务 ${taskId}` }
  if (task.status === REEVAL_TASK_STATUS.DONE && task.assessmentId) {
    const assessment = doc.assessments.find((a) => a.id === task.assessmentId)
    return { ok: true, message: `任务 ${task.code} 已重评，评估 ${task.assessmentId}`, data: assessment }
  }

  const measurements = loadMeasurements()
  const inspections = loadInspections()
  const sourceInspection = inspections.find((i) => String(i.id) === task.sourceInspectionId) ?? null
  const linked =
    measurements.find((m) => m.samplePoint && task.samplePoint && m.samplePoint === task.samplePoint) ??
    measurements.find((m) => String(m.id) === task.measurementId) ??
    null
  if (!linked) return { ok: false, message: `样点 ${task.samplePoint} 缺少株高 / 叶片数来源，无法重评` }

  const at = nowText(options.now)
  const seq = nextSeq(doc, 'assessment')
  const assessment = buildAssessment({
    id: `AST-${String(seq).padStart(4, '0')}`,
    code: `AST-${String(seq).padStart(4, '0')}`,
    reviewId: 'CROSS-BATCH-REVIEW',
    scope: { plotId: task.plotId, batch: task.batch },
    stage: (sourceInspection?.stage as GrowthAssessment['stageUsed']) ?? '拔节期',
    standard: CURRENT_RICE_STANDARD,
    measurements,
    measurementIds: [linked.id],
    targetInspection: sourceInspection,
    origin: 'reevaluation',
    operator: options.operator ?? '负责人',
    createdAt: at,
    note: `跨茬标准撤销后的同批样点重评（任务 ${task.code}），追到原历史评分 ${task.sourceInspectionCode}`,
    status: '已确认',
  })
  doc.assessments.push(assessment)
  task.status = REEVAL_TASK_STATUS.DONE
  task.completedAt = at
  task.assessmentId = assessment.id
  saveStageDoc(doc)
  return { ok: true, message: `样点 ${task.samplePoint} 已按现行标准重评：${assessment.score}（${assessment.inputs[0]?.heightCm}cm/${assessment.inputs[0]?.leafCount}叶）`, data: assessment }
}

// ---------------------------------------------------------------------------
// 阶段缺失补登（第三笔仍待补是初始场景；补登后才进入可复核集合）
// ---------------------------------------------------------------------------

export function supplementMeasurementStage(growthId: number | string, stage: string, operator = '现场巡田员', now?: string): ServiceResult {
  const normalized = stage.trim()
  if (!normalized) return { ok: false, message: '请填写要补登的作物阶段' }
  const rows = listRows('growth')
  const index = rows.findIndex((row) => String(row.id) === String(growthId))
  if (index < 0) return { ok: false, message: `没有找到生长监测 #${growthId}` }
  rows[index] = { ...rows[index], '登记阶段': normalized, '阶段补登人': operator, '阶段补登时间': nowText(now) }
  saveRows('growth', rows)
  return { ok: true, message: `GROW 测量 #${growthId} 已补登阶段「${normalized}」，可进入下一次复核` }
}

/** 供 UI / 测试读取场景请求 id。 */
export const SCENARIO_CONFIRM_REQUEST_ID = SCENARIO_REQUEST_ID

// 业务动词别名（与领域别名共同构成稳定的调用面）
export const runStageReview = issueStageReview
export const reviewStageConclusion = issueStageReview
export const confirmScoreReceipt = completeScoreConfirmation
export const reopenStageReview = recoverOnReopen
export const revokeHistoricalScoreAdoption = revokeScoreAdoption
export const reevaluateTask = completeReassessmentTask
