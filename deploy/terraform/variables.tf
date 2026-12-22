variable "environment" {
  description = "staging | production"
  type        = string
  validation {
    condition     = contains(["staging", "production"], var.environment)
    error_message = "environment must be staging or production."
  }
}

variable "region" {
  type    = string
  default = "ap-south-1"
}

variable "profile" {
  description = "ecs: Fargate services behind an ALB (default). ec2: one instance running deploy/vps/compose.prod.yml, managed RDS/Redis optional."
  type        = string
  default     = "ecs"
  validation {
    condition     = contains(["ecs", "ec2"], var.profile)
    error_message = "profile must be ecs or ec2."
  }
}

variable "root_domain" {
  description = "Apex domain, e.g. talentflow.app (tenant workspaces live at <slug>.<root_domain>)."
  type        = string
}

variable "route53_zone_id" {
  description = "Hosted zone for root_domain. Leave empty when DNS is elsewhere (create the records shown in outputs)."
  type        = string
  default     = ""
}

variable "image_tag" {
  description = "Tag of the talentflow-api / talentflow-web images in ECR (set by the deploy workflow)."
  type        = string
}

variable "vpc_cidr" {
  type    = string
  default = "10.40.0.0/16"
}

variable "db_instance_class" {
  type    = string
  default = "db.t4g.medium"
}

variable "db_allocated_storage" {
  type    = number
  default = 50
}

variable "db_multi_az" {
  type    = bool
  default = false
}

variable "db_backup_retention_days" {
  description = "RDS automated backups / PITR window."
  type        = number
  default     = 30
}

variable "redis_node_type" {
  type    = string
  default = "cache.t4g.small"
}

variable "web_count" {
  type    = number
  default = 2
}

variable "api_count" {
  type    = number
  default = 2
}

variable "worker_count" {
  type    = number
  default = 1
}

variable "web_cpu" {
  type    = number
  default = 512
}

variable "web_memory" {
  type    = number
  default = 1024
}

variable "api_cpu" {
  type    = number
  default = 512
}

variable "api_memory" {
  type    = number
  default = 1024
}

variable "worker_cpu" {
  type    = number
  default = 1024
}

variable "worker_memory" {
  type    = number
  default = 2048
}

variable "ec2_instance_type" {
  description = "Instance for the ec2 profile (4 vCPU / 8 GB to start)."
  type        = string
  default     = "t4g.xlarge"
}

variable "waf_rate_limit_per_5min" {
  description = "Requests per client IP per 5 minutes before WAF blocks (all paths)."
  type        = number
  default     = 3000
}

variable "waf_auth_rate_limit_per_5min" {
  description = "Requests per client IP per 5 minutes to /api/v1/auth/* before WAF blocks."
  type        = number
  default     = 100
}

variable "alarm_email" {
  description = "Receives CloudWatch alarms (confirm the SNS subscription email)."
  type        = string
}

variable "ses_mail_from_domain" {
  description = "Sending domain verified in SES (DKIM records are output)."
  type        = string
}
