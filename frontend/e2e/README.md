# FinTrack SaaS E2E Testing

Direktori ini berisi seluruh infrastruktur pengujian *End-to-End* (E2E) dan *Performance Testing* untuk aplikasi FinTrack SaaS. Kami menggunakan **WebdriverIO** (dengan Mocha) untuk pengujian E2E dan **Lighthouse CI** untuk pengujian performa.

## 📂 Struktur Direktori

- `test/specs/`: Berisi skenario tes E2E utama.
  - `auth.e2e.js`: Tes simulasi proses login/logout.
  - `bank-statements.e2e.js`: Tes alur pengunggahan, ekstraksi, dan manajemen *bank statements*.
  - `cash-flow.e2e.js`: Tes fitur pencatatan dan pengelolaan arus kas manual.
  - `receipts.e2e.js`: Tes fitur pemindaian, pengeditan, dan penyimpanan struk belanja.
- `scripts/`: Berisi *script* pembantu eksekusi tes (seperti `run-alternated-tests.js`).
- `wdio.conf.js`: Konfigurasi utama WebdriverIO, di mana integrasi server Next.js dan *mocking environment* diatur.

## 🛠️ Cara Menjalankan Tes

Pastikan Anda berada di direktori `frontend/e2e` dan telah menjalankan `pnpm install`, kemudian gunakan *script* berikut:

| Perintah | Deskripsi |
| --- | --- |
| `pnpm run test` | Menjalankan seluruh *suite* E2E WebdriverIO secara berurutan. |
| `pnpm run test:perf` | Menjalankan *Lighthouse CI* untuk audit performa (Desktop). |
| `pnpm run test:perf:mobile` | Menjalankan *Lighthouse CI* dengan metrik *Mobile*. |
| `pnpm run test:alternated` | Menjalankan *script* custom untuk tes selang-seling (jika diperlukan untuk manajemen *state* khusus). |

## 🧠 Arsitektur & Isolasi Pengujian

Proyek ini mendesain *testing environment* yang **sepenuhnya terisolasi** dari internet (Supabase), membuat tes berjalan super cepat dan terhindar dari *flaky network errors*.

1. **Auth Bypass (dev server saja):**
   E2E tidak memanggil Github OAuth sungguhan. WebdriverIO menyuntikkan *dummy cookie* (`fintrack_fake_session`), dan server `next dev` mengaktifkan `FakeAuthService` karena `FINTRACK_E2E='true'` (lihat ADR-097). Flag ini server-only dan ditolak oleh build/start produksi.
2. **File-System Mock Database (`.e2e-db.json`):**
   Sebelum setiap *suite*, `wdio.conf.js` memanggil `POST /api/e2e/reset` dengan header `Authorization: Bearer $FINTRACK_E2E_RESET_SECRET` plus cookie sesi fake; reset yang gagal menggagalkan suite. UI berinteraksi murni ke file ini menggunakan `FakeRepository`.

> **Catatan:** `NEXT_PUBLIC_IS_TESTING` dan `BYPASS_AUTH` sudah tidak dipakai lagi. Performa produksi diukur oleh runner terpisah dengan build normal dan Supabase disposable, bukan dari server fake.
