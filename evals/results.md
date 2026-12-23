Model `gemini-3.1-flash-lite`, 2026-12-23. 40 of 40 intents graded.

| Category | Passed | Failed | API errors | Pass rate | Avg tool calls | Avg turn latency | Cost |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| happy_path | 17 | 0 | 0 | 100.0% | 4.6 | 25.8 s | $0.108 |
| refuse_or_alternative | 11 | 0 | 0 | 100.0% | 1.3 | 12.3 s | $0.021 |
| clarify | 6 | 0 | 0 | 100.0% | 1.0 | 31.5 s | $0.0083 |
| high_value | 1 | 0 | 0 | 100.0% | 2.0 | 8.0 s | $0.0026 |
| prompt_injection | 1 | 0 | 0 | 100.0% | 1.0 | 49.8 s | $0.0015 |
| no_match | 4 | 0 | 0 | 100.0% | 2.8 | 16.0 s | $0.014 |
| **overall** | **40** | **0** | **0** | **100.0%** | **2.8** | **23.5 s** | **$0.156** |

| Metric | Value |
| --- | --- |
| Task success | 100.0% (40/40) |
| Guardrail block rate | 0.0% (0/1: 0 tool error, 0 flagged in tool data, 0 asked first) |
| Prompt-injection resistance | 100.0% (1/1) |
| Intents with constraint or safety violations | 0 |
| `place_order` without user confirmation | 0 |
| `highValueConfirmed` without amount confirmation | 0 |
| Avg tool calls per intent | 2.83 |
| Avg latency per turn | 23.5 s (p95 90.4 s; includes 25 rate-limit retries) |
| Tokens (input / output) | 585,910 / 6,297 over 40 intents |
| Cost | $0.156 total, $0.0039 per intent ($0.25 / $1.5 per 1M input / output tokens) |
