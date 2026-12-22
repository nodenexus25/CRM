#!/usr/bin/env bash
# Rolls a new image tag out to the TalentFlow ECS services.
#
#   CLUSTER=talentflow-staging ENVIRONMENT=staging IMAGE_TAG=sha-abc123 \
#   SUBNETS=subnet-a,subnet-b SECURITY_GROUP=sg-123 scripts/ecs-deploy.sh
#
# 1. registers a new revision of every task definition with the new image;
# 2. runs the migrate task (migrations + RLS + policy check) and stops on failure;
# 3. updates web, api and worker and waits until they are stable. The ECS
#    deployment circuit breaker rolls a service back if its new tasks fail
#    their health checks.
set -euo pipefail
: "${CLUSTER:?}" "${ENVIRONMENT:?}" "${IMAGE_TAG:?}" "${SUBNETS:?}" "${SECURITY_GROUP:?}"
PREFIX="talentflow-${ENVIRONMENT}"

register() { # family container-image-repo → new task definition ARN
  local family=$1 repo=$2 current registry
  current=$(aws ecs describe-task-definition --task-definition "$family" --query taskDefinition)
  registry=$(jq -r '.containerDefinitions[0].image | split("/")[0]' <<<"$current")
  jq --arg image "$registry/$repo:$IMAGE_TAG" --arg version "$IMAGE_TAG" '
      .containerDefinitions |= map(
        .image = $image
        | .environment = ((.environment // []) | map(if .name == "APP_VERSION" then .value = $version else . end)))
      | del(.taskDefinitionArn, .revision, .status, .requiresAttributes, .compatibilities, .registeredAt, .registeredBy)' \
    <<<"$current" > /tmp/taskdef.json
  aws ecs register-task-definition --cli-input-json file:///tmp/taskdef.json --query taskDefinition.taskDefinitionArn --output text
}

echo "::group::register task definitions"
migrate=$(register "$PREFIX-migrate" "talentflow-migrate-$ENVIRONMENT")
web=$(register "$PREFIX-web" "talentflow-web-$ENVIRONMENT")
api=$(register "$PREFIX-api" "talentflow-api-$ENVIRONMENT")
worker=$(register "$PREFIX-worker" "talentflow-api-$ENVIRONMENT")
backup=$(register "$PREFIX-backup" "talentflow-backup-$ENVIRONMENT")
echo "::endgroup::"

echo "::group::migrate"
task=$(aws ecs run-task --cluster "$CLUSTER" --launch-type FARGATE --task-definition "$migrate" \
  --network-configuration "awsvpcConfiguration={subnets=[$SUBNETS],securityGroups=[$SECURITY_GROUP],assignPublicIp=DISABLED}" \
  --query 'tasks[0].taskArn' --output text)
aws ecs wait tasks-stopped --cluster "$CLUSTER" --tasks "$task"
code=$(aws ecs describe-tasks --cluster "$CLUSTER" --tasks "$task" --query 'tasks[0].containers[0].exitCode' --output text)
echo "migrate exit code: $code"
[[ "$code" == "0" ]] || { echo "::error::migrations failed; services were not updated"; exit 1; }
echo "::endgroup::"

echo "::group::roll services"
aws ecs update-service --cluster "$CLUSTER" --service web --task-definition "$web" >/dev/null
aws ecs update-service --cluster "$CLUSTER" --service api --task-definition "$api" >/dev/null
aws ecs update-service --cluster "$CLUSTER" --service worker --task-definition "$worker" >/dev/null
aws ecs wait services-stable --cluster "$CLUSTER" --services web api worker
echo "::endgroup::"
echo "deployed $IMAGE_TAG (backup task definition: $backup)"
