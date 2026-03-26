region = "ca-central-1"

# Dev VPC ID — run this to get the value:
#   aws ec2 describe-vpcs --filters "Name=tag:Name,Values=dealmaker_dev_vpc" \
#     --query "Vpcs[0].VpcId" --output text --profile dealmaker_dev --region ca-central-1
vpc_id = "vpc-0dfe484530d3bed95"

availability_zones = ["ca-central-1a", "ca-central-1b", "ca-central-1d"]

# Cost tracking
budget_monthly_limit = "100"
budget_alert_emails  = ["tech-infra@dealmaker.tech"]
