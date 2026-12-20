# DevGrid — Backend API Service

> **Structured career roadmaps, source-grounded three-stage assessments, GitHub-verified project reviews, and peer community infrastructure for aspiring software engineers.**

DevGrid helps students move beyond passive tutorial watching by pairing role-specific learning paths with transcript-grounded assessments (with protected exam enforcement), real-world project milestones (`FS_0` / `FS_1`) verified via GitHub OAuth + automated authenticity/AI code review, and live peer accountability.

> **Repository Setup Note:** DevGrid uses a two-repository architecture (Frontend SPA + Backend API).  
> - **Companion Frontend Repository:** [devgrid-frontend](https://github.com/<your-username>/<your-frontend-repo>)  
> - **Live Application:** [DevGrid Live Demo](https://your-deployed-app-url.example.com) *(replace with your deployed URL)*  
> - **API Base URL:** `https://your-deployed-api-url.example.com` *(replace with your deployed API URL if public)*

---

## Visuals & Architecture Preview

<!-- Replace with actual screenshots/GIFs of Swagger/Postman, Admin Review Workspace, or Architecture Export -->
| System Flow | Admin Assessment & Submission Review |
| --- | --- |
| *Add a screenshot or exported diagram (`docs/architecture.png`)* | *Add a screenshot of the Admin submission/assessment review view (`docs/admin-review.png`)* |

---

## Tech Stack

| Layer | Technologies |
| --- | --- |
| **Runtime & Framework** | Node.js, TypeScript, Express 5 (`express`) |
| **Database & ORM** | PostgreSQL, Prisma 7 (`@prisma/client`, `@prisma/adapter-pg`, `prisma.config.ts`) |
| **Auth & Security** | JWT (`HS256` `15m` access tokens with `typ` validation), httpOnly rotated `7d` refresh cookies (`jid`), `HMAC-SHA256` token digests (legacy `bcryptjs`), `Origin`/CSRF checks, Postgres rate limiting (`AuthRateLimit`), GitHub OAuth |
| **AI & Agent Workflows** | Groq API via `@langchain/groq` & `@langchain/langgraph` (assessment generation/validation & AI code review) |
| **Real-Time & Push** | Server-Sent Events (`sseHub`), Web Push (`web-push` with VAPID) |
| **Validation & Testing** | `zod`, `vitest` |

---

## Key Features

- **Role & Specialization Discovery:** Public learning path browsing (`/paths`), role selection, and shared `LearningNode` / `PathNode` curriculum graphs that keep node content reusable across multiple specializations.
- **JWT + Refresh Token Rotation:** Short-lived (`15m`) Bearer access tokens (`HS256` + `typ` claim check) paired with `7d` `httpOnly` refresh cookies (`jid`), single-use token rotation with a `3s` multi-tab grace window (`REFRESH_RACE_GRACE_MS = 3_000`), `tokenValidAfter` session invalidation, Postgres-hydrated in-memory revocation cache, `Origin` verification, and Postgres-backed rate limiting (`AuthRateLimit`).
- **Source-Grounded 3-Stage Assessments:** Admins upload `.vtt` or `.srt` transcripts (`2 MB` JSON limit), generate and independently validate MCQs via Groq from contiguous chronological slices, review/approve questions (with optimistic `updatedAt` concurrency guards), and publish banks (`>= 10` balanced questions per stage). Learners complete `EASY`, `MEDIUM`, and `ADVANCED` stages (`5` questions each, `4` required to pass) in fullscreen protected mode (`2` countable violations trigger stage failure and a `15`-minute cooldown).
- **GitHub-Verified Project Submissions:** Learners link their GitHub account via OAuth, submit public repositories for `FS_0` / `FS_1` project nodes (max `5` versions, `60s` cooldown, verified against `ownerId` and transactional user link state), and receive automated **authenticity risk scoring** (`LOW`/`MEDIUM`/`HIGH`) plus **LangGraph + Groq AI code review** for pilot projects.
- **Durable PostgreSQL Outbox:** Guarantees reliable delivery of Web Push notifications, Groq assessment generation, GitHub authenticity checks, and AI code reviews inside the API process with immediate post-commit triggers, a `15`-second fallback sweep, `15`-minute stale-lock recovery, priority dispatching (`PUSH_NOTIFICATION` -> `PROJECT_AUTHENTICITY_CHECK` -> capped `PROJECT_AI_REVIEW` / `ASSESSMENT_GENERATION`), immediate permanent-failure handling, and exponential backoff retries.
- **Role-Wide Peer Community & Real-Time Feeds:** Leaderboard, alumni directory, milestone activity feed, peer cheers, live Server-Sent Events (`/peers/stream`), and category-filtered in-app + browser Web Push notifications.
- **Admin CMS & Review APIs:** Role-gated (`/admin/*`) endpoints for managing roles, paths, learning nodes, transcript banks, projects, submission approvals, and manual outbox execution.

---

## System Architecture

```mermaid
flowchart LR
    Client["Frontend SPA (React 19 + Vite + SW)"] -->|HTTPS / REST + SSE + Cookies| Api["Express 5 API Server (src/index.ts)"]
    Api -->|Prisma 7 + pg| Db[("PostgreSQL")]
    Api -->|Transactional Enqueue + In-Process Outbox Runner| Db

    Api -->|Assessment Gen & LangGraph Code Review| Groq["Groq LLM API"]
    Api -->|OAuth, Repo Snapshot, Commit, Tree & Artifact Checks| GitHub["GitHub REST API"]
    Api -->|VAPID Push Payloads| Push["Browser Push Services"]
    Push -->|Push Event| Client
```

### Single-Process Runtime Model

**HTTP API & Outbox Server (`src/index.ts` + `src/services/outboxRunner.ts`)** — Serves REST and SSE traffic, handles auth/OAuth, exposes `POST /admin/outbox/process`, prunes expired/stale refresh tokens and rate limits hourly, and runs the durable PostgreSQL `OutboxJob` processor in-process (startup pass, immediate post-commit dispatch via `triggerOutboxProcessing()`, and a `15`-second fallback sweep with `batchSize = 20`).

---

## Database Schema & ER Diagram

Core domain models defined in [`prisma/schema.prisma`](./prisma/schema.prisma):

```mermaid
erDiagram
    User ||--o| StudentProfile : has
    User ||--o{ RefreshToken : owns
    User ||--o{ UserPath : enrolls
    User ||--o{ Notification : receives
    User ||--o| NotificationPreference : configures
    User ||--o{ PushSubscription : registers
    User ||--o{ AssessmentAttempt : attempts
    User ||--o{ ProjectSubmission : submits

    Role ||--o{ Path : contains
    Role ||--o{ LearningNode : defines
    Role ||--o{ Project : scopes
    Role ||--o{ CompetitionActivity : tracks

    Path ||--o{ PathNode : orders
    LearningNode ||--o{ PathNode : linked_in
    LearningNode ||--o{ LearningResource : includes
    Project ||--o{ LearningNode : backs_node

    UserPath ||--o{ UserNodeProgress : tracks
    UserPath ||--o{ UserProjectProgress : tracks
    UserNodeProgress ||--o{ AssessmentAttempt : records
    ResourceAssessment ||--o{ AssessmentAttempt : evaluates
    AssessmentAttempt ||--o{ AssessmentStageAttempt : splits
    AssessmentStageAttempt ||--o{ AssessmentIntegrityEvent : logs

    Project ||--o{ UserProjectProgress : unlocks
    UserProjectProgress ||--o{ ProjectSubmission : versions
    CompetitionActivity ||--o{ Cheer : receives
```

<details>
<summary><strong>Model Group Summary</strong> (click to expand)</summary>

| Domain | Models |
| --- | --- |
| **Auth & Security** | `User`, `StudentProfile`, `RefreshToken`, `AuthRateLimit` |
| **Curriculum & Roadmap** | `Role`, `Path`, `LearningNode` (`LESSON` / `PROJECT`), `LearningResource`, `PathNode`, `UserPath`, `UserNodeProgress` |
| **Assessments** | `ResourceAssessment`, `AssessmentAttempt`, `AssessmentStageAttempt`, `AssessmentIntegrityEvent` |
| **Projects & Review** | `Project` (`FS_0` / `FS_1`), `UserProjectProgress`, `ProjectSubmission` |
| **Community & Async Jobs** | `CompetitionActivity`, `Cheer`, `Notification`, `NotificationPreference`, `PushSubscription`, `OutboxJob` |

</details>

---

## Key Engineering Decisions & Trade-offs

- **Transactional PostgreSQL Outbox (`OutboxJob`) over Redis/BullMQ:** Enqueuing Web Push, Groq assessment generation, repo authenticity, and AI code reviews inside the same Prisma transaction as the domain write guarantees zero lost jobs without adding Redis or RabbitMQ infrastructure. Priority dispatching drains fast push and authenticity checks ahead of up to `3` heavy LLM jobs per pass, with `15`-minute stale `lockedAt` recovery, exponential backoff retries, and non-retryable terminal error handling.
- **Refresh Token HMAC Digests + `3s` Rotation Grace Window:** Raw JWT refresh tokens exceed `bcrypt`'s 72-byte input limit, so new tokens are stored as `HMAC-SHA256` digests (`hmac-sha256:...` with legacy `bcrypt` verification). During rotation, a `3s` grace window (`REFRESH_RACE_GRACE_MS = 3_000`) prevents false-positive token-reuse revocations when sibling tabs refresh concurrently, while `User.tokenValidAfter` and a Postgres-hydrated in-memory revocation cache invalidate compromised/logged-out `15m` access tokens immediately across restarts.
- **PostgreSQL Rate Limiting (`AuthRateLimit`) over External Redis:** Sliding-window / fixed-window request limits across auth, project submission, admin retry, and assessment generation endpoints are stored atomically in PostgreSQL (`rateLimitService.ts`) with fail-open bounded in-memory fallbacks if Postgres is unreachable.
- **Dual-Stage Source-Grounded Assessments:** Separating MCQ generation (`GROQ_GENERATION_MODEL`) from independent validation (`GROQ_VALIDATION_MODEL`) over contiguous chronological transcript batches (`60_000` chars) and requiring distinct options, timestamped evidence, and admin approval (`status` + `updatedAt` concurrency guards) prevents hallucinated or duplicate quiz items from reaching learners.
- **Deterministic Authenticity Heuristics + LangGraph Code Review:** Separating deterministic GitHub checks (`PROJECT_AUTHENTICITY_CHECK`: OAuth `ownerId` + login match, strict commit `authorLogin` / `authorEmail` ownership across up to `100` commits, fork divergence, `EXTERNAL_REPO_CONTRIBUTORS`, burst/bulk dumps, unlock timeline, and whole-token identity artifact checks) from LLM rubric evaluation (`PROJECT_AI_REVIEW`: single-pass or map-reduce LangGraph pipeline with untrusted-metadata isolation and automatic `LOOKS_CLEAR` downgrade on unmet/unverified required rubric criteria) gives reviewers objective provenance signals alongside structured AI feedback, and degrades gracefully (`UNVERIFIED_UNAVAILABLE`) during GitHub outages unless `GITHUB_VERIFY_STRICT=true`.
- **Shared `LearningNode` + `PathNode` Join Table:** Storing curriculum nodes once per `Role` and ordering them per specialization via `PathNode` eliminates duplicate node/assessment maintenance when multiple paths share foundational topics.

---

## API Documentation

JSON request bodies are capped at `2 MB` (`413 PAYLOAD_TOO_LARGE` when exceeded).

### Public & Learner Endpoints

| Domain | Endpoints | Auth | Purpose |
| --- | --- | --- | --- |
| **Health** | `GET /` | Public | API health check. |
| **Auth** | `POST /auth/signup`, `POST /auth/login`, `POST /auth/refresh`, `POST /auth/logout` | Public / Cookie | Registration (`ADMIN_REGISTRATION_KEY` supported), sign-in, token rotation, logout. |
| **GitHub OAuth** | `POST /auth/github/start`, `GET /auth/github/callback`, `DELETE /auth/github/disconnect` | Bearer JWT / OAuth Callback | Link/unlink verified GitHub account for project ownership checks. |
| **Roles & Paths** | `GET /paths`, `GET /paths/title/:title`, `GET /paths/:id` | Public | Browse available learning paths and nodes. |
| **Role Selection** | `GET /roles`, `GET /roles/:id`, `POST /roles/selectRole` | Bearer JWT | Discover roles and enroll in a target learning path. |
| **Progress & Profile** | `GET /users/me/path`, `POST /users/me/complete-onboarding`, `GET /users/me/profile` | Bearer JWT | Track active path node progression, onboarding state, and profile stats. |
| **Assessments** | `GET /assessments/nodes/:nodeId/resources/:resourceId`, `POST /assessments/:assessmentId/stages/start`, `POST /assessment-stage-attempts/:stageAttemptId/submit`, `POST /assessment-stage-attempts/:stageAttemptId/integrity-events` | Bearer JWT | Check assessment status, run protected stages (`EASY`/`MEDIUM`/`ADVANCED`), submit answers, log integrity events. |
| **Projects** | `GET /projects/my`, `GET /projects/:projectId`, `POST /projects/:projectId/submissions` | Bearer JWT | View active-path project specs, unlock state, and submit GitHub repositories. |
| **Peers & SSE** | `GET /peers/me`, `GET /peers/leaderboard`, `GET /peers/alumni`, `GET /peers/feed`, `GET /peers/stream`, `POST /peers/activities/:activityId/cheers` | Bearer JWT | Role leaderboard, alumni list, feed, real-time SSE stream, and peer cheers. |
| **Notifications & Push** | `GET /notifications`, `PATCH /notifications/preferences`, `PATCH /notifications/:id/read`, `GET /push/public-key`, `POST /push/subscriptions`, `DELETE /push/subscriptions/:id` | Bearer JWT | In-app notifications, push category preferences, and VAPID push subscriptions. |

### Administrator Endpoints (All require `Bearer JWT` + `ADMIN` role)

| Area | Endpoints | Purpose |
| --- | --- | --- |
| **Outbox Ops** | `POST /admin/outbox/process` | Manually trigger an immediate outbox batch pass. |
| **Roles CMS** | `GET /admin/roles`, `GET /admin/roles/:id`, `POST /admin/roles`, `PUT /admin/roles/:id`, `DELETE /admin/roles/:id` | Create and manage engineering career roles. |
| **Paths & Nodes CMS** | `GET /admin/paths`, `GET /admin/paths/learning-nodes`, `GET /admin/paths/title/:title`, `GET /admin/paths/:id`, `POST /admin/paths`, `PUT /admin/paths/:id`, `DELETE /admin/paths/:id` | Manage specializations and shared learning nodes. |
| **Assessments CMS** | `GET /admin/paths/:pathId/assessments`, `PUT /admin/paths/:pathId/nodes/:nodeId/resources/:resourceId/transcript`, `POST /admin/assessments/:assessmentId/generate`, `GET /admin/assessments/:assessmentId/questions`, `PATCH /admin/assessments/:assessmentId/questions/:questionId`, `POST /admin/assessments/:assessmentId/questions/approve-all`, `POST /admin/assessments/:assessmentId/questions/:questionId/approve`, `POST /admin/assessments/:assessmentId/questions/:questionId/reject`, `POST /admin/assessments/:assessmentId/publish`, `POST /admin/assessments/:assessmentId/unpublish` | Upload transcripts, queue Groq generation, review/approve MCQs, and publish/unpublish banks. |
| **Projects & Submissions** | `GET /admin/projects`, `POST /admin/projects`, `GET /admin/projects/:id`, `PUT /admin/projects/:id`, `DELETE /admin/projects/:id`, `GET /admin/projects/submissions`, `PATCH /admin/projects/submissions/:submissionId/review`, `POST /admin/projects/submissions/:submissionId/ai-review/retry`, `POST /admin/projects/submissions/:submissionId/authenticity/retry` | Manage projects, review learner submissions, and retry authenticity or AI code review jobs. |

---

## Local Setup Instructions

### Prerequisites

- **Node.js** and **npm**
- **PostgreSQL** with a valid `DATABASE_URL`
- *(Optional)* **Groq API Key** (`GROQ_API_KEY`) for assessment generation & AI code review
- *(Optional)* **GitHub OAuth App** + **PAT** (`GITHUB_TOKEN`) for GitHub linking & higher API rate limits
- *(Optional)* **VAPID Key Pair** for browser Web Push notifications

### Step-by-Step Setup

1. **Clone the repository and install dependencies:**

   ```bash
   git clone https://github.com/<your-username>/<your-backend-repo>.git
   cd <your-backend-repo>
   npm install
   ```

2. **Create `.env` from `.env.example`:**

   Copy [`./.env.example`](./.env.example) to `.env` for GitHub OAuth & verification defaults, then add your database, JWT, and optional Groq/VAPID variables:

   ```dotenv
   DATABASE_URL="postgresql://USER:PASSWORD@HOST:5432/DATABASE"
   FRONTEND_URL="http://localhost:5173"
   TRUST_PROXY="1"
   JWT_SECRET="replace-with-a-long-random-32+-char-secret"
   JWT_REFRESH_SECRET="replace-with-a-different-long-random-32+-char-secret"
   REFRESH_TOKEN_SAMESITE="lax"
   ADMIN_REGISTRATION_KEY="optional-admin-signup-key"

   # GitHub OAuth & Repository Verification (from .env.example)
   GITHUB_OAUTH_CLIENT_ID=""
   GITHUB_OAUTH_CLIENT_SECRET=""
   GITHUB_OAUTH_CALLBACK_URL="http://localhost:5173/api/auth/github/callback"
   GITHUB_TOKEN=""
   REQUIRE_GITHUB_OAUTH_FOR_SUBMISSION="true"

   # Groq AI (Assessments & Project Code Review)
   GROQ_API_KEY=""
   GROQ_GENERATION_MODEL="openai/gpt-oss-20b"
   GROQ_VALIDATION_MODEL="openai/gpt-oss-20b"
   GROQ_CODE_REVIEW_MODEL="openai/gpt-oss-120b"
   GROQ_REQUEST_TIMEOUT_MS="60000"

   # Web Push (VAPID)
   VAPID_PUBLIC_KEY=""
   VAPID_PRIVATE_KEY=""
   VAPID_SUBJECT="mailto:notifications@devgrid.local"
   ```

   > Never commit `.env` or real credentials.

3. **Apply Prisma migrations (and optionally seed default project nodes):**

   ```bash
   npx prisma migrate deploy
   npm run seed:projects
   ```

4. **Run the API server:**

   ```bash
   # API Server (http://localhost:5000) with built-in outbox runner
   npm run dev
   ```

   Then start the companion [Frontend repository](https://github.com/<your-username>/<your-frontend-repo>) on `http://localhost:5173` (Vite proxies `/api/*` to `http://localhost:5000/*`).

<details>
<summary><strong>Full Environment Variables & NPM Scripts Reference</strong> (click to expand)</summary>

#### Environment Variables

| Variable | Required | Default | Description |
| --- | --- | --- | --- |
| `DATABASE_URL` | Yes | — | PostgreSQL connection string (`prisma.config.ts`, `src/lib/prisma.ts`). |
| `PORT` | No | `5000` | HTTP port for Express. |
| `NODE_ENV` | No | — | Set to `production` behind HTTPS for `secure` cookies. |
| `FRONTEND_URL` | No | `http://localhost:5173` | Comma-separated allowed CORS origins; first entry is used for GitHub OAuth redirects (`localhost:5173`, `127.0.0.1:5173`, `localhost:4173`, `127.0.0.1:4173` allowed by default). |
| `TRUST_PROXY` | No | `1` | Express `trust proxy` setting for client IP extraction (`rateLimitMiddleware`). |
| `JWT_SECRET` | Yes | Required (`>= 32` chars in prod) | Signing secret for `15m` access tokens (must differ from `JWT_REFRESH_SECRET` in production). |
| `JWT_REFRESH_SECRET` | Yes | Required (`>= 32` chars in prod) | Signing secret for `7d` refresh tokens and `HMAC-SHA256` refresh token digests. |
| `GITHUB_OAUTH_STATE_SECRET` | No | Derived via HMAC from `JWT_SECRET` | Optional domain-isolated secret for GitHub OAuth state JWTs. |
| `REFRESH_TOKEN_SAMESITE` | No | `none` (prod) / `lax` (dev) | Cookie `SameSite` policy (`lax`, `strict`, `none`) for `jid`. |
| `ADMIN_REGISTRATION_KEY` | No | — | Shared secret allowing `/auth/signup` with `adminKey` to create `ADMIN` users. |
| `GROQ_API_KEY` | For AI features | — | Groq API key for assessment generation/validation and AI code review. |
| `GROQ_GENERATION_MODEL` | No | `openai/gpt-oss-20b` | Model for question generation (also fallback for `GROQ_CODE_REVIEW_MODEL`). |
| `GROQ_VALIDATION_MODEL` | No | `openai/gpt-oss-20b` | Model for independent MCQ validation. |
| `GROQ_CODE_REVIEW_MODEL` | No | `GROQ_GENERATION_MODEL` / `openai/gpt-oss-120b` | Model for pilot AI code review. |
| `GROQ_REQUEST_TIMEOUT_MS` | No | `60000` | Groq timeout in ms (min `5000`). |
| `AI_REVIEW_SINGLE_PASS_CHARS` | No | `75000` | Single-pass threshold in chars (min `10000`). |
| `AI_REVIEW_MAX_TOTAL_CHARS` | No | `180000` | Total source budget in chars (min `20000`). |
| `AI_REVIEW_MAX_FILES` | No | `28` | Max files inspected per AI code review (min `5`). |
| `AI_REVIEW_MAX_SINGLE_FILE_CHARS` | No | `12000` | Per-file truncation limit in chars (min `2000`). |
| `GITHUB_OAUTH_CLIENT_ID` | For OAuth | — | GitHub OAuth App client ID. |
| `GITHUB_OAUTH_CLIENT_SECRET` | For OAuth | — | GitHub OAuth App client secret. |
| `GITHUB_OAUTH_CALLBACK_URL` | No | `${primaryFrontendOrigin}/api/auth/github/callback` | Registered OAuth callback URL. |
| `GITHUB_TOKEN` | Recommended | — | GitHub PAT to avoid 60 req/hr unauthenticated rate limits. |
| `REQUIRE_GITHUB_OAUTH_FOR_SUBMISSION` | No | `true` | Require OAuth-linked GitHub account for project submission (`"false"` disables). |
| `GITHUB_VERIFY_STRICT` | No | `false` | When `"true"`, returns HTTP `503` if GitHub API is unreachable during submission. |
| `VAPID_PUBLIC_KEY` | For Web Push | — | VAPID public key (`GET /push/public-key`). |
| `VAPID_PRIVATE_KEY` | For Web Push | — | VAPID private key for signing Web Push payloads. |
| `VAPID_SUBJECT` | No | `mailto:notifications@devgrid.local` | VAPID contact URI. |

#### NPM Scripts

| Script | Command | Description |
| --- | --- | --- |
| `predev` | `prisma generate` | Generates Prisma client before `npm run dev`. |
| `dev` | `ts-node-dev src/index.ts` | Runs API server in dev mode with reload. |
| `prebuild` | `prisma generate` | Generates Prisma client before `npm run build`. |
| `build` | `tsc` | Compiles TypeScript into `dist/`. |
| `start` | `node dist/index.js` | Starts compiled API server. |
| `seed:projects` | `ts-node src/scripts/seedProjects.ts` | Seeds default `FS_0`, `FS_1`, and pilot projects. |
| `test` | `vitest run src` | Runs Vitest unit/service tests across `src/`. |

#### Production Deployment Checklist

- Run `npm run build && npx prisma migrate deploy`, then supervise `npm run start`.
- Set `NODE_ENV=production` behind HTTPS, use strong unique `JWT_SECRET` / `JWT_REFRESH_SECRET`, set `FRONTEND_URL`, set `REFRESH_TOKEN_SAMESITE=none` for cross-origin deployments, and update `GITHUB_OAUTH_CALLBACK_URL`.

</details>

---

## Testing & Project Structure

Run Vitest unit and service tests (`24` suites across auth/refresh rotation, rate limiting, GitHub OAuth, project validation/progression/authenticity/AI code review, transcript parsing, assessments, path library, notification outbox, and peers):

```bash
npm test
```

```text
Backend/
|- prisma/
|  |- schema.prisma                  PostgreSQL data model
|  `- migrations/                    Prisma SQL migration history
|- src/
|  |- Controller/                    Auth, GitHub OAuth, learners, peers, assessments, projects & admin/*
|  |- Routes/                        Express routers + /admin composition (index.ts)
|  |- middlewares/                   verifyAccessToken, adminAuth, and rateLimitMiddleware
|  |- services/
|  |  |- aiCodeReview/               LangGraph + Groq review pipeline & file selector
|  |  |- repoAuthenticity/           GitHub repo authenticity heuristics & artifact scanner
|  |  `- *.ts                        Assessments, Groq, GitHub API, nodes, peers, notifications, outboxRunner, rateLimitService, SSE
|  |- scripts/                       seedProjects.ts & resetProjectSubmissions.ts
|  |- lib/prisma.ts                  Shared PrismaPg client
|  |- types/                         TypeScript contracts
|  |- utils/                         tokenUtils.ts (JWT/cookies/revocation) & originUtils.ts (CSRF origin checks)
|  `- index.ts                       HTTP API & outbox runner entry point
|- .env.example                      Core auth, GitHub OAuth & verification template
`- package.json                      Scripts & dependencies
```
