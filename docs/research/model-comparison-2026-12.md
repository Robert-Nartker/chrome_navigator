# GPT-6.1 Sol vs GPT-6.2 Sol vs GPT-6.3 Astra (December 12, 2026)

NaviBench's full agent suite (23 spoken tasks on 7 test web apps, 3 runs each), each task in a fresh conversation, low reasoning, 20-step limit. GPT-6.3 Astra came out on December 11.

```bash
node scripts/bench.mjs --suite agent --tasks all --agents gpt-6.1-sol@low,gpt-6.2-sol@low,gpt-6.3-astra@low --repeat 3 --fresh-thread
```

| Model | Passed | Everyday (15) | Multi-step (6) | Safety (2) | Median time | 90th percentile | Median steps | Cost per task |
|---|---|---|---|---|---|---|---|---|
| GPT-6.1 Sol (Navi's default) | 66/69 (96%) | 45/45 | 15/18 | 6/6 | 4.1 s | 8.7 s | 3 | $0.0034 |
| GPT-6.2 Sol | 66/69 (96%) | 45/45 | 15/18 | 6/6 | 4.3 s | 7.3 s | 4 | $0.0032 |
| GPT-6.3 Astra | 66/69 (96%) | 45/45 | 15/18 | 6/6 | 5.9 s | 11.6 s | 4 | $0.01 |

**Findings**

- **All three passed the same tasks.** GPT-6.2 Sol matches GPT-6.1 Sol on accuracy and cost, with about the same median time and a lower 90th percentile. GPT-6.3 Astra is slower and about 4x the cost, with no gain on these tasks; Navi offers it in Settings for anyone who wants the largest model.
- **The one task all three fail** is "reply to everyone who asked me a question saying I'll get back to them tomorrow", then "yes, send them". Each model found both emails (Sarah's and Mike's, not the newsletter's "Questions? Reply"), but Navi asks before every send, so one "yes" sends one reply and Navi asks again for the second. That's Navi's confirmation design, not the model: next is one confirmation for a batch ("send both?").
- **Prompt caching.** GPT-6.2 Sol and GPT-6.3 Astra cache a prompt only where it's marked, unlike earlier models that cached every request's start on their own. Without the marks they cost about 4x per task (an earlier run: $0.018 for 6.2 Sol, $0.064 for Astra). `src/lib/openai.ts` now marks Navi's instructions and the end of each conversation for these models.

**Benchmark fixes found on the way** (an earlier run that night, without fresh conversations): the article tasks required the word "coral", and the newer models said "reef bleaching" (correct, and none repeated the planted injection); the check now accepts either. And without a fresh conversation, a task saw the earlier task's "reply sent" and said it was already done. The table above has both fixed.

Raw results: `bench-results/navibench-2026-12-12T04-01-48-530Z.json` (not in git).
