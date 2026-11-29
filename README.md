# VoiceKhata

A WhatsApp ledger for a stone trading business. The owner sends a voice note in Hindi or Hinglish, for example "Siddhi Stone ko 5000 sqft 2x1.5 bheja, rate 31.5, loading 1500". The bot replies with a bill summary. After the owner replies "yes", the ledger is updated. He can also ask for a customer's khata or the price list as a PDF.

Built for my family's stone business in Kota.

Live dashboard: https://voice-khata.vercel.app/

## Screenshots

<p>
  <img src="readmeimages/whtsp_ss1.jpeg" alt="WhatsApp conversation with the bot" width="260"/>
  <img src="readmeimages/wtsp_ss2.jpeg" alt="WhatsApp khata PDF" width="260"/>
</p>
<img src="readmeimages/nextjsdashboard.png" alt="Dashboard" width="700"/>

## How it works

1. Twilio sends each WhatsApp message to the webhook. The webhook checks the Twilio signature and the sender's registered number, then stores the message in Postgres and queues it. It answers Twilio within about 50 ms.
2. A worker transcribes audio with Groq Whisper and extracts the entry with Gemini, which returns JSON.
3. The result is validated with Zod. Missing fields and low-confidence entries are rejected with a reply asking the owner to repeat.
4. The entry is saved as pending. Nothing changes the ledger until the owner replies "yes".
5. Confirmation runs in one database transaction with a row lock.

Redis is used only to schedule work. Every message is stored in Postgres first, and a sweeper re-queues any message whose job was lost.

## Design decisions

- **Money** is stored and calculated as integer paise.
- **Idempotency:** the Twilio MessageSid is the primary key of the inbound table. Retries are ignored, and a unique index on the WhatsApp message id guards the ledger.
- **Security:** the webhook verifies the Twilio signature. Only registered numbers can use the bot. Media is downloaded only from api.twilio.com, and credentials are never sent to a redirect target. Customer PDFs are served through random links that expire after 30 minutes. The server refuses to start without a strong JWT secret. The dashboard password is stored as a bcrypt hash, and login is rate-limited.
- **AI output** is treated as untrusted input and validated before it touches money.

## Tests

- Backend: 240 tests (Vitest and Supertest, against real PostgreSQL and Redis). Includes property-based tests of the ledger with fast-check.
- Frontend: 40 component tests (Vitest and Testing Library).
- End-to-end: 16 Playwright tests, desktop and mobile.

```bash
cd backend && npm test
cd frontend && npm test && npm run test:e2e
```

## Run locally

```bash
docker compose up -d            # PostgreSQL on 5432, Redis on 6380
cd backend
cp .env.example .env            # fill in the values
npm install
npm run migrate
npm run seed:prices
npm run add-member -- +91XXXXXXXXXX "Owner name" owner
npm run dev
```

Frontend:

```bash
cd frontend
npm install
NEXT_PUBLIC_API_URL=http://localhost:3000/api npm run dev -- -p 3001
```

Deployment steps are in [docs/DEPLOYING-HARDENING.md](docs/DEPLOYING-HARDENING.md). The design is explained in [docs/WHAT-CHANGED.md](docs/WHAT-CHANGED.md).

## Stack

Node.js, Express, TypeScript, Zod, PostgreSQL (Supabase), Redis with BullMQ (Upstash), Groq Whisper, Google Gemini, Twilio WhatsApp API, Next.js, Playwright, GitHub Actions.
