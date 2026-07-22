## Secrets Manager — individual secrets for ECS Fargate secret injection
## API keys are stored as individual secrets so the ECS task definition
## can inject them via the container `secrets` block (ARN references)
## instead of plaintext env vars.

# --- Anthropic API key ---
resource "aws_secretsmanager_secret" "anthropic_api_key" {
  name        = "${var.name_prefix}_anthropic_api_key"
  description = "Anthropic API key for ${var.app_name}"
  kms_key_id  = aws_kms_key.morpheus.arn
}

resource "aws_secretsmanager_secret_version" "anthropic_api_key" {
  secret_id     = aws_secretsmanager_secret.anthropic_api_key.id
  secret_string = "REPLACE_ME"

  lifecycle {
    ignore_changes = [secret_string]
  }
}

# --- Auth secret (cookie validation) ---
resource "aws_secretsmanager_secret" "auth_secret" {
  name        = "${var.name_prefix}_auth_secret"
  description = "Auth cookie secret for ${var.app_name}"
  kms_key_id  = aws_kms_key.morpheus.arn
}

resource "aws_secretsmanager_secret_version" "auth_secret" {
  secret_id     = aws_secretsmanager_secret.auth_secret.id
  secret_string = "REPLACE_ME"

  lifecycle {
    ignore_changes = [secret_string]
  }
}

# --- Auth username ---
resource "aws_secretsmanager_secret" "auth_username" {
  name        = "${var.name_prefix}_auth_username"
  description = "Login username for ${var.app_name}"
  kms_key_id  = aws_kms_key.morpheus.arn
}

resource "aws_secretsmanager_secret_version" "auth_username" {
  secret_id     = aws_secretsmanager_secret.auth_username.id
  secret_string = "REPLACE_ME"

  lifecycle {
    ignore_changes = [secret_string]
  }
}

# --- Auth password ---
resource "aws_secretsmanager_secret" "auth_password" {
  name        = "${var.name_prefix}_auth_password"
  description = "Login password for ${var.app_name}"
  kms_key_id  = aws_kms_key.morpheus.arn
}

resource "aws_secretsmanager_secret_version" "auth_password" {
  secret_id     = aws_secretsmanager_secret.auth_password.id
  secret_string = "REPLACE_ME"

  lifecycle {
    ignore_changes = [secret_string]
  }
}

# --- Meta access token ---
resource "aws_secretsmanager_secret" "meta_access_token" {
  name        = "${var.name_prefix}_meta_access_token"
  description = "Meta Graph API access token for ${var.app_name}"
  kms_key_id  = aws_kms_key.morpheus.arn
}

resource "aws_secretsmanager_secret_version" "meta_access_token" {
  secret_id     = aws_secretsmanager_secret.meta_access_token.id
  secret_string = "REPLACE_ME"

  lifecycle {
    ignore_changes = [secret_string]
  }
}

# --- Slack signing secret ---
# Consumed by lib/slack-verify.ts to verify inbound Slack request signatures.
# Value: Slack app → Basic Information → App Credentials → Signing Secret.
resource "aws_secretsmanager_secret" "slack_signing_secret" {
  name        = "${var.name_prefix}_slack_signing_secret"
  description = "Slack request-signing secret for ${var.app_name}"
  kms_key_id  = aws_kms_key.morpheus.arn
}

resource "aws_secretsmanager_secret_version" "slack_signing_secret" {
  secret_id     = aws_secretsmanager_secret.slack_signing_secret.id
  secret_string = "REPLACE_ME"

  lifecycle {
    ignore_changes = [secret_string]
  }
}

# --- Slack bot token ---
resource "aws_secretsmanager_secret" "slack_bot_token" {
  name        = "${var.name_prefix}_slack_bot_token"
  description = "Slack bot token for ${var.app_name}"
  kms_key_id  = aws_kms_key.morpheus.arn
}

resource "aws_secretsmanager_secret_version" "slack_bot_token" {
  secret_id     = aws_secretsmanager_secret.slack_bot_token.id
  secret_string = "REPLACE_ME"

  lifecycle {
    ignore_changes = [secret_string]
  }
}

# --- Digest secret ---
resource "aws_secretsmanager_secret" "digest_secret" {
  name        = "${var.name_prefix}_digest_secret"
  description = "Digest secret for ${var.app_name}"
  kms_key_id  = aws_kms_key.morpheus.arn
}

resource "aws_secretsmanager_secret_version" "digest_secret" {
  secret_id     = aws_secretsmanager_secret.digest_secret.id
  secret_string = "REPLACE_ME"

  lifecycle {
    ignore_changes = [secret_string]
  }
}

# --- Looker client ID ---
resource "aws_secretsmanager_secret" "looker_client_id" {
  name        = "${var.name_prefix}_looker_client_id"
  description = "Looker API client ID for ${var.app_name}"
  kms_key_id  = aws_kms_key.morpheus.arn
}

resource "aws_secretsmanager_secret_version" "looker_client_id" {
  secret_id     = aws_secretsmanager_secret.looker_client_id.id
  secret_string = "REPLACE_ME"

  lifecycle {
    ignore_changes = [secret_string]
  }
}

# --- Looker client secret ---
resource "aws_secretsmanager_secret" "looker_client_secret" {
  name        = "${var.name_prefix}_looker_client_secret"
  description = "Looker API client secret for ${var.app_name}"
  kms_key_id  = aws_kms_key.morpheus.arn
}

resource "aws_secretsmanager_secret_version" "looker_client_secret" {
  secret_id     = aws_secretsmanager_secret.looker_client_secret.id
  secret_string = "REPLACE_ME"

  lifecycle {
    ignore_changes = [secret_string]
  }
}

# --- Google service account JSON ---
# Consumed by lib/google-auth.ts as GOOGLE_SERVICE_ACCOUNT_JSON.
# Value is the full JSON key file contents for
# morpheus-sheets@morpheus-490203.iam.gserviceaccount.com.
resource "aws_secretsmanager_secret" "google_service_account_json" {
  name        = "${var.name_prefix}_google_service_account_json"
  description = "Google service account JSON for ${var.app_name} (Sheets access)"
  kms_key_id  = aws_kms_key.morpheus.arn
}

resource "aws_secretsmanager_secret_version" "google_service_account_json" {
  secret_id     = aws_secretsmanager_secret.google_service_account_json.id
  secret_string = "REPLACE_ME"

  lifecycle {
    ignore_changes = [secret_string]
  }
}

# --- Cloudflare Tunnel token ---
# Created in Cloudflare Zero Trust dashboard → Networks → Tunnels
# Configure hostname: morpheus.dealmaker-labs.com → http://localhost:3000
resource "aws_secretsmanager_secret" "tunnel_token" {
  name        = "${var.name_prefix}_tunnel_token"
  description = "Cloudflare Tunnel token for ${var.app_name}"
  kms_key_id  = aws_kms_key.morpheus.arn
}

resource "aws_secretsmanager_secret_version" "tunnel_token" {
  secret_id     = aws_secretsmanager_secret.tunnel_token.id
  secret_string = "REPLACE_ME"

  lifecycle {
    ignore_changes = [secret_string]
  }
}
