# AI reader in shadow: scorecard

The reader (`src/reader.ts`) copies the buyer's words into product, brands, gauge, color, poles, other details, quantity
as written, unit, notes and "si no hay..." conditions. **No quote uses it.** It is not exported from `src/index.ts`;
only `npm run eval` calls it, with recorded answers.

Taken on 2026-12-23 over main `c47038f`. "Rules" is the current reader. The first score of the rules (AI-EVAL,
`COUNTER_BASELINE.md`) was 40 found, 11 wrong, 30 missed and 8 false lines on the held-back set.

```text
                        to work on                  held back
                        rules         AI            rules         AI
============================================================================
Messages all right:     45/100 (45%)  70/100 (70%)  23/50 (46%)   34/50 (68%)
Lines found:            96/167 (57%)  127/167 (76%) 49/81 (60%)   64/81 (79%)
Lines wrong:            29/167 (17%)  21/167 (13%)  12/81 (15%)   8/81 (10%)
Lines missed:           42/167 (25%)  19/167 (11%)  20/81 (25%)   9/81 (11%)
False lines:            13            0             7             1
Correctly doubtful:     18/31 (58%)   22/31 (71%)   9/15 (60%)    11/15 (73%)
Needless doubt:         25/136 (18%)  33/136 (24%)  13/66 (20%)   19/66 (29%)
Wrong greens:           0             0             1             0
Rejected answers:       -             0             -             0
Discarded values:       -             1             -             3
Rows left unread:       -             1             -             0
Cost per message:       -             $0.0098       -             $0.0093
Time per message:       -             2.8 s         -             2.5 s
  median:               -             2.7 s         -             2.4 s
  95th percentile:      -             4.7 s         -             4.1 s
Input tokens:           -             3068          -             3065
Output tokens:          -             231           -             208
```

Both columns use the same matcher, pricing and scoring, so the difference is in the reading. Needless doubt is higher
with the AI reader: it finds more lines, and more of those are held for a person. Most lines still wrong or missed in
the messages to work on were read correctly and then not matched ("blancos", "fusibles FRS-R 30", "lc1d18").

## What code enforces

- An answer with any field outside the contract (price, converted quantity, tax, FX, stock, eligibility) is rejected whole.
- Every value must be words of the message, at word limits: "200" is not in "1,200". Otherwise it is discarded.
- Amounts of money the buyer wrote are discarded.
- One number cannot be both the gauge and the quantity.
- Quantities stay as written. The eval adapter parses them with the existing parser. "Una docena" stays a question.
- Rows with a product and a number that no line uses are listed in `unread`, so an omission is not silent.
- The buyer's message goes as a JSON string in the user turn. The input type has no field for the customer.

These checks prove that a value is in the message, not that it is in the right field.

## How the answers were recorded

- 160 real calls to `claude-opus-5-5`, effort `low`: 100 messages to work on, 50 held back and 10 probes. Made with
  `npm run reader:record`, through a signed-in Claude Code 2.1.334 (`claude -p`, safe mode, no tools, empty folder).
  There was no API key.
- Each row in `fixtures/reader/` keeps the raw answer, model, date, tokens, cost and time that the client reported.
  A hash of the prompt ties the answer to its message, so changing the prompt or a message makes the eval fail until it
  is recorded again.
- The prompt and code were committed before the held-back set was recorded, once, with no retries. Nothing changed after
  its totals were seen. Its lines were neither printed nor read while building the reader.
- The first prompt used tags around the message. A probe that typed the closing tag made the model return an empty
  order. The message is now a JSON string, `unread` was added, and all probes were recorded again.

## Limits of the cost and time

- Cost is the list price reported by the client. The calls ran on a subscription, so it is not an invoice.
- Claude Code adds about 1,450 input tokens of its own to each call: organization policy, environment and the
  developer's account email. No customer data. A direct API call would not send them.
- Most of the prompt was read from cache. Without cache, the same tokens cost about $0.016 per held-back message
  ($4 per million input tokens and $20 per million output tokens).
- Time is the API time from one machine, four calls at once.
- A counter seller has not checked the expected answers yet (see `COUNTER_BASELINE.md`).

## Commands

```bash
npm run eval                                            # both scorecards, no network
npm run eval:reader -w @voltquote/ai-matching           # also lists failures in the messages to work on
npm run reader:record -w @voltquote/ai-matching -- tuned  # real calls, only for messages without an answer
```

Do not tune the prompt on the held-back set. The scorecard prints only its totals.
