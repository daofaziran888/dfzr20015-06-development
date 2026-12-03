import * as plot from './plot'
import * as inspection from './inspection'
import * as pest from './pest'
import * as treatment from './treatment'
import * as fertilizer from './fertilizer'
import * as irrigation from './irrigation'
import * as growth from './growth'
import * as sowing from './sowing'
import * as soil from './soil'
import * as harvest from './harvest'
import * as draft from './draft'
import * as sync_queue from './sync_queue'
import * as equipment from './equipment'
import * as task_assign from './task_assign'
import * as marker from './marker'
import * as photo_album from './photo_album'
import * as report from './report'
import * as offline_cache from './offline_cache'
import * as stage_review from './stage_review'

const DOMAINS = {
  plot,
  inspection,
  pest,
  treatment,
  fertilizer,
  irrigation,
  growth,
  sowing,
  soil,
  harvest,
  draft,
  sync_queue,
  equipment,
  task_assign,
  marker,
  photo_album,
  report,
  offline_cache,
  stage_review,
}

export function domainFor(key: string) {
  const domain = DOMAINS[key as keyof typeof DOMAINS]
  if (!domain) throw new Error(`没有登记名为 ${key} 的本地领域模块`)
  return domain
}
