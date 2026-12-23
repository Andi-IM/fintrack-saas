import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { render, screen } from '@testing-library/react'
import LoginPage from '@/app/login/page'

describe('LoginPage', () => {
  const originalEnv = { ...process.env }

  beforeEach(() => {
    process.env = { ...originalEnv }
  })

  afterEach(() => {
    process.env = { ...originalEnv }
  })

  it('renders OAuth only for production self-hosted deployments even with local flag + loopback URL', async () => {
    process.env.NODE_ENV = 'production'
    delete process.env.VERCEL
    process.env.FINTRACK_LOCAL_PASSWORD_LOGIN = 'true'
    process.env.NEXT_PUBLIC_SUPABASE_URL = 'http://localhost:54321'
    process.env.AUTHORIZED_EMAIL = 'owner@example.com'

    const page = await LoginPage({ searchParams: Promise.resolve({ message: '' }) })
    render(page)

    expect(screen.getByRole('button', { name: /Continue with GitHub/i })).toBeInTheDocument()
    expect(screen.queryByLabelText(/^email$/i)).not.toBeInTheDocument()
    expect(screen.queryByText(/Masuk ke Vault/i)).not.toBeInTheDocument()
  })

  it('renders credential form in explicitly enabled local development', async () => {
    process.env.NODE_ENV = 'development'
    process.env.FINTRACK_LOCAL_PASSWORD_LOGIN = 'true'
    process.env.NEXT_PUBLIC_SUPABASE_URL = 'http://127.0.0.1:54321'
    process.env.AUTHORIZED_EMAIL = 'owner@example.com'

    const page = await LoginPage({ searchParams: Promise.resolve({ message: '' }) })
    render(page)

    expect(screen.getByLabelText(/^email$/i)).toHaveValue('')
    expect(screen.getByLabelText(/^kata sandi$/i)).toHaveValue('')
    expect(screen.queryByRole('button', { name: /Continue with GitHub/i })).not.toBeInTheDocument()
  })
})
