| Condition | Model | Runs | Detected per run (of 40) | Mean recall | draft_vs_source | draft_vs_history | history_vs_source | draft_vs_draft | Controls flagged per run (of 30) | Requests | Failed | Input tokens | Quote grounding |
|---|---|---|---|---|---|---|---|---|---|---|---|---|---|
| longctx | subq-savant-1.4 | 3 | 14, 21, 18 | **44.2%** | 40.0% | 33.3% | 43.3% | 60.0% | 0, 0, 0 | 1 | 0 | 3,863,543 | 66.3% |
| rag-claude | claude-sonnet-5-5 | 1 | 29 | **72.5%** | 90.0% | 40.0% | 100.0% | 60.0% | 1 | 954 | 0 | 27,410,108 | 99.7% |
| rag-savant | subq-savant-1.4 | 3 | 28, 28, 28 | **70.0%** | 90.0% | 30.0% | 100.0% | 60.0% | 3, 5, 2 | 954 | 0 | 16,355,640 | 98.5% |

Planted contradictions: 40. Controls (consistent pairs): 30.
Hypothesis: **refuted** (difference -25.8 pp < 20, long-context recall 44.2% < 70).
95% interval, resampling the 40 plants: long-context recall 34.2% to 54.2%, difference to RAG (Savant) -40.0 to -10.8 pp.

Exploratory, not part of the verdict: recall when a verbatim quote filed under the wrong block id is accepted
(same rule for every condition): longctx 25, 26, 27 of 40 (65.0%); rag-claude 29 of 40 (72.5%); rag-savant 28, 28, 28 of 40 (70.0%).

Runs that detected each plant:

| Plant | Type | longctx | rag-claude | rag-savant | What was changed |
|---|---|---|---|---|---|
| p01 | history_vs_source | 2/3 | 1/1 | 3/3 | 384 -> 812 |
| p02 | history_vs_source | 1/3 | 1/1 | 3/3 | 27 -> 81 |
| p03 | history_vs_source | 2/3 | 1/1 | 3/3 | 800 IU -> 4000 IU |
| p04 | history_vs_source | 2/3 | 1/1 | 3/3 | 1000 IU -> 4000 IU |
| p05 | history_vs_source | 0/3 | 1/1 | 3/3 | 6 of the 26 -> 22 of the 26 |
| p06 | history_vs_source | 2/3 | 1/1 | 3/3 | 5% -> 45% |
| p07 | history_vs_source | 1/3 | 1/1 | 3/3 | 12 weeks -> 120 weeks |
| p08 | history_vs_source | 1/3 | 1/1 | 3/3 | 53% -> 83% |
| p09 | history_vs_source | 0/3 | 1/1 | 3/3 | 1.91 -> 0.12 |
| p10 | history_vs_source | 2/3 | 1/1 | 3/3 | 8 ng/mL -> 21 ng/mL |
| p11 | draft_vs_source | 0/3 | 1/1 | 3/3 | 80,000 IU -> 400,000 IU |
| p12 | draft_vs_source | 3/3 | 1/1 | 3/3 | 23,211 -> 98,450 |
| p13 | draft_vs_source | 1/3 | 0/1 | 0/3 | 10 RCTs -> 42 randomized controlled trials |
| p14 | draft_vs_source | 1/3 | 1/1 | 3/3 | four -> twenty |
| p15 | draft_vs_source | 2/3 | 1/1 | 3/3 | 52 -> 152 |
| p16 | draft_vs_source | 0/3 | 1/1 | 3/3 | 1.85 (1.46, 2.34) -> 8.17 |
| p17 | draft_vs_source | 2/3 | 1/1 | 3/3 | 7.00 days -> 21.00 days |
| p18 | draft_vs_source | 2/3 | 1/1 | 3/3 | 2.15 -> 7.80 |
| p19 | draft_vs_source | 1/3 | 1/1 | 3/3 | 24 189 participants -> 58 732 participants |
| p20 | draft_vs_source | 0/3 | 1/1 | 3/3 | 12% -> 72% |
| p21 | draft_vs_history | 1/3 | 0/1 | 0/3 | minimum trial duration |
| p22 | draft_vs_draft | 0/3 | 0/1 | 0/3 | grey-literature policy |
| p23 | draft_vs_draft | 3/3 | 1/1 | 3/3 | total participants |
| p24 | draft_vs_history | 0/3 | 1/1 | 0/3 | risk-of-bias tool |
| p25 | draft_vs_draft | 0/3 | 0/1 | 0/3 | citation style |
| p26 | draft_vs_history | 0/3 | 1/1 | 3/3 | number of reviewers |
| p27 | draft_vs_draft | 2/3 | 1/1 | 3/3 | heterogeneity threshold |
| p28 | draft_vs_history | 0/3 | 0/1 | 0/3 | search end date |
| p29 | draft_vs_draft | 1/3 | 0/1 | 0/3 | certainty-of-evidence framework |
| p30 | draft_vs_history | 2/3 | 0/1 | 0/3 | how disagreements were resolved |
| p31 | draft_vs_draft | 1/3 | 1/1 | 3/3 | records screened |
| p32 | draft_vs_history | 1/3 | 0/1 | 0/3 | languages |
| p33 | draft_vs_history | 2/3 | 1/1 | 3/3 | primary outcome |
| p34 | draft_vs_draft | 3/3 | 1/1 | 3/3 | word limit |
| p35 | draft_vs_draft | 3/3 | 1/1 | 3/3 | full texts assessed |
| p36 | draft_vs_history | 2/3 | 1/1 | 3/3 | study designs included |
| p37 | draft_vs_history | 2/3 | 0/1 | 0/3 | databases searched |
| p38 | draft_vs_history | 0/3 | 0/1 | 0/3 | serum 25(OH)D threshold for deficiency |
| p39 | draft_vs_draft | 2/3 | 0/1 | 0/3 | protocol registration |
| p40 | draft_vs_draft | 3/3 | 1/1 | 3/3 | submission month |
