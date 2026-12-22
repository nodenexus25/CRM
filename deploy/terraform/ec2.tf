# --- Single-EC2 profile (profile = "ec2") -----------------------------------------
# One instance runs caddy + web + api + worker from deploy/vps/compose.prod.yml;
# Postgres, Redis and S3 stay managed (RDS, ElastiCache, S3) so the data has
# backups, PITR and encryption from day one. Moving to the ecs profile later is
# `profile = "ecs"` + apply: same images, same secret, same database.
# Fully self-hosted (Postgres on the box too) is deploy/vps without Terraform.

data "aws_ssm_parameter" "al2023_arm64" {
  count = local.is_ecs ? 0 : 1
  name  = "/aws/service/ami-amazon-linux-latest/al2023-ami-kernel-default-arm64"
}

data "aws_iam_policy_document" "ec2_assume" {
  statement {
    actions = ["sts:AssumeRole"]
    principals {
      type        = "Service"
      identifiers = ["ec2.amazonaws.com"]
    }
  }
}

resource "aws_iam_role" "host" {
  count              = local.is_ecs ? 0 : 1
  name               = "${local.name}-host"
  assume_role_policy = data.aws_iam_policy_document.ec2_assume.json
}

# Shell access is Session Manager only: no SSH port, no key pair.
resource "aws_iam_role_policy_attachment" "host_ssm" {
  count      = local.is_ecs ? 0 : 1
  role       = aws_iam_role.host[0].name
  policy_arn = "arn:aws:iam::aws:policy/AmazonSSMManagedInstanceCore"
}

resource "aws_iam_role_policy_attachment" "host_ecr" {
  count      = local.is_ecs ? 0 : 1
  role       = aws_iam_role.host[0].name
  policy_arn = "arn:aws:iam::aws:policy/AmazonEC2ContainerRegistryReadOnly"
}

resource "aws_iam_role_policy" "host_app" {
  count  = local.is_ecs ? 0 : 1
  role   = aws_iam_role.host[0].id
  policy = aws_iam_role_policy.task.policy
}

resource "aws_iam_role_policy" "host_secret" {
  count = local.is_ecs ? 0 : 1
  role  = aws_iam_role.host[0].id
  policy = jsonencode({
    Version   = "2012-10-17"
    Statement = [{ Effect = "Allow", Action = ["secretsmanager:GetSecretValue"], Resource = [aws_secretsmanager_secret.app.arn] }]
  })
}

resource "aws_iam_instance_profile" "host" {
  count = local.is_ecs ? 0 : 1
  name  = "${local.name}-host"
  role  = aws_iam_role.host[0].name
}

resource "aws_instance" "host" {
  count                  = local.is_ecs ? 0 : 1
  ami                    = data.aws_ssm_parameter.al2023_arm64[0].value
  instance_type          = var.ec2_instance_type
  subnet_id              = module.vpc.public_subnets[0]
  vpc_security_group_ids = [aws_security_group.app.id]
  iam_instance_profile   = aws_iam_instance_profile.host[0].name
  metadata_options {
    http_tokens = "required" # IMDSv2 only
  }
  root_block_device {
    volume_size = 60
    volume_type = "gp3"
    encrypted   = true
  }
  # Installs Docker + Compose. The operator then writes /opt/talentflow/.env
  # (deploy/scripts in docs/DEPLOYMENT.md render it from the Secrets Manager
  # secret) and runs the compose file without the postgres/redis/backup services.
  user_data = <<-EOT
    #!/bin/bash
    set -euo pipefail
    dnf install -y docker git jq
    systemctl enable --now docker
    mkdir -p /usr/local/lib/docker/cli-plugins
    curl -sSfL "https://github.com/docker/compose/releases/download/v2.32.1/docker-compose-linux-aarch64" \
      -o /usr/local/lib/docker/cli-plugins/docker-compose
    chmod +x /usr/local/lib/docker/cli-plugins/docker-compose
    mkdir -p /opt/talentflow
  EOT
  tags = { Name = local.name }
  lifecycle {
    ignore_changes = [ami, user_data]
  }
}

resource "aws_eip" "host" {
  count    = local.is_ecs ? 0 : 1
  instance = aws_instance.host[0].id
  domain   = "vpc"
}
