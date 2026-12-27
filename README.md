# Relay · Repair visit confirmation

**Parasar Kashyap** · A bilingual voice-agent simulation for a home appliance service.

Ten households have a booking tomorrow. Three technicians have four windows each. Four customers are waiting. Relay records keypad choices, interprets Hindi or English replies and updates the schedule without assigning the same technician twice.

[Three-minute demo](https://github.com/pkbtc/relay-repair-agent/raw/refs/heads/main/docs/Relay-demo.mp4) · [Agent flow](#agent-flow) · [Integration design](output/pdf/Integration-design.pdf) · [Eight case results](docs/results.md) · [Training examples](data/training.jsonl) · [LangSmith traces and recorded steps](docs/trace-report.md)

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
| `npm test` | Runs the integration tests with isolated PostgreSQL and MongoDB data. |
| `npm run cases` | Replays each edge case against a clean schedule and regenerates [the results](docs/results.md). |
| `npm run trace -- --local` | Runs the success and failure paths locally, without publishing them. |

The app binds to loopback only. Set `PORT` if 3000 is busy. The mock day is tomorrow in Asia/Kolkata, seeded on startup. Restart if the date changes during a demo. All contacts and prices are invented. There is no outbound dialler. The speaker button reads the prompt or response using an available browser voice. The demo video uses synthetic English narration over captures of the running app.

## Try a call

1. Select Aarav, press **1**, choose **Use example**, then **Run simulation**. The result shows the extracted JSON. Run with a blank reply to see the agent's question first.
2. Choose Diya and **3**. Enter `फ्रिज ठंडा नहीं कर रहा है, मंदिर के पास, शाम 4 बजे`. Diya moves to the evening. Ali takes her old slot pending confirmation.
3. Choose another customer and **1**. Compare `What is the inspection fee?` with `How much will the repair cost?`. The first has a sourced answer. The second enters **Human review**.
4. Open **Data explorer** to inspect the table definitions, live schedule query, latest MongoDB document and filtered handoffs. **Call log** opens every recorded attempt.

## Agent flow

```mermaid
flowchart TD
  S([Mock call]) --> C[Calling agent • validate key and event ID]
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
  M --> E([Updated dispatch desk])
```

[LangGraph](src/graph.js) shares the request, extracted fields, retrieved evidence, proposal, final decision and handoff across nodes. The graph routes a call to detail collection only for 1 and 3. The dashboard submits one key and optional free-text turn per simulation. A follow-up is recorded as a new attempt on the same visit. The review queue shows historical escalations. A real operator resolution API is part of the proposed integration.

[Decision policy](src/decision.js) keeps uncertain visits on hold. Only **confirmed** and **rescheduled** visits are ready for dispatch. An explicit cancellation or definite unavailability releases a window. The earliest eligible customer gets the released slot pending confirmation. All technicians are assumed equally qualified, with no travel-time model. A requested new window must have capacity. A full window never overwrites the original booking. A hazard takes priority and remains on hold. Opt-out sets a durable customer flag even when combined with a hazard.

## Language model and retrieval

[The language pipeline](src/language.js) uses LangChain prompts, a local Embeddings adapter, runnable model calls and a Zod structured output parser. The default model is [quantized multilingual MiniLM](https://huggingface.co/Xenova/paraphrase-multilingual-MiniLM-L12-v2). It is an encoder. It scores symptom examples and FAQ questions by cosine similarity. Extraction copies text spans and normalizes supported time windows. The default path uses no generative LLM.

The [FAQ and price list](data/faq.json) has four topics, each with English and Hindi answers. Retrieval ranks example questions. A similarity score of at least 0.61 and an explicit topic match are both required. A response template quotes the matched answer and asks for remaining details. The ₹299 inspection fee cannot be used as a repair estimate. Unsupported questions go to a person. This is a small, extractive RAG implementation. The thresholds are heuristics, not measured accuracy. Unusual phrasing, mixed intents and addresses without landmark markers can require review.

For optional local generative extraction, start Ollama with an installed model and set `OLLAMA_MODEL` in `.env` before `npm start`. LangChain then uses ChatOllama with the same schema and source-span checks. MiniLM still handles FAQ retrieval. Tests and the video use the default encoder. No fine-tuning is required. The [10 JSONL rows](data/training.jsonl) illustrate the schema and are checked in the test suite.

## Why two databases?

**PostgreSQL** owns customers, consent, visits, technicians, waiting order, responses and final allocations. Relationships and transactions matter here. The default is embedded PostgreSQL via PGlite. Set `DATABASE_URL` to use a dedicated PostgreSQL database instead. [Schema](db/schema.sql) · [Tomorrow by technician](db/schedule.sql)

The [allocator](src/decision.js) serializes changes with a schedule table lock for this small workload. A unique constraint on `(day, technician_id, slot)` is the final safeguard. A primary key on `visit_id` prevents the same visit occupying two windows. At higher volume, pre-create capacity rows and lock only the affected day and windows in a consistent order.

**MongoDB** stores varying transcripts, extracted objects, evidence, graph routes and decision logs together. The server launcher starts a real local `mongod`. For a separate instance, use `MONGODB_URI` with a dedicated `relay` database. [Handoff query](db/handoffs.js) · [Example document and recovery result](docs/local-runs.json)

The SQL transaction saves a pending document in an outbox. [Delivery](src/storage.js) upserts the document in MongoDB using the attempt UUID, then removes the outbox row. A retry with the same UUID reuses the original outcome. A failed delivery is retried on startup, the next state read or another call. The test suite injects an outage between commit and delivery. This establishes eventual consistency across the two stores.

## LangSmith

Open the [successful Hindi confirmation](https://aws.smith.langchain.com/public/2193a3e5-f40e-42b8-bd63-3d21c981cf7c/r) or the [failed MongoDB delivery](https://aws.smith.langchain.com/public/2733f66d-f5ff-460f-a86f-4b7bcd947a60/r). If the hosted viewer is unavailable, the [trace report](docs/trace-report.md) includes the recorded steps, timings and error from both public runs.

The ordinary demo runs locally. To publish just two synthetic traces, follow the [LangSmith key guide](https://docs.langchain.com/langsmith/create-account-api-key), put a token with permission to read and share runs in `.env` as `LANGSMITH_API_KEY=...`, then run `npm run trace`. The [script](scripts/trace.js) checks the recorded status before creating public links and writes them to `docs/traces.md`. Use the matching regional endpoint if needed. Do not commit the token. The [Developer plan](https://www.langchain.com/pricing) includes a free trace allowance.

- **Successful run** — a Hindi reply produces a confirmed 9–11 AM visit.
- **Failed run** — an intentionally injected MongoDB delivery error occurs after the SQL transaction commits. Replaying the outbox restores the document without a second cancellation.

[Local run outputs](docs/local-runs.json) are available without an account. They show the result and recovery counts only.

## API and scope

`GET /api/state` returns tomorrow's snapshot. `POST /api/call` accepts JSON such as `{"id":"2bacd9cd-eb0d-46a2-98a8-436fefae295a","visitId":1,"key":"1","reply":"AC leaking, near City Mall, 9 AM"}`. Use the current visit ID, a fresh UUID per attempt and the same UUID on transport retry. Use key `none` for no answer. `POST /api/reset` exists only in disposable demo mode.

The simulator is designed for local mock data. The [one-page integration design](output/pdf/Integration-design.pdf) describes provider callbacks, booking version checks, escalation ownership and production failure handling.
