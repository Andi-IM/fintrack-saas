import { z } from 'zod'

// Zod probes `new Function` once, when the first object schema is built. Under the
// CSP (no 'unsafe-eval') that probe is reported as a violation. jitless skips the probe
// and the JIT parser. Every app module must import `z` from here, not from 'zod', so
// this runs before any schema is constructed.
z.config({ jitless: true })

export { z }
