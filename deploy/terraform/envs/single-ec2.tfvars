# Cheapest AWS start: one t4g.xlarge + managed RDS / ElastiCache / S3.
environment          = "production"
profile              = "ec2"
root_domain          = "talentflow.app"
ses_mail_from_domain = "talentflow.app"
alarm_email          = "ops@talentflow.app"

db_instance_class        = "db.t4g.medium"
db_allocated_storage     = 50
db_backup_retention_days = 30
redis_node_type          = "cache.t4g.small"
ec2_instance_type        = "t4g.xlarge"
