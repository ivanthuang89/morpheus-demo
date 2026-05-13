# Plan: Containerize & Deploy miso-tracker to AWS

## Context

miso-tracker ("morpheus") is a Next.js 16 app for Meta Ads performance tracking. It needs the same AWS infrastructure pattern as spacejam: ECS Fargate + Cloudflare Tunnel, deployed via GitHub Actions. The key simplification is **no database** — miso-tracker uses Google Sheets as its data source, eliminating RDS, Prisma, seeds, and all DB-related infrastructure.

Note: Google service account credentials are hardcoded across 6 functions in the codebase. Extracting them to Secrets Manager is deferred to a follow-up task — the app will work as-is.

---

## Key Differences from Spacejam

| Aspect | Spacejam | Miso-tracker |
|---|---|---|
| Framework | Next.js 14 | Next.js 16 |
| Database | Prisma + PostgreSQL | None (Google Sheets) |
| Auth | CF Zero Trust + DB upsert | Simple cookie (`AUTH_SECRET`) |
| Docker base | `node:18-slim` (Prisma needs glibc) | `node:22-slim` (match Next.js 16) |
| Dockerfile | Complex (Prisma generate, esbuild seeds, db push on start) | Simple (just npm ci + next build) |
| Terraform | RDS, DB secrets, RDS SG, VPN access | No RDS — just Fargate + ECR + secrets |
| Env vars | DATABASE_URL, DIRECT_URL, NEXTAUTH_SECRET, Gemini keys | AUTH_SECRET, ANTHROPIC_API_KEY, Google SA creds, Meta/Slack tokens |

## What gets eliminated (vs spacejam)

- `rds.tf` — no database
- `random_password` resource — no DB password
- `database_url` secret — no DB
- `db_password` secret — no DB
- RDS security group — no DB
- VPN CIDR variable — no DB to connect to
- Prisma stages in Dockerfile — no ORM
- Seed scripts — no DB
- `openssl` apt package — not needed without Prisma

---

## Phase 1: App-level files (in miso-tracker repo)

### 1.1 Update `next.config.ts`
- Add `output: 'standalone'` (required for Docker)
- Add `eslint: { ignoreDuringBuilds: true }` (prevent lint failures blocking builds)

### 1.2 Create `Dockerfile`
Multi-stage build, simpler than spacejam (no Prisma):
```
node:22-slim (base — no openssl needed)
  ├── deps stage:    package.json + package-lock.json → npm ci
  ├── builder stage: full source → next build
  └── runner stage:  .next/standalone + .next/static + public/
                     Non-root nextjs user
                     CMD: node server.js
```

Key decisions:
- `node:22-slim` — Next.js 16 supports Node 22, slim over Alpine for consistency
- No `--platform` flag — build natively on Apple Silicon for ARM64 Fargate
- Copy `public/` directory (miso-tracker has one, unlike spacejam)
- No Prisma, no esbuild, no seed scripts

### 1.3 Create `.dockerignore`
Same as spacejam: `node_modules`, `.next`, `.git`, `.env`, `.env*.local`, `.DS_Store`

### 1.4 Create `.env.example`
Template with all env vars documented.

### 1.5 Create `docker-compose.yml`
Two services (no database):
- **app** (profile: `prod`): builds from Dockerfile, reads `.env`
- **dev**: mounts source, runs `npm install && npm run dev` with hot reload

### 1.6 Fix middleware redirect for Fargate compatibility
`middleware.ts:14` uses `new URL('/login', request.url)` — this will break in Fargate because `HOSTNAME=0.0.0.0` leaks into `request.url` (spacejam pattern #38). Fix: use `request.nextUrl` instead of `request.url` for building redirect URLs.

### 1.7 Create `deploy.sh`
Same pattern as spacejam, with miso-specific names:
- ECR_URL pointing to `morpheus-app` repo
- Cluster/service: `morpheus`
- Deploy URL: `https://morpheus.dealmaker-labs.com`

### 1.8 Create `.github/workflows/deploy.yml`
Same pattern as spacejam:
- Native ARM64 runner (`ubuntu-24.04-arm`)
- OIDC auth (role scoped to `DealMakerTech/morpheus:main`)
- Build + push on merge to main
- Manual rollback via `workflow_dispatch`
- ECR repo: `morpheus-app`, cluster/service: `morpheus`

---

## Phase 2: Terraform (in infrastructure repo)

Create `/Users/geronimo/source/infrastructure/terraform/morpheus/` with these files:

### 2.1 `provider.tf`
Same as spacejam, different state key: `states/morpheus/terraform.tfstate`. Drop `random` provider (no DB password generation needed).

### 2.2 `variables.tf`
Subset of spacejam variables — remove `db_name`, `db_username`, `vpn_cidr_blocks`. Add `google_repo_name` for GitHub Actions OIDC.

### 2.3 `morpheus.auto.tfvars`
Same VPC ID and alert emails as spacejam.

### 2.4 `kms.tf`
Same pattern — single KMS key for miso.

### 2.5 `secrets.tf`
Secrets needed (all with `REPLACE_ME` + `ignore_changes`):
- `anthropic_api_key` — Claude API
- `auth_secret` — cookie auth validation
- `auth_username` — login username
- `auth_password` — login password
- ~~`google_service_account_key`~~ — deferred (credentials currently hardcoded in app)
- `meta_access_token` — Meta Graph API
- `slack_bot_token` — Slack integration
- `tunnel_token` — Cloudflare Tunnel

No `random_password`, no `database_url`, no DB secrets.

### 2.6 `ecr.tf`
Same pattern, repo name `morpheus-app`.

### 2.7 `network.tf`
**Share spacejam's NAT gateway, create own subnets.** Look up spacejam's NAT gateway via `aws_nat_gateway` data source (filter by `tag:Name = spacejam_dev-nat`). Create new private subnets (10.3.110.0/24, .111, .112) with a route table pointing to that NAT. No cross-state dependency needed — just a tag-based lookup.

### 2.8 `security_groups.tf`
Fargate SG only (egress all, no ingress). No RDS SG needed.

### 2.9 `fargate.tf`
Same architecture as spacejam:
- ECS cluster `morpheus`
- ARM64 Graviton, 1 vCPU, 2 GB
- App container with secrets injected via ARN
- Cloudflared sidecar (128MB, 64 CPU)
- `HOSTNAME=0.0.0.0`, `NODE_ENV=production`

Environment/secrets for app container:
```
env vars:  NODE_ENV, HOSTNAME, NEXT_PUBLIC_APP_URL
secrets:   ANTHROPIC_API_KEY, AUTH_SECRET, AUTH_USERNAME, AUTH_PASSWORD,
           META_ACCESS_TOKEN, SLACK_BOT_TOKEN
sidecar:   TUNNEL_TOKEN
```

### 2.10 `cost_tracking.tf`
Same pattern. Budget: $100/month (lower than spacejam's $150 since no RDS).

### 2.11 `outputs.tf`
ECR URL, ECS cluster/service names, secret ARNs, app URL.

### 2.12 `github_actions.tf`
Same OIDC pattern, scoped to `DealMakerTech/morpheus:main`.

**Note**: The OIDC provider already exists from spacejam. Reference it as a `data "aws_iam_openid_connect_provider"` instead of creating a new `resource`. Only the IAM role + policy are new.

---

## Phase 3: Google Service Account Extraction — DONE

The service-account credentials are now read from env vars by `lib/google-auth.ts`:

- `GOOGLE_SERVICE_ACCOUNT_JSON` — full JSON blob (preferred), or
- `GOOGLE_SERVICE_ACCOUNT_EMAIL` + `GOOGLE_SERVICE_ACCOUNT_KEY` — split form

Inject via Secrets Manager → ECS task definition in production.

---

## Phase 4: Cloudflare Setup (manual, not automated)

Dashboard-only steps (documented, not coded):
1. Create tunnel in Cloudflare Zero Trust dashboard
2. Configure hostname: `morpheus.dealmaker-labs.com` → `http://localhost:3000`
3. Copy tunnel token → set in Secrets Manager
4. (Optional) Add Zero Trust Access policy for `@dealmaker.tech` emails

---

## Deployment Steps (after all files are created)

1. `terraform init && terraform plan && terraform apply` in `infrastructure/terraform/morpheus/`
2. Set secrets in Secrets Manager (API keys, tunnel token, Google SA key, etc.)
3. Create Cloudflare tunnel + hostname
4. Build and push Docker image: `./deploy.sh`
5. Verify at `https://morpheus.dealmaker-labs.com`

---

## Cost Estimate

| Resource | Monthly |
|---|---|
| NAT Gateway | Shared with spacejam ($0 incremental) |
| Fargate ARM64 (1 vCPU, 2GB) | ~$25 |
| ECR, Secrets, KMS, Logs | ~$4 |
| Cloudflare Tunnel | Free |
| **Total** | **~$30** |

~$85/month cheaper than spacejam (no RDS, shared NAT).

---

## Verification

1. **Docker local**: `docker compose up dev` — app starts, accessible at `localhost:3000`
2. **Docker prod build**: `docker compose --profile prod up app` — standalone build runs
3. **Terraform**: `terraform plan` shows expected resources, no errors
4. **Deploy**: `./deploy.sh` succeeds, ECS task starts and stabilizes
5. **E2E**: Visit `https://morpheus.dealmaker-labs.com`, login works, Google Sheets data loads, Claude API calls succeed
