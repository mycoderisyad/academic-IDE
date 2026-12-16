---
title: "Academic IDE — Long-Session Academic Workspace"
type: plan
created: 2026-12-16
updated: 2026-12-16
status: pre-registered
author: mixed
design: "[[academic-ide-design]]"
---

# Academic IDE — Research Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use `research-superpowers:executing-research-plan` to run this plan task by task. Tasks use checkbox (`- [ ]`) syntax for TodoWrite integration.

**Research Question:** Untuk workspace dokumen akademik berisi ~3,9M token (sumber + history + draft), apakah Savant satu-request mendeteksi kontradiksi lintas dokumen lebih lengkap daripada pipeline retrieval dengan generator yang sama?

**Hypothesis (pre-registered, immutable — dibekukan 2026-12-16 lewat approval plan):** Pada korpus beku ~3,9M token input berisi 40 kontradiksi tanam, recall Savant satu-request ≥ 20 poin persentase di atas baseline RAG per-klaim (chunk ~1K token, BM25 top-20, generator Savant, konteks ≤ 32K).

**Falsification Criteria:** H ditolak jika selisih rata-rata recall < 20 pp **atau** recall long-context < 70%.

**Stop Criterion:** 3 run per kondisi pada manifest korpus yang di-hash; tidak ada run tambahan setelah hasil terlihat.

**Method:** Bangun korpus beku (paper CC-BY + history + draft sintetis) dengan 40 kontradiksi tanam berlabel, 10 per tipe: draft↔sumber, draft↔history, history↔sumber, draft↔draft antar bab berjauhan. Jalankan contradiction scan di dua kondisi (long-context satu request vs RAG per-klaim), lalu hitung recall terhadap ground truth.

**Metrik sekunder (eksploratif):** precision pada 20 temuan non-tanam (cek manual), quote-grounding rate, latency, token aktual, kontradiksi antar-sumber berlabel "contrasting" Scite bila key tersedia.

**Output target:** repo publik + README + video demo + post X + form entry (deadline Sabtu 19 Des 2026 14:59 WIB; target submit 10:00 WIB)

**Language:** UI/README English, dokumen internal Indonesia

---

## Data Sources

- Europe PMC Open Access (CC-BY), topik default suplementasi vitamin D dan outcome klinis — *acquire pending*
- History diskusi sintetis ~150K token — *generate pending*
- Draft skripsi sintetis ~60K token — *generate pending*
- Scite Smart Citations — *opsional, butuh API key plan Pro*

## Tasks

Urutan task = urutan prioritas.

### Task 0: Setup artefak

**Files:** `input/ideas/academic-ide-{design,plan}.md`, `knowledge/_meta/log.md`, `.gitignore`, `.env.example`

- [ ] Simpan design + plan
- [ ] `git init`
- [ ] Scaffold Next.js + TypeScript (docs terkini via Context7)

### Task 1: Spike Savant (gate biaya/latency)

**Files:** `scripts/spike.ts`, `bench/results/spike.json`

- [ ] Request 200K, lalu ~1M, lalu ~3,9M token teks; catat `usage`, latency, harga di console, rasio char/token
- [ ] Ulang dengan `prompt_cache_key` sama; catat `cached_tokens`
- [ ] Kalau 3,9M ditolak, turun per 50K sampai lolos; angka itu jadi budget resmi
- [ ] Lapor ke user sebelum lanjut kalau biaya/latency tidak masuk akal

### Task 2: Ledger + Savant client

**Files:** `src/lib/ledger/{schema,serialize,budget}.ts`, `src/lib/savant/{client,scheduler}.ts`, `src/lib/db.ts`

- [ ] Skema SQLite (project, source, event, draft)
- [ ] Serializer deterministik + token budget
- [ ] Scheduler single-flight + backoff, streaming
- [ ] Unit test: serialisasi sama → byte identik; append event tidak mengubah prefix sumber

### Task 3: Ingest sumber

**Files:** `src/lib/sources/{upload,europepmc,types}.ts`, `scripts/acquire-corpus.ts`, `bench/corpus/manifest.json`

- [ ] Upload PDF/DOCX/TXT/MD → teks + metadata
- [ ] Adapter Europe PMC (search + full text CC-BY)
- [ ] Skrip korpus: unduh sampai ~3,6M token sumber, tulis manifest (ID, lisensi, hash)

### Task 4: Contradiction detection

**Files:** `src/lib/agents/reviewer.ts`, `src/lib/agents/schemas.ts`, `src/app/api/review/route.ts`

- [ ] Structured output `{id, type, claims[{locator, quote}], explanation, severity}`
- [ ] Validasi kutipan verbatim di server; temuan tanpa kutipan valid dibuang

### Task 5: Benchmark

**Files:** `bench/{plant,build-history,run-longctx,run-rag,score}.ts`, `bench/ground-truth.json`, `bench/results/*.json`

- [ ] Generate history + draft
- [ ] Tanam 40 kontradiksi berlabel, bekukan manifest (hash)
- [ ] 3 run long-context
- [ ] 3 run RAG
- [ ] `score.ts` → recall per tipe, selisih, verdict H

### Task 6: UI inti (shell Word + IDE)

**Files:** `src/app/project/[id]/page.tsx`, `src/components/{Explorer,EditorTabs,Ribbon,DocEditor,SourceViewer,AgentPanel,FindingsList,ContextMeter}.tsx`

- [ ] Layout 3 panel resizable; Explorer (Dokumen per bab + outline heading, Sources, Temuan); tab editor
- [ ] Editor TipTap + ribbon tahap 1: style heading, font family/size, B/I/U, warna/highlight, list, align, line spacing, indent, tabel, gambar, undo/redo, status bar jumlah kata
- [ ] Pagination + Page Setup (ukuran kertas, margin, orientasi, header/footer, nomor halaman, page break): baca docs ekstensi, cek lisensi, timebox 2 jam; gagal → fallback lembar menerus dan catat di Deviations Log
- [ ] Agent panel: satu timeline streaming, pemilih role, meter token konteks
- [ ] Source manager: tambah file/link, ekstraksi + edit metadata; SourceViewer dengan highlight kutipan; klik temuan/chip melompat ke kutipan
- [ ] Ribbon tahap 2 (setelah Task 9): find & replace, zoom, sisa daftar paritas Word

### Task 7: Agent Researcher, Writer, Citation

**Files:** `src/lib/agents/{researcher,writer,citation,run}.ts`, `src/app/api/agent/route.ts`

- [ ] Writer mengeluarkan patch terstruktur dengan accept/reject
- [ ] Researcher via function calling ke source provider
- [ ] Tiap output di-append ke ledger; tombol "run all" bergiliran

### Task 8: Sitasi + bibliografi + living document

**Files:** `src/lib/citations/{csl,format}.ts`, `src/components/CitationNode.tsx`

- [ ] Chip sitasi inline `{sourceId, quote, offset}`; klik = buka SourceViewer di kutipan
- [ ] Auto-sitasi: Writer wajib menyertakan sitasi; Citation agent menawarkan sitasi untuk kalimat user dan menandai klaim tanpa dukungan
- [ ] Pemilih citation style (CSL: APA, IEEE, Chicago, Harvard) yang me-render ulang semua chip + dokumen Daftar Pustaka
- [ ] Reopen project lalu chat tanpa upload ulang

### Task 9: Export DOCX + template skripsi/jurnal

**Files:** `src/lib/export/docx.ts`, `src/lib/templates/{skripsi,jurnal}.ts`

- [ ] Export DOCX dengan heading, sitasi, daftar pustaka, page setup
- [ ] Template skripsi dan jurnal (outline + style)

**Garis potong:** Task 10 dan 11 dikerjakan hanya kalau Task 0–9 dan 12 sudah aman.

### Task 10: Export PDF + template buku/laporan

**Files:** `src/lib/export/pdf.ts`, `src/lib/templates/{buku,laporan}.ts`

- [ ] Export PDF
- [ ] Template buku dan laporan

### Task 11: Adapter Scite + Firecrawl

**Files:** `src/lib/sources/{scite,firecrawl}.ts`

- [ ] Adapter Scite (aktif kalau `SCITE_API_KEY` ada)
- [ ] Adapter Firecrawl (aktif kalau `FIRECRAWL_API_KEY` ada)

### Task 12: Submission (Sabtu pagi)

**Files:** `README.md`, `docs/demo.mp4`

- [ ] README: cara pakai Savant, angka token aktual, tabel hasil benchmark, cara reproduksi, kredit lisensi
- [ ] Rekam demo
- [ ] Push repo publik, post X, isi form — masing-masing dikonfirmasi ke user dulu

## Verification

The project is complete when:

- [ ] `npm run test` dan `npm run build` exit 0
- [ ] Satu request contradiction scan dengan `usage.prompt_tokens` ≥ 3,5M tercatat di `bench/results/`
- [ ] `bench/score.ts` menghasilkan tabel recall 3×2 run dan verdict H: confirmed / refuted / inconclusive — exploratory
- [ ] Quote-grounding rate temuan yang ditampilkan = 100%
- [ ] E2E di browser: buat project → tambah sumber → chat → run 4 agent → accept patch → sisip sitasi → bibliografi → export DOCX terbuka di Word
- [ ] Reopen project: chat menjawab dari sumber tanpa upload ulang
- [ ] Repo publik tanpa secret dan tanpa full text non-CC-BY; post X + form terkirim sebelum deadline

## Deviations Log

Append ke `knowledge/_meta/log.md` setiap scope, method, atau data source berubah setelah pre-registration. Referensikan slug `academic-ide`. Hasil yang menyimpang dari plan ditandai eksploratif.
