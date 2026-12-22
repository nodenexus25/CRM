environment          = "production"
profile              = "ecs"
root_domain          = "talentflow.app"
ses_mail_from_domain = "talentflow.app"
alarm_email          = "ops@talentflow.app"
# route53_zone_id = "Z0123456789"

db_instance_class        = "db.m7g.large"
db_allocated_storage     = 100
db_multi_az              = true
db_backup_retention_days = 30
redis_node_type          = "cache.t4g.medium"

web_count    = 2
api_count    = 2
worker_count = 2
