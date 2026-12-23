resource "aws_ecs_cluster" "main" {
  count = local.is_ecs ? 1 : 0
  name  = local.name
  setting {
    name  = "containerInsights"
    value = "enabled"
  }
}

resource "aws_cloudwatch_log_group" "app" {
  for_each          = toset(["web", "api", "worker", "migrate", "backup"])
  name              = "/talentflow/${var.environment}/${each.key}"
  retention_in_days = local.is_prod ? 90 : 14
}

locals {
  registry = split("/", aws_ecr_repository.app["talentflow-api"].repository_url)[0]

  # Non-secret configuration, identical for api, worker and the one-off tasks.
  app_environment = [
    for name, value in {
      NODE_ENV                  = "production"
      APP_URL                   = "https://${local.app_domain}"
      API_URL                   = "https://${local.app_domain}"
      WEB_ORIGIN                = "https://${var.root_domain},https://${local.app_domain},https://*.${var.root_domain}"
      ROOT_DOMAIN               = var.root_domain
      APP_VERSION               = var.image_tag
      COOKIE_DOMAIN             = ".${var.root_domain}"
      COOKIE_SECURE             = "true"
      LOG_FORMAT                = "json"
      LOG_LEVEL                 = "info"
      S3_ENDPOINT               = "https://s3.${var.region}.amazonaws.com"
      S3_REGION                 = var.region
      S3_BUCKET                 = aws_s3_bucket.files.bucket
      S3_FORCE_PATH_STYLE       = "false"
      S3_PUBLIC_URL             = "https://${aws_s3_bucket.files.bucket_regional_domain_name}"
      S3_ACCESS_KEY             = "" # task role
      S3_SECRET_KEY             = ""
      SMTP_HOST                 = "email-smtp.${var.region}.amazonaws.com"
      SMTP_PORT                 = "587"
      SMTP_SECURE               = "false"
      MAIL_FROM                 = "TalentFlow <no-reply@${var.ses_mail_from_domain}>"
      SES_CONFIGURATION_SET     = aws_sesv2_configuration_set.main.configuration_set_name
      SES_SNS_TOPIC_ARNS        = aws_sns_topic.ses_events.arn
      SENTRY_ENVIRONMENT        = var.environment
      SENTRY_TRACES_SAMPLE_RATE = local.is_prod ? "0.05" : "0.2"
      BILLING_FAKE_ENABLED      = "false"
    } : { name = name, value = value }
  ]
  app_secrets = [
    for key in local.runtime_secret_keys : { name = key, valueFrom = "${aws_secretsmanager_secret.app.arn}:${key}::" }
  ]

  log_config = { for service in ["web", "api", "worker", "migrate", "backup"] : service => {
    logDriver = "awslogs"
    options = {
      awslogs-group         = aws_cloudwatch_log_group.app[service].name
      awslogs-region        = var.region
      awslogs-stream-prefix = service
    }
  } }

  api_image     = "${aws_ecr_repository.app["talentflow-api"].repository_url}:${var.image_tag}"
  migrate_image = "${aws_ecr_repository.app["talentflow-migrate"].repository_url}:${var.image_tag}"
  web_image     = "${aws_ecr_repository.app["talentflow-web"].repository_url}:${var.image_tag}"
}

resource "aws_ecs_task_definition" "web" {
  count                    = local.is_ecs ? 1 : 0
  family                   = "${local.name}-web"
  requires_compatibilities = ["FARGATE"]
  network_mode             = "awsvpc"
  cpu                      = var.web_cpu
  memory                   = var.web_memory
  execution_role_arn       = aws_iam_role.execution.arn
  runtime_platform {
    cpu_architecture        = "ARM64"
    operating_system_family = "LINUX"
  }
  container_definitions = jsonencode([{
    name             = "web"
    image            = local.web_image
    essential        = true
    portMappings     = [{ containerPort = 3000, protocol = "tcp" }]
    environment      = [{ name = "APP_URL", value = "https://${local.app_domain}" }]
    logConfiguration = local.log_config["web"]
  }])
}

resource "aws_ecs_task_definition" "api" {
  count                    = local.is_ecs ? 1 : 0
  family                   = "${local.name}-api"
  requires_compatibilities = ["FARGATE"]
  network_mode             = "awsvpc"
  cpu                      = var.api_cpu
  memory                   = var.api_memory
  execution_role_arn       = aws_iam_role.execution.arn
  task_role_arn            = aws_iam_role.task.arn
  runtime_platform {
    cpu_architecture        = "ARM64"
    operating_system_family = "LINUX"
  }
  container_definitions = jsonencode([{
    name             = "api"
    image            = local.api_image
    essential        = true
    portMappings     = [{ containerPort = 4000, protocol = "tcp" }]
    environment      = concat(local.app_environment, [{ name = "PROCESS_ROLE", value = "api" }])
    secrets          = local.app_secrets
    logConfiguration = local.log_config["api"]
    stopTimeout      = 30
  }])
}

resource "aws_ecs_task_definition" "worker" {
  count                    = local.is_ecs ? 1 : 0
  family                   = "${local.name}-worker"
  requires_compatibilities = ["FARGATE"]
  network_mode             = "awsvpc"
  cpu                      = var.worker_cpu
  memory                   = var.worker_memory
  execution_role_arn       = aws_iam_role.execution.arn
  task_role_arn            = aws_iam_role.task.arn
  runtime_platform {
    cpu_architecture        = "ARM64"
    operating_system_family = "LINUX"
  }
  container_definitions = jsonencode([{
    name      = "worker"
    image     = local.api_image
    essential = true
    environment = concat(local.app_environment, [
      { name = "PROCESS_ROLE", value = "worker" },
      { name = "WORKER_HEALTH_PORT", value = "4000" },
    ])
    secrets = local.app_secrets
    healthCheck = {
      command     = ["CMD-SHELL", "node -e \"fetch('http://127.0.0.1:4000/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))\""]
      interval    = 30
      timeout     = 5
      retries     = 3
      startPeriod = 60
    }
    logConfiguration = local.log_config["worker"]
    # In-flight jobs get time to finish (BullMQ releases the rest on SIGTERM).
    stopTimeout = 120
  }])
}

# One-off: `aws ecs run-task` from the deploy workflow before services roll.
resource "aws_ecs_task_definition" "migrate" {
  count                    = local.is_ecs ? 1 : 0
  family                   = "${local.name}-migrate"
  requires_compatibilities = ["FARGATE"]
  network_mode             = "awsvpc"
  cpu                      = 512
  memory                   = 1024
  execution_role_arn       = aws_iam_role.execution.arn
  task_role_arn            = aws_iam_role.task.arn
  runtime_platform {
    cpu_architecture        = "ARM64"
    operating_system_family = "LINUX"
  }
  container_definitions = jsonencode([{
    name        = "migrate"
    image       = local.migrate_image
    essential   = true
    environment = local.app_environment
    secrets = concat(local.app_secrets, [
      { name = "DATABASE_MIGRATION_URL", valueFrom = "${aws_secretsmanager_secret.app.arn}:DATABASE_MIGRATION_URL::" },
      { name = "DATABASE_ADMIN_URL", valueFrom = "${aws_secretsmanager_secret.app.arn}:DATABASE_ADMIN_URL::" },
    ])
    logConfiguration = local.log_config["migrate"]
  }])
}

resource "aws_ecs_service" "web" {
  count                              = local.is_ecs ? 1 : 0
  name                               = "web"
  cluster                            = aws_ecs_cluster.main[0].id
  task_definition                    = aws_ecs_task_definition.web[0].arn
  desired_count                      = var.web_count
  launch_type                        = "FARGATE"
  deployment_minimum_healthy_percent = 100
  deployment_maximum_percent         = 200
  deployment_circuit_breaker {
    enable   = true
    rollback = true
  }
  network_configuration {
    subnets         = module.vpc.private_subnets
    security_groups = [aws_security_group.app.id]
  }
  load_balancer {
    target_group_arn = aws_lb_target_group.web[0].arn
    container_name   = "web"
    container_port   = 3000
  }
  depends_on = [aws_lb_listener.https]
  # Releases are rolled by scripts/ecs-deploy.sh; `terraform apply` for
  # infrastructure changes must not roll a service back to var.image_tag.
  lifecycle {
    ignore_changes = [task_definition]
  }
}

resource "aws_ecs_service" "api" {
  count                              = local.is_ecs ? 1 : 0
  name                               = "api"
  cluster                            = aws_ecs_cluster.main[0].id
  task_definition                    = aws_ecs_task_definition.api[0].arn
  desired_count                      = var.api_count
  launch_type                        = "FARGATE"
  deployment_minimum_healthy_percent = 100
  deployment_maximum_percent         = 200
  health_check_grace_period_seconds  = 60
  deployment_circuit_breaker {
    enable   = true
    rollback = true
  }
  network_configuration {
    subnets         = module.vpc.private_subnets
    security_groups = [aws_security_group.app.id]
  }
  load_balancer {
    target_group_arn = aws_lb_target_group.api[0].arn
    container_name   = "api"
    container_port   = 4000
  }
  depends_on = [aws_lb_listener.https]
  # Releases are rolled by scripts/ecs-deploy.sh; `terraform apply` for
  # infrastructure changes must not roll a service back to var.image_tag.
  lifecycle {
    ignore_changes = [task_definition, desired_count]
  }
}

resource "aws_ecs_service" "worker" {
  count                              = local.is_ecs ? 1 : 0
  name                               = "worker"
  cluster                            = aws_ecs_cluster.main[0].id
  task_definition                    = aws_ecs_task_definition.worker[0].arn
  desired_count                      = var.worker_count
  launch_type                        = "FARGATE"
  deployment_minimum_healthy_percent = 0
  deployment_maximum_percent         = 100
  deployment_circuit_breaker {
    enable   = true
    rollback = true
  }
  network_configuration {
    subnets         = module.vpc.private_subnets
    security_groups = [aws_security_group.app.id]
  }
  # Releases are rolled by scripts/ecs-deploy.sh; `terraform apply` for
  # infrastructure changes must not roll a service back to var.image_tag.
  lifecycle {
    ignore_changes = [task_definition]
  }
}

# API autoscaling on CPU; workers scale by hand (queue depth alarm below).
resource "aws_appautoscaling_target" "api" {
  count              = local.is_ecs ? 1 : 0
  service_namespace  = "ecs"
  resource_id        = "service/${aws_ecs_cluster.main[0].name}/${aws_ecs_service.api[0].name}"
  scalable_dimension = "ecs:service:DesiredCount"
  min_capacity       = var.api_count
  max_capacity       = var.api_count * 4
}

resource "aws_appautoscaling_policy" "api_cpu" {
  count              = local.is_ecs ? 1 : 0
  name               = "${local.name}-api-cpu"
  policy_type        = "TargetTrackingScaling"
  service_namespace  = aws_appautoscaling_target.api[0].service_namespace
  resource_id        = aws_appautoscaling_target.api[0].resource_id
  scalable_dimension = aws_appautoscaling_target.api[0].scalable_dimension
  target_tracking_scaling_policy_configuration {
    target_value = 60
    predefined_metric_specification {
      predefined_metric_type = "ECSServiceAverageCPUUtilization"
    }
  }
}

# --- Nightly logical backup on top of RDS PITR (off-box, encrypted copy) -------
resource "aws_ecs_task_definition" "backup" {
  count                    = local.is_ecs ? 1 : 0
  family                   = "${local.name}-backup"
  requires_compatibilities = ["FARGATE"]
  network_mode             = "awsvpc"
  cpu                      = 512
  memory                   = 1024
  execution_role_arn       = aws_iam_role.execution.arn
  task_role_arn            = aws_iam_role.task.arn
  runtime_platform {
    cpu_architecture        = "ARM64"
    operating_system_family = "LINUX"
  }
  ephemeral_storage {
    size_in_gib = 50
  }
  container_definitions = jsonencode([{
    name       = "backup"
    image      = "${aws_ecr_repository.app["talentflow-backup"].repository_url}:${var.image_tag}"
    essential  = true
    entryPoint = ["/usr/local/bin/backup.sh"]
    command    = []
    environment = [
      { name = "BACKUP_DIR", value = "/tmp/backups" },
      { name = "BACKUP_RETENTION_DAYS", value = "1" },
      { name = "BACKUP_S3_URI", value = "s3://${aws_s3_bucket.backups.bucket}/postgres" },
      { name = "AWS_DEFAULT_REGION", value = var.region },
    ]
    secrets = [
      { name = "PGURL", valueFrom = "${aws_secretsmanager_secret.app.arn}:DATABASE_ADMIN_URL::" },
      { name = "BACKUP_PASSPHRASE", valueFrom = "${aws_secretsmanager_secret.app.arn}:BACKUP_PASSPHRASE::" },
    ]
    logConfiguration = local.log_config["backup"]
  }])
}

resource "aws_iam_role" "scheduler" {
  count = local.is_ecs ? 1 : 0
  name  = "${local.name}-scheduler"
  assume_role_policy = jsonencode({
    Version   = "2012-10-17"
    Statement = [{ Effect = "Allow", Action = "sts:AssumeRole", Principal = { Service = "scheduler.amazonaws.com" } }]
  })
}

resource "aws_iam_role_policy" "scheduler" {
  count = local.is_ecs ? 1 : 0
  role  = aws_iam_role.scheduler[0].id
  policy = jsonencode({
    Version = "2012-10-17"
    Statement = [
      { Effect = "Allow", Action = "ecs:RunTask", Resource = "${aws_ecs_task_definition.backup[0].arn_without_revision}:*" },
      { Effect = "Allow", Action = "iam:PassRole", Resource = [aws_iam_role.execution.arn, aws_iam_role.task.arn] },
    ]
  })
}

resource "aws_scheduler_schedule" "backup" {
  count               = local.is_ecs ? 1 : 0
  name                = "${local.name}-backup"
  schedule_expression = "cron(30 20 * * ? *)" # 02:00 IST
  flexible_time_window {
    mode = "OFF"
  }
  target {
    arn      = aws_ecs_cluster.main[0].arn
    role_arn = aws_iam_role.scheduler[0].arn
    ecs_parameters {
      # No revision: always the latest, which scripts/ecs-deploy.sh registers.
      task_definition_arn = aws_ecs_task_definition.backup[0].arn_without_revision
      launch_type         = "FARGATE"
      network_configuration {
        subnets         = module.vpc.private_subnets
        security_groups = [aws_security_group.app.id]
      }
    }
  }
}
