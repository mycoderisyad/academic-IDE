---
title: "Apakah Savant satu-request mendeteksi kontradiksi lintas dokumen pada ~3,9M token lebih lengkap daripada pipeline retrieval?"
type: design
created: 2026-12-16
updated: 2026-12-16
tags: [long-context, academic-writing, contradiction-detection, multi-agent, subq-savant]
status: approved
author: mixed
---

# Academic IDE — Long-Session Academic Workspace

## Research Question

Untuk workspace dokumen akademik berisi ~3,9M token (sumber + history diskusi + draft), apakah SubQ Savant dalam satu request mendeteksi kontradiksi lintas dokumen lebih lengkap daripada pipeline retrieval dengan generator yang sama?

## Relevance (brief)

Entry untuk SubQ Contextmaxxing Competition (deadline Jumat 18 Des 2026 23:59 PT = Sabtu 19 Des 14:59 WIB). Juri menilai "use of long context" sebagai tie-breaker: project yang jalan sama baiknya di model konteks kecil + retrieval tidak akan menang.

Pain point nyata: riset panjang dipecah jadi banyak sesi chat ditambah file "master context" untuk handoff, karena takut auto-compact dan halusinasi. Akibatnya argumen, sitasi, dan fakta jadi tidak konsisten, dan setelah dokumen jadi, sumber harus di-upload ulang untuk bertanya lagi.

## Method

Mixed: product build + satu studi kuantitatif pre-registered (lihat [[academic-ide-plan]]).

### Arsitektur

```text
Ledger (append-only, serialisasi deterministik -> prefix byte-stable)
  [instruksi statis][SUMBER s001..sNNN, immutable, terbesar]
  [EVENT LOG: turn chat, output agent, patch draft][DRAFT terkini di ekor]
        + instruksi role -> 1 request Chat Completions (streaming)
```

- Sumber di depan supaya edit draft tidak merusak cache prefix.
- Agent = role prompt di ujung ledger yang sama, jalan bergiliran:
  - Researcher: function calling ke source provider.
  - Writer: mengeluarkan patch dokumen terstruktur, user accept/reject.
  - Reviewer/Consistency: contradiction scan dengan structured output.
  - Citation: cek klaim vs sumber, sisipkan sitasi.
- Scheduler single-flight: satu request konteks-penuh per menit, backoff + jitter untuk 429.
- Token budget: input target 3,9M token aktual, sisanya untuk reasoning + output; estimasi dikalibrasi dari `usage.prompt_tokens`.
- Anti-halusinasi: tiap temuan wajib membawa kutipan verbatim + ID sumber; server menolak temuan yang kutipannya tidak ditemukan di ledger.
- Source provider = adapter: upload file (wajib), Europe PMC (default gratis), Scite + Firecrawl (opsional, aktif kalau key ada).

### UI Design

Arahan user 16 Des: seperti MS Word, ditambah panel agent ala IDE dan struktur project.

```text
+--------------------------------------------------------------------------------+
| Project | Template | Citation style (APA/IEEE/Chicago..) | Export | ctx 3,1M/4M |
+------------------+-----------------------------------------+-------------------+
| EXPLORER         | [Bab 1 x] [Bab 2 x] [src: Luo 2009 x]   | AGENT             |
| v Dokumen        | ribbon: style, B I U, list, align, tabel| mode: Chat        |
|   Bab 1          | +-------------------------------------+ |  Researcher       |
|    1.1 Latar..   | |  lembar A4, Times 12, spasi 1.5     | |  Writer           |
|    1.2 Identif.. | |  ...teks (Luo & Qi, 2009) teks...   | |  Reviewer         |
|   Bab 2          | |        ^ chip sitasi, klik = bukti  | |  Citation         |
|   Daftar Pustaka | +-------------------------------------+ | timeline 1 sesi   |
| v Sources (42)   |  status: kata, halaman, bahasa          | patch: accept/rej |
|   + File  + Link |                                         | [ ketik pesan.. ] |
| v Temuan (7)     |                                         |                   |
+------------------+-----------------------------------------+-------------------+
```

- **Kiri, Explorer** (pengganti Navigation pane Word): Dokumen per bab sebagai file terpisah dengan outline heading di bawahnya, Sources, Temuan kontradiksi. Daftar Pustaka = dokumen yang digenerate, bukan diketik.
- **Tengah, Editor** bertab seperti IDE: ribbon ala Word, lembar A4. Tab bisa berisi bab atau source viewer.
- **Paritas Word**: Page Setup (A4/Letter/Legal/custom, margin, orientasi), font family + size, warna/highlight, line spacing, indent, alignment, style heading, list bernomor/bullet, tabel, gambar, page break, header/footer + nomor halaman, find & replace, undo/redo, zoom, word count. Pagination asli memakai ekstensi gratis (kandidat: TipTap Pagination Plus); fallback lembar menerus dengan halaman asli hanya di export.
- **Kanan, Agent**: satu timeline sesi (tidak ada "New chat"), pilih role, output Writer tampil sebagai patch yang di-accept/reject.
- **Source manager bawaan (pengganti Zotero)**: tambah lewat file (PDF/DOCX/TXT/MD) atau link; metadata (penulis, tahun, judul, DOI) diekstrak otomatis dan bisa diedit; tiap source punya ID stabil yang sama dengan ID di ledger.
- **Auto-sitasi**: kalimat yang ditulis Writer selalu datang dengan sitasi + kutipan pendukung. Untuk kalimat yang diketik user, Citation agent mencari sumber pendukung di seluruh ledger dan menawarkan sitasi; kalimat tanpa dukungan ditandai.
- **Sitasi sebagai evidence**: chip sitasi menyimpan `{sourceId, quote, offset}`. Klik chip membuka source di tab sebelah dengan kutipan ter-highlight. Ganti citation style mengubah semua chip + Daftar Pustaka sekaligus.

### Stack

Next.js + TypeScript, TipTap, OpenAI SDK (baseURL `https://api.subq.ai/v1`), SQLite untuk ledger/project, citation-js (CSL), `docx` untuk DOCX, print-to-PDF via headless browser. API tiap library diambil dari docs terkini sebelum dipakai.

## Data Sources / Material Basis

- Paper open-access berlisensi CC-BY dari Europe PMC (default), topik default suplementasi vitamin D dan outcome klinis.
- History diskusi sintetis dan draft skripsi sintetis yang digenerate dari paper nyata, ditanami kontradiksi berlabel.
- Scite Smart Citations (opsional, butuh API key plan Pro).

## Output Target

Other: repo publik + README + video demo + post X + form entry kontes.

## Expected Results

- Positif: recall long-context ≥ 20 pp di atas RAG dan ≥ 70%, pada request dengan `usage.prompt_tokens` mendekati 3,9M.
- Null/negatif: selisih < 20 pp atau recall < 70%. Dilaporkan apa adanya di README; produk tetap dikirim.

## Constraints terverifikasi (docs.subq.ai, 16 Des 2026)

- `subq-savant-1.4`: 4M token dibagi input + output; selalu reasoning (`low`/`high`/`max`); temperature terkunci 1; reasoning ditagih sebagai output.
- Rate limit default: 250 RPM, 5M input token/menit, 500K output token/menit, 10 concurrent, 5M concurrent input. Tidak ada header `Retry-After`. Alias `subq-savant-latest` masuk pool shared.
- Cache: `prompt_cache_key` yang sama tiap turn; hit di `usage.prompt_tokens_details.cached_tokens`.
- Aturan kontes: repo publik sampai pengumuman, README menjelaskan pemakaian Savant, karya orisinal, tanpa konten yang melanggar hak atau memuat data pribadi/rahasia.

## Ethical / Methodological Risks

- Lisensi: hanya sumber CC-BY; repo menyimpan manifest + skrip unduh, bukan full text.
- Materi riset pribadi user tidak masuk repo publik.
- Kontradiksi tanam bukan kontradiksi alami: recall pada data tanam bisa lebih tinggi daripada di dunia nyata. Dinyatakan di README.
- Temperature terkunci 1 → hasil tidak deterministik; diatasi dengan 3 run per kondisi.
- Baseline RAG harus fair: generator sama (Savant), retrieval per-klaim.

## Feasibility

±3 hari (16–19 Des 2026 WIB). Dependensi wajib hanya SubQ API key + saldo (sudah ada). Belum diverifikasi: harga Savant saat ini, latency request ~3,9M token, rasio karakter/token, perilaku cache.

## Scope Boundaries (what is NOT investigated)

Tidak dikerjakan: auth/multi-user, kolaborasi realtime, deploy produksi, tokenizer eksak, konteks 12M, sumber berbayar/paywall, track changes, komentar, mail merge, equation editor, SmartArt. Tidak diteliti: kualitas tulisan agent, perbandingan dengan model long-context lain.

## Next Step

Plan: [[academic-ide-plan]] (`input/ideas/academic-ide-plan.md`).
