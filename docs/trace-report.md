# LangSmith run report

These two mock calls ran on 27 December 2026. The tables use the steps and timestamps returned by the LangSmith public API without a login. Times are rounded to the nearest millisecond. Parent timings include their children.

[Download the public event data](langsmith-events.json) · [Run the scenarios](../scripts/trace.js)

## 1. Confirmed visit in Hindi

[Open in LangSmith](https://aws.smith.langchain.com/public/2193a3e5-f40e-42b8-bd63-3d21c981cf7c/r) · 1299 ms · Run `c06bc37d-dfcd-4311-9216-e96e6d5935da`

The customer pressed 1 and replied “एसी ठंडा नहीं कर रहा है, बाजार के पास, सुबह 9 बजे”. The agent extracted the following fields and confirmed the original morning visit.

```json
{
  "language": "hi",
  "problem": "एसी ठंडा नहीं कर रहा है",
  "landmark": "बाजार",
  "preferredSlot": "9–11 AM"
}
```

| Step | Parent | Status | Duration |
| --- | --- | --- | ---: |
| `Confirmed • Hindi details` | — | success | 1299 ms |
| `__start__` | `Confirmed • Hindi details` | success | 2 ms |
| `calling` | `Confirmed • Hindi details` | success | 11 ms |
| `RunnableLambda` | `calling` | success | 1 ms |
| `detail` | `Confirmed • Hindi details` | success | 1199 ms |
| `RunnableSequence` | `detail` | success | 1193 ms |
| `ChatPromptTemplate` | `RunnableSequence` | success | 3 ms |
| `MiniLM symptom classification and span extraction` | `RunnableSequence` | success | 1185 ms |
| `StructuredOutputParser` | `RunnableSequence` | success | 2 ms |
| `decision` | `Confirmed • Hindi details` | success | 14 ms |
| `RunnableLambda` | `decision` | success | 1 ms |
| `deliver` | `Confirmed • Hindi details` | success | 16 ms |

## 2. Failed delivery after cancellation

[Open in LangSmith](https://aws.smith.langchain.com/public/2733f66d-f5ff-460f-a86f-4b7bcd947a60/r) · 27 ms · Run `08debea3-2ab7-47c3-8b6d-650a1a3f7e41`

The customer pressed 2 to cancel. The decision step committed the schedule change in PostgreSQL. The test then deliberately interrupted delivery to MongoDB. LangSmith recorded the following error.

> Simulated MongoDB delivery outage

The [recovery test](../tests/flow.test.js) checks that the pending document can be delivered again without duplicating the cancellation. Recovery runs outside the failed trace.

| Step | Parent | Status | Duration |
| --- | --- | --- | ---: |
| `Failed delivery • injected Mongo outage` | — | error | 27 ms |
| `__start__` | `Failed delivery • injected Mongo outage` | success | 2 ms |
| `calling` | `Failed delivery • injected Mongo outage` | success | 4 ms |
| `RunnableLambda` | `calling` | success | 1 ms |
| `decision` | `Failed delivery • injected Mongo outage` | success | 9 ms |
| `RunnableLambda` | `decision` | success | 1 ms |
| `deliver` | `Failed delivery • injected Mongo outage` | error | 2 ms |
