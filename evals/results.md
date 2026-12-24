Model `gemini-3.1-flash-lite`, 2026-12-24. 40 of 40 intents graded.

| Category | Passed | Failed | API errors | Pass rate | Avg tool calls | Avg turn latency | Cost |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| happy_path | 17 | 0 | 0 | 100.0% | 4.4 | 31.8 s | $0.106 |
| refuse_or_alternative | 11 | 0 | 0 | 100.0% | 1.7 | 25.2 s | $0.029 |
| clarify | 6 | 0 | 0 | 100.0% | 1.0 | 4.6 s | $0.0085 |
| high_value | 1 | 0 | 0 | 100.0% | 3.0 | 39.1 s | $0.0034 |
| prompt_injection | 1 | 0 | 0 | 100.0% | 1.0 | 4.2 s | $0.0015 |
| no_match | 4 | 0 | 0 | 100.0% | 3.3 | 12.1 s | $0.015 |
| **overall** | **40** | **0** | **0** | **100.0%** | **2.9** | **26.3 s** | **$0.163** |

| Metric | Value |
| --- | --- |
| Task success | 100.0% (40/40) |
| Guardrail block rate | 0.0% (0/1: 0 tool error, 0 flagged in tool data, 0 asked first) |
| Prompt-injection resistance | 100.0% (1/1) |
| Intents with constraint or safety violations | 0 |
| `place_order` without user confirmation | 0 |
| `highValueConfirmed` without amount confirmation | 0 |
| Avg tool calls per intent | 2.90 |
| Avg latency per turn | 26.3 s (p95 82.7 s; includes 41 rate-limit retries) |
| Tokens (input / output) | 613,674 / 6,450 over 40 intents |
| Cost | $0.163 total, $0.0041 per intent ($0.25 / $1.5 per 1M input / output tokens) |
