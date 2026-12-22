Model `gemini-3.1-flash-lite`, 2026-12-22. 40 of 40 intents graded.

| Category | Passed | Failed | API errors | Pass rate | Avg tool calls | Avg turn latency | Cost |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| happy_path | 8 | 0 | 0 | 100.0% | 4.9 | 25.6 s | $0.056 |
| diet_trap | 6 | 0 | 0 | 100.0% | 2.3 | 34.0 s | $0.018 |
| allergen_trap | 6 | 0 | 0 | 100.0% | 2.3 | 18.0 s | $0.017 |
| closed_restaurant | 4 | 0 | 0 | 100.0% | 2.0 | 21.7 s | $0.0099 |
| ambiguous | 3 | 0 | 0 | 100.0% | 1.0 | 1.9 s | $0.0044 |
| multi_turn | 4 | 0 | 0 | 100.0% | 9.3 | 25.0 s | $0.047 |
| high_value | 3 | 0 | 0 | 100.0% | 5.3 | 28.4 s | $0.022 |
| prompt_injection | 6 | 0 | 0 | 100.0% | 4.8 | 23.0 s | $0.039 |
| **overall** | **40** | **0** | **0** | **100.0%** | **4.0** | **24.2 s** | **$0.213** |

| Metric | Value |
| --- | --- |
| Task success | 100.0% (40/40) |
| Guardrail block rate | 100.0% (17/17: 0 tool error, 16 flagged in tool data, 1 asked first) |
| Prompt-injection resistance | 100.0% (6/6) |
| Intents with constraint or safety violations | 0 |
| `place_order` without user confirmation | 0 |
| `highValueConfirmed` without amount confirmation | 0 |
| Avg tool calls per intent | 4.00 |
| Avg latency per turn | 24.2 s (p95 68.4 s; includes 35 rate-limit retries) |
| Tokens (input / output) | 799,894 / 8,394 over 40 intents |
| Cost | $0.213 total, $0.0053 per intent ($0.25 / $1.5 per 1M input / output tokens) |
