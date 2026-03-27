##################################################
# Cost Tracking
#
# 1. default_tags on the provider (provider.tf) automatically tags
#    every resource with App, Environment, ManagedBy, CostCenter.
#    Activate "CostCenter" as a cost allocation tag in the AWS
#    Billing console to filter Cost Explorer by morpheus.
#
# 2. AWS Budget — monthly spend limit with alerts at 50%, 80%, 100%
#
# 3. AWS Cost Anomaly Detection — flags unexpected spend spikes
##################################################

# --- Budget ---
resource "aws_budgets_budget" "morpheus" {
  name         = "${var.app_name}-monthly"
  budget_type  = "COST"
  limit_amount = var.budget_monthly_limit
  limit_unit   = "USD"
  time_unit    = "MONTHLY"

  # Filter to only this app's tagged resources
  cost_filter {
    name   = "TagKeyValue"
    values = ["user:CostCenter$${var.app_name}"]
  }

  # Alert at 50% — heads up
  notification {
    comparison_operator       = "GREATER_THAN"
    threshold                 = 50
    threshold_type            = "PERCENTAGE"
    notification_type         = "ACTUAL"
    subscriber_email_addresses = var.budget_alert_emails
  }

  # Alert at 80% — warning
  notification {
    comparison_operator       = "GREATER_THAN"
    threshold                 = 80
    threshold_type            = "PERCENTAGE"
    notification_type         = "ACTUAL"
    subscriber_email_addresses = var.budget_alert_emails
  }

  # Alert at 100% — over budget
  notification {
    comparison_operator       = "GREATER_THAN"
    threshold                 = 100
    threshold_type            = "PERCENTAGE"
    notification_type         = "ACTUAL"
    subscriber_email_addresses = var.budget_alert_emails
  }

  # Alert at 80% forecasted — early warning before month ends
  notification {
    comparison_operator       = "GREATER_THAN"
    threshold                 = 80
    threshold_type            = "PERCENTAGE"
    notification_type         = "FORECASTED"
    subscriber_email_addresses = var.budget_alert_emails
  }
}

# --- Cost Anomaly Detection ---
# AWS limits one DIMENSIONAL SERVICE monitor per account.
# Spacejam already created one — it covers all services in the account,
# so morpheus is already monitored. No duplicate needed.
