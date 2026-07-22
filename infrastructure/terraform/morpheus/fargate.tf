##################################################
# ECS Fargate + Cloudflare Tunnel
#
# No ALB — traffic reaches the app via a cloudflared sidecar
# that creates an outbound tunnel to Cloudflare's edge.
# Cloudflare handles TLS termination and DNS.
#
# Traffic flow:
#   Internet → Cloudflare edge (TLS) → Tunnel → cloudflared sidecar → localhost:3000
##################################################

# --- ECS Cluster ---
resource "aws_ecs_cluster" "morpheus" {
  name = var.app_name

  setting {
    name  = "containerInsights"
    value = "disabled" # Dev — enable for production
  }
}

# --- CloudWatch Log Group ---
resource "aws_cloudwatch_log_group" "morpheus" {
  name              = "/ecs/${var.app_name}"
  retention_in_days = 14
}

# --- IAM: Task Execution Role (ECR pull + secrets + logs) ---
resource "aws_iam_role" "ecs_task_execution" {
  name = "${var.name_prefix}-ecs-task-execution"

  assume_role_policy = jsonencode({
    Version = "2012-10-17"
    Statement = [
      {
        Action = "sts:AssumeRole"
        Effect = "Allow"
        Principal = {
          Service = "ecs-tasks.amazonaws.com"
        }
      }
    ]
  })
}

resource "aws_iam_role_policy_attachment" "ecs_task_execution_base" {
  role       = aws_iam_role.ecs_task_execution.name
  policy_arn = "arn:aws:iam::aws:policy/service-role/AmazonECSTaskExecutionRolePolicy"
}

# Execution role needs secrets access to inject them into containers at launch
resource "aws_iam_role_policy" "ecs_task_execution_secrets" {
  name = "${var.name_prefix}-execution-secrets"
  role = aws_iam_role.ecs_task_execution.id

  policy = jsonencode({
    Version = "2012-10-17"
    Statement = [
      {
        Effect = "Allow"
        Action = [
          "secretsmanager:GetSecretValue"
        ]
        Resource = [
          aws_secretsmanager_secret.anthropic_api_key.arn,
          aws_secretsmanager_secret.auth_secret.arn,
          aws_secretsmanager_secret.auth_username.arn,
          aws_secretsmanager_secret.auth_password.arn,
          aws_secretsmanager_secret.meta_access_token.arn,
          aws_secretsmanager_secret.slack_bot_token.arn,
          aws_secretsmanager_secret.slack_signing_secret.arn,
          aws_secretsmanager_secret.digest_secret.arn,
          aws_secretsmanager_secret.looker_client_id.arn,
          aws_secretsmanager_secret.looker_client_secret.arn,
          aws_secretsmanager_secret.google_service_account_json.arn,
          aws_secretsmanager_secret.tunnel_token.arn,
        ]
      },
      {
        Effect = "Allow"
        Action = [
          "kms:Decrypt"
        ]
        Resource = [aws_kms_key.morpheus.arn]
      }
    ]
  })
}

# --- IAM: Task Role (runtime permissions for the app itself) ---
# Intentionally has no policies — the app doesn't need AWS API access today.
# Add policies here if the app later needs S3, SQS, etc.
resource "aws_iam_role" "ecs_task" {
  name = "${var.name_prefix}-ecs-task"

  assume_role_policy = jsonencode({
    Version = "2012-10-17"
    Statement = [
      {
        Action = "sts:AssumeRole"
        Effect = "Allow"
        Principal = {
          Service = "ecs-tasks.amazonaws.com"
        }
      }
    ]
  })
}

# --- Task Definition ---
resource "aws_ecs_task_definition" "morpheus" {
  family                   = var.app_name
  requires_compatibilities = ["FARGATE"]
  network_mode             = "awsvpc"
  cpu                      = 1024 # 1 vCPU (shared between app + sidecar)
  memory                   = 2048 # 2 GB (shared between app + sidecar)
  execution_role_arn       = aws_iam_role.ecs_task_execution.arn
  task_role_arn            = aws_iam_role.ecs_task.arn

  # ARM64 (Graviton) — matches Apple Silicon builds natively and is ~20% cheaper than x86.
  runtime_platform {
    operating_system_family = "LINUX"
    cpu_architecture        = "ARM64"
  }

  container_definitions = jsonencode([
    # --- App container ---
    {
      name      = var.app_name
      image     = "${aws_ecr_repository.morpheus.repository_url}:latest"
      essential = true

      portMappings = [
        {
          containerPort = 3000
          protocol      = "tcp"
        }
      ]

      environment = [
        { name = "NODE_ENV", value = "production" },
        { name = "HOSTNAME", value = "0.0.0.0" },
        { name = "NEXT_PUBLIC_APP_URL", value = "https://${var.app_subdomain}.${var.domain_name}" },
        { name = "ACCOUNTS_SHEET_ID", value = "1xdJqLvDAAJGNF1pedWGmco9WsQf7zGdJsKrLJ7Ky-1Q" },
        { name = "AGE_MATCH_SHEET_ID", value = "11SWzJU9_PqaZ2_r4XkrEBfWqNdAKqViQwtCLQU-uBfo" },
        { name = "CONTENT_ANALYSIS_SHEET_ID", value = "1hrApvNnLcRGQ3QeewRg9uKtwc270Rv1w5Q1tk22IeEw" },
        { name = "LOOKER_BASE_URL", value = "https://internal.looker.dealmaker.tech" },
      ]

      secrets = [
        { name = "ANTHROPIC_API_KEY", valueFrom = aws_secretsmanager_secret.anthropic_api_key.arn },
        { name = "AUTH_SECRET", valueFrom = aws_secretsmanager_secret.auth_secret.arn },
        { name = "AUTH_USERNAME", valueFrom = aws_secretsmanager_secret.auth_username.arn },
        { name = "AUTH_PASSWORD", valueFrom = aws_secretsmanager_secret.auth_password.arn },
        { name = "META_ACCESS_TOKEN", valueFrom = aws_secretsmanager_secret.meta_access_token.arn },
        { name = "SLACK_BOT_TOKEN", valueFrom = aws_secretsmanager_secret.slack_bot_token.arn },
        { name = "SLACK_SIGNING_SECRET", valueFrom = aws_secretsmanager_secret.slack_signing_secret.arn },
        { name = "DIGEST_SECRET", valueFrom = aws_secretsmanager_secret.digest_secret.arn },
        { name = "LOOKER_CLIENT_ID", valueFrom = aws_secretsmanager_secret.looker_client_id.arn },
        { name = "LOOKER_CLIENT_SECRET", valueFrom = aws_secretsmanager_secret.looker_client_secret.arn },
        { name = "GOOGLE_SERVICE_ACCOUNT_JSON", valueFrom = aws_secretsmanager_secret.google_service_account_json.arn },
      ]

      logConfiguration = {
        logDriver = "awslogs"
        options = {
          "awslogs-group"         = aws_cloudwatch_log_group.morpheus.name
          "awslogs-region"        = var.region
          "awslogs-stream-prefix" = "app"
        }
      }
    },

    # --- Cloudflared sidecar ---
    # Creates an outbound tunnel to Cloudflare's edge. No inbound ports needed.
    # Tunnel config (hostname → service routing) is managed in the Cloudflare
    # Zero Trust dashboard.
    {
      name      = "cloudflared"
      image     = "cloudflare/cloudflared:latest"
      essential = true

      command = ["tunnel", "run"]

      secrets = [
        { name = "TUNNEL_TOKEN", valueFrom = aws_secretsmanager_secret.tunnel_token.arn },
      ]

      logConfiguration = {
        logDriver = "awslogs"
        options = {
          "awslogs-group"         = aws_cloudwatch_log_group.morpheus.name
          "awslogs-region"        = var.region
          "awslogs-stream-prefix" = "cloudflared"
        }
      }

      # Sidecar is lightweight — 64MB is plenty
      memory = 128
      cpu    = 64
    }
  ])
}

# --- ECS Service ---
resource "aws_ecs_service" "morpheus" {
  name            = var.app_name
  cluster         = aws_ecs_cluster.morpheus.id
  task_definition = aws_ecs_task_definition.morpheus.arn
  desired_count   = 1
  launch_type     = "FARGATE"

  network_configuration {
    subnets         = aws_subnet.private[*].id
    security_groups = [aws_security_group.morpheus_fargate.id]
  }
}
