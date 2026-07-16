# Cloudflare Access Bypass for Slack Webhooks — Plan

Unblock the Morpheus Slack bot (Access is returning its login page to Slack's
POST to `/api/slack/command`), then turn this into a repeatable, verified
process for the whole fleet, and finally automate it with a Google
Agents CLI (ADK) agent.

---

## 0. Audit result for this repo (done 2026-07-15)

A bypass is only safe if every endpoint it exposes authenticates itself.
Current state of `app/api/slack/`:

| Route | Method | Own auth? | Safe to bypass? |
|---|---|---|---|
| `/api/slack/command` | POST | ✅ HMAC v0 signature, 5-min timestamp window, `timingSafeEqual`, rejects if secret unset | **Yes** |
| `/api/slack/digest` | POST | ❌ at audit time; ✅ since 2026-07-15 (shares `lib/slack-verify.ts`) | Not needed yet — extend the bypass path only when Slack actually calls it |
| `/api/slack/test` | GET | ❌ None — calls Slack `auth.test` with the bot token and returns the result (leaks workspace/bot identity) | **No** |

**Conclusion: do NOT bypass `/api/slack/*` as requested.** Scope the bypass to
`/api/slack/command` only. Slack slash commands only need that one path.
`middleware.ts` is a no-op passthrough, so it provides no compensating control.

Hardening items found during the audit (✅ all done 2026-07-15):

1. ✅ `verifySlackSignature` called `crypto.timingSafeEqual` on buffers of
   possibly different lengths — a malformed `x-slack-signature` header threw
   a `RangeError` (500) instead of returning 401. Length check added.
2. ✅ `/api/slack/test` stays behind Access (the bypass is path-scoped).
3. ✅ `/api/slack/digest` now runs the same signature verification —
   `verifySlackSignature` lives in `lib/slack-verify.ts`, shared by both
   routes and any future Slack-facing endpoint.

---

## 1. Immediate fix (Morpheus) — Terraform

Implemented in `infrastructure/terraform/morpheus/cloudflare_access.tf`:
a path-scoped Access application (`morpheus.dealmaker-labs.com/api/slack/command`,
provider v5 syntax) attached to an account-level `bypass` policy including
Everyone. `cloudflare_account_id` is set in `morpheus.auto.tfvars`.

To apply (needs a one-time API token — dash.cloudflare.com → My Profile →
API Tokens → Create Token → scope **Account / Access: Apps and Policies /
Edit** on the DealMaker account):

```bash
cd infrastructure/terraform/morpheus
export CLOUDFLARE_API_TOKEN=<token>
terraform init && terraform plan   # expect: 2 to add (policy + application)
terraform apply
```

Cloudflare Access matches the most specific application first, so this
path-scoped app takes precedence over the broader Morpheus SSO app; everything
else on the hostname stays behind Access.

**Post-change verification (run immediately, from any machine):**

```bash
# 1. Bypass works AND app-level verification enforced: expect HTTP 401
#    (302/200 with an Access login page = bypass not applied)
curl -si -X POST https://morpheus.dealmaker-labs.com/api/slack/command \
  -d 'text=ping' | head -1

# 2. Siblings still protected: expect Access login redirect (302), NOT app content
curl -si https://morpheus.dealmaker-labs.com/api/slack/test | head -1

# 3. End-to-end: run the slash command in Slack → expect the
#    "Morpheus received your command" response.
```

---

## 2. Repeatable fleet process

### 2.1 Terraform module (source of truth)

Access apps are currently created by hand (DEPLOY-PLAN.md Phase 4 is "manual,
not automated"). Codify bypasses in a shared module, e.g.
`dealmaker/infra-modules//access-webhook-bypass`:

```hcl
# modules/access-webhook-bypass/main.tf  (cloudflare provider ~> 5.0)
resource "cloudflare_zero_trust_access_policy" "bypass" {
  account_id = var.account_id
  name       = "${var.app_name}-webhook-bypass"
  decision   = "bypass"
  include    = [{ everyone = {} }]
}

resource "cloudflare_zero_trust_access_application" "webhook" {
  account_id           = var.account_id
  name                 = "${var.app_name}-webhook-bypass"
  domain               = "${var.hostname}/${var.path}" # e.g. morpheus.dealmaker-labs.com/api/slack/command
  type                 = "self_hosted"
  app_launcher_visible = false

  policies = [
    { id = cloudflare_zero_trust_access_policy.bypass.id, precedence = 1 },
  ]
}
```

Morpheus's instance of this pattern already exists inline at
`infrastructure/terraform/morpheus/cloudflare_access.tf`; extract it into the
shared module when the second app needs it.

Each app instantiates it with `hostname` + exact `path`. Rules:

- **Exact paths only — a wildcard requires auditing every route it matches.**
- One PR per bypass; the PR description must link the audit evidence (§2.2).
- Applied by CI with a Cloudflare API token scoped to `Access: Apps and
  Policies: Edit` on the account — never a global key.
- Optional hardening per bypass: a Cloudflare rate-limiting rule on the same
  path (Slack does not publish source IPs, so signature verification — not IP
  allowlisting — is the control).

### 2.2 Signature-verification gate (blocking pre-check)

A bypass PR may not merge until both checks pass:

**Static audit** of the handler(s) for every route the path matches:

- [ ] Raw request body is read *before* parsing and used verbatim in the HMAC base string
- [ ] HMAC-SHA256 over `v0:{timestamp}:{body}` with the signing secret from env/secret store (never hardcoded)
- [ ] `x-slack-request-timestamp` freshness check (≤ 5 minutes) — replay protection
- [ ] Constant-time comparison (with equal-length guard)
- [ ] Fails **closed**: missing secret, missing headers, bad signature → 401, handler body never runs
- [ ] No other unauthenticated route is matched by the requested path pattern
- [ ] (Non-Slack webhooks: the provider-equivalent scheme — e.g. Stripe `Stripe-Signature`, GitHub `X-Hub-Signature-256` — with the same properties)

This checklist is mechanical enough to script (`scripts/audit-webhook-auth.mjs`
run in CI against the target repo/path) and is exactly what the ADK agent
automates in §3.

**Dynamic probes** after apply (§1's curl checks, generalized):

| Probe | Expected |
|---|---|
| Unsigned POST to bypassed path | 401 from the app |
| Signed POST with stale (>5 min) timestamp | 401 |
| Validly signed POST (secret from Secrets Manager) | 200 |
| GET/POST to a sibling path outside the bypass | Access login (302) |

### 2.3 Registry

Track every live bypass in one place (repo `README` table or the Terraform
state itself): app, hostname, path, audit date, PR link. Re-audit when the
route file changes (CI can watch the handler path).

---

## 3. Automation: ADK agent via Google Agents CLI

An agent (`access-bypass-agent`) that takes a request like "bypass
`<hostname>/<path>` for `<repo>`", performs the audit, opens the Terraform PR,
and verifies after apply. Humans stay in the loop at merge time.

### 3.1 Design

- **Agent type:** single ADK `Agent` (Gemini, scaffolded default) with
  deterministic tools; the LLM orchestrates and writes the audit summary, the
  tools do the security-relevant work. No multi-agent needed.
- **Tools (Python functions):**
  1. `enumerate_matched_routes(repo, path_pattern)` — clone/fetch the repo,
     expand the pattern against the router (e.g. `app/api/**/route.ts`),
     return every handler file the bypass would expose.
  2. `audit_signature_verification(handler_file)` — run the §2.2 static
     checklist (AST/grep-based script, not LLM judgment) → structured
     pass/fail per criterion.
  3. `generate_bypass_pr(app, hostname, path, audit_report)` — render the
     module instantiation, open a GitHub PR embedding the audit evidence.
     **The agent never applies Terraform and never holds a CF write token.**
  4. `probe_endpoint(hostname, path, mode)` — the dynamic probes
     (unsigned/stale/sibling); the validly-signed probe pulls the secret via
     Secret Manager at runtime, only in post-apply mode.
  5. `list_access_apps()` — read-only CF API tool to detect conflicting or
     pre-existing apps/precedence issues.
- **Hard guardrails (in code, not prompt):** refuse to open a PR if any
  matched route fails the audit; refuse wildcard patterns unless every match
  passes; fail closed on any tool error.

### 3.2 Implementation steps

1. **Spec & scaffold** — `uv tool install "google-agents-cli~=1.1.0"`, run the
   Phase-0 spec dialogue, write `.agents-cli-spec.md`, then
   `agents-cli scaffold create access-bypass-agent` (prototype first, no
   deployment target yet). Scaffolding is not optional — it brings the eval
   harness and CI config the later steps depend on.
2. **Build tools** — implement the five tools above; smoke-test with
   `agents-cli run "audit morpheus.dealmaker-labs.com/api/slack/command in dealmaker/vibe-coded-morpheus"`.
3. **Evaluate** (`agents-cli eval run`) — this is the gate that proves the
   agent is safe to trust. Seed dataset:
   - Verified endpoint (this repo's `/api/slack/command`) → approves, opens PR
   - Wildcard `/api/slack/*` on this repo → **rejects**, proposes the narrowed path (regression test for exactly today's request)
   - Handler missing timestamp check → rejects, cites the criterion
   - Handler with `===` string compare instead of constant-time → flags
   - Non-existent path → rejects, no PR
   Iterate until all pass; add cases for each future provider (Stripe, GitHub).
4. **Deploy** — `agents-cli scaffold enhance . --deployment-target cloud_run`
   with GitHub Actions CI/CD; secrets (GitHub token, CF *read* token) in GCP
   Secret Manager; deploy with `agents-cli deploy` after human approval.
5. **Operate** — trigger from Slack (fittingly) or a GitHub issue template;
   Cloud Trace + prompt-response logging for observability; the merge review
   of the generated PR remains the human control point.

---

## 4. Order of execution

1. Apply the scoped bypass for `morpheus.dealmaker-labs.com/api/slack/command` (dashboard) and run the §1 probes → **Slack bot unblocked today**
2. Land the hardening fixes from §0 (shared `verifySlackSignature`, length guard, protect/remove `test` + `digest`)
3. Build the Terraform module and import the manual bypass into it
4. Add the static-audit script to CI
5. Build, evaluate, and deploy the ADK agent (§3)
