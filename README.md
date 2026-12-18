# Academic IDE

A document editor for theses, papers and reports in which every source, the whole discussion and the whole draft stay in **one SubQ Savant context**. There is no retrieval step and no summarising: each request sends the complete project, including every earlier chat session.

Built for the SubQ Contextmaxxing Competition. Model: `subq-savant-1.4` (4M-token window).

![The editor: outline and sources on the left, the paginated document with a figure drawn by the Writer in the middle, the Writer's proposal on the right](docs/screenshots/editor.png)

This README also reports a pre-registered benchmark of the main claim. **The hypothesis was refuted**: on contradiction detection, one 3.86M-token request found fewer planted contradictions than a retrieval pipeline using the same model. The numbers and what they mean are in [Benchmark](#benchmark).

## What it does

- **Word-like editor.** Paginated pages (A4, Letter or Legal, margins, orientation), fonts, headings, lists, tables, images, formulas (LaTeX), page numbers per chapter, zoom.
- **One project, three panels.** Chapters with their outline and the source list on the left, the document in the middle, the agents on the right. Both side panels can be resized by dragging their inner edge or hidden; the widths are kept in the browser.
- **Sources.** Add a PDF, DOCX, TXT or MD file, or a link. Title, authors, year and DOI are extracted and can be edited. A source opens in two views: *Text*, the extracted text the agents read and quote, and *Original*, the published PDF with its figures and tables, fetched from the publisher when it is opened.
- **Savant, one agent for plain requests.** Ask a question, ask for sources on a topic, or ask for a section or a whole paper, without choosing a tool first. Savant searches the open-access literature (OpenAlex), adds the full text of the works it picks as sources, and hands writing to the Writer. With a Firecrawl key it can also search the web.
  - Three modes, chosen under the message box. *Review*: proposals wait in the panel for Insert or Discard. *Auto-insert*: proposals go straight into the document under their headings (undo with Ctrl+Z). *Plan*: Savant changes nothing; it searches, proposes a plan with real candidate works and waits for "Approve and run".
  - When a decision is the author's to make, Savant asks first: up to four questions, each with two to four answers to pick from.
  - A turn belongs to the project, not to the browser tab: it goes on when the page is reloaded or closed, and only Stop ends it early. Where one request is time-limited (300 s on Vercel), a long turn pauses and the open page continues it with a new request by itself, and long writing is handed to the Writer in a request of its own.
  - Sources it adds are listed under its answer with a Remove button, and proposals stay in the panel with their Insert button after a reload.
  - A reasoning-effort picker (Default, Low, High, Max) sits next to the mode.
- **Four specialist agents on the same context**, chosen with the Agent picker under the message box.
  - *Researcher* surveys all sources for a question.
  - *Writer* proposes text with a citation after every sentence that relies on a source. You insert or discard it. Inserted text is filed under the headings the chapter already has, so a template's outline is filled in, not repeated. It also writes tables and figures (bar chart, line chart or flow diagram), drawn as SVG in the proposal and placed in the document as an image. A chart is kept only when every plotted value appears in a quoted passage of a source; otherwise it is dropped.
  - *Citation* finds a supporting passage for a sentence you wrote, or says that no source supports it.
  - *Reviewer* scans the whole project for contradictions: draft against sources, draft against earlier decisions, discussion against sources, chapter against chapter, source against source.
- **Sessions that do not forget.** You can start a new chat session or go back to an earlier one. Sessions only tidy the panel: Savant still reads all of them on every request.
- **Citation tallies.** Savant sees Scite's public counts of supporting, contradicting and mentioning citations with each literature search result. With a Scite key on a paid plan (chosen in the key dialog, or `SCITE_PLAN=paid` for the server's key), it can also search the sentences in which papers cite a claim and ask for papers related to a DOI.
- **Citations are evidence.** A citation stores the source and the quoted passage. Clicking it goes to the reference list, and from there to the source with the passage highlighted.
- **Reference list.** Generated from the citations in APA 7, IEEE, Chicago author-date or Harvard. Changing the style updates every citation and the list.
- **Templates.** Blank, thesis (skripsi), journal article, IEEE paper, APA 7 paper, Harvard-style report, book, report. A template sets the chapters and headings, the citation style and the page, and gives the Writer the conventions of that format (heading numbering, abstract rules, register), so generated text arrives in that shape.
- **Export.** DOCX (sections, page numbers, equations, figures, reference list) and PDF through the browser's print dialog.
- **Accounts.** Every project belongs to an account (email and password); only its owner can open or change it.

## A short tour

The screenshots show a small demo project built from the *Journal article* template: three open-access papers from the benchmark corpus, one decision recorded in the chat ("the Methods include only randomized controlled trials"), and a draft whose Introduction and Results were written by the Writer agent, including the bar chart above. Three sentences were then written wrong on purpose to give the Reviewer something to find: a sample size, a reversed result, and a Methods paragraph that pools observational studies.

**Consistency check.** One Reviewer request over the sources, the conversation and the draft (40 s on this project). Each finding shows the two passages that cannot both be true, quoted word for word, with a link to each. Here it found all three: the wrong sample size (255 against 155 in the paper), the reversed result, and the Methods paragraph that departs from the decision made earlier in the chat. It also found a fourth: the reversed sentence now disagrees with the Writer's own figure, which still shows the source's values.

![Findings of the Reviewer, each with two verbatim quotes and a suggested fix](docs/screenshots/findings.png)

**From a citation to the reference list.** Clicking a citation in the text goes to its entry in the reference list, which is the last page of the document and uses the same page size, margins and page numbering.

![The reference list as the last page of the document, with the clicked entry marked](docs/screenshots/references.png)

**From the reference list to the evidence.** Clicking the entry opens the source at the passage the citation is based on. The *Original* tab above it shows the published PDF instead.

![The source text with the cited passage highlighted](docs/screenshots/source.png)

**Finding more literature, in Plan mode.** Asked for two more open-access trials, Savant ran two OpenAlex searches and answered with a plan: what it understood the goal to be, the candidate works with the reason each one fits, and the steps it would take once approved. Nothing was added to the project until the plan is approved.

![Savant in Plan mode: two literature searches, a table of candidate trials, and the steps it would take after approval](docs/screenshots/plan.png)

## How Savant is used

Each request is built from one append-only ledger, in this order:

```text
[fixed instructions] [SOURCES s0001..sNNNN] [HISTORY: every chat turn and agent output] [DRAFT] [task of the agent]
```

- **Sources come first** and never change, so editing the draft leaves the largest part of the prompt identical. With the same `prompt_cache_key`, the second and third benchmark requests read 3,863,424 of 3,863,543 prompt tokens from cache.
- **Agents are tasks, not separate contexts.** Every agent reads the same ledger and its output is appended to it, so the Writer sees what the Reviewer found and what you decided earlier.
- **Nothing is trusted without a quote.** Findings and citations must carry a verbatim quote and the id of the block it comes from. The server looks the quote up in the stored text and drops what it cannot find.
- **Token budget.** The characters-per-token ratio is calibrated from `usage.prompt_tokens` of real requests (about 4.2 on this corpus) and shown as a context meter.
- **Streaming.** Savant closes a connection that is silent for about five minutes, and a near-4M request takes longer than that, so every request is read as a stream.
- **Reasoning effort.** Reviewer and Citation use `high`. The Writer uses `low`: on a 45K-token project `high` took 237 s and `low` 28 to 103 s.

Measured on real requests (`bench/results/spike.json`, `bench/results/longctx-run*.json`):

| Request | Prompt tokens | Cached | Time |
| --- | --- | --- | --- |
| 1M tokens, first | 971,661 | 0 | 30 s |
| 1M tokens, repeated | 971,661 | 971,648 | 12 s |
| Contradiction scan, run 1 | 3,863,543 | 0 | 12 min |
| Contradiction scan, run 2 | 3,863,543 | 3,863,424 | 12 min |
| Contradiction scan, run 3 | 3,863,543 | 3,863,424 | 17 min |

The 1M rows use reasoning effort `low` and a short answer. The scans use `high` and return 36K to 57K output tokens, most of it reasoning.

## Benchmark

**Question.** In a project of about 3.9M tokens, does one Savant request find more cross-document contradictions than a retrieval pipeline with the same model?

**Hypothesis, fixed before any run.** Recall of the single request is at least 20 percentage points above a per-claim RAG baseline (chunks of about 1K tokens, BM25 top 20, under 32K tokens of context, generator Savant). Rejected if the difference is below 20 points or long-context recall is below 70%. Three runs per condition, no reruns after seeing results.

**Corpus.** 453 open-access CC BY papers on vitamin D supplementation from Europe PMC, a synthetic discussion history (776 turns) and a five-chapter draft: 3,863,543 prompt tokens. 40 contradictions were planted, 10 of each type, plus 30 consistent control statements to count false alarms. The corpus was frozen and hashed before the first run.

**Result: refuted.**

| Condition | Found per run (of 40) | Mean recall | Controls wrongly flagged (of 30) | Quotes located | Requests per run |
| --- | --- | --- | --- | --- | --- |
| Savant, one request | 14, 21, 18 | **44.2%** | 0, 0, 0 | 66.3% | 1 |
| RAG, generator Savant | 28, 28, 28 | **70.0%** | 3, 5, 2 | 98.5% | 954 |
| RAG, generator Claude Sonnet 5.5 (exploratory, one run) | 29 | 72.5% | 1 | 99.7% | 954 |

The difference is −25.8 points where +20 was required, and long-context recall is below 70%. Resampling the 40 plants gives a 95% interval of −40.0 to −10.8 points for the difference.

Recall by type:

| Type | Savant, one request | RAG, generator Savant |
| --- | --- | --- |
| Draft vs source | 40.0% | 90.0% |
| Discussion vs source | 43.3% | 100.0% |
| Draft vs discussion | 33.3% | 30.0% |
| Draft vs draft | 60.0% | 60.0% |

What the result says:

- **Retrieval wins when the two passages share words.** A changed number in the draft retrieves the paper it came from, and a 20-chunk context makes the mismatch easy to see. This is where the single request lost.
- **The single request finds what retrieval cannot reach.** Seven plants were found only by the long-context runs (p13, p21, p29, p30, p32, p37, p39). Six of them are method decisions that differ between chapters, or between the draft and the discussion, where the two passages have little wording in common.
- **The single request raised no false alarm** on the 30 controls in any run. The RAG baseline flagged 2 to 5 per run.
- **Cost.** One request of 3.9M prompt tokens against 954 requests and 16.4M prompt tokens per run.
- **Part of the gap is bookkeeping.** A third of the single request's findings were discarded because a verbatim quote carried the id of a neighbouring block. Accepting such quotes for every condition gives 25, 26, 27 of 40 (65.0%) against 28, 28, 28. This number was computed after the results were seen, so it is exploratory and not part of the verdict.

For a project of this size the two approaches are complementary: retrieval for checking numbers against sources, the full context for consistency of the document with itself and with earlier decisions.

**Change made after the benchmark.** The Reviewer in the app now keeps a verbatim quote that was filed under the wrong chapter or discussion turn and files it under the right one (`relocate` in `src/lib/agents/reviewer.ts`). Replaying the saved benchmark outputs through it, without new requests, keeps 25 of the 31 findings that had been discarded. The benchmark scripts still use strict matching, so the table above is reproducible; it reflects commit `ea86a73`.

Full per-plant table: [bench/results/summary.md](bench/results/summary.md). Protocol: [input/ideas/academic-ide-plan.md](input/ideas/academic-ide-plan.md). Every deviation from it: [knowledge/_meta/log.md](knowledge/_meta/log.md).

### Limits of the benchmark

- One topic, one corpus, 40 plants, three runs per condition.
- The discussion history and the draft are synthetic, assembled from templates around passages of the real papers. The planted contradictions were written by Savant and checked by hand.
- Some planted statements name a chapter other than the one they were placed in, which probably caused part of the wrong block ids.
- In each RAG run 5 to 7 of 954 requests failed on the first attempt (reasoning used the whole `max_tokens`) and were completed by repeating the same request. `bench/results/attempts.jsonl` records this.
- The Claude baseline differs from the long-context condition in both model and context, and was run once.
- Precision on findings that are neither plants nor controls was not judged.

## Run it

Requirements: Node.js 22 or newer and a SubQ API key.

```bash
npm install
npm run dev
```

Open <http://localhost:3000>, create an account, create a project, add sources and start writing. Projects are stored in a local SQLite file, `data/academic-ide.db` (another path with `ACADEMIC_IDE_DB`). For a deployment, set `TURSO_DATABASE_URL` and `TURSO_AUTH_TOKEN` and the same tables live in a Turso database instead; they are created on first use. Every project belongs to an account (email and password); only its owner can open or change it.

On Vercel the agent routes run for at most 300 s per request, so a Savant turn pauses at 170 s and the page sends the next request. Set `ACADEMIC_IDE_TURN_SECONDS` to change that budget, or to try the same behaviour locally.

The agents ask for your SubQ API key the first time you use them (key button in the agent panel). The key is stored in your browser's `localStorage`, sent in a request header to the app's own server and passed on to SubQ; it is never written to the database. To give the server a key of its own instead, copy `.env.example` to `.env.local` and set `SUBQ_API_KEY`: it is used for anyone who has not saved a key. The benchmark scripts read the key from that file.

```bash
npm test          # unit tests
npm run typecheck
npm run lint
```

## Reproduce the benchmark

The repository holds the manifest, the frozen history and draft, the ground truth and all run outputs. The full text of the papers is not committed; the first command downloads it from Europe PMC and the manifest hash verifies it.

```bash
# 1. Download the corpus (CC BY full text, about 20M characters)
npx tsx scripts/acquire-corpus.ts --query '"vitamin D" AND supplementation' --target-chars 14400000

# 2. Score the committed runs (no API calls)
npx tsx bench/score.ts

# 3. Or run the conditions yourself. A run file is never overwritten, so move bench/results aside first.
npx tsx --env-file=.env.local bench/run-longctx.ts --run 1
npx tsx --env-file=.env.local bench/run-rag.ts --generator savant --run 1
```

One long-context run is a single request of 12 to 17 minutes. One RAG run is 954 requests and takes one to two hours at nine concurrent requests. `bench/build.ts` creates a new frozen corpus with different plants; it refuses to overwrite the committed one.

## Known limitations

- No collaboration: a project belongs to one account and cannot be shared.
- Four citation styles from a small built-in formatter. Articles, books and web pages are formatted the same way.
- Savant finds literature through OpenAlex only, and only open-access works whose full text it can download; publishers that refuse automated downloads are skipped. Without `OPENALEX_API_KEY` the searches share a small free daily budget per IP address. A Firecrawl key (optional, in the key dialog or `FIRECRAWL_API_KEY`) is used as a second attempt for those pages. Scite statement search and related papers need a paid Scite plan; without one only the public tallies are used.
- The *Original* view of a source depends on the publisher: some refuse the download (for example with HTTP 403), and the view then offers a link to open the original in a new tab.
- A turn that keeps running after the page is closed is held in the server's memory. On a serverless host a request can end without cleanup, so a turn older than the request limit is treated as finished.
- Figures are bar charts, line charts and flow diagrams only.
- The Researcher works on the sources already in the project; it does not search the web.
- PDF export uses the browser's print dialog, so page breaks can differ slightly from the editor.
- No find and replace, custom paper sizes, track changes or comments.
- Templates do not reproduce a publisher's full layout: the IEEE template is single column with one margin value, and line spacing and font size stay at the editor defaults.
- The token count is an estimate until a request returns real usage.

## Built with

Next.js 16, React 19, TypeScript, Tailwind CSS 4, TipTap 3 with `tiptap-pagination-plus`, KaTeX, the OpenAI SDK pointed at `https://api.subq.ai/v1`, `docx`, `unpdf`, `mammoth`, SQLite through `@libsql/client` (a local file, or Turso when deployed).

## License

The code is released under the [MIT License](LICENSE). The benchmark papers keep their own licence, see below.

## Data and credits

The benchmark papers are open-access articles under CC BY, obtained from [Europe PMC](https://europepmc.org/). `bench/corpus/manifest.json` lists every article with its PMC id, authors, DOI and licence. Quotes from these papers appear in the run outputs under `bench/results/`.
