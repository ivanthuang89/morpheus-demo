output "app_url" {
  description = "App URL (via Cloudflare Tunnel)"
  value       = "https://${var.app_subdomain}.${var.domain_name}"
}

output "ecr_repository_url" {
  description = "ECR repository URL for docker push"
  value       = aws_ecr_repository.morpheus.repository_url
}

output "anthropic_api_key_secret_arn" {
  description = "Secrets Manager ARN for Anthropic API key — update value post-deploy"
  value       = aws_secretsmanager_secret.anthropic_api_key.arn
}

output "auth_secret_arn" {
  description = "Secrets Manager ARN for auth cookie secret — update value post-deploy"
  value       = aws_secretsmanager_secret.auth_secret.arn
}

output "tunnel_token_secret_arn" {
  description = "Secrets Manager ARN for Cloudflare Tunnel token — update value post-deploy"
  value       = aws_secretsmanager_secret.tunnel_token.arn
}

output "ecs_cluster_name" {
  description = "ECS cluster name for deployments"
  value       = aws_ecs_cluster.morpheus.name
}

output "ecs_service_name" {
  description = "ECS service name for deployments"
  value       = aws_ecs_service.morpheus.name
}
