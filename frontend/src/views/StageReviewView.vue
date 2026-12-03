<template>
  <section class="page sr-page" data-testid="stage-review-page">
    <header class="page-head">
      <div>
        <h2>阶段复核</h2>
        <p class="page-desc">
          把生长监测的株高、叶片数与巡检员登记的作物阶段对应起来，同地块同茬一笔复核，出具阶段复核结论。
        </p>
      </div>
      <div class="page-actions sr-head-actions">
        <label class="sr-scope-picker">
          <span>复核范围（地块 / 茬次）</span>
          <select v-model="scopeKey" class="sr-select" data-testid="scope-select" @change="refresh">
            <option v-for="scope in scopes" :key="scope.key" :value="scope.key">
              {{ scope.plotId }} / {{ scope.batch }}（测量 {{ scope.measurementCount }} · 巡检 {{ scope.inspectionCount }}）
            </option>
          </select>
        </label>
        <button class="btn" data-testid="reopen-recover" type="button" @click="runReopenRecovery">模拟重开核对</button>
        <button class="btn ghost" data-testid="reset-stage-demo" type="button" @click="resetDemo">重置演示场景</button>
      </div>
    </header>

    <p class="sr-rule-bar" data-testid="scope-rule">
      只有<strong>同地块同茬</strong>的测量才能进入一次复核；已撤回测量不得改写有效结论但来源可查；
      阶段缺失一律显示<strong>待确认</strong>，不借用同地块另一笔的阶段自动合格。
    </p>

    <div v-if="notice" class="sr-notice ok" data-testid="notice" role="status">{{ notice }}</div>
    <div v-if="error" class="sr-notice err" data-testid="error" role="alert">{{ error }}</div>

    <div class="stat-row">
      <article class="stat-card"><span class="stat-label">范围内测量来源</span><strong class="stat-value">{{ snapshot?.measurements.length ?? 0 }}</strong></article>
      <article class="stat-card"><span class="stat-label">阶段缺失·待确认</span><strong class="stat-value">{{ draft?.missingStageCount ?? 0 }}</strong></article>
      <article class="stat-card"><span class="stat-label">判定待纠正登记</span><strong class="stat-value">{{ draft?.corrections.length ?? 0 }}</strong></article>
      <article class="stat-card"><span class="stat-label">待重评样点</span><strong class="stat-value">{{ pendingTaskCount }}</strong></article>
      <article class="stat-card"><span class="stat-label">已撤销采用资格</span><strong class="stat-value">{{ doc.revocations.length }}</strong></article>
    </div>

    <!-- ① 来源测量：株高 / 叶片数与登记阶段对应 -->
    <section class="sr-panel">
      <div class="sr-panel-head">
        <h3>① 生长监测来源：株高、叶片数 × 登记阶段</h3>
        <span class="sr-muted">复核判定为实时预览，与「出具结论」使用同一套规则</span>
      </div>
      <div class="table-scroll">
        <table class="data-table">
          <thead>
            <tr>
              <th>样点编号</th><th>登记编号</th><th>测量日期</th><th>株高(cm)</th><th>叶片数</th>
              <th>登记阶段</th><th>复核判定</th><th>标准试算</th><th>来源 / 补登</th>
            </tr>
          </thead>
          <tbody>
            <tr
              v-for="item in draft?.items ?? []"
              :key="item.measurementId"
              :data-testid="`review-item-${item.measurementId}`"
              :data-state="item.state"
              :class="{ 'sr-row-withdrawn': item.withdrawn, 'sr-row-missing': item.state === 'stage-missing' }"
            >
              <td>{{ item.samplePoint || '—' }}</td>
              <td>{{ item.code || item.measurementId }}</td>
              <td>{{ item.date || '—' }}</td>
              <td><strong>{{ item.heightCm }}</strong></td>
              <td><strong>{{ item.leafCount }}</strong></td>
              <td>
                <span v-if="item.registeredStage">{{ item.registeredStage }}</span>
                <span v-else class="sr-tag warn" data-testid="missing-stage-tag">待确认（阶段缺失）</span>
              </td>
              <td>
                <span class="sr-tag" :class="stateTagClass(item.state)" :data-testid="`item-state-${item.measurementId}`">{{ item.stateText }}</span>
                <div class="sr-reason">{{ item.reason }}</div>
              </td>
              <td class="sr-score-cell">
                <span v-if="item.scoreUnderRegistered">登记阶段标准：<b>{{ item.scoreUnderRegistered.score }}</b></span>
                <span v-if="item.scoreUnderDetermined && item.scoreUnderDetermined.stage !== item.registeredStage">
                  认定阶段标准：<b class="sr-good">{{ item.scoreUnderDetermined.score }}</b>
                </span>
                <span v-if="item.state === 'stage-missing'" class="sr-muted">不自动试算合格</span>
                <span v-if="item.withdrawn" class="sr-muted">不参与结论计算</span>
              </td>
              <td class="sr-source-cell">
                <details class="sr-source-details">
                  <summary :data-testid="`source-detail-${item.measurementId}`">查看来源</summary>
                  <dl class="sr-source-dl">
                    <dt>登记编号</dt><dd>{{ item.code || '—' }}</dd>
                    <dt>负责人</dt><dd>{{ item.owner || '—' }}</dd>
                    <dt>原始状态</dt><dd>{{ item.rowStatus }}</dd>
                    <dt>测量日期</dt><dd>{{ item.date || '—' }}</dd>
                    <dt>备注</dt><dd>{{ rawNote(item.measurementId) || '—' }}</dd>
                  </dl>
                </details>
                <div v-if="item.state === 'stage-missing'" class="sr-supplement">
                  <input
                    v-model="supplementInputs[item.measurementId]"
                    :data-testid="`supplement-stage-${item.measurementId}`"
                    placeholder="补登阶段，如：分蘖期"
                    aria-label="补登作物阶段"
                  />
                  <button class="btn" type="button" :data-testid="`supplement-btn-${item.measurementId}`" @click="supplement(item.measurementId)">补登</button>
                </div>
              </td>
            </tr>
          </tbody>
        </table>
      </div>
    </section>

    <!-- ② 确认台账：断线重开辨认已完成的评分 -->
    <section class="sr-panel">
      <div class="sr-panel-head">
        <h3>② 评分确认回执台账（断线重开辨认）</h3>
        <span class="sr-muted">同一 requestId 幂等：已拿到回执的评分重开后可被辨认，重复确认不会生成第二次评分</span>
      </div>
      <div class="table-scroll">
        <table class="data-table">
          <thead>
            <tr><th>确认请求</th><th>目标评分</th><th>阶段 / 评分</th><th>状态 / 回执</th><th>最近事件</th><th>操作</th></tr>
          </thead>
          <tbody>
            <tr v-for="confirmation in doc.confirmations" :key="confirmation.requestId" :data-testid="`confirmation-${confirmation.requestId}`">
              <td class="sr-mono">{{ confirmation.requestId }}</td>
              <td>{{ confirmation.targetCode || confirmation.targetId }}（#{{ confirmation.targetId }}）</td>
              <td>{{ confirmation.stage || '—' }} / {{ confirmation.score || '—' }}</td>
              <td>
                <span class="sr-tag" :class="confirmation.receiptNo ? 'ok' : confirmation.state === 'failed' ? 'bad' : 'warn'">
                  {{ confirmation.receiptNo ? `已确认 · ${confirmation.receiptNo}` : confirmation.state === 'failed' ? '断线失败·无回执' : '请求中·无有效回执' }}
                </span>
              </td>
              <td class="sr-event">{{ lastEvent(confirmation) }}</td>
              <td class="row-actions">
                <button
                  v-if="!confirmation.receiptNo"
                  class="link"
                  type="button"
                  :data-testid="`confirm-score-${confirmation.requestId}`"
                  @click="confirmScore(confirmation.requestId)"
                >断线续办：重新确认并取回执</button>
                <span v-else class="sr-muted">已完成，重开可辨认</span>
              </td>
            </tr>
            <tr v-if="doc.confirmations.length === 0"><td colspan="6" class="empty-state">暂无评分确认请求</td></tr>
          </tbody>
        </table>
      </div>
      <div class="sr-reopen-summary" data-testid="reopen-summary">
        重开核对：已完成评分 <b>{{ completedScorings.length }}</b> 笔
        （<span v-for="c in completedScorings" :key="c.requestId" class="sr-chip ok">{{ c.targetCode }} {{ c.score }} · {{ c.receiptNo }}</span>）；
        无有效回执 <b>{{ interruptedConfirmations.length }}</b> 笔，仍可继续办理待纠正阶段。
        <button class="btn ghost" type="button" data-testid="full-reload" @click="reloadPage">整页重开验证持久化</button>
      </div>
    </section>

    <!-- ③ 出具结论 + 关联长势评定 -->
    <section class="sr-panel">
      <div class="sr-panel-head">
        <h3>③ 出具阶段复核结论并关联长势评定</h3>
      </div>
      <div class="sr-issue-bar">
        <label class="sr-signer">
          <span>复核签认人</span>
          <input v-model="signer" class="sr-select" data-testid="signer-name" placeholder="复核员姓名" />
        </label>
        <label class="sr-checkbox">
          <input type="checkbox" v-model="signed" data-testid="signed-checkbox" />
          证据已复核签认（迟到的分蘖期证据带「复核签认」）
        </label>
        <button class="btn primary" type="button" data-testid="issue-review" @click="issueReview">出具阶段复核结论</button>
      </div>

      <article v-if="latestReview" class="sr-conclusion" data-testid="conclusion-card" :data-verdict="latestReview.verdict">
        <div class="sr-conclusion-head">
          <div>
            <span class="sr-conclusion-id">{{ latestReview.id }}</span>
            <span class="sr-tag" :class="latestReview.verdict === '阶段纠正' ? 'bad' : latestReview.verdict === '有待补阶段' ? 'warn' : 'ok'" data-testid="conclusion-verdict">
              {{ latestReview.verdict }}
            </span>
          </div>
          <div class="sr-determined">
            复核认定阶段：<strong data-testid="determined-stage">{{ latestReview.determinedStage ?? '无法判定' }}</strong>
            <span class="sr-muted" v-if="latestReview.signedBy"> · 签认：{{ latestReview.signedBy }}（{{ latestReview.signedAt }}）</span>
          </div>
        </div>
        <p class="sr-summary" data-testid="conclusion-summary">{{ latestReview.summary }}</p>

        <h4>关联长势评定时可核对的具体株高 / 叶片数</h4>
        <ul class="sr-input-list" data-testid="review-inputs">
          <li v-for="snapshotItem in latestReview.inputSnapshots" :key="snapshotItem.measurementId" class="sr-input-chip" data-testid="review-input">
            <b>{{ snapshotItem.code || snapshotItem.measurementId }}</b>
            <span>{{ snapshotItem.heightCm }}cm / {{ snapshotItem.leafCount }} 叶</span>
            <span class="sr-muted">登记阶段：{{ snapshotItem.stage ?? '缺失' }}</span>
          </li>
        </ul>
        <p v-if="latestReview.inputSnapshots.length === 0" class="sr-muted">没有可纳入计算的来源（存在阶段缺失或已撤回）。</p>

        <div v-for="correction in latestReview.corrections" :key="correction.inspectionId" class="sr-correction" data-testid="correction-card">
          <div class="sr-correction-line">
            <span class="sr-tag warn" data-testid="correction-status">{{ correction.status }}</span>
            <b>{{ correction.inspectionCode }}</b>（样点 {{ correction.samplePoint || '—' }}）
            阶段登记：<del>{{ correction.fromStage }}</del> → <strong class="sr-good">{{ correction.toStage }}</strong>
            <span class="sr-muted">签认证据 {{ correction.evidenceId }} · 来源测量 {{ correction.sourceMeasurementCode ?? '—' }}</span>
          </div>
          <p class="sr-reason">{{ correction.reason }}</p>
          <div class="sr-conflict">
            <template v-if="liveConflictFor(correction)">
              <span class="sr-tag" :class="liveConflictFor(correction)?.branch === 'traced-new-assessment' ? 'ok' : 'warn'" data-testid="conflict-branch">
                {{ conflictBranchText(liveConflictFor(correction)?.branch) }}
              </span>
              <span>{{ liveConflictFor(correction)?.message }}</span>
            </template>
            <button
              v-if="liveConflictFor(correction)?.branch === 'traced-new-assessment'"
              class="btn primary"
              type="button"
              data-testid="create-traced-assessment"
              @click="processCorrection(correction.inspectionId)"
            >关联结论到长势评定：出具新评估并追到原评分 {{ correction.inspectionCode }}</button>
            <button
              v-else
              class="btn"
              type="button"
              data-testid="continue-correction"
              @click="processCorrection(correction.inspectionId)"
            >继续办理待纠正阶段（旧请求无有效回执）</button>
          </div>
        </div>

        <div v-if="reviewAssessments.length" class="sr-assessments">
          <h4>已出具的新评估（含株高叶数快照与原评分追溯）</h4>
          <article v-for="assessment in reviewAssessments" :key="assessment.id" class="sr-assessment-card" :data-testid="`assessment-${assessment.id}`">
            <div class="sr-assessment-head">
              <b data-testid="assessment-code">{{ assessment.code }}</b>
              <span class="sr-tag ok">按{{ assessment.stageUsed }}标准 · {{ assessment.score }}</span>
              <span class="sr-muted">{{ assessment.standardId }} · {{ assessment.operator }} · {{ assessment.createdAt }}</span>
            </div>
            <ul class="sr-input-list" :data-testid="`assessment-inputs-${assessment.id}`">
              <li v-for="input in assessment.inputs" :key="input.measurementId" class="sr-input-chip">
                <b>{{ input.code || input.measurementId }}</b>
                <span data-testid="assessment-input-metric">{{ input.heightCm }}cm / {{ input.leafCount }} 叶</span>
                <span class="sr-muted">样点 {{ input.samplePoint || '—' }}</span>
              </li>
            </ul>
            <p class="sr-trace" data-testid="assessment-trace">
              已出具新评估并<strong>追到原评分</strong>：
              <RouterLink v-if="assessment.derivedFromInspectionCode" :to="`/inspection`" class="link">{{ assessment.derivedFromInspectionCode }}</RouterLink>
              <span v-else>无（旧请求无有效结果时的独立评定）</span>
              ｜ 来源复核结论：{{ assessment.reviewId }} ｜ 性质：{{ assessment.origin === 'reevaluation' ? '跨茬撤销后重评' : '阶段纠正新评估' }}
            </p>
          </article>
        </div>
      </article>
      <div v-else class="empty-state sr-empty-conclusion">
        还没有出具结论。上方表格是实时判定预览；带签认证据点击「出具阶段复核结论」后，这里会出现可追溯的结论与评定链路。
      </div>
    </section>

    <!-- ④ 跨茬标准撤销 + 同批待重评 -->
    <section class="sr-panel">
      <div class="sr-panel-head">
        <h3>④ 另一茬评分标准核查：撤销采用资格与同批待重评</h3>
        <label class="sr-signer inline">
          <span>负责人</span>
          <input v-model="operator" class="sr-select" data-testid="owner-name" />
        </label>
      </div>

      <h4 class="sr-subtitle">复核证实误用另一茬标准的历史评分</h4>
      <div class="table-scroll">
        <table class="data-table">
          <thead>
            <tr><th>历史评分</th><th>样点</th><th>登记阶段/原评分</th><th>使用标准（所属茬）</th><th>按本茬标准试算</th><th>采用资格</th><th>负责人操作</th></tr>
          </thead>
          <tbody>
            <tr v-for="finding in draft?.crossBatchFindings ?? []" :key="finding.inspectionId" :data-testid="`cross-finding-${finding.inspectionId}`">
              <td>{{ finding.inspectionCode }}</td>
              <td>{{ finding.samplePoint || '—' }}</td>
              <td>{{ draftItemStage(finding.inspectionId) }} / {{ finding.score }}</td>
              <td>
                {{ finding.standardId }}
                <span class="sr-tag bad">另一茬：{{ finding.standardBatch }}</span>
              </td>
              <td><span class="sr-tag" :class="scoreTagClass(finding.scoreUnderScopeStandard?.score)">{{ finding.scoreUnderScopeStandard?.score ?? '—' }}</span></td>
              <td>
                <span class="sr-tag" :class="isRevoked(finding.inspectionId) ? 'bad' : 'ok'" data-testid="adoption-status">
                  {{ isRevoked(finding.inspectionId) ? '已撤销' : '有效' }}
                </span>
              </td>
              <td class="row-actions">
                <button
                  v-if="!isRevoked(finding.inspectionId)"
                  class="link"
                  type="button"
                  :data-testid="`revoke-adoption-${finding.inspectionId}`"
                  @click="revoke(finding.inspectionId)"
                >单独撤销该历史评分采用资格</button>
                <span v-else class="sr-muted">已撤销并生成同批待重评</span>
              </td>
            </tr>
            <tr v-if="(draft?.crossBatchFindings.length ?? 0) === 0"><td colspan="7" class="empty-state">当前范围未发现跨茬评分标准误用</td></tr>
          </tbody>
        </table>
      </div>

      <h4 class="sr-subtitle">已经确认且采用正确标准的记录（继续使用）</h4>
      <ul class="sr-valid-list" data-testid="usable-scores">
        <li v-for="score in usableCorrectScores" :key="score.id" class="sr-chip ok" data-testid="usable-score">
          {{ score.code }} · {{ score.samplePoint || '—' }} · {{ score.stage }} / {{ score.score }} · {{ score.standardId }}
        </li>
        <li v-if="usableCorrectScores.length === 0" class="sr-muted">暂无</li>
      </ul>

      <h4 class="sr-subtitle">同一批受影响样点的待重评任务</h4>
      <div class="table-scroll">
        <table class="data-table">
          <thead>
            <tr><th>任务编号</th><th>样点</th><th>来源历史评分</th><th>原因</th><th>状态</th><th>办理</th></tr>
          </thead>
          <tbody>
            <tr v-for="task in scopedTasks" :key="task.id" :data-testid="`reeval-task-${task.id}`">
              <td class="sr-mono">{{ task.code }}</td>
              <td>{{ task.samplePoint }}</td>
              <td>{{ task.sourceInspectionCode }}</td>
              <td class="sr-task-reason">{{ task.reason }}</td>
              <td><span class="sr-tag" :class="task.status === '待重评' ? 'warn' : 'ok'">{{ task.status }}</span></td>
              <td class="row-actions">
                <button
                  v-if="task.status === '待重评'"
                  class="link"
                  type="button"
                  :data-testid="`complete-task-${task.id}`"
                  @click="completeTask(task.id)"
                >按现行标准重新评定</button>
                <RouterLink v-else-if="task.assessmentId" :to="`/stage_review`" class="link" :data-testid="`task-assessment-${task.id}`">
                  查看评估 {{ task.assessmentId }}
                </RouterLink>
              </td>
            </tr>
            <tr v-if="scopedTasks.length === 0"><td colspan="6" class="empty-state">撤销跨茬评分后，会为同一批受影响样点自动生成待重评任务</td></tr>
          </tbody>
        </table>
      </div>
    </section>

    <footer class="page-foot">
      <span>阶段复核数据保存在本机 localStorage（工作流文档 {{ docKey }}），刷新或重开浏览器仍在。</span>
      <span v-if="error" class="error-text">{{ error }}</span>
    </footer>
  </section>
</template>

<script setup lang="ts">
import { computed, onMounted, ref } from 'vue'

import {
  completeReassessmentTask,
  completeScoreConfirmation,
  getScopeSnapshot,
  getStageDoc,
  issueStageReview,
  listReviewScopes,
  previewStageReview,
  processCorrection as processCorrectionService,
  recoverOnReopen,
  resetStageReviewDemo,
  revokeScoreAdoption,
  supplementMeasurementStage,
  type ScopeSnapshot,
  type ScopeSummary,
  type ServiceResult,
} from '@/api/stage-review-service'
import { STAGE_REVIEW_DOC_KEY } from '@/data/stage-review-seed'
import { resolveScoreConflict, type Correction, type StageReviewConclusion } from '@/domain/stage_review'
import type { StageReviewDoc } from '@/data/stage-review-types'

const docKey = STAGE_REVIEW_DOC_KEY
const scopes = ref<ScopeSummary[]>([])
const scopeKey = ref('PLOT-A01||2026早稻')
const doc = ref<StageReviewDoc>(getStageDoc())
const draft = ref<StageReviewConclusion | null>(null)
const snapshot = ref<ScopeSnapshot | null>(null)
const signer = ref('陈岚（复核员）')
const operator = ref('李四（负责人）')
const signed = ref(true)
const notice = ref('')
const error = ref('')
const supplementInputs = ref<Record<string, string>>({})

const currentScope = computed(() => {
  const [plotId, batch] = scopeKey.value.split('||')
  return { plotId: plotId ?? '', batch: batch ?? '' }
})

const latestReview = computed<StageReviewConclusion | null>(() => {
  // 从响应式 doc 派生：每次动作后 refresh() 会重新赋值 doc，结论面板随之更新。
  const reviews = doc.value.reviews.filter(
    (item) => item.scope.plotId === currentScope.value.plotId && item.scope.batch === currentScope.value.batch,
  )
  return reviews.length ? reviews[reviews.length - 1] : null
})

const reviewAssessments = computed(() => {
  const id = latestReview.value?.id
  return doc.value.assessments.filter((item) => item.reviewId === id)
})

const completedScorings = computed(() =>
  doc.value.confirmations.filter((c) => c.state === 'confirmed' && !!c.receiptNo),
)
const interruptedConfirmations = computed(() =>
  doc.value.confirmations.filter((c) => !(c.state === 'confirmed' && !!c.receiptNo)),
)

const pendingTaskCount = computed(() => doc.value.tasks.filter((t) => t.status === '待重评').length)
const scopedTasks = computed(() =>
  doc.value.tasks.filter((t) => t.plotId === currentScope.value.plotId && t.batch === currentScope.value.batch),
)

const usableCorrectScores = computed(() =>
  (snapshot.value?.inspections ?? []).filter(
    (i) => i.status === '已确认' && i.adoptionStatus === '有效' && i.standardBatch === currentScope.value.batch,
  ),
)

function stateTagClass(state: string): string {
  if (state === 'consistent') return 'ok'
  if (state === 'mismatch') return 'bad'
  if (state === 'stage-missing') return 'warn'
  return 'muted'
}

function scoreTagClass(score?: string): string {
  if (score === '优' || score === '良') return 'ok'
  if (score === '一般') return 'warn'
  if (score === '差') return 'bad'
  return 'muted'
}

function conflictBranchText(branch?: string): string {
  if (branch === 'traced-new-assessment') return '分支：原评分已确认 + 纠正获签 → 出具新评估并追原评分'
  if (branch === 'continue-pending-correction') return '分支：旧请求无有效回执 → 继续办理待纠正阶段'
  if (branch === 'need-signoff') return '分支：缺少复核签认'
  return '冲突处理'
}

/** 冲突分支以「当前确认台账」实时判定，避免结论快照里的旧分支挡住回执到达后的办理。 */
function liveConflictFor(correction: Correction) {
  const confirmation = doc.value.confirmations
    .filter((c) => c.targetType === 'inspection' && String(c.targetId) === correction.inspectionId)
    .sort((a, b) => (b.receiptNo ? 1 : 0) - (a.receiptNo ? 1 : 0))[0] ?? null
  return resolveScoreConflict({ correctionSigned: !!latestReview.value?.signedBy, confirmation })
}

function isRevoked(inspectionId: string): boolean {
  return doc.value.revocations.some((r) => r.inspectionId === String(inspectionId))
    || (snapshot.value?.inspections.find((i) => String(i.id) === String(inspectionId))?.adoptionStatus === '已撤销')
}

function draftItemStage(inspectionId: string): string {
  return snapshot.value?.inspections.find((i) => String(i.id) === String(inspectionId))?.stage ?? '—'
}

function rawNote(measurementId: string): string {
  return snapshot.value?.measurements.find((m) => String(m.id) === String(measurementId))?.note ?? ''
}

function lastEvent(confirmation: StageReviewDoc['confirmations'][number]): string {
  const events = confirmation.events ?? []
  const last = events[events.length - 1]
  return last ? `${last.at} ${last.detail}` : '—'
}

function applyResult(result: ServiceResult, successMessage?: string) {
  if (result.ok) {
    error.value = ''
    notice.value = successMessage ?? result.message
  } else {
    notice.value = ''
    error.value = result.message
  }
  refresh()
}

function refresh() {
  scopes.value = listReviewScopes()
  if (!scopes.value.some((scope) => scope.key === scopeKey.value)) {
    const preferred = scopes.value.find((scope) => scope.key === 'PLOT-A01||2026早稻') ?? scopes.value[0]
    if (preferred) scopeKey.value = preferred.key
  }
  const { plotId, batch } = currentScope.value
  snapshot.value = getScopeSnapshot(plotId, batch)
  // 服务层会原地修改缓存文档；这里放入深拷贝以保证 ref 引用变化、列表计算属性刷新。
  doc.value = JSON.parse(JSON.stringify(getStageDoc())) as StageReviewDoc
  draft.value = previewStageReview(plotId, batch, { signedBy: signer.value, signed: signed.value })
}

function issueReview() {
  const { plotId, batch } = currentScope.value
  applyResult(
    issueStageReview({ plotId, batch, signedBy: signer.value, signed: signed.value, operator: signer.value }),
  )
}

function confirmScore(requestId: string) {
  applyResult(completeScoreConfirmation(requestId, { operator: '张三（巡检员）' }))
}

function runReopenRecovery() {
  const result = recoverOnReopen()
  refresh()
  notice.value = `重开核对完成：辨认到已完成评分 ${result.completed.length} 笔，无有效回执 ${result.pending.length} 笔，补正来源状态 ${result.repairedRows} 处`
  error.value = ''
}

function processCorrection(inspectionId?: string) {
  applyResult(processCorrectionService({ reviewId: latestReview.value?.id, inspectionId, operator: signer.value }))
}

function revoke(inspectionId: number | string) {
  applyResult(revokeScoreAdoption({ inspectionId, operator: operator.value }))
}

function completeTask(taskId: string) {
  applyResult(completeReassessmentTask(taskId, { operator: operator.value }))
}

function supplement(measurementId: string) {
  const stage = supplementInputs.value[measurementId] ?? ''
  const result = supplementMeasurementStage(measurementId, stage, '现场巡田员')
  applyResult(result)
  if (result.ok) supplementInputs.value[measurementId] = ''
}

function resetDemo() {
  resetStageReviewDemo()
  scopeKey.value = 'PLOT-A01||2026早稻'
  signer.value = '陈岚（复核员）'
  operator.value = '李四（负责人）'
  signed.value = true
  supplementInputs.value = {}
  refresh()
  notice.value = '演示场景已重置为初始冲突状态（含断线确认请求、签认分蘖证据与缺失阶段第三笔）'
  error.value = ''
}

function reloadPage() {
  window.location.reload()
}

onMounted(refresh)
</script>

<style scoped>
.sr-page { padding-bottom: 24px; }
.sr-head-actions { align-items: flex-end; flex-wrap: wrap; gap: 10px; }
.sr-scope-picker { display: flex; flex-direction: column; gap: 4px; font-size: 12px; color: var(--muted); }
.sr-select { font: inherit; padding: 8px 10px; border: 1px solid #9eafa4; border-radius: 6px; background: #fff; min-height: 40px; }
.sr-rule-bar { background: #eef4ec; border: 1px solid #cddcc9; border-radius: 8px; padding: 10px 14px; font-size: 13px; line-height: 1.7; color: #344e40; margin: 0 0 14px; }
.sr-notice { border-radius: 8px; padding: 10px 14px; font-size: 13px; margin-bottom: 12px; }
.sr-notice.ok { background: #e7f4ea; border: 1px solid #b9dcc2; color: #1d5c33; }
.sr-notice.err { background: #fdeceb; border: 1px solid #f3c2bd; color: #b42318; }
.sr-panel { background: #fff; border: 1px solid var(--border); border-radius: 10px; padding: 16px; margin-bottom: 18px; }
.sr-panel-head { display: flex; justify-content: space-between; align-items: baseline; gap: 12px; flex-wrap: wrap; margin-bottom: 10px; }
.sr-panel-head h3 { margin: 0; font-size: 17px; color: #193e32; }
.sr-subtitle { font-size: 14px; margin: 16px 0 8px; color: #344e40; }
.sr-muted { color: var(--muted); font-size: 12px; }
.sr-mono { font-family: 'IBM Plex Mono', ui-monospace, monospace; font-size: 12px; }
.sr-tag { display: inline-block; border-radius: 999px; padding: 2px 10px; font-size: 12px; white-space: nowrap; background: #eef2f7; color: #475569; }
.sr-tag.ok { background: #e2f3e6; color: #1d6b35; }
.sr-tag.warn { background: #fdf1dd; color: #9a5b06; }
.sr-tag.bad { background: #fde4e1; color: #b42318; }
.sr-tag.muted { background: #eef2f7; color: #64748b; }
.sr-row-withdrawn { opacity: 0.72; background: #f7f8f7; }
.sr-row-missing { background: #fffaf0; }
.sr-reason { font-size: 11px; color: var(--muted); margin-top: 4px; max-width: 260px; }
.sr-score-cell { font-size: 12px; display: flex; flex-direction: column; gap: 2px; min-width: 9em; }
.sr-good { color: #1d6b35; }
.sr-source-cell { min-width: 11em; }
.sr-source-details summary { cursor: pointer; color: var(--brand, #175849); font-size: 12px; }
.sr-source-dl { display: grid; grid-template-columns: auto 1fr; gap: 2px 8px; margin: 8px 0 0; font-size: 12px; }
.sr-source-dl dt { color: var(--muted); }
.sr-source-dl dd { margin: 0; }
.sr-supplement { display: flex; gap: 6px; margin-top: 8px; }
.sr-supplement input { width: 110px; font: inherit; font-size: 12px; padding: 6px 8px; border: 1px solid #9eafa4; border-radius: 6px; }
.sr-supplement .btn { min-height: 32px; padding: 4px 10px; font-size: 12px; }
.sr-event { font-size: 12px; color: var(--muted); max-width: 260px; }
.sr-reopen-summary { margin-top: 12px; padding: 10px 12px; background: #f4f7f3; border-radius: 8px; font-size: 13px; display: flex; flex-wrap: wrap; gap: 8px; align-items: center; }
.sr-chip { display: inline-flex; align-items: center; gap: 4px; border-radius: 999px; padding: 2px 10px; font-size: 12px; background: #eef2f7; color: #334155; }
.sr-chip.ok { background: #e2f3e6; color: #1d6b35; }
.sr-issue-bar { display: flex; flex-wrap: wrap; gap: 12px; align-items: flex-end; padding: 12px; background: #f6f9f5; border: 1px dashed #b9ccb4; border-radius: 8px; margin-bottom: 14px; }
.sr-signer { display: flex; flex-direction: column; gap: 4px; font-size: 12px; color: var(--muted); }
.sr-signer.inline { flex-direction: row; align-items: center; gap: 8px; }
.sr-signer input { width: 200px; }
.sr-checkbox { display: flex; align-items: center; gap: 6px; font-size: 13px; color: #344e40; padding-bottom: 8px; }
.sr-conclusion { border: 1px solid #b9ccb4; border-left: 5px solid #175849; border-radius: 10px; padding: 16px; background: #fbfdfa; }
.sr-conclusion-head { display: flex; justify-content: space-between; gap: 12px; flex-wrap: wrap; align-items: center; }
.sr-conclusion-id { font-family: 'IBM Plex Mono', monospace; font-weight: 700; color: #173c32; margin-right: 8px; }
.sr-determined { font-size: 15px; color: #193e32; }
.sr-determined strong { font-size: 20px; color: #b42318; }
.sr-summary { font-size: 13px; line-height: 1.8; color: #344e40; background: #f1f5ef; border-radius: 8px; padding: 10px 12px; }
.sr-input-list { list-style: none; margin: 8px 0 12px; padding: 0; display: flex; flex-wrap: wrap; gap: 8px; }
.sr-input-chip { display: inline-flex; flex-wrap: wrap; gap: 6px; align-items: center; background: #fff; border: 1px solid var(--border); border-radius: 8px; padding: 6px 10px; font-size: 12px; }
.sr-correction { border: 1px solid #f0d9a8; background: #fffaf0; border-radius: 8px; padding: 12px; margin: 10px 0; }
.sr-correction-line { font-size: 13px; display: flex; flex-wrap: wrap; gap: 8px; align-items: center; }
.sr-conflict { display: flex; flex-wrap: wrap; gap: 10px; align-items: center; margin-top: 10px; font-size: 12px; color: #50665e; }
.sr-assessments { margin-top: 14px; }
.sr-assessment-card { border: 1px solid #b9dcc2; background: #f6fbf7; border-radius: 8px; padding: 12px; margin-top: 10px; }
.sr-assessment-head { display: flex; flex-wrap: wrap; gap: 10px; align-items: center; margin-bottom: 8px; }
.sr-trace { font-size: 12px; color: #344e40; margin: 8px 0 0; }
.sr-empty-conclusion { padding: 24px; border: 1px dashed var(--border); border-radius: 10px; }
.sr-valid-list { list-style: none; margin: 0 0 8px; padding: 0; display: flex; flex-wrap: wrap; gap: 8px; }
.sr-task-reason { font-size: 12px; color: var(--muted); max-width: 320px; }
@media (max-width: 720px) {
  .sr-signer input { width: 100%; }
  .sr-scope-picker, .sr-scope-picker .sr-select { width: 100%; }
  .sr-conclusion-head { flex-direction: column; align-items: flex-start; }
}
</style>
