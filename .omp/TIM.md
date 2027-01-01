# Orkestrasi Tim Multi-Agent (`omp`)

Dokumen ini mengatur cara kerja tim pengembangan produk multi-agent di repositori `fintrack-saas` menggunakan `omp`.
Keputusan routing `product-owner`, `frontend-specialist`, dan `backend-specialist` merujuk pada [ADR-114](file:///D:/01_Projects/digital-wellness/fintrack-saas/docs/decisions/114-local-product-owner-and-specialists.md).

## 1. Susunan Tim

| Agent | Sumber | Model Role | `spawns` | Peran Utama |
| :--- | :--- | :--- | :--- | :--- |
| `product-owner` | `.omp/agents/product-owner.md` | default | `frontend-specialist`, `backend-specialist` | PM/orchestrator: terjemahkan kebutuhan, tanya klarifikasi bila perlu, koordinasi spesialis (memakai `task.maxRecursionDepth: 2` di `.omp/config.yml`). |
| `architect` | `.omp/agents/architect.md` | `plan` | `""` | Batas modul, kontrak API, skema data, usulan ADR. Read-only terhadap kode produksi. |
| `designer` | bundled `omp` | `designer` | — | Desain UI/UX dan tata letak komponen. |
| `frontend-specialist` | `.omp/agents/frontend-specialist.md` | default | `false` | Implementasi UI/presentasi (`frontend/app/**` non-Route Handler, komponen, hooks). |
| `backend-specialist` | `.omp/agents/backend-specialist.md` | default | `false` | Route Handlers, Server Actions, validasi/auth server, `supabase/**`, `backend/**`, `mcp-server/**`. |
| `qa` | `.omp/agents/qa.md` | `default` | `""` | Menulis & menjalankan tes dari kriteria penerimaan; hanya menyentuh file tes. |
| `reviewer-tim` | `.omp/agents/reviewer-tim.md` | `slow` | `""` | Review diff, kontrak client-server, dan risiko keamanan; read-only (`file:line`). |
| `docs-writer` | `.omp/agents/docs-writer.md` | `plan` | `""` | Dokumentasi, teks UI/copy, changelog, dan rumusan PR dari diff/commit; tidak mengubah kode aplikasi. |
| `release` | `.omp/agents/release.md` | `default` | `""` | CI, kesiapan deploy, changelog, dan rencana rollback; aktif hanya menjelang rilis. |

## 2. Alur Kerja

```text
product-owner (PM)
   │
   ▼
architect
   │
   ├──► designer ∥ kontrak backend-specialist
   │
   ▼  [Gerbang Persetujuan #1: Arsitektur & Kontrak]
   │
   ├──► frontend-specialist ∥ backend-specialist   (isolated: true)
   │
   ▼  [Gerbang Persetujuan #2: Sebelum Implementasi Paralel / Sebelum Merge]
   │
  qa ──► reviewer-tim ──► docs-writer (changelog / draf PR, atau sesuai kebutuhan) ──► [Gerbang Persetujuan #3: Sebelum Merge & Rilis] ──► release
```

## 3. Aturan Kepemilikan & Paralelisme

- **Satu pemilik per file:** Tidak boleh ada dua worker menyentuh file yang sama. Batas kepemilikan `frontend-specialist` vs `backend-specialist` mengikuti ADR-114 dan `AGENTS.md`. `qa` hanya menyentuh file tes.
- **Paralelisme aman:** Yang boleh dijalankan paralel hanya subtugas independen dengan daftar file yang **tidak tumpang tindih**.
- **Isolasi wajib untuk penulis kode:** Worker yang mengedit file harus dijalankan dengan `isolated: true` (`task.isolation.enabled: true`, `isolation.backend: auto`, `task.isolation.merge: patch`).
- **Gerbang persetujuan manusia:**
  1. Sebelum arsitektur / ADR baru dikunci.
  2. Sebelum implementasi paralel (`frontend-specialist` ∥ `backend-specialist`) dijalankan.
  3. Sebelum merge patch/branch ke working tree utama dan sebelum eksekusi `release`.

## 4. Template Brief Spawn (Self-Contained)

Setiap child session `task` mulai **kosong** (hanya mewarisi workspace, skill, dan `context` batch). Setiap brief wajib mandiri dan memuat:

```markdown
- **Tujuan (Outcome):** Aktor dan hasil terukur yang ingin dicapai.
- **Artefak Masukan:** Path ke PRD, ADR, kontrak API/skema, atau file rujukan.
- **File yang Boleh Disentuh:** Daftar path/glob eksplisit (atau nyatakan `READ-ONLY`).
- **Kriteria Selesai:** Perilaku yang harus terpenuhi dan cek/tes yang wajib dijalankan.
- **Format Laporan:** Kembalikan output terstruktur:
  - `summary`: ringkasan hasil
  - `artifacts`: daftar file/artefak yang dihasilkan atau diubah
  - `verification`: perintah cek/tes yang dijalankan beserta hasilnya
  - `open_questions`: pertanyaan terbuka atau blocker (kosongkan jika tidak ada)
```

## 5. Catatan Biaya & Kapasitas

- Setiap worker `task` membuka sesi LLM penuh dengan konteksnya sendiri.
- `task.maxConcurrency` dibatasi `4` secara global untuk mencegah lonjakan beban dan biaya.
- Hindari fan-out besar pada jam sibuk provider; gunakan `architect`/`reviewer-tim` (`plan`/`slow`) hanya untuk penalaran mendalam, dan batasi `release` hanya menjelang rilis.
