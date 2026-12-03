/**
 * 阶段复核服务统一出口（兼容 `@/services/stage-review` 导入路径）。
 * 领域纯规则见 @/domain/stage_review；落盘编排见 @/api/stage-review-service。
 */
export * from '@/domain/stage_review'
export * from '@/api/stage-review-service'
export type { ScoreConfirmation, StageReviewDoc, ConfirmationEvent } from '@/data/stage-review-types'
export { STAGE_REVIEW_DOC_KEY, createStageReviewDocSeed, SCENARIO_REQUEST_ID } from '@/data/stage-review-seed'
