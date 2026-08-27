# DevGrid Backend

The DevGrid backend is an Express 5 and TypeScript service backed by PostgreSQL and Prisma. It provides authentication, learning paths and node progress, role-wide peer features, notifications, browser-push subscriptions, source-grounded assessments, and the administration API.

It has two production processes:

- The API server accepts HTTP requests.
- The worker drains durable PostgreSQL outbox jobs for Web Push delivery and Groq assessment generation.

Run both processes when using background features.

## Prerequisites

- Node.js and npm
- PostgreSQL
- A configured `DATABASE_URL`

Optional capabilities need extra credentials:

- Groq assessment generation needs a `GROQ_API_KEY`.
- Browser push needs a VAPID key pair.

## Setup

```powershell
npm install
npx prisma migrate deploy
```

Create `Backend/.env` with at least:

```dotenv
DATABASE_URL="postgresql://USER:PASSWORD@HOST:5432/DATABASE"
JWT_SECRET="replace-with-a-long-random-secret"
JWT_REFRESH_SECRET="replace-with-a-different-long-random-secret"
ADMIN_REGISTRATION_KEY="optional-admin-signup-key"
```

For assessment generation, add:

```dotenv
GROQ_API_KEY=""
GROQ_GENERATION_MODEL="openai/gpt-oss-20b"
GROQ_VALIDATION_MODEL="openai/gpt-oss-20b"
GROQ_REQUEST_TIMEOUT_MS="60000"
```

For browser push, add:

```dotenv
VAPID_PUBLIC_KEY=""
VAPID_PRIVATE_KEY=""
VAPID_SUBJECT="mailto:notifications@example.com"
```

Never commit `.env` or real credentials. The committed `.env.example` contains the assessment-generation variables only; add the shared database, JWT, admin, and VAPID values to your local environment as needed.

## Run locally

Start the API server:

```powershell
npm run dev
```

It listens on `http://localhost:5000` by default. Set `PORT` to override it. The development frontend at `http://localhost:5173` proxies `/api/*` requests to this service.

Start the worker in a second terminal:

```powershell
npm run worker
```

The worker makes an immediate pass, then checks queued outbox jobs every 15 seconds. Without it, push notifications and queued assessment generation will remain pending.

## Production

Build the service and apply migrations during deployment:

```powershell
npm run build
npx prisma migrate deploy
```

Run the API as one supervised process:

```powershell
npm run start
```

Run the worker as another supervised process:

```powershell
npm run worker:start
```

Set `NODE_ENV=production` behind HTTPS. This makes refresh-token cookies secure. Configure CORS in `src/index.ts` with the deployed frontend origin before exposing the service publicly.

## Scripts

- `npm run dev` - generate Prisma client, then run the API through `ts-node-dev`.
- `npm run worker` - run the worker through `ts-node-dev`.
- `npm run build` - generate Prisma client and compile TypeScript to `dist/`.
- `npm run start` - run the compiled API server.
- `npm run worker:start` - run the compiled worker.
- `npm test` - build, then run backend service tests from `dist/`.

## Main API groups

- `/auth` - signup, login, refresh-token rotation, and logout.
- `/roles` - authenticated role discovery and learning-path selection.
- `/paths` - path and curriculum browsing.
- `/users` - active path progress and learner profile.
- `/peers` - role-wide leaderboard, alumni, activity feed, cheers, and Server-Sent Events.
- `/notifications` - in-app notifications, read state, and preferences.
- `/push` - VAPID public key and browser-push subscription management.
- `/assessments` and `/assessment-stage-attempts` - learner assessment status, protected-stage lifecycle, submission, and integrity events.
- `/admin` - administrator role/path CMS and assessment transcript, review, generation, and publication workflows.

All `/admin` routes require a valid access token for a user whose role is `ADMIN`. Other protected routes require a Bearer access token. The frontend refreshes short-lived access tokens with the httpOnly refresh-token cookie.

## Background work

The outbox table stores queued work transactionally with the domain change that created it. Jobs are claimed with a `hostname:pid` lock, stale locks older than five minutes are recovered, and retryable failures are rescheduled with backoff.

Current outbox work types are:

- `PUSH_NOTIFICATION` - delivers an in-app notification to registered VAPID subscriptions while honoring push preferences and quiet hours.
- `ASSESSMENT_GENERATION` - calls Groq, validates generated questions, and updates the assessment bank incrementally.

Weekly digest jobs are intentionally no longer supported.

## Assessments

Administrators attach an authorized VTT or SRT transcript to a video resource, queue generation, review generated questions, and publish the bank. Generated questions must be supported by transcript evidence, independently validated, and approved before publication.

Learners complete ten-question EASY, MEDIUM, and ADVANCED stages in order. Passing ADVANCED completes the active learning node and unlocks the next one. Protected mode requires a desktop browser, fullscreen support, and Page Visibility API support. Two countable integrity violations fail the current stage and apply a 15-minute cooldown.

## Project structure

```text
src/
|- Controller/      Express handlers, including admin assessment handlers
|- Routes/          Route definitions and mounting boundaries
|- middlewares/     Access-token verification and administrator authorization
|- services/        Learning nodes, assessments, Groq, peers, notifications, and SSE
|- lib/prisma.ts    Shared PostgreSQL Prisma client
|- index.ts         HTTP API entry point
`- worker.ts        Outbox worker entry point

prisma/
|- schema.prisma    Current PostgreSQL data model
`- migrations/      Prisma SQL migration history
```

## Verification

```powershell
npm test
```

The test command compiles the backend and runs the peer-service, transcript-parser, assessment-selection, Groq, and integrity service tests. For the complete cross-project documentation, see [`../DevGrid_merged_documentation.md`](../DevGrid_merged_documentation.md).
