# Morpheus — Setup & Deployment Guide

Complete record of everything done to containerize this app, deploy it to AWS, and the issues encountered along the way. Written to be consumed by both humans and automation agents.

Based on patterns established in the spacejam project (`../spacejam/SETUP.md`), adapted for a simpler app with no database.

---

## Table of Contents

1. [App Overview](#1-app-overview)
2. [Key Differences from Spacejam](#2-key-differences-from-spacejam)
3. [Local Development (Docker Compose)](#3-local-development-docker-compose)
4. [Docker Build Issues & Fixes](#4-docker-build-issues--fixes)
5. [Environment Variable Inventory](#5-environment-variable-inventory)
6. [AWS Deployment (ECS Fargate + Terraform)](#6-aws-deployment-ecs-fargate--terraform)
7. [AWS Infrastructure Decisions](#7-aws-infrastructure-decisions)
8. [AWS Deployment Steps](#8-aws-deployment-steps)
9. [Cost Tracking](#9-cost-tracking)
10. [Auth Model](#10-auth-model)
11. [CI/CD (GitHub Actions)](#11-cicd-github-actions)
12. [Patterns for Automation](#12-patterns-for-automation)

---

## 1. App Overview

- **Framework:** Next.js 16.1.6 (React 19)
- **AI provider:** Anthropic Claude (analysis, actions, PDF analysis)
- **Data source:** Google Sheets (via `googleapis` with hardcoded service account credentials)
- **Other integrations:** Meta Graph API, Slack, PDF parsing (`pdfjs-dist`, `mammoth`, `xlsx`)
- **Auth:** Stateless cookie-based (`morpheus-auth` cookie validated against `AUTH_SECRET`)
- **Internal name:** morpheus (metadata title: "morpheus — Meta Paid Media Performance")
- **Starting state:** No Docker files, no infrastructure. App ran with `npm run dev` on Vercel.

---

## 2. Key Differences from Spacejam

This deployment follows the same architecture as spacejam (ECS Fargate + Cloudflare Tunnel) but is significantly simpler because there is no database.

| Aspect | Spacejam | Morpheus |
|---|---|---|
| Framework | Next.js 14 | Next.js 16 |
| Database | Prisma + PostgreSQL (Aurora Serverless v2) | None — Google Sheets as data source |
| Auth | Cloudflare Zero Trust + DB upsert | Simple cookie (`AUTH_SECRET`) |
| Docker base | `node:18-slim` (Prisma needs glibc + OpenSSL) | `node:22-slim` (no special requirements) |
| Dockerfile | Complex (Prisma generate, esbuild seeds, db push on start) | Simple (npm ci + next build + node server.js) |
| Terraform | RDS, DB secrets, RDS SG, VPN access, random provider | No RDS — just Fargate + ECR + secrets |
| Env vars | DATABASE_URL, DIRECT_URL, NEXTAUTH_SECRET, Gemini keys | AUTH_SECRET, ANTHROPIC_API_KEY, Meta/Slack tokens |
| Monthly cost | ~$115 (RDS ~$45, NAT ~$35, Fargate ~$25) | ~$30 (shared NAT, Fargate ~$25) |

### What was eliminated (vs spacejam)

- `rds.tf` — no database
- `random_password` resource — no DB password to generate
- `database_url` secret — no DB connection string
- `db_password` secret — no DB
- RDS security group — no DB to protect
- VPN CIDR variable — no DB to connect to directly
- Prisma stages in Dockerfile — no ORM
- Seed scripts + esbuild — no DB to seed
- `openssl` apt package — not needed without Prisma
- `random` Terraform provider — not needed without DB password generation

---

## 3. Local Development (Docker Compose)

### Files created in the app repo

| File | Purpose |
|---|---|
| `Dockerfile` | Multi-stage build: deps → builder → slim runner |
| `docker-compose.yml` | App service (prod profile) + dev service with hot reload |
| `.env.example` | Template with all required env vars |
| `.dockerignore` | Excludes `node_modules`, `.next`, `.git`, `.env`, `.DS_Store` |

### Config changes to existing files

**`next.config.ts`** — one addition:
```ts
output: 'standalone',  // Required for Docker — produces self-contained server.js
```

**`.gitignore`** — added exception:
```
!.env.example  // Allow .env.example to be committed (was blocked by .env* pattern)
```

### Dockerfile architecture

```
node:22-slim (base)
  ├── deps stage:    package.json + package-lock.json → npm ci
  ├── builder stage: full source → next build
  └── runner stage:  .next/standalone + .next/static + public/
                     CMD: node server.js
```

Key details:
- Base image is `node:22-slim` (Debian) — no OpenSSL needed (no Prisma)
- `npm ci --loglevel=error` suppresses deprecation warnings in build output
- Runs as non-root `nextjs` user
- Copies `public/` directory (contains logos, agent configs, PDF worker)

### docker-compose.yml architecture

- **app:** (profile: `prod`) Builds from Dockerfile, reads `.env` file. Not started by default — use `--profile prod`.
- **dev:** Mounts source code into `node:22-slim`, runs `npm install && npm run dev` with hot reload. Uses a named `node_modules` volume to avoid overwriting host modules. Sets `HOSTNAME=0.0.0.0` for container access.

No database service — the app reads from Google Sheets.

### Run commands

```bash
# First time
cp .env.example .env
# Edit .env — add ANTHROPIC_API_KEY, AUTH_SECRET, AUTH_USERNAME, AUTH_PASSWORD

# Dev mode (hot reload)
docker compose up dev

# Production mode (built image)
docker compose --profile prod up app

# Tear down
docker compose down
```

---

## 4. Docker Build Issues & Fixes

### Issue 1: `eslint` config rejected by Next.js 16

**Error:** `Type error: Object literal may only specify known properties, and 'eslint' does not exist in type 'NextConfig'.`

**Cause:** The spacejam pattern included `eslint: { ignoreDuringBuilds: true }` in `next.config.ts`. Next.js 16 removed this option — ESLint is no longer run during `next build` (use `next lint` separately instead). The config key is unrecognized and causes a TypeScript type error.

**Fix:** Removed the `eslint` key from `next.config.ts`. Only `output: 'standalone'` was needed.

**Lesson:** Next.js 16 changed the config shape — always check the framework version before copying config patterns from other projects. The spacejam pattern was for Next.js 14.

### Issue 2: Port 3000 already allocated

**Error:** `Bind for 0.0.0.0:3000 failed: port is already allocated`

**Cause:** Another process or container was already using port 3000 on the host machine.

**Fix:** Stop the conflicting process (`lsof -i :3000`) or change the port mapping in `docker-compose.yml` from `"3000:3000"` to e.g. `"3001:3000"`.

### Issue 3: `.env.example` blocked by `.gitignore`

**Error:** `The following paths are ignored by one of your .gitignore files: .env.example`

**Cause:** The default Next.js `.gitignore` has `.env*` which catches `.env.example` too.

**Fix:** Added `!.env.example` exception to `.gitignore` after the `.env*` rule.

### Issue 4: Terraform — no valid credential sources found

**Error:** `No valid credential sources found` / `no EC2 IMDS role found`

**Cause:** The S3 backend block had `profile = "dealmaker_dev"` but the `provider "aws"` block did not. The backend profile only applies to state operations — the provider itself falls back to instance metadata (IMDS) which doesn't exist on local machines.

**Fix:** Added `profile = "dealmaker_dev"` to the `provider "aws"` block in `provider.tf`.

**Lesson:** Always set `profile` on both the backend and the provider when using named AWS profiles. They are independent.

### Issue 5: Terraform — anomaly monitor limit exceeded

**Error:** `Limit exceeded on dimensional spend monitor creation`

**Cause:** AWS allows only one DIMENSIONAL SERVICE anomaly monitor per account. Spacejam already created one, and it covers all services in the account — morpheus was already being monitored.

**Fix:** Removed the `aws_ce_anomaly_monitor` and `aws_ce_anomaly_subscription` resources from `cost_tracking.tf`. Added a comment explaining the shared monitor.

**Lesson:** Cost Anomaly Detection dimensional monitors are account-wide singletons. The second app in the same account should not create another one.

### Issue 6: Cloudflare Tunnel — TLS handshake error

**Error:** `Unable to reach the origin service. The service may be down or it may not be responding to traffic from cloudflared: tls: first record does not look like a TLS handshake` — `originService=https://localhost:3000`

**Cause:** The tunnel hostname was configured with `https://localhost:3000` in the Cloudflare dashboard. The app serves plain HTTP on port 3000 — there's no TLS listener inside the container.

**Fix:** Changed the tunnel service type from `HTTPS` to `HTTP` in the Cloudflare Zero Trust dashboard (Networks → Tunnels → morpheus → Configure → Public Hostname → edit → Service Type: HTTP).

**Lesson:** Cloudflare Tunnel hostname config must use `http://` not `https://` when connecting to the app container over localhost. TLS is terminated at the Cloudflare edge, not inside the container. This is the same issue documented in spacejam (pattern #36).

### Issue 7: Cloudflare Zero Trust — SSO prompt not appearing

**Error:** Visiting `morpheus.dealmaker-labs.com` loaded the app directly without a Cloudflare Zero Trust login prompt.

**Cause:** The tunnel hostname was added as a **Private Network** route instead of a **Public Hostname**. Private networks are for WARP-connected clients and bypass Access policies. Public hostnames are what trigger Zero Trust SSO at the edge.

**Fix:** Removed the private network route and added the hostname as a **Public Hostname** in the tunnel config (Networks → Tunnels → morpheus → Configure → Public Hostname tab).

**Lesson:** Always use **Public Hostname** (not Private Network) when setting up a tunnel for a web app that should be gated by Zero Trust Access. Private networks are for internal IP-based routing via WARP, not for domain-based SSO.

---

## 5. Environment Variable Inventory

| Variable | Required | Source | Notes |
|---|---|---|---|
| `ANTHROPIC_API_KEY` | Yes | `.env` / Secrets Manager | Claude API key |
| `AUTH_SECRET` | Yes | `.env` / Secrets Manager | Cookie validation secret |
| `AUTH_USERNAME` | Yes | `.env` / Secrets Manager | Login username |
| `AUTH_PASSWORD` | Yes | `.env` / Secrets Manager | Login password |
| `META_ACCESS_TOKEN` | No | `.env` / Secrets Manager | Meta Graph API access token |
| `META_AD_ACCOUNT_ID` | No | `.env` | Meta ad account ID |
| `SLACK_BOT_TOKEN` | No | `.env` / Secrets Manager | Slack bot token for pulse notifications |
| `LOOKER_BASE_URL` | No | `.env` / Terraform | Looker instance base URL (`https://internal.looker.dealmaker.tech`) |
| `LOOKER_CLIENT_ID` | No | `.env` / Secrets Manager | Looker API client ID |
| `LOOKER_CLIENT_SECRET` | No | `.env` / Secrets Manager | Looker API client secret |
| `ACCOUNTS_SHEET_ID` | No | `.env` | Google Sheet ID for accounts config (has fallback) |
| `AGE_MATCH_SHEET_ID` | No | `.env` | Google Sheet ID for age matching (has hardcoded fallback) |
| `CONTENT_ANALYSIS_SHEET_ID` | No | `.env` | Google Sheet ID for content analysis |
| `NODE_ENV` | No | Dockerfile / Terraform | Set to `production` in deployed environments |
| `HOSTNAME` | No | Terraform | Set to `0.0.0.0` in ECS so Next.js binds to all interfaces |
| `NEXT_PUBLIC_APP_URL` | No | Terraform | `https://morpheus.dealmaker-labs.com` in AWS |

### Google Sheets authentication

The app authenticates to Google Sheets using a hardcoded service account (`morpheus-sheets@morpheus-490203.iam.gserviceaccount.com`) with an embedded private key. This key appears in 6 locations:
- `lib/dis.ts` (`getDisAuth()`)
- `lib/sheets.ts` (`buildPartnershipsData()`, `fetchSheetsData()`, `buildAccountsList()`)
- `app/api/age-match/route.ts` (`getAuth()`)
- `app/api/pdf-analysis/route.ts`

**TODO:** Extract to a `GOOGLE_SERVICE_ACCOUNT_KEY` environment variable injected via Secrets Manager. Deferred to a follow-up task — the app works as-is with embedded credentials.

---

## 6. AWS Deployment (ECS Fargate + Terraform)

### Architecture

```
                    ┌─────────────────────────────────────────────────┐
                    │              Dev VPC (10.3.0.0/16)              │
                    │                                                 │
Internet            │  Private Subnets (10.3.110-112.0/24)           │
   ↓                │  ┌──────────────────────────────────────┐      │
Cloudflare Edge     │  │  Fargate Task                        │      │
   ↓ (tunnel)       │  │  ┌──────────┐   ┌────────────────┐  │      │
   └────────────────│──│──│cloudflared│──→│  morpheus app  │  │      │
                    │  │  │ sidecar  │   │  :3000         │  │      │
                    │  │  └──────────┘   └────────────────┘  │      │
                    │  └──────────────────────────────────────┘      │
                    │                                                 │
                    │  ┌──────────────┐                               │
                    │  │  NAT Gateway │  (shared from spacejam)      │
                    │  └──────────────┘                               │
                    └─────────────────────────────────────────────────┘
```

**Traffic flow:** Internet → Cloudflare edge (TLS) → Tunnel → cloudflared sidecar → localhost:3000

### AWS services used

| Service | Purpose |
|---|---|
| ECS Fargate (ARM64/Graviton) | Runs Next.js app + cloudflared sidecar in private subnets, ~20% cheaper than x86 |
| Cloudflare Tunnel | cloudflared sidecar creates outbound tunnel to Cloudflare edge. No ALB, no public ports |
| ECR | Container image registry (`morpheus-app`) |
| Secrets Manager | Individual secrets (API keys, auth credentials, tunnel token) — injected into containers via ARN references |
| KMS | Encryption at rest for ECR, Secrets |
| NAT Gateway | Shared with spacejam — internet access for Fargate tasks (API calls + tunnel connection) |
| Private Subnets | 10.3.110.0/24, .111, .112 — for Fargate (offset from spacejam's 100-102) |
| AWS Budgets | Monthly spend alerts ($100/mo) |
| Cost Anomaly Detection | Unexpected spend spike alerts |

### Terraform files

All in `infrastructure/terraform/morpheus/`:

| File | Purpose |
|---|---|
| `provider.tf` | AWS provider v5.20.1, S3 backend, `default_tags` for cost tracking, `dealmaker_dev` profile |
| `variables.tf` | Input variables with defaults (app name, VPC, AZs, domain, budget, GitHub repo) |
| `morpheus.auto.tfvars` | Dev values (VPC ID, alert emails) |
| `kms.tf` | KMS key for encryption |
| `secrets.tf` | 9 Secrets Manager secrets (Anthropic, auth x3, Meta, Slack, Looker client ID + secret, tunnel token) |
| `ecr.tf` | ECR repo `morpheus-app` with 60-day lifecycle cleanup |
| `network.tf` | Private subnets, route table pointing to spacejam's shared NAT gateway |
| `security_groups.tf` | Fargate task SG (egress only) |
| `fargate.tf` | ECS cluster, task definition (app + cloudflared sidecar), ECS service, IAM roles |
| `cost_tracking.tf` | AWS Budget ($100/mo) + Cost Anomaly Detection |
| `outputs.tf` | ECR URL, ECS cluster/service names, secret ARNs, app URL |
| `github_actions.tf` | IAM role for GitHub Actions OIDC (references existing provider from spacejam) |

### Conventions followed from spacejam

| Convention | How we matched it |
|---|---|
| S3 backend + DynamoDB locking | `bucket = "dealmaker-terraform-states"`, `dynamodb_table = "tf_state_lock"` |
| AWS profile | `dealmaker_dev` |
| Region | `ca-central-1` |
| Secrets Manager naming | `morpheus_{purpose}` (e.g. `morpheus_anthropic_api_key`) |
| KMS encryption | All storage encrypted (ECR, Secrets) |
| ECR pattern | Same structure as spacejam (`{app}-app`) |
| Cost tags | `default_tags` with App, Environment, ManagedBy, CostCenter |

---

## 7. AWS Infrastructure Decisions

### Why no database

Morpheus uses Google Sheets as its primary data source via the `googleapis` SDK with a hardcoded service account. There is no Prisma, no PostgreSQL, no ORM. This eliminates ~$45/month in RDS costs and significant Dockerfile complexity.

### Why shared NAT gateway (not a new one)

Spacejam already runs a NAT gateway in the dev VPC (~$35/month). Rather than creating a second one, morpheus looks up spacejam's NAT gateway by tag (`spacejam_dev-nat`) and creates its own private subnets (10.3.110-112.0/24) with a route table pointing to it. This saves $35/month at the cost of a dependency — if spacejam's NAT is destroyed, morpheus loses internet access.

### Why separate subnets (not sharing spacejam's)

Morpheus creates its own subnets (110-112) rather than sharing spacejam's (100-102). This keeps the blast radius separate — morpheus subnets can be destroyed without affecting spacejam's network configuration.

### Why ARM64 (Graviton)

Same as spacejam: the team builds on Apple Silicon Macs. Building natively as arm64 and deploying to Graviton Fargate is ~20% cheaper and avoids QEMU cross-compilation issues.

### Why no `-dev` suffix in resource names

Unlike spacejam (`spacejam-dev` cluster, `spacejam_dev` prefix), morpheus uses bare names (`morpheus` cluster, `morpheus` prefix). Simpler naming since there's currently only one environment.

### OIDC provider reuse

The GitHub Actions OIDC identity provider (`token.actions.githubusercontent.com`) is a per-account resource. Spacejam already created it. Morpheus references it as a `data` source instead of creating a duplicate, and creates its own IAM role scoped to `DealMakerTech/morpheus:main`.

---

## 8. AWS Deployment Steps

### Prerequisites

- AWS CLI with `dealmaker_dev` profile configured
- Terraform installed
- Docker installed
- morpheus Docker image builds successfully (`docker build -t morpheus-app .`)

### Step 1: Terraform

```bash
cd infrastructure/terraform/morpheus
terraform init
terraform plan
terraform apply
```

### Step 2: Set secrets in Secrets Manager

Terraform creates each secret with a placeholder value (`REPLACE_ME`). Update them:

```bash
PROFILE="dealmaker_dev"
REGION="ca-central-1"

aws secretsmanager put-secret-value \
  --secret-id morpheus_anthropic_api_key \
  --secret-string 'sk-ant-...' \
  --profile $PROFILE --region $REGION

aws secretsmanager put-secret-value \
  --secret-id morpheus_auth_secret \
  --secret-string '$(openssl rand -base64 32)' \
  --profile $PROFILE --region $REGION

aws secretsmanager put-secret-value \
  --secret-id morpheus_auth_username \
  --secret-string 'your-username' \
  --profile $PROFILE --region $REGION

aws secretsmanager put-secret-value \
  --secret-id morpheus_auth_password \
  --secret-string 'your-password' \
  --profile $PROFILE --region $REGION

aws secretsmanager put-secret-value \
  --secret-id morpheus_meta_access_token \
  --secret-string 'your-meta-token' \
  --profile $PROFILE --region $REGION

aws secretsmanager put-secret-value \
  --secret-id morpheus_slack_bot_token \
  --secret-string 'xoxb-...' \
  --profile $PROFILE --region $REGION

aws secretsmanager put-secret-value \
  --secret-id morpheus_looker_client_id \
  --secret-string 'your-looker-client-id' \
  --profile $PROFILE --region $REGION

aws secretsmanager put-secret-value \
  --secret-id morpheus_looker_client_secret \
  --secret-string 'your-looker-client-secret' \
  --profile $PROFILE --region $REGION

aws secretsmanager put-secret-value \
  --secret-id morpheus_tunnel_token \
  --secret-string 'your-tunnel-token' \
  --profile $PROFILE --region $REGION
```

### Step 3: Create Cloudflare tunnel + Zero Trust Access

**Order matters** — the Access policy must be in place before the tunnel hostname goes live, so the app is never exposed without SSO protection. The tunnel won't actually connect until the ECS task starts (step 5), so as long as the Access application is created before then, there is no unprotected window.

**3a. Create the tunnel** (gets the token, but tunnel is dormant until ECS runs):
1. Cloudflare Zero Trust dashboard → Networks → Tunnels → Create a tunnel
2. Name: `morpheus`
3. Copy the tunnel token — you'll need it in step 3c

**3b. Create the Access application** (enforces SSO before any traffic can reach the app):
1. Zero Trust dashboard → Access → Applications → Add an application
2. Type: Self-hosted
3. Application domain: `morpheus.dealmaker-labs.com`
4. Add policy: Action = Allow, Include = Emails ending in `@dealmaker.tech`
5. Save

**3c. Add the tunnel hostname** (now safe — Access policy is already enforcing):
1. Back in Networks → Tunnels → `morpheus` → Configure
2. Add a public hostname: `morpheus.dealmaker-labs.com` → Service: `http://localhost:3000`
3. Save

**3d. Set the tunnel token in Secrets Manager:**
```bash
aws secretsmanager put-secret-value \
  --secret-id morpheus_tunnel_token \
  --secret-string 'your-tunnel-token-from-step-3a' \
  --profile dealmaker_dev --region ca-central-1
```

The first request that ever reaches the app will already be gated by Zero Trust SSO.

### Step 4: Build and push Docker image

```bash
./deploy.sh
```

Or manually:

```bash
# ECR login
aws ecr get-login-password --region ca-central-1 --profile dealmaker_dev | \
  docker login --username AWS --password-stdin 818598532718.dkr.ecr.ca-central-1.amazonaws.com

# Build natively — NO --platform flag
docker build -t morpheus-app .

# Tag and push
ECR_URL=818598532718.dkr.ecr.ca-central-1.amazonaws.com/morpheus-app
docker tag morpheus-app:latest $ECR_URL:latest
docker push $ECR_URL:latest
```

### Step 5: Deploy to ECS

```bash
aws ecs update-service \
  --cluster morpheus \
  --service morpheus \
  --force-new-deployment \
  --profile dealmaker_dev --region ca-central-1
```

### Step 6: Verify

Visit **https://morpheus.dealmaker-labs.com** in your browser.

### Subsequent deployments

```bash
./deploy.sh              # Build, push, deploy
./deploy.sh rollback TAG # Deploy a previously pushed image
./deploy.sh list         # List recent ECR images
```

---

## 9. Cost Tracking

### Cost allocation tags

Every resource is auto-tagged via `default_tags` in `provider.tf`:
- `App = morpheus`, `Environment = dev`, `ManagedBy = terraform`, `CostCenter = morpheus`

### AWS Budget ($100/month)

Email alerts at:
- 50% actual ($50) — heads up
- 80% actual ($80) — warning
- 100% actual ($100) — over budget
- 80% forecasted — early warning

### Cost estimate

| Resource | Monthly |
|---|---|
| NAT Gateway | Shared with spacejam ($0 incremental) |
| Fargate ARM64 (1 vCPU, 2GB, 1 task) | ~$25 |
| ECR, Secrets, KMS, Logs | ~$4 |
| Cloudflare Tunnel | Free |
| **Total** | **~$30** |

---

## 10. Auth Model

### Overview

Simple stateless cookie-based auth. No database, no sessions, no JWT.

### How it works

1. User visits `/login` page
2. Submits username + password
3. `POST /api/login` validates against `AUTH_USERNAME` and `AUTH_PASSWORD` env vars
4. On success, sets `morpheus-auth` cookie with value = `AUTH_SECRET`
5. Protected routes (no middleware — auth checked per-route) validate the cookie value matches `AUTH_SECRET`

### Key files

| File | Purpose |
|---|---|
| `app/api/login/route.ts` | Validates credentials, sets `morpheus-auth` cookie |
| `app/login/` | Login page UI |

### Local development

Set these in `.env`:
```
AUTH_SECRET=any-secret-value
AUTH_USERNAME=your-username
AUTH_PASSWORD=your-password
```

---

## 11. CI/CD (GitHub Actions)

### Files

| File | Purpose |
|---|---|
| `.github/workflows/deploy.yml` | Build, push, and deploy on merge to main; manual rollback via `workflow_dispatch` |
| `deploy.sh` | Local deploy, rollback, and image listing script |
| `infrastructure/terraform/morpheus/github_actions.tf` | OIDC provider (data source) + IAM role for GitHub Actions |

### Architecture decisions

**OIDC over stored secrets** — GitHub Actions authenticates to AWS via OIDC. No credentials to rotate. The OIDC trust is scoped to `repo:DealMakerTech/morpheus:ref:refs/heads/main`.

**Shared OIDC provider** — the `aws_iam_openid_connect_provider` resource already exists from spacejam. Morpheus references it as a `data` source and creates its own IAM role.

**Native ARM64 runner** — `ubuntu-24.04-arm` builds natively in ~2-3 min (vs ~15 min with QEMU emulation).

**Commit SHA tagging** — every image is pushed with two tags: `latest` and the full commit SHA for rollback traceability.

### Workflow triggers

| Trigger | Behavior |
|---|---|
| Push to `main` | Checkout → build → push → deploy → wait for stable |
| Manual dispatch (empty tag) | Same as push |
| Manual dispatch (with SHA) | Skips build, deploys previously built image (rollback) |

### Rollback

**Via GitHub UI:**
1. Actions → "Deploy to ECS" → "Run workflow"
2. Enter the commit SHA of the version to rollback to

**Via local script:**
```bash
./deploy.sh list                 # Show last 10 deployed images
./deploy.sh rollback abc1234     # Rollback to a specific commit SHA
```

---

## 12. Patterns for Automation

Lessons learned specific to morpheus, supplementing the patterns in spacejam's SETUP.md.

### Next.js 16 differences

1. **`eslint` config key removed in Next.js 16** — do NOT add `eslint: { ignoreDuringBuilds: true }` to `next.config.ts`. It causes a TypeScript type error. ESLint is no longer run during `next build` in v16.

### No-database simplifications

2. **No Prisma = simpler Dockerfile** — skip the `openssl` apt install, prisma generate, esbuild seed compilation, and db push startup command. Just `npm ci`, `next build`, and `node server.js`.
3. **No RDS = no random provider** — don't include `hashicorp/random` in `required_providers` when there's no database password to generate.
4. **No RDS = no VPN CIDR variable** — skip the VPN security group rules when there's no database to connect to directly.

### Shared infrastructure

5. **Share NAT gateways between apps in the same VPC** — look up by tag (`data "aws_nat_gateway"`) instead of cross-referencing Terraform state. Saves ~$35/month per additional app.
6. **Offset subnet CIDRs to avoid collisions** — spacejam uses 100-102, morpheus uses 110-112. Use `cidrsubnet(vpc_cidr, 8, 110 + count.index)`.
7. **Reference existing OIDC provider as data source** — `aws_iam_openid_connect_provider` is per-account. The second app should use `data` not `resource` to avoid a conflict.

### Naming

8. **Skip environment suffixes for single-environment apps** — `morpheus` instead of `morpheus-dev` when there's only one environment. Simpler names, less confusion.

### .gitignore

9. **Add `!.env.example` after `.env*`** — the default Next.js `.gitignore` pattern `.env*` blocks `.env.example` from being committed. Add an explicit exception.

### Terraform

10. **Add `profile` to the AWS provider block** — the S3 backend `profile` setting only applies to state operations. The provider itself also needs `profile = "dealmaker_dev"` for resource operations, otherwise Terraform falls back to instance metadata (IMDS) which doesn't exist on local machines.
11. **Don't create a second Cost Anomaly Detection dimensional monitor** — AWS allows only one DIMENSIONAL SERVICE monitor per account. It's account-wide, so the first app's monitor already covers all services. The second app should skip this resource entirely.

### Cloudflare

12. **Tunnel hostname must use `http://` not `https://`** — the tunnel connects to the app container over localhost. The app serves plain HTTP on port 3000. Using `https://` causes `tls: first record does not look like a TLS handshake` errors. TLS is terminated at the Cloudflare edge, not inside the container.
13. **Set up Zero Trust Access policy BEFORE the tunnel hostname goes live** — create the Access application (domain + allow policy) before adding the public hostname to the tunnel config. This ensures the app is never exposed without SSO protection, even momentarily. The tunnel won't connect until the ECS task starts, so the ordering is: create tunnel → create Access app → add hostname → set token → deploy.
14. **Use Public Hostname, not Private Network, for web apps behind Zero Trust** — Private Network routes are for WARP-connected clients accessing internal IPs. Public Hostnames trigger Zero Trust Access SSO at the Cloudflare edge. Using the wrong one means the app is accessible without authentication.
