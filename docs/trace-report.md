# LangSmith run report

These mock conversations ran on 28 December 2026. The times below come from the public traces, rounded to the nearest millisecond. Each turn includes its own graph steps. The script supplies replies immediately, so the times exclude the wait for a real caller.

[All recorded steps](langsmith-events.json) · [Scenario script](../scripts/trace.js) · [Local transcripts and recovery](local-runs.json)

## 1. Successful confirmation in Hindi

[Open the public trace](https://aws.smith.langchain.com/public/5021c859-4ec3-491b-badc-51569323b9df/r) · 1143 ms overall

Aarav presses 1 once. Each follow-up points to the previous turn, so the three replies share one conversation ID.

| Turn | Customer reply | Result | Status | Time |
| --- | --- | --- | --- | ---: |
| 1 | एसी ठंडा नहीं कर रहा है | Relay saves the cooling problem and asks for a landmark and time. | success | 1049 ms |
| 2 | बाजार के पास | Relay adds the market as the landmark and asks only for the time. | success | 30 ms |
| 3 | सुबह 9 बजे | Relay confirms the original 9–11 AM window using all three replies. | success | 26 ms |

## 2. Failed delivery after a cancellation

[Open the public trace](https://aws.smith.langchain.com/public/d6b684bd-a112-4c31-8860-f75d2c858cb4/r) · 46 ms overall

Diya presses 1 to confirm. Her second reply changes the decision.

| Turn | Customer reply | Result | Status | Time |
| --- | --- | --- | --- | ---: |
| 1 | Visit ka charge kitna hai? | Relay retrieves the ₹299 inspection fee from the FAQ and asks for the missing visit details. | success | 28 ms |
| 2 | Actually, I will not be home | Relay cancels the visit. The simulated outage interrupts delivery to MongoDB. | error | 16 ms |

The second turn committed the cancellation in PostgreSQL and reserved the freed slot for Ali, pending confirmation. The script then interrupted the final `deliver` step. LangSmith recorded the error below.

> Simulated MongoDB delivery outage

### Recovery after the trace

The script replayed the pending outbox entry using the same response ID. The [local run](local-runs.json) shows one pending document before replay and zero afterward. It also includes the recovered cancellation and Ali’s promotion. The [recovery test](../tests/flow.test.js) checks that a retry does not apply the cancellation twice.
