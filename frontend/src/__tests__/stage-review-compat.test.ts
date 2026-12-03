/**
 * 导入兼容测试：阶段复核领域逻辑同时挂在
 * @/domain/stage_review（snake_case 规范路径）、
 * @/domain/stage-review（hyphen 别名）与
 * @/services/stage-review（统一出口）。
 */
import { describe, expect, it } from 'vitest'
import * as snakeDomain from '@/domain/stage_review'
import * as hyphenDomain from '@/domain/stage-review'
import * as barrel from '@/services/stage-review'

describe('stage-review 导入出口', () => {
  it('三种路径导出同一套核心规则', () => {
    for (const mod of [snakeDomain, hyphenDomain, barrel]) {
      expect(typeof mod.buildStageReview).toBe('function')
      expect(typeof mod.scoreWithStandard).toBe('function')
      expect(typeof mod.resolveScoreConflict).toBe('function')
      expect(typeof mod.CURRENT_RICE_STANDARD).toBe('object')
      expect(mod.CURRENT_RICE_STANDARD.id).toBe('STD-RICE-2026-EARLY')
    }
  })

  it('barrel 同时导出持久化服务动作', () => {
    expect(typeof barrel.issueStageReview).toBe('function')
    expect(typeof barrel.completeScoreConfirmation).toBe('function')
    expect(typeof barrel.revokeScoreAdoption).toBe('function')
    expect(typeof barrel.resetStageReviewDemo).toBe('function')
  })

  it('stage_review 已登记进通用模块注册表，validate / actionTarget 可用', async () => {
    const { moduleMeta } = await import('@/api/local-service')
    const { domainFor } = await import('@/domain')
    const meta = moduleMeta('stage_review')
    expect(meta.name).toBe('阶段复核')
    const domain = domainFor('stage_review')
    expect(domain.validate({})).toContain('地块编号')
    expect(domain.actionTarget('出具复核结论')).toBe('已结论')
  })

  it('hyphen 路径计算结果与规范路径一致', () => {
    const a = hyphenDomain.scoreWithStandard(32, 5, '分蘖期')
    const b = snakeDomain.scoreWithStandard(32, 5, '分蘖期')
    expect(a.score).toBe(b.score)
    expect(a.score).toBe('良')
  })
})
