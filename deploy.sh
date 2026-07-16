#!/usr/bin/env bash
set -euo pipefail

ECR_URL="818598532718.dkr.ecr.ca-central-1.amazonaws.com/morpheus-app"
CLUSTER="morpheus"
SERVICE="morpheus"
REGION="ca-central-1"
PROFILE="dealmaker_dev"

usage() {
  echo "Usage:"
  echo "  ./deploy.sh              Build and deploy current code"
  echo "  ./deploy.sh rollback TAG Deploy a previously pushed image tag (commit SHA)"
  echo "  ./deploy.sh list         List recent ECR image tags"
  exit 1
}

ecr_login() {
  echo "=== ECR login ==="
  aws ecr get-login-password --region "$REGION" --profile "$PROFILE" | \
    docker login --username AWS --password-stdin "${ECR_URL%%/*}"
}

ecs_deploy() {
  echo "=== Deploying to ECS ==="
  aws ecs update-service \
    --cluster "$CLUSTER" \
    --service "$SERVICE" \
    --force-new-deployment \
    --profile "$PROFILE" --region "$REGION" \
    --query 'service.deployments[0].status' --output text

  echo "=== Waiting for stabilization (this can take ~5 min) ==="
  aws ecs wait services-stable \
    --cluster "$CLUSTER" \
    --services "$SERVICE" \
    --profile "$PROFILE" --region "$REGION"

  echo "=== Done — https://morpheus.dealmaker-labs.com ==="
}

CMD="${1:-deploy}"

case "$CMD" in
  deploy)
    TAG=$(git rev-parse --short HEAD)
    ecr_login

    echo "=== Building image (linux/arm64 — Fargate task requires ARM64) ==="
    docker buildx build --platform linux/arm64 --load -t morpheus-app .

    echo "=== Pushing to ECR (tags: latest, $TAG) ==="
    docker tag morpheus-app:latest "$ECR_URL:latest"
    docker tag morpheus-app:latest "$ECR_URL:$TAG"
    docker push "$ECR_URL:latest"
    docker push "$ECR_URL:$TAG"

    ecs_deploy
    ;;

  rollback)
    TAG="${2:-}"
    if [ -z "$TAG" ]; then
      echo "Error: provide an image tag to rollback to."
      echo "Run './deploy.sh list' to see available tags."
      exit 1
    fi

    ecr_login

    echo "=== Verifying image $TAG exists ==="
    aws ecr describe-images \
      --repository-name morpheus-app \
      --image-ids imageTag="$TAG" \
      --profile "$PROFILE" --region "$REGION" \
      --query 'imageDetails[0].imagePushedAt' --output text

    echo "=== Retagging $TAG as latest ==="
    MANIFEST=$(aws ecr batch-get-image \
      --repository-name morpheus-app \
      --image-ids imageTag="$TAG" \
      --profile "$PROFILE" --region "$REGION" \
      --query 'images[0].imageManifest' --output text)

    aws ecr put-image \
      --repository-name morpheus-app \
      --image-tag latest \
      --image-manifest "$MANIFEST" \
      --profile "$PROFILE" --region "$REGION" > /dev/null 2>&1 || true

    ecs_deploy
    ;;

  list)
    echo "=== Recent ECR images ==="
    aws ecr describe-images \
      --repository-name morpheus-app \
      --query 'imageDetails | sort_by(@, &imagePushedAt) | reverse(@) | [0:10].{pushed:imagePushedAt, tags:join(`, `, imageTags || [`untagged`])}' \
      --output table \
      --profile "$PROFILE" --region "$REGION"
    ;;

  *)
    usage
    ;;
esac
