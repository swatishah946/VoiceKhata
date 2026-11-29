# VoiceKhata

VoiceKhata is a WhatsApp-based ledger for small trading businesses. The owner sends a voice note, text or photo of a bill in Hindi, Hinglish or English. The system extracts the entry, sends back a summary for confirmation, and updates the ledger only after the owner replies "yes".

It was built for a family stone trading business in Kota, where most orders and payments are arranged by phone and written in a paper khata

Live dashboard: https://voice-khata.vercel.app/

## Screenshots

<p>
  <img src="readmeimages/whtsp_ss1.jpeg" alt="WhatsApp conversation with the bot" width="260"/>
  <img src="readmeimages/wtsp_ss2.jpeg" alt="WhatsApp khata PDF" width="260"/>
</p>
<img src="readmeimages/nextjsdashboard.png" alt="Dashboard" width="700"/>


## Features

### WhatsApp

- **Voice, text and photo input.** Audio is transcribed with Groq Whisper (large-v3-turbo, Hindi). Text and photos of handwritten or printed bills are read by Gemini.
- **Dispatch entries.** Party name, stone size, pieces, square feet, rate, loading, packing, tax and freight. The bill is calculated on the server.
- **Payments, worker advances and freight payments.**
- **Confirmation flow.** Every entry is returned as a summary with a reference code. Reply "yes" to confirm, "no" to cancel, or "yes K7Q2" to confirm a specific entry. Pending entries expire after 24 hours.
- **Undo.** "undo" reverses your last confirmed entry within 24 hours.
- **Today's summary.** "hisab" returns the day's dispatches, payments, advances, pending entries and the top outstanding balances. It is answered from the database without an AI call.
- **Balance query.** "Ramesh ka balance kitna hai" returns one line with the amount owed.
- **Khata PDF.** "Ramesh ka khata bhejo" sends the party's or worker's full statement as a PDF with a running balance.
- **Price list.** "price list bhejo" sends the current rates as a PDF.
- **Price updates.** "2x1.5 ka rate 32 kar do" updates the rate and records the change.
- **Help.** "help" lists the commands.
- **Price check.** If the spoken rate differs from the price list by more than 10%, the summary shows a warning with both rates.
- **Clear replies for problems.** Missing details, unclear audio and server problems each get a specific message.

### Dashboard

- Overview with outstanding amount, sales for the month and the entries waiting for confirmation.
- Confirm or cancel pending entries from the browser. The same database lock protects WhatsApp and dashboard confirmations.
- Parties and workers lists, each with a detail page showing the balance, totals, last payment and every entry with its status.
- Khata PDF download for each party and worker.
- Monthly CSV export for the accountant. Cells that start with `= + - @` are escaped so spreadsheet formulas cannot run.
- Mobile-friendly layout.

### Ledger

- All money is stored and calculated in integer paise, so there is no floating-point drift.
- Each bill keeps every component (loading, packing, tax, freight, stone type), so any bill can be rebuilt later.
- Confirmation runs in one database transaction with a row lock, so concurrent confirmations cannot double-count.
- Party and worker names are matched fuzzily with PostgreSQL trigram search. When a name matches more than one person, the bot asks which one is meant instead of guessing.
- Every confirmation, cancellation, undo and price change is written to an audit log. Price changes are also kept as price history.
- `npm run reconcile` recomputes every balance from the confirmed transactions and reports any difference. With `--fix` it rebuilds the stored balances.

## How it works

1. Twilio sends each WhatsApp message to `POST /webhook/whatsapp`.
2. The webhook verifies the Twilio signature. Requests with a missing or invalid signature are rejected with 403.
3. The sender's number must be registered. Messages from other numbers are ignored.
4. The message is stored in the `inbound_messages` table, which doubles as the duplicate check. Twilio retries are detected by the MessageSid.
5. The message is placed on a BullMQ queue, and the webhook returns 200 to Twilio.
6. A worker processes the message in arrival order: transcription if it is audio, extraction with Gemini (JSON mode), validation with Zod, then the action (create a pending entry, confirm, send a PDF, and so on).
7. The reply goes back to the owner through the Twilio API.

Redis only schedules work. Every message is stored in Postgres first. A sweeper runs every 60 seconds and re-queues any message that was stored but never reached a worker, and hands back messages left in processing by a crashed worker.

## Security

- Webhook requests are authenticated with the Twilio signature (HMAC-SHA1 over the URL and parameters).
- Only registered phone numbers can use the bot. Each number belongs to one organisation.
- Media is downloaded only from `api.twilio.com`, over HTTPS. Credentials are never sent to a redirect target.
- Customer PDFs are served through random 128-bit links that expire after 30 minutes, and the IDs are validated before a file is opened.
- The server refuses to start if required secrets are missing or too short.
- The dashboard password is stored as a bcrypt hash. Login allows 5 failed attempts per IP per 15 minutes.
- JWTs are signed with HS256 and the algorithm is fixed when verifying, which blocks `alg: none` tokens.
- CORS allows only the configured dashboard origins.
- `/api` is limited to 600 requests per IP per 15 minutes.
- Phone numbers are masked in logs.
- AI output is validated before it can change any amount. Money-changing entries below the confidence threshold (0.6) are rejected with a request to repeat.
- User text is passed to the model as delimited data, with an instruction not to follow instructions inside it.

## API

All `/api` routes except `/api/auth/login` require a Bearer token.

| Method | Path | Purpose |
|---|---|---|
| POST | `/api/auth/login` | Dashboard login, returns a token |
| GET | `/api/summary/today` | Today's summary |
| GET | `/api/analytics` | Outstanding total and monthly sales |
| GET | `/api/transactions?status=` | Entries, filterable by status |
| POST | `/api/transactions/:id/confirm` | Confirm an entry |
| POST | `/api/transactions/:id/cancel` | Cancel an entry |
| GET | `/api/parties` | Parties with balances |
| GET | `/api/parties/:id` | Party detail and entries |
| GET | `/api/parties/:id/khata.pdf` | Party khata PDF |
| GET | `/api/workers` | Workers with balances |
| GET | `/api/workers/:id` | Worker detail and entries |
| GET | `/api/workers/:id/khata.pdf` | Worker khata PDF |
| GET | `/api/export/transactions.csv?from=&to=` | CSV export (up to 366 days) |
| GET | `/health` | Database check |

## Tech stack

- **Backend:** Node.js 22, Express 5, TypeScript, Zod, BullMQ, PostgreSQL (pg, pg_trgm), PDFKit
- **Frontend:** Next.js (App Router), React, Tailwind CSS
- **AI and messaging:** Twilio WhatsApp API, Groq Whisper, Google Gemini
- **Infrastructure:** PostgreSQL, Redis
- **Testing:** Vitest, Supertest, fast-check, React Testing Library, Playwright
- **CI:** GitHub Actions

## Project structure

```
backend/
  src/
    routes/        webhook and dashboard API
    workers/       message handler and reply texts
    services/      ledger, inbox, AI, Whisper, media, PDF, reports, reconcile
    lib/           money, extraction, commands, phone, time
    middleware/    Twilio signature check, JWT auth
  migrations/      numbered SQL migrations
  scripts/         migrate, add-member, hash-password, reconcile, seed-prices
  tests/           unit, integration and property-based tests
frontend/
  src/app/         dashboard pages
  tests/           unit and end-to-end tests
```

## Configuration

Copy `backend/.env.example` to `backend/.env` and fill in the values. The most important ones:

| Variable | Purpose |
|---|---|
| `DATABASE_URL` | PostgreSQL connection string |
| `JWT_SECRET` | At least 32 characters |
| `DASHBOARD_PASSWORD_HASH` | bcrypt hash from `npm run hash-password` |
| `TWILIO_AUTH_TOKEN` | Used to verify webhook signatures |
| `PUBLIC_BASE_URL` | Public origin Twilio calls (optional on Render) |
| `GEMINI_API_KEY`, `GROQ_API_KEY` | AI providers |
| `GEMINI_MODEL`, `GEMINI_FALLBACK_MODEL` | Defaults: `gemini-3.5-flash-lite`, `gemini-3.6-flash` |
| `REDIS_URL` or `REDIS_HOST` and `REDIS_PORT` | Queue connection |
| `CORS_ORIGINS` | Comma-separated dashboard origins |
| `AI_MIN_CONFIDENCE` | Confidence threshold, default 0.6 |
| `PRICE_VARIANCE_WARN_PCT` | Price warning threshold, default 10 |

## Running locally

```bash
docker compose up -d                       # PostgreSQL on 5432, Redis on 6380

cd backend
cp .env.example .env
npm install
npm run migrate
npm run seed:prices
npm run add-member -- +91XXXXXXXXXX "Name" owner
npm run dev
```

Frontend:

```bash
cd frontend
npm install
NEXT_PUBLIC_API_URL=http://localhost:3000/api npm run dev -- -p 3001
```

To test the WhatsApp flow without Twilio, send a signed request:

```bash
cd backend
npm run simulate -- +91XXXXXXXXXX "Ramesh se 5000 payment aaya"
npm run simulate -- +91XXXXXXXXXX "yes"
```

## Scripts

| Command | Purpose |
|---|---|
| `npm run migrate` | Apply the schema and migrations (safe to repeat) |
| `npm run add-member -- <phone> <name> owner\|staff` | Allow a WhatsApp number to use the bot |
| `npm run hash-password -- "<password>"` | Create a dashboard password hash |
| `npm run seed:prices` | Load the default stone price list |
| `npm run reconcile` | Check balances against confirmed transactions (add `-- --fix` to rebuild) |
| `npm run eval` | Measure AI extraction accuracy on a labelled set |
| `npm run bench -- <count> <concurrency>` | Load test the webhook |

## Tests

```bash
cd backend
npm test                 # 240 tests (needs PostgreSQL; Redis optional)
npm run test:coverage    # coverage, with minimum thresholds enforced

cd frontend
npm test                 # 40 component and unit tests
npm run test:e2e         # 16 browser tests, desktop and mobile
```

Backend tests run against a real PostgreSQL database and, where available, a real Redis instance. The database name must contain `test`, so the tests cannot touch production data. Property-based tests run random sequences of entries, confirmations, undos and duplicate deliveries, and check that the stored balances always equal the sum of confirmed transactions.


## License

Private project. All rights reserved.

