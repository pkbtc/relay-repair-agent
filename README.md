# Relay · Repair visit confirmation

**Parasar Kashyap** · A bilingual voice-agent simulation for a home appliance service.

Ten households have a booking tomorrow. Three technicians have four windows each. Four customers are waiting. Relay transcribes spoken replies locally, remembers details across turns and handles common Hindi, Hinglish and English phrases. Coordinators can resolve escalations without double-booking a technician.

[Three-minute demo](https://github.com/pkbtc/relay-repair-agent/raw/refs/heads/main/docs/Relay-demo.mp4) · [Agent flow](#agent-flow) · [Integration design](output/pdf/Integration-design.pdf) · [Eight case results](docs/results.md) · [Training examples](data/training.jsonl) · [LangSmith traces and recorded steps](docs/trace-report.md)

## Architecture at a glance

1. **Capture the reply.** The [browser](public/microphone.js) accepts typed replies or records speech. Whisper transcribes audio locally so the customer can correct the text before submitting.
2. **Understand the call.** [LangGraph](src/graph.js) routes each turn through the calling, detail and decision agents as needed. [LangChain and MiniLM](src/language.js) extract the problem, landmark and time, or look up an approved FAQ answer. Each follow-up carries the previous turn’s ID.
3. **Update the schedule.** [PostgreSQL](db/schema.sql) saves the decision and any slot changes in one transaction. Relay copies the transcript and decision to [MongoDB](src/storage.js). If delivery fails, it can retry without changing the booking again. A coordinator reviews unclear or unsafe cases.

![Dispatch board with the ten initial visits, two openings and four waiting customers](docs/dispatch.png)

## Run locally

Use Node.js 22.16+ and npm on a machine supported by MongoDB 8 and ONNX Runtime. Tested on Windows x64 with Node 22.21. The application needs no paid inference service, phone number, Docker installation or API key.

```sh
git clone https://github.com/pkbtc/relay-repair-agent.git
cd relay-repair-agent
npm ci
npm run demo
```

Open **http://127.0.0.1:3000** when the terminal prints “Relay ready”. Allow several minutes on first launch. Node downloads the MiniLM weights and tokenizer from Hugging Face (about 135 MB) and a MongoDB server archive (about 750 MB on Windows). Keep roughly 3 GB free for dependencies, downloads and databases. Subsequent launches use the local cache. Stop with Ctrl+C.

| Command | What happens |
| --- | --- |
| `npm run demo` | Starts disposable databases. **Reset demo** restores the original 10 visits and 4 waiting customers. |
| `npm start` | Keeps the schedule and call history in `.data/`. Reads optional settings from `.env`. Use a single local instance. |
| `npm test` | Runs 30 automated checks, including isolated PostgreSQL and MongoDB integration tests. |
| `npm run speech` | Optional. Cache Whisper before a live demo. Otherwise the first recording downloads it. |
| `npm run cases` | Replays each edge case against a clean schedule and regenerates [the results](docs/results.md). |
| `npm run trace -- --local` | Runs the success and failure paths locally, without publishing them. |

The app binds to loopback only. Set `PORT` if 3000 is busy. The mock day is tomorrow in Asia/Kolkata, seeded on startup. Restart if the date changes during a demo. All contacts and prices are invented. There is no outbound dialler. The speaker button reads the prompt or response using an available browser voice. The demo uses synthetic narration and an English speech sample played into Chrome as a virtual microphone. The application performs the transcription and scheduling shown in the video.

### Voice input

Choose **English**, **हिन्दी** or **Auto detect** and click **Record reply** in a desktop browser on localhost. Allow microphone access, speak for up to 25 seconds, and press **Stop recording**. Check or edit the draft, then submit it. You can also type. Only use invented customer details.

[Browser capture](public/microphone.js) decodes a mono 16 kHz signal. [The local server](src/speech.js) uses a quantized multilingual Whisper Base model (~76 MB on first use) on the CPU. Raw audio stays on the computer and is never written to the application databases. Submitted text is saved. No paid speech API is involved. Noise, accents and mixed-language speech can affect accuracy, so the app always lets you correct the transcript.

## Try a call

1. Start with Aarav and **1**. Record or type `My air conditioner is not cooling.` Run the simulation. Select **Continue with details** and submit `City Mall ke paas`. Continue with `subah nau baje`. Notice that one transcript contains three turns.
2. Choose Diya and **3**. Enter `फ्रिज ठंडा नहीं कर रहा है, मंदिर के पास, शाम चार बजे`. Diya moves to the evening. Ali takes her old slot pending confirmation.
3. Choose Meera and **3**. Enter `Microwave not heating, near Green Park, 9 AM`. The morning is full. Open **Human review**, select Meera, choose **Move visit**, select the agreed alternative and record a note. The resolved case and original transcript remain visible.
4. Compare `Visit ka charge kitna hai?` with `How much will the repair cost?`. The first has a sourced answer. The second enters **Human review**. Try `Fridge se jalne ki smell aa rahi hai` to see an urgent hold.
5. Open **Data explorer** to inspect the schema, live schedule query, latest MongoDB document and all historical handoffs. **Call log** opens each attempt.

### Verification

The [30 checks](tests/flow.test.js) include all eight assignment cases, concurrent allocation, duplicate delivery, outbox replay, Hindi and Hinglish examples, review actions, stale turns and malformed audio. The test suite uses isolated databases. Its speech checks reject invalid input without downloading Whisper. The tests do not measure recognition accuracy.

For an end-to-end microphone check, try the first walkthrough above in Chrome on localhost. After recording, ensure the words appear in the editable box and the schedule is unchanged. Submit the first turn, reload, reopen Aarav and verify that the follow-up shows the remembered problem. Complete the remaining fields, then inspect the transcript in **Call log**.

## Agent flow

```mermaid
flowchart TD
  S([Mock call]) -->|Record| W[Local Whisper • review transcript]
  W --> C[Calling agent • validate input and load prior turn]
  S -->|Type| C
  C -->|1 or 3| D[Detail agent • safety and intent checks]
  C -->|2, invalid or unanswered| A[Decision agent]
  D -->|Question| F[Retrieve FAQ and price evidence]
  D -->|Details| L[LangChain prompt • local model • Zod]
  D -->|Opt out, hazard, unavailable or blank| A
  F --> A
  L --> A
  A --> P[(PostgreSQL transaction • visit, schedule, outbox)]
  P -->|Urgent, unclear, full or unsupported| H[Human review • reason and priority]
  P -->|Resolved, pending or retry| M[(MongoDB • upsert call by UUID)]
  H --> M
  M -->|Missing details| C
  M --> E([Updated dispatch desk])
  E -->|Coordinator action| R[Recheck capacity and save resolution]
```

[LangGraph](src/graph.js) shares the request, extracted fields, retrieved evidence, proposal, final decision and handoff across nodes. The graph routes a call to detail collection only for 1 and 3. Each new turn gets a unique ID. **Continue with details** supplies the previous turn ID. Relay reloads the transcript and known fields from MongoDB, preserves them across FAQ questions and accepts corrected values. A visit's latest response ID is checked inside the SQL transaction. Stale replies and cross-customer continuations are rejected. Incomplete details after six turns go to a human. The workflow waits for a new submission between turns.

[Decision policy](src/decision.js) keeps uncertain visits on hold. Only **confirmed** and **rescheduled** visits are ready for dispatch. An explicit cancellation or definite unavailability releases a window. The earliest eligible waiting customer gets the released slot pending confirmation.

### Scheduling and human review

[Allocation](src/allocation.js) ranks free slots by distance in hours from the requested start time. Within a window, it prefers an appliance specialist, then fewer bookings, then the original technician and finally a stable ID. The three technicians are generalists with mock specialties. There is no geographic route calculation. Relay only moves a customer automatically when their requested window is available. Otherwise it suggests alternatives while preserving the booking.

The queue shows the latest unresolved handoff per visit, urgent first. An operator can confirm the original slot, move the appointment, cancel or leave it on hold. A note is required. Safety and opt-out cases allow **Keep on hold** only. Recording a handoff closes the review task while keeping the dispatch restriction. The original MongoDB document is unchanged. PostgreSQL records a separate resolution keyed to the call response. A second submission cannot move the same visit twice.

## Language model and retrieval

[The language pipeline](src/language.js) uses LangChain prompts, a local Embeddings adapter, runnable model calls and a Zod structured output parser. The default model is [quantized multilingual MiniLM](https://huggingface.co/Xenova/paraphrase-multilingual-MiniLM-L12-v2). It is an encoder. It scores symptom examples and FAQ questions by cosine similarity. Extraction copies text spans and normalizes supported time windows. The default path uses no generative LLM. The language field chooses Hindi for Devanagari and English for Latin text. The parser recognizes common Romanized Hindi phrases such as `ke paas` and `shaam chaar baje`. This is targeted Hinglish support, with no claim of covering every dialect.

The [FAQ and price list](data/faq.json) has four topics, each with English and Hindi answers. Retrieval ranks example questions. A similarity score of at least 0.61 and an explicit topic match are both required. A response template quotes the matched answer and asks for remaining details. The ₹299 inspection fee cannot be used as a repair estimate. Unsupported questions go to a person. This is a small, extractive RAG implementation. The thresholds are heuristics, not measured accuracy. Unusual phrasing, mixed intents and addresses without landmark markers can require review.

For optional local generative extraction, start Ollama with an installed model and set `OLLAMA_MODEL` in `.env` before `npm start`. LangChain then uses ChatOllama with the same schema and source-span checks. MiniLM still handles FAQ retrieval. Tests and the video use the default encoder. No fine-tuning is required. The [10 JSONL rows](data/training.jsonl) illustrate the schema and are checked in the test suite.

## Why two databases?

**PostgreSQL** owns customers, consent, visits, technicians, waiting order, responses and final allocations. Relationships and transactions matter here. The default is embedded PostgreSQL via PGlite. Set `DATABASE_URL` to use a dedicated PostgreSQL database instead. [Schema](db/schema.sql) · [Tomorrow by technician](db/schedule.sql)

The [allocator](src/allocation.js) serializes changes with a schedule table lock for this small workload. A unique constraint on `(day, technician_id, slot)` is the final safeguard. A primary key on `visit_id` prevents the same visit occupying two windows. At higher volume, pre-create capacity rows and lock only the affected day and windows in a consistent order.

**MongoDB** stores varying transcripts, extracted objects, evidence, graph routes and decision logs together. The server launcher starts a real local `mongod`. For a separate instance, use `MONGODB_URI` with a dedicated `relay` database. [Handoff query](db/handoffs.js) · [Example document and recovery result](docs/local-runs.json)

The SQL transaction saves a pending document in an outbox. [Delivery](src/storage.js) upserts the document in MongoDB using the attempt UUID, then removes the outbox row. A retry with the same UUID reuses the original outcome. A failed delivery is retried on startup, the next state read or another call. The test suite injects an outage between commit and delivery. This establishes eventual consistency across the two stores.

## LangSmith

Each public trace groups a complete mock conversation under one run. Expand a turn to see its graph steps.

- [Successful Hindi confirmation](https://aws.smith.langchain.com/public/5021c859-4ec3-491b-badc-51569323b9df/r) — Aarav gives the AC problem, landmark and time in three separate replies. Relay remembers each answer and confirms the 9–11 AM visit.
- [Failed MongoDB delivery](https://aws.smith.langchain.com/public/d6b684bd-a112-4c31-8860-f75d2c858cb4/r) — Diya asks about the inspection fee, then says she will be away. PostgreSQL saves the cancellation and offers the slot to Ali. A simulated outage interrupts the final MongoDB write. Replaying the outbox after the trace restores the document without repeating the cancellation.

The [trace report](docs/trace-report.md) shows the recorded timings and failure. The [local replay](docs/local-runs.json) includes both transcripts and the recovery counts.

The ordinary demo runs locally. To publish just two synthetic traces, follow the [LangSmith key guide](https://docs.langchain.com/langsmith/create-account-api-key), put a token with permission to read and share runs in `.env` as `LANGSMITH_API_KEY=...`, then run `npm run trace`. The [script](scripts/trace.js) checks the recorded status before creating public links and writes them to `docs/traces.md`. Use the matching regional endpoint if needed. Do not commit the token. The [Developer plan](https://www.langchain.com/pricing) includes a free trace allowance.

To check the same conversations offline after setup, run `npm run trace -- --local`. This refreshes `docs/local-runs.json` without sharing any runs.

## API and scope

`GET /api/state` returns tomorrow's snapshot. `POST /api/call` accepts JSON such as `{"id":"2bacd9cd-eb0d-46a2-98a8-436fefae295a","visitId":1,"key":"1","reply":"AC leaking, near City Mall, 9 AM"}`. Use the current visit ID, a fresh UUID per attempt and the same UUID on transport retry. Use key `none` for no answer. `POST /api/reset` exists only in disposable demo mode.

- `POST /api/transcribe/{en|hi|auto}` takes raw mono Float32 PCM as `application/octet-stream` and returns a draft. The server rejects invalid or oversized samples.
- For a continuation, add `previousId` to `POST /api/call`, keeping the same visit and key. Use a new attempt UUID.
- `POST /api/resolve` accepts `responseId`, a 3–400 character `note`, and an `action` of `confirm`, `move`, `cancel` or `hold`. A move also needs a zero-based `slot` from 0 to 3.

The simulator is designed for local mock data. The coordinator controls are a demonstration without user accounts. Keep it on loopback. The [one-page integration design](output/pdf/Integration-design.pdf) describes provider callbacks, booking version checks, escalation ownership and production failure handling.
