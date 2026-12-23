import { NextRequest, NextResponse } from 'next/server'
import type { User } from '@supabase/supabase-js'

export interface AuthService {
  login(origin: string): Promise<void>
  loginWithPassword(email: string, password: string): Promise<{ error: unknown; user: User | null }>
  logout(): Promise<void>
  signOut(): Promise<void>
  isVaultMember(): Promise<{ data: boolean | null; error: unknown }>
  updateSession(request: NextRequest): Promise<NextResponse>
  getUser(): Promise<{ data: { user: User | null }; error: unknown }>
}
