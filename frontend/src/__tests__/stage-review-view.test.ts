/**
 * StageReviewView 组件交互验收：
 * 点击「出具结论」→ 看到株高叶数快照与待纠正分支 →
 * 断线续办拿到回执 → 实时分支切换为 traced → 出具追到 INSP-0006 的新评估。
 */
import { beforeEach, describe, expect, it } from 'vitest'
import { mount } from '@vue/test-utils'
import { createMemoryHistory, createRouter } from 'vue-router'
import { nextTick } from 'vue'

import StageReviewView from '@/views/StageReviewView.vue'
import { resetStageReviewDemo, SCENARIO_CONFIRM_REQUEST_ID } from '@/api/stage-review-service'

function mountView() {
  const router = createRouter({
    history: createMemoryHistory(),
    routes: [
      { path: '/', component: { template: '<div />' } },
      { path: '/inspection', component: { template: '<div />' } },
      { path: '/stage_review', component: { template: '<div />' } },
    ],
  })
  return mount(StageReviewView, { global: { plugins: [router] } })
}

describe('StageReviewView 阶段复核工作台', () => {
  beforeEach(() => {
    resetStageReviewDemo()
    window.localStorage.clear()
    resetStageReviewDemo()
  })

  it('完整走通：出具结论 → 旧请求无回执继续待纠正 → 续办回执 → 新评估追原评分', async () => {
    const wrapper = mountView()
    await nextTick()

    expect(wrapper.find('[data-testid="stage-review-page"]').exists()).toBe(true)
    // 初始场景：缺失阶段的第三笔显示待确认
    expect(wrapper.find('[data-testid="missing-stage-tag"]').text()).toContain('待确认')
    // 撤回来源仍可查看
    expect(wrapper.find('[data-testid="source-detail-9"]').exists()).toBe(true)

    // ① 出具阶段复核结论
    await wrapper.find('[data-testid="issue-review"]').trigger('click')
    await nextTick()

    const card = wrapper.find('[data-testid="conclusion-card"]')
    expect(card.exists()).toBe(true)
    expect(wrapper.find('[data-testid="determined-stage"]').text()).toContain('分蘖期')
    expect(wrapper.find('[data-testid="conclusion-verdict"]').text()).toContain('阶段纠正')

    const inputTexts = wrapper.findAll('[data-testid="review-input"]').map((node) => node.text())
    expect(inputTexts.some((text) => text.includes('GROW-0006') && text.includes('32cm') && text.includes('5 叶'))).toBe(true)
    expect(inputTexts.some((text) => text.includes('GROW-0007') && text.includes('31cm') && text.includes('5 叶'))).toBe(true)

    // 初始确认请求断线无回执 → 显示 continue 分支按钮
    const continueBtn = wrapper.find('[data-testid="continue-correction"]')
    expect(continueBtn.exists()).toBe(true)
    await continueBtn.trigger('click')
    await nextTick()
    expect(wrapper.find('[data-testid="notice"]').text()).toContain('没有有效结果')
    // 此时还没有新评估
    expect(wrapper.find('[data-testid^="assessment-AST-"]').exists()).toBe(false)

    // ② 断线续办：重新确认拔节期评分并取回执
    const confirmBtn = wrapper.find(`[data-testid="confirm-score-${SCENARIO_CONFIRM_REQUEST_ID}"]`)
    expect(confirmBtn.exists()).toBe(true)
    await confirmBtn.trigger('click')
    await nextTick()
    expect(wrapper.find('[data-testid="notice"]').text()).toMatch(/回执号 RCV-/)

    // ③ 实时分支切换为 traced，出现出具新评估按钮
    const tracedBtn = wrapper.find('[data-testid="create-traced-assessment"]')
    expect(tracedBtn.exists()).toBe(true)
    await tracedBtn.trigger('click')
    await nextTick()

    const assessment = wrapper.find('[data-testid="assessment-AST-0001"]')
    expect(assessment.exists()).toBe(true)
    expect(assessment.text()).toContain('良')
    expect(assessment.text()).toContain('INSP-0006')
    const metric = wrapper.find('[data-testid="assessment-input-metric"]').text()
    expect(metric).toContain('32cm')
    expect(metric).toContain('5 叶')
    expect(assessment.text()).toContain('追到原评分')

    wrapper.unmount()
  })

  it('跨茬撤销按钮生成待重评任务并可办理', async () => {
    const wrapper = mountView()
    await nextTick()

    const revoke7 = wrapper.find('[data-testid="revoke-adoption-7"]')
    expect(revoke7.exists()).toBe(true)
    await revoke7.trigger('click')
    await nextTick()

    expect(wrapper.find('[data-testid="notice"]').text()).toContain('已撤销')
    const task1 = wrapper.find('[data-testid="reeval-task-RET-0001"]')
    const task2 = wrapper.find('[data-testid="reeval-task-RET-0002"]')
    expect(task1.exists()).toBe(true)
    expect(task2.exists()).toBe(true)
    expect(task1.text()).toContain('SP-A01-X1')

    await wrapper.find('[data-testid="complete-task-RET-0001"]').trigger('click')
    await nextTick()
    expect(wrapper.find('[data-testid="notice"]').text()).toContain('已按现行标准重评')

    // 正确标准的 INSP-0009 仍在可继续使用清单
    const usable = wrapper.findAll('[data-testid="usable-score"]').map((n) => n.text())
    expect(usable.some((t) => t.includes('INSP-0009') && t.includes('STD-RICE-2026-EARLY'))).toBe(true)

    wrapper.unmount()
  })
})
