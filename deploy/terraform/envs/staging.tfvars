environment          = "staging"
profile              = "ecs"
root_domain          = "staging.talentflow.app"
ses_mail_from_domain = "staging.talentflow.app"
alarm_email          = "ops@talentflow.app"
# route53_zone_id = "Z0123456789"

db_instance_class        = "db.t4g.small"
db_allocated_storage     = 20
db_multi_az              = false
db_backup_retention_days = 7
redis_node_type          = "cache.t4g.micro"

web_count    = 1
api_count    = 1
worker_count = 1
