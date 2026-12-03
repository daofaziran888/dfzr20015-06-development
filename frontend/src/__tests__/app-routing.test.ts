/**
 * 应用级路由接线测试：阶段复核导航 / 路由可达，
 * 田间巡检工作台出现阶段复核入口横幅。
 */
import { beforeEach, describe, expect, it } from 'vitest'
import { mount } from '@vue/test-utils'
import { nextTick } from 'vue'

import App from '@/App.vue'
import router from '@/router'
import { resetStageReviewDemo } from '@/api/stage-review-service'

describe('阶段复核路由与入口接线', () => {
  beforeEach(() => {
    resetStageReviewDemo()
  })

  it('导航包含「阶段复核」，/stage_review 渲染复核页', async () => {
    await router.push('/stage_review')
    await router.isReady()
    const wrapper = mount(App, { global: { plugins: [router] } })
    await nextTick()
    await nextTick()

    expect(wrapper.text()).toContain('阶段复核')
    expect(wrapper.find('[data-testid="stage-review-page"]').exists()).toBe(true)
    expect(wrapper.find('[data-testid="scope-select"]').exists()).toBe(true)
    wrapper.unmount()
  })

  it('田间巡检工作台显示阶段复核入口横幅并指向 /stage_review', async () => {
    await router.push('/inspection')
    await router.isReady()
    const wrapper = mount(App, { global: { plugins: [router] } })
    await nextTick()
    await nextTick()

    const banner = wrapper.find('[data-testid="stage-review-entry"]')
    expect(banner.exists()).toBe(true)
    expect(banner.element.tagName).toBe('A')
    expect(banner.attributes('href')).toContain('/stage_review')
    expect(wrapper.text()).toContain('阶段复核入口')
    wrapper.unmount()
  })
})
