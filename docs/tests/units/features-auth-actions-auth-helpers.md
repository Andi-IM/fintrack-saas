# Test Case Document: auth-helpers

## Test Cases

| ID Test | Deskripsi | Langkah-langkah Pengujian | Data yang Diuji | Ekspektasi Hasil | Realita Hasil | Status |
|---------|-----------|---------------------------|-----------------|------------------|---------------|--------|
| TC-FAA-001 | should return APP_URL if specified | 1. Render test subject<br>2. Eksekusi kondisi | Sesuai mock data | - Asserts berhasil sesuai dengan deskripsi | Sesuai ekspektasi | Lulus |
| TC-FAA-002 | should return Vercel URL if NEXT_PUBLIC_VERCEL_URL is specified and APP_URL is not | 1. Render test subject<br>2. Eksekusi kondisi | Sesuai mock data | - Asserts berhasil sesuai dengan deskripsi | Sesuai ekspektasi | Lulus |
| TC-FAA-003 | should ignore forwarded and host headers outside production | 1. Render test subject<br>2. Eksekusi condition | No trusted origin environment variable | Uses http://localhost:3000, independent of request headers | Sesuai ekspektasi | Lulus |
| TC-FAA-003 | should ignore forwarded and host headers outside production | 1. Render test subject<br>2. Eksekusi condition | No trusted origin environment variable | Uses <http://localhost:3000>, independent of request headers | Sesuai ekspektasi | Lulus |
| TC-FAA-004 | should reject production OAuth without a trusted origin | 1. Set NODE_ENV=production<br>2. Leave APP_URL and NEXT_PUBLIC_VERCEL_URL unset<br>3. Resolve | No trusted origin environment variable | Rejects instead of trusting request headers | Sesuai ekspektasi | Lulus |
| TC-FAA-005 | should reject invalid configured origins in production | 1. Set NODE_ENV=production<br>2. Set invalid APP_URL and NEXT_PUBLIC_VERCEL_URL<br>3. Resolve | javascript:alert(1), https:// | Rejects instead of returning an untrusted origin | Sesuai ekspektasi | Lulus |
| TC-FAA-006 | should normalize APP_URL to its origin | 1. Set APP_URL with path and query<br>2. Resolve | https://custom-app.com/auth/callback?from=login | Returns https://custom-app.com | Sesuai ekspektasi | Lulus |
| TC-FAA-006 | should normalize APP_URL to its origin | 1. Set APP_URL with path and query<br>2. Resolve | <https://custom-app.com/auth/callback?from=login> | Returns <https://custom-app.com> | Sesuai ekspektasi | Lulus |
| TC-FAA-007 | should instantiate DefaultOriginResolver and resolve | 1. Render test subject<br>2. Eksekusi kondisi | Sesuai mock data | - Asserts berhasil sesuai dengan deskripsi | Sesuai ekspektasi | Lulus |
