# Cloudflare Access bypass for the Slack slash-command webhook.
#
# Slack POSTs to /api/slack/command and cannot authenticate through Access SSO.
# The endpoint verifies Slack's request signature itself (HMAC + timestamp,
# see app/api/slack/command/route.ts), so Access is bypassed for this exact
# path ONLY. Sibling routes (/api/slack/test, /api/slack/digest, /api/slack-pulse)
# have no auth of their own and must stay behind Access — never widen this to
# a wildcard without auditing every route it matches (see ACCESS-BYPASS-PLAN.md).
#
# Access matches the most specific application first, so this path-scoped app
# takes precedence over the account's broader Morpheus SSO application.
#
# The application is zone-scoped with an inline policy so a token holding
# Zone-level "Access: Apps and Policies: Edit" (on dealmaker-labs.com) is
# sufficient — no account-level permission needed.
#
# Auth: export CLOUDFLARE_API_TOKEN before running terraform.

provider "cloudflare" {}

variable "cloudflare_zone_id" {
  type        = string
  description = "Zone ID for dealmaker-labs.com (dash.cloudflare.com → zone Overview → API section)"
}

resource "cloudflare_zero_trust_access_application" "slack_command" {
  zone_id = var.cloudflare_zone_id
  name    = "${var.app_name}-slack-command-webhook"
  domain  = "${var.app_subdomain}.${var.domain_name}/api/slack/command"
  type    = "self_hosted"

  app_launcher_visible = false

  policies = [
    {
      name       = "${var.app_name}-slack-command-bypass"
      decision   = "bypass"
      precedence = 1
      include    = [{ everyone = {} }]
    },
  ]
}
