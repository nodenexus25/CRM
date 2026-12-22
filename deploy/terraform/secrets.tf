# --- Registries ------------------------------------------------------------------
resource "aws_ecr_repository" "app" {
  for_each             = toset(["talentflow-api", "talentflow-migrate", "talentflow-web", "talentflow-backup"])
  name                 = "${each.key}-${var.environment}"
  image_tag_mutability = "IMMUTABLE"
  image_scanning_configuration { scan_on_push = true }
}

resource "aws_ecr_lifecycle_policy" "app" {
  for_each   = aws_ecr_repository.app
  repository = each.value.name
  policy = jsonencode({
    rules = [{
      rulePriority = 1
      description  = "Keep the last 30 images"
      selection    = { tagStatus = "any", countType = "imageCountMoreThan", countNumber = 30 }
      action       = { type = "expire" }
    }]
  })
}

# --- Database role passwords -----------------------------------------------------
resource "random_password" "db_role" {
  for_each = toset(["migrator", "app", "system"])
  length   = 32
  special  = false
}

resource "random_password" "secret" {
  for_each = toset(["jwt_access", "jwt_refresh", "email_tracking", "email_webhook", "backup"])
  length   = 64
  special  = false
}

resource "random_id" "encryption_key" {
  byte_length = 32
}

locals {
  db_host = aws_db_instance.main.address
  db_url = {
    for role in ["migrator", "app", "system"] :
    role => "postgresql://talentflow_${role}:${random_password.db_role[role].result}@${local.db_host}:5432/talentflow?sslmode=require"
  }
  redis_url = "rediss://:${random_password.redis.result}@${aws_elasticache_replication_group.main.primary_endpoint_address}:6379"

  # Generated here. Provider keys (Razorpay, Stripe, SES SMTP, Sentry, Turnstile)
  # are filled in by an operator in the console or CLI; Terraform never
  # overwrites them (ignore_changes below).
  generated_secrets = {
    DATABASE_URL            = local.db_url["app"]
    DATABASE_SYSTEM_URL     = local.db_url["system"]
    DATABASE_MIGRATION_URL  = local.db_url["migrator"]
    DATABASE_ADMIN_URL      = "postgresql://talentflow_admin:${random_password.db_master.result}@${local.db_host}:5432/talentflow?sslmode=require"
    REDIS_URL               = local.redis_url
    JWT_ACCESS_SECRET       = random_password.secret["jwt_access"].result
    JWT_REFRESH_SECRET      = random_password.secret["jwt_refresh"].result
    SECURITY_ENCRYPTION_KEY = random_id.encryption_key.hex
    EMAIL_TRACKING_SECRET   = random_password.secret["email_tracking"].result
    EMAIL_WEBHOOK_SECRET    = random_password.secret["email_webhook"].result
    BACKUP_PASSPHRASE       = random_password.secret["backup"].result
  }
  operator_secrets = {
    SMTP_USER               = ""
    SMTP_PASSWORD           = ""
    RAZORPAY_KEY_ID         = ""
    RAZORPAY_KEY_SECRET     = ""
    RAZORPAY_WEBHOOK_SECRET = ""
    STRIPE_SECRET_KEY       = ""
    STRIPE_WEBHOOK_SECRET   = ""
    SENTRY_DSN              = ""
    TURNSTILE_SECRET_KEY    = ""
    LLM_API_KEY             = ""
  }
  runtime_secret_keys = [
    "DATABASE_URL", "DATABASE_SYSTEM_URL", "REDIS_URL", "JWT_ACCESS_SECRET", "JWT_REFRESH_SECRET",
    "SECURITY_ENCRYPTION_KEY", "EMAIL_TRACKING_SECRET", "EMAIL_WEBHOOK_SECRET", "SMTP_USER", "SMTP_PASSWORD",
    "RAZORPAY_KEY_ID", "RAZORPAY_KEY_SECRET", "RAZORPAY_WEBHOOK_SECRET", "STRIPE_SECRET_KEY",
    "STRIPE_WEBHOOK_SECRET", "SENTRY_DSN", "TURNSTILE_SECRET_KEY", "LLM_API_KEY",
  ]
}

resource "aws_secretsmanager_secret" "app" {
  name                    = "${local.name}/app"
  recovery_window_in_days = local.is_prod ? 30 : 0
}

resource "aws_secretsmanager_secret_version" "app" {
  secret_id     = aws_secretsmanager_secret.app.id
  secret_string = jsonencode(merge(local.operator_secrets, local.generated_secrets))
  lifecycle {
    ignore_changes = [secret_string]
  }
}

# --- IAM ---------------------------------------------------------------------------
data "aws_iam_policy_document" "ecs_assume" {
  statement {
    actions = ["sts:AssumeRole"]
    principals {
      type        = "Service"
      identifiers = ["ecs-tasks.amazonaws.com"]
    }
  }
}

# Pulls images, writes logs, reads the secret at task start.
resource "aws_iam_role" "execution" {
  name               = "${local.name}-ecs-execution"
  assume_role_policy = data.aws_iam_policy_document.ecs_assume.json
}

resource "aws_iam_role_policy_attachment" "execution" {
  role       = aws_iam_role.execution.name
  policy_arn = "arn:aws:iam::aws:policy/service-role/AmazonECSTaskExecutionRolePolicy"
}

resource "aws_iam_role_policy" "execution_secrets" {
  role = aws_iam_role.execution.id
  policy = jsonencode({
    Version   = "2012-10-17"
    Statement = [{ Effect = "Allow", Action = ["secretsmanager:GetSecretValue"], Resource = [aws_secretsmanager_secret.app.arn] }]
  })
}

# What the running app may touch: its own buckets and SES. Nothing else.
resource "aws_iam_role" "task" {
  name               = "${local.name}-ecs-task"
  assume_role_policy = data.aws_iam_policy_document.ecs_assume.json
}

resource "aws_iam_role_policy" "task" {
  role = aws_iam_role.task.id
  policy = jsonencode({
    Version = "2012-10-17"
    Statement = [
      {
        Effect   = "Allow"
        Action   = ["s3:GetObject", "s3:PutObject", "s3:DeleteObject", "s3:ListBucket"]
        Resource = [aws_s3_bucket.files.arn, "${aws_s3_bucket.files.arn}/*"]
      },
      {
        Effect   = "Allow"
        Action   = ["s3:PutObject", "s3:GetObject", "s3:ListBucket"]
        Resource = [aws_s3_bucket.backups.arn, "${aws_s3_bucket.backups.arn}/*"]
      },
      {
        Effect   = "Allow"
        Action   = ["ses:SendEmail", "ses:SendRawEmail"]
        Resource = "*"
      },
    ]
  })
}
