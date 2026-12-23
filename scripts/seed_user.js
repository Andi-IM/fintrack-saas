const LOOPBACK_HOSTS = { localhost: true, '127.0.0.1': true, '[::1]': true }

function requireEnv(name) {
  const value = process.env[name]
  if (typeof value !== 'string' || value.trim() === '') {
    throw new Error(`Missing required environment variable: ${name}`)
  }
  return value.trim()
}

async function run() {
  const supabaseUrl = requireEnv('SUPABASE_URL')
  const serviceRoleKey = requireEnv('SUPABASE_SERVICE_ROLE_KEY')
  const email = requireEnv('AUTHORIZED_EMAIL')
  const password = process.env.FINTRACK_SEED_PASSWORD || ''

  let parsedUrl
  try {
    parsedUrl = new URL(supabaseUrl)
  } catch {
    throw new Error('SUPABASE_URL must be a valid URL')
  }
  if (parsedUrl.protocol !== 'http:' && parsedUrl.protocol !== 'https:') {
    throw new Error('SUPABASE_URL must use http or https')
  }
  if (LOOPBACK_HOSTS[parsedUrl.hostname] !== true) {
    throw new Error('SUPABASE_URL must point at localhost, 127.0.0.1, or [::1]')
  }
  if (!email.includes('@')) {
    throw new Error('AUTHORIZED_EMAIL must be a valid email address')
  }
  if (password.length < 12 || password === email) {
    throw new Error('FINTRACK_SEED_PASSWORD must be set to a strong local password (12+ characters)')
  }

  const baseUrl = parsedUrl.origin
  const authHeaders = {
    apikey: serviceRoleKey,
    Authorization: `Bearer ${serviceRoleKey}`,
    'Content-Type': 'application/json',
  }

  // Verify existing credentials first; never overwrite an existing user.
  const loginRes = await fetch(`${baseUrl}/auth/v1/token?grant_type=password`, {
    method: 'POST',
    headers: authHeaders,
    body: JSON.stringify({ email, password }),
  })

  if (loginRes.ok) {
    console.log(`Existing local user ${email} can sign in with the supplied password.`)
    return
  }

  const createRes = await fetch(`${baseUrl}/auth/v1/admin/users`, {
    method: 'POST',
    headers: authHeaders,
    body: JSON.stringify({ email, password, email_confirm: true }),
  })

  if (!createRes.ok) {
    const status = createRes.status
    if (status === 422 || status === 400) {
      throw new Error(
        `Local user ${email} already exists but the supplied password does not work. Refusing to overwrite; reset the password out of band.`
      )
    }
    throw new Error(`Failed to create local user ${email} (status ${status})`)
  }

  console.log(`Created verified local user ${email}.`)
}

run().catch((err) => {
  console.error(err instanceof Error ? err.message : 'Seed failed')
  process.exit(1)
})
