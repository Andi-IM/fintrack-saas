'use client'

import { Analytics } from '@vercel/analytics/next'
import { SpeedInsights } from '@vercel/speed-insights/next'
import {
  sanitizeAnalyticsEvent,
  sanitizeSpeedInsightEvent,
} from '@/lib/telemetry/sanitize'

/**
 * Client island so `beforeSend` sanitizers run in the browser, where the SDK
 * builds its payloads. Rendered only when VERCEL === '1' (checked server-side
 * in the root layout).
 */
export function Telemetry() {
  return (
    <>
      <SpeedInsights beforeSend={sanitizeSpeedInsightEvent} />
      <Analytics beforeSend={sanitizeAnalyticsEvent} />
    </>
  )
}
