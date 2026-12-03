/**
 * 阶段复核（阶段判定）业务验收测试
 *
 * 覆盖需求中的全部硬性规则：
 * - 同地块同茬才能进入一次复核；跨 scope 拒绝
 * - 已撤回测量不改写有效结论、来源仍可查
 * - 阶段缺失显示待确认、不得借用同地块其他笔阶段
 * - 结论 / 新评估快照具体株高叶数
 * - 签认纠正 + 原评分已确认 → 新评估追原评分；旧请求无回执 → 继续待纠正
 * - 断线重开辨认已完成评分、确认幂等
 * - 跨茬标准 → 单独撤销采用资格 + 同批样点待重评 + 正确记录继续可用
 */
import { beforeEach, describe, expect, it } from 'vitest'
import { listRows } from '@/data/local-store'
import {
  completeReassessmentTask,
  completeScoreConfirmation,
  getStageDoc,
  previewStageReview,
  processCorrection,
  recoverOnReopen,
  reloadStageReviewDoc,
  resetStageReviewDemo,
  revokeScoreAdoption,
  supplementMeasurementStage,
  issueStageReview,
  SCENARIO_CONFIRM_REQUEST_ID,
} from '@/api/stage-review-service'
import {
  CURRENT_RICE_STANDARD,
  LEGACY_LATE_RICE_STANDARD,
  StageReviewScopeError,
  buildStageReview,
  parseMeasurement,
  scoreWithStandard,
  resolveScoreConflict,
  type MeasurementInput,
} from '@/domain/stage_review'

const SCOPE = { plotId: 'PLOT-A01', batch: '2026早稻' }

function resetScenario() {
  resetStageReviewDemo()
}

function growthRow(id: number): Record<string, unknown> {
  return listRows('growth').find((row) => Number(row.id) === id) ?? {}
}
function inspectionRow(id: number): Record<string, unknown> {
  return listRows('inspection').find((row) => Number(row.id) === id) ?? {}
}
function measurement(id: number): MeasurementInput {
  const parsed = parseMeasurement(growthRow(id))
  if (!parsed) throw new Error(`growth ${id} 解析失败`)
  return parsed
}

describe('阶段评分标准计算（两种标准冲突）', () => {
  it('32cm/5叶按拔节期标准为差、按分蘖期标准为良', () => {
    expect(scoreWithStandard(32, 5, '拔节期', CURRENT_RICE_STANDARD).score).toBe('差')
    expect(scoreWithStandard(32, 5, '分蘖期', CURRENT_RICE_STANDARD).score).toBe('良')
  })

  it('56cm/8叶在2025晚稻旧标准下为优、在2026早稻现行标准下为一般', () => {
    expect(scoreWithStandard(56, 8, '拔节期', LEGACY_LATE_RICE_STANDARD).score).toBe('优')
    expect(scoreWithStandard(56, 8, '拔节期', CURRENT_RICE_STANDARD).score).toBe('一般')
    expect(scoreWithStandard(58, 9, '拔节期', LEGACY_LATE_RICE_STANDARD).score).toBe('优')
    expect(scoreWithStandard(58, 9, '拔节期', CURRENT_RICE_STANDARD).score).toBe('一般')
  })

  it('resolveScoreConflict 区分两条分支', () => {
    const traced = resolveScoreConflict({
      correctionSigned: true,
      confirmation: { requestId: 'r1', targetType: 'inspection', targetId: 6, state: 'confirmed', receiptNo: 'RCV-1' },
    })
    expect(traced.branch).toBe('traced-new-assessment')
    expect(traced.originalHasValidReceipt).toBe(true)

    const pending = resolveScoreConflict({
      correctionSigned: true,
      confirmation: { requestId: 'r2', targetType: 'inspection', targetId: 6, state: 'requested', receiptNo: null },
    })
    expect(pending.branch).toBe('continue-pending-correction')

    const unsigned = resolveScoreConflict({ correctionSigned: false, confirmation: null })
    expect(unsigned.branch).toBe('need-signoff')
  })
})

describe('复核范围：只有同地块同茬能进入一次复核', () => {
  it('跨地块数据被拒绝并给出范围错误', () => {
    const m1 = measurement(6)
    const m2 = { ...measurement(7), plotId: 'PLOT-A02' }
    expect(() => buildStageReview({ scope: SCOPE, measurements: [m1, m2] })).toThrow(StageReviewScopeError)
    expect(() => buildStageReview({ scope: SCOPE, measurements: [m1, m2] })).toThrow(/同地块同茬/)
  })

  it('跨茬数据被拒绝', () => {
    const m1 = measurement(6)
    const m2 = { ...measurement(7), batch: '2025晚稻' }
    expect(() => buildStageReview({ scope: SCOPE, measurements: [m1, m2] })).toThrow(StageReviewScopeError)
  })

  it('同地块同茬的两笔来源 + 缺失笔 + 撤回笔可以同一次复核', () => {
    const conclusion = buildStageReview({
      scope: SCOPE,
      createdAt: '2026-08-14 11:00:00',
      measurements: [measurement(6), measurement(7), measurement(8), measurement(9)],
      evidences: [
        {
          id: 'EV-1', plotId: 'PLOT-A01', batch: '2026早稻', assertedStage: '分蘖期',
          signedBy: '陈岚（复核员）', signedAt: '2026-08-14 10:20:00', signOff: '复核签认', targetInspectionId: 6,
        },
      ],
      signOff: { signedBy: '陈岚（复核员）', signedAt: '2026-08-14 11:00:00' },
    })
    expect(conclusion.determinedStage).toBe('分蘖期')
    // 未传入巡检评分，因此不生成纠正对象；但第三笔阶段缺失仍使结论带「有待补阶段」口径
    expect(conclusion.verdict).toBe('有待补阶段')
    expect(conclusion.corrections).toHaveLength(0)
    expect(conclusion.items.find((i) => i.measurementId === '8')?.state).toBe('stage-missing')
    expect(conclusion.items.find((i) => i.measurementId === '9')?.state).toBe('withdrawn-source')
  })
})

describe('初始场景预览：两笔来源、第三笔缺阶段、撤回笔、跨茬发现', () => {
  beforeEach(resetScenario)

  it('签认证据把认定阶段定为分蘖期，并把 INSP-0006 列为待纠正', () => {
    const review = previewStageReview('PLOT-A01', '2026早稻')
    expect(review.determinedStage).toBe('分蘖期')
    expect(review.verdict).toBe('阶段纠正')
    expect(review.signedBy).toBeTruthy()

    const correction = review.corrections.find((c) => c.inspectionId === '6')
    expect(correction).toBeTruthy()
    expect(correction?.fromStage).toBe('拔节期')
    expect(correction?.toStage).toBe('分蘖期')
    expect(correction?.status).toBe('待纠正')
    expect(correction?.signedBy).toContain('陈岚')
    expect(correction?.sourceMeasurementId).toBe('6')
    expect(correction?.sourceMeasurementCode).toBe('GROW-0006')

    // 断线无回执的旧请求 → 冲突分支为继续办理
    expect(review.conflicts[0]?.branch).toBe('continue-pending-correction')
  })

  it('结论快照能看到具体用了哪些株高叶数（32/5 与 31/5）', () => {
    const review = previewStageReview('PLOT-A01', '2026早稻')
    const t1 = review.inputSnapshots.find((s) => s.code === 'GROW-0006')
    const t2 = review.inputSnapshots.find((s) => s.code === 'GROW-0007')
    expect(t1).toMatchObject({ heightCm: 32, leafCount: 5, stage: '拔节期' })
    expect(t2).toMatchObject({ heightCm: 31, leafCount: 5, stage: '分蘖期' })

    const item6 = review.items.find((i) => i.measurementId === '6')
    expect(item6?.scoreUnderRegistered?.score).toBe('差')
    expect(item6?.scoreUnderDetermined?.score).toBe('良')
  })

  it('第三笔阶段缺失显示待确认，且没有借用 GROW-0007 的分蘖期', () => {
    const review = previewStageReview('PLOT-A01', '2026早稻')
    const missing = review.items.find((i) => i.measurementId === '8')
    expect(missing?.state).toBe('stage-missing')
    expect(missing?.stateText).toContain('待确认')
    expect(missing?.registeredStage).toBeNull()
    expect(missing?.entersConclusion).toBe(false)
    expect(missing?.scoreUnderRegistered).toBeNull()
    expect(review.missingStageCount).toBe(1)
    // 结论快照里根本没有第三笔
    expect(review.inputSnapshots.some((s) => s.measurementId === '8')).toBe(false)
  })

  it('已撤回测量只保留来源可查，不进入结论计算', () => {
    const review = previewStageReview('PLOT-A01', '2026早稻')
    const withdrawn = review.items.find((i) => i.measurementId === '9')
    expect(withdrawn?.state).toBe('withdrawn-source')
    expect(withdrawn?.entersConclusion).toBe(false)
    expect(withdrawn?.sourceTraceable).toBe(true)
    expect(review.withdrawnCount).toBe(1)
    expect(review.inputSnapshots.some((s) => s.measurementId === '9')).toBe(false)
    // 来源仍可被现场人查到：原始行字段完整
    const raw = growthRow(9)
    expect(raw['登记编号']).toBe('GROW-0009')
    expect(raw['负责人']).toBe('张三')
    expect(String(raw['备注说明'])).toContain('撤回')
    expect(raw['status']).toBe('已撤回')
  })

  it('跨茬标准核查命中 INSP-0007/0008，现行标准试算为一般', () => {
    const review = previewStageReview('PLOT-A01', '2026早稻')
    const ids = review.crossBatchFindings.map((f) => f.inspectionId).sort()
    expect(ids).toEqual(['7', '8'])
    const f7 = review.crossBatchFindings.find((f) => f.inspectionId === '7')
    expect(f7?.usesOtherBatchStandard).toBe(true)
    expect(f7?.standardBatch).toBe('2025晚稻')
    expect(f7?.scopeBatch).toBe('2026早稻')
    expect(f7?.scoreUnderScopeStandard?.score).toBe('一般')
    expect(f7?.cohortSamplePoints).toEqual(['SP-A01-X1', 'SP-A01-X2'])
  })
})

describe('出具结论 + 旧请求无有效结果：继续办理待纠正', () => {
  beforeEach(resetScenario)

  it('结论落盘并把原巡检阶段登记标为待纠正，分支为 continue-pending-correction', () => {
    const result = issueStageReview({ plotId: 'PLOT-A01', batch: '2026早稻', signedBy: '陈岚（复核员）' })
    expect(result.ok).toBe(true)
    const doc = getStageDoc()
    expect(doc.reviews).toHaveLength(1)
    expect(doc.reviews[0].id).toBe('REV-0001')
    expect(inspectionRow(6)['阶段登记状态']).toBe('待纠正')
    expect(doc.corrections).toHaveLength(1)
    expect(doc.corrections[0].branch).toBe('continue-pending-correction')

    const processed = processCorrection({ reviewId: 'REV-0001' })
    expect(processed.ok).toBe(true)
    expect(processed.data?.branch).toBe('continue-pending-correction')
    expect(getStageDoc().assessments).toHaveLength(0)
    // 旧请求无回执时，原登记阶段不被强行改写，待纠正状态保留
    expect(inspectionRow(6)['作物阶段']).toBe('拔节期')
    expect(inspectionRow(6)['阶段登记状态']).toBe('待纠正')
  })

  it('重开核对时断线请求不计入已完成评分', () => {
    const recovery = recoverOnReopen()
    expect(recovery.completed).toHaveLength(0)
    expect(recovery.pending).toHaveLength(1)
    expect(recovery.pending[0].requestId).toBe(SCENARIO_CONFIRM_REQUEST_ID)
    expect(recovery.pending[0].receiptNo).toBeNull()
  })
})

describe('断线重开：辨认已完成评分、幂等确认、签认+已确认 → 新评估追原评分', () => {
  beforeEach(resetScenario)

  it('确认取回执后可在“重开”后辨认，重复确认幂等', () => {
    const first = completeScoreConfirmation(SCENARIO_CONFIRM_REQUEST_ID, { operator: '张三（巡检员）' })
    expect(first.ok).toBe(true)
    const receipt = first.data?.receiptNo
    expect(receipt).toMatch(/^RCV-\d{4}-\d{4}$/)
    expect(inspectionRow(6)['status']).toBe('已确认')
    expect(inspectionRow(6)['pending']).toBe(false)

    // 模拟关闭重开：丢弃内存缓存，从 localStorage 重新加载
    const reloaded = reloadStageReviewDoc()
    const record = reloaded.confirmations.find((c) => c.requestId === SCENARIO_CONFIRM_REQUEST_ID)!
    expect(record.state).toBe('confirmed')
    expect(record.receiptNo).toBe(receipt)

    const recovery = recoverOnReopen()
    expect(recovery.completed.map((c) => c.requestId)).toContain(SCENARIO_CONFIRM_REQUEST_ID)
    expect(recovery.repairedRows).toBe(0)

    // 再次点击确认：辨认到同一次已完成评分，返回同一回执，不新增台账记录
    const again = completeScoreConfirmation(SCENARIO_CONFIRM_REQUEST_ID)
    expect(again.ok).toBe(true)
    expect(again.data?.receiptNo).toBe(receipt)
    expect(getStageDoc().confirmations).toHaveLength(1)
  })

  it('原评分已确认且纠正获签：出具新评估（良），快照 32cm/5叶 并追到 INSP-0006', () => {
    completeScoreConfirmation(SCENARIO_CONFIRM_REQUEST_ID)
    const issued = issueStageReview({ plotId: 'PLOT-A01', batch: '2026早稻' })
    expect(issued.ok).toBe(true)
    expect(issued.data?.conflicts[0]?.branch).toBe('traced-new-assessment')

    const processed = processCorrection({ reviewId: 'REV-0001', operator: '陈岚（复核员）' })
    expect(processed.ok).toBe(true)
    expect(processed.data?.branch).toBe('traced-new-assessment')
    const assessment = processed.data?.assessment!
    expect(assessment.id).toBe('AST-0001')
    expect(assessment.stageUsed).toBe('分蘖期')
    expect(assessment.standardId).toBe('STD-RICE-2026-EARLY')
    expect(assessment.score).toBe('良') // 同一笔 32/5 从拔节标准的「差」修正为分蘖标准的「良」
    expect(assessment.derivedFromInspectionId).toBe('6')
    expect(assessment.derivedFromInspectionCode).toBe('INSP-0006')
    expect(assessment.inputs).toEqual([
      expect.objectContaining({ measurementId: '6', code: 'GROW-0006', heightCm: 32, leafCount: 5 }),
    ])

    // 原巡检阶段登记被纠正为分蘖期，状态变为已纠正
    expect(inspectionRow(6)['作物阶段']).toBe('分蘖期')
    expect(inspectionRow(6)['阶段登记状态']).toBe('已纠正')

    // 重复办理幂等：复用同一评估，不产生第二条
    const second = processCorrection({ reviewId: 'REV-0001' })
    expect(second.data?.assessment?.id).toBe('AST-0001')
    expect(getStageDoc().assessments).toHaveLength(1)
  })

  it('结论为追加留存：再次出具不改写首次结论', () => {
    issueStageReview({ plotId: 'PLOT-A01', batch: '2026早稻' })
    const first = JSON.stringify(getStageDoc().reviews[0])
    issueStageReview({ plotId: 'PLOT-A01', batch: '2026早稻' })
    const doc = getStageDoc()
    expect(doc.reviews).toHaveLength(2)
    expect(JSON.stringify(doc.reviews[0])).toBe(first)
    expect(doc.reviews[1].id).toBe('REV-0002')
  })
})

describe('跨茬评分标准：单独撤销采用资格 + 同批待重评', () => {
  beforeEach(resetScenario)

  it('撤销 INSP-0007 后为同批 X1/X2 两个样点生成待重评，且可办理重评', () => {
    const revoked = revokeScoreAdoption({ inspectionId: 7, operator: '李四（负责人）' })
    expect(revoked.ok).toBe(true)
    const doc = getStageDoc()
    expect(doc.revocations).toHaveLength(1)
    expect(doc.revocations[0].inspectionCode).toBe('INSP-0007')
    expect(inspectionRow(7)['采用资格']).toBe('已撤销')
    expect(inspectionRow(7)['撤销人']).toBe('李四（负责人）')

    expect(doc.tasks).toHaveLength(2)
    const bySample = Object.fromEntries(doc.tasks.map((t) => [t.samplePoint, t]))
    expect(bySample['SP-A01-X1']).toMatchObject({ status: '待重评', sourceInspectionCode: 'INSP-0007', measurementId: '10' })
    expect(bySample['SP-A01-X2']).toMatchObject({ status: '待重评', sourceInspectionCode: 'INSP-0008', measurementId: '11' })

    const done = completeReassessmentTask('RET-0001', { operator: '李四（负责人）' })
    expect(done.ok).toBe(true)
    expect(done.data?.score).toBe('一般')
    expect(done.data?.inputs[0]).toMatchObject({ code: 'GROW-0010', heightCm: 56, leafCount: 8 })
    const task = getStageDoc().tasks.find((t) => t.id === 'RET-0001')!
    expect(task.status).toBe('已重评')
    expect(task.assessmentId).toBe('AST-0001')
  })

  it('重复撤销幂等；可单独撤销同批另一笔；正确标准的已确认记录继续可用', () => {
    revokeScoreAdoption({ inspectionId: 7, operator: '李四' })
    const again = revokeScoreAdoption({ inspectionId: 7, operator: '李四' })
    expect(again.ok).toBe(true)
    expect(getStageDoc().revocations).toHaveLength(1)
    expect(getStageDoc().tasks).toHaveLength(2)

    // 负责人还能单独撤销同批另一笔历史评分
    const revoke8 = revokeScoreAdoption({ inspectionId: 8, operator: '李四' })
    expect(revoke8.ok).toBe(true)
    expect(getStageDoc().revocations).toHaveLength(2)
    expect(inspectionRow(8)['采用资格']).toBe('已撤销')
    // 同批任务已存在，不重复生成
    expect(getStageDoc().tasks).toHaveLength(2)

    // 已经确认且采用正确标准的 INSP-0002 / INSP-0009 不受影响
    expect(inspectionRow(2)['status']).toBe('已确认')
    expect(inspectionRow(2)['采用资格']).toBe('有效')
    expect(inspectionRow(9)['status']).toBe('已确认')
    expect(inspectionRow(9)['采用资格']).toBe('有效')
    expect(inspectionRow(9)['评分标准']).toBe('STD-RICE-2026-EARLY')
  })
})

describe('阶段缺失补登', () => {
  beforeEach(resetScenario)

  it('第三笔初始保持缺失待确认；补登分蘖期后才进入可复核集合', () => {
    expect(previewStageReview('PLOT-A01', '2026早稻').missingStageCount).toBe(1)
    const result = supplementMeasurementStage(8, '分蘖期', '周敏')
    expect(result.ok).toBe(true)
    expect(growthRow(8)['登记阶段']).toBe('分蘖期')
    const after = previewStageReview('PLOT-A01', '2026早稻')
    expect(after.missingStageCount).toBe(0)
    const item8 = after.items.find((i) => i.measurementId === '8')
    expect(item8?.state).toBe('consistent')
    expect(item8?.entersConclusion).toBe(true)
  })

  it('空阶段补登被拒绝', () => {
    expect(supplementMeasurementStage(8, '  ').ok).toBe(false)
  })
})
