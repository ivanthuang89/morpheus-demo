variable "app_name" {
  type    = string
  default = "morpheus"
}

variable "environment" {
  type    = string
  default = "dev"
}

variable "name_prefix" {
  type    = string
  default = "morpheus"
}

# Dev VPC ID — from the existing dev-environment VPC (10.3.0.0/16)
# Run: aws ec2 describe-vpcs --filters "Name=tag:Name,Values=dealmaker_dev_vpc" --query "Vpcs[0].VpcId" --output text
variable "vpc_id" {
  type        = string
  description = "VPC ID of the existing dev environment VPC"
}

# Availability zones for private subnets
variable "availability_zones" {
  type    = list(string)
  default = ["ca-central-1a", "ca-central-1b", "ca-central-1d"]
}

variable "domain_name" {
  type        = string
  description = "Base domain for the app URL"
  default     = "dealmaker-labs.com"
}

variable "app_subdomain" {
  type        = string
  description = "Subdomain for the app URL (e.g., 'morpheus' → morpheus.dealmaker-labs.com)"
  default     = "morpheus"
}

# Cost tracking
variable "budget_monthly_limit" {
  type        = string
  description = "Monthly budget limit in USD"
  default     = "100"
}

variable "budget_alert_emails" {
  type        = list(string)
  description = "Email addresses for budget/cost alerts"
}

# GitHub repo for OIDC trust
variable "github_repo" {
  type        = string
  description = "GitHub repo in org/repo format for Actions OIDC"
  default     = "DealMakerTech/vibe-coded-morpheus"
}
