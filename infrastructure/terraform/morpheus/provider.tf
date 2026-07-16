variable "region" {
  type        = string
  description = "AWS region"
  default     = "ca-central-1"
}

provider "aws" {
  region  = var.region
  profile = "dealmaker_dev"

  default_tags {
    tags = {
      App         = var.app_name
      Environment = var.environment
      ManagedBy   = "terraform"
      CostCenter  = var.app_name
    }
  }
}

terraform {
  required_version = ">= 1.5"

  required_providers {
    aws = {
      source  = "hashicorp/aws"
      version = "~> 5.20.1"
    }
    cloudflare = {
      source  = "cloudflare/cloudflare"
      version = "~> 5.0"
    }
  }

  backend "s3" {
    bucket         = "dealmaker-terraform-states"
    key            = "states/morpheus/terraform.tfstate"
    region         = "ca-central-1"
    profile        = "dealmaker_dev"
    dynamodb_table = "tf_state_lock"
  }
}
