import { assertNoE2EFlagsInProduction } from '@/lib/e2e-mode'

export function register() {
  if (process.env.NODE_ENV === 'production') {
    assertNoE2EFlagsInProduction('FinTrack startup')
  }
}
