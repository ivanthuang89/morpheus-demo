##################################################
# ECR Repository for morpheus container images
##################################################
resource "aws_ecr_repository" "morpheus" {
  name                 = "${var.app_name}-app"
  # MUTABLE tags allow overwriting :latest on each deploy.
  # Acceptable for dev — use IMMUTABLE for production reproducibility.
  image_tag_mutability = "MUTABLE"

  image_scanning_configuration {
    scan_on_push = true
  }

  encryption_configuration {
    encryption_type = "KMS"
    kms_key         = aws_kms_key.morpheus.arn
  }
}

resource "aws_ecr_lifecycle_policy" "morpheus" {
  repository = aws_ecr_repository.morpheus.name

  policy = <<EOF
{
    "rules": [
      {
        "rulePriority": 1,
        "description": "remove all images older than 60 days",
        "selection": {
          "tagStatus": "any",
          "countType": "sinceImagePushed",
          "countUnit": "days",
          "countNumber": 60
        },
        "action": {
          "type": "expire"
        }
      }
    ]
}
EOF
}
