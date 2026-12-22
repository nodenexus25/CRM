output "app_url" {
  value = "https://${local.app_domain}"
}

output "ecr_repositories" {
  value = { for name, repo in aws_ecr_repository.app : name => repo.repository_url }
}

output "ecs_cluster" {
  value = local.is_ecs ? aws_ecs_cluster.main[0].name : null
}

output "migrate_task_definition" {
  value = local.is_ecs ? aws_ecs_task_definition.migrate[0].family : null
}

output "private_subnets" {
  value = module.vpc.private_subnets
}

output "app_security_group" {
  value = aws_security_group.app.id
}

output "app_secret_arn" {
  description = "Fill the operator keys (SMTP, Razorpay/Stripe, Sentry, Turnstile, LLM) here."
  value       = aws_secretsmanager_secret.app.arn
}

output "load_balancer_dns" {
  description = "Point app.<domain> and *.<domain> here (ALIAS/CNAME) when DNS is not in Route 53."
  value       = local.is_ecs ? aws_lb.main[0].dns_name : null
}

output "host_ip" {
  value = local.is_ecs ? null : aws_eip.host[0].public_ip
}

output "acm_validation_records" {
  description = "Create these when DNS is outside Route 53, then re-apply."
  value = var.route53_zone_id != "" ? [] : [
    for option in aws_acm_certificate.main.domain_validation_options : {
      name = option.resource_record_name, type = option.resource_record_type, value = option.resource_record_value
    }
  ]
}

output "ses_dns_records" {
  description = "DKIM (3 CNAME), MAIL FROM (MX + SPF) and DMARC, when DNS is outside Route 53."
  value = var.route53_zone_id != "" ? [] : concat(
    [for token in aws_sesv2_email_identity.domain.dkim_signing_attributes[0].tokens : {
      name = "${token}._domainkey.${var.ses_mail_from_domain}", type = "CNAME", value = "${token}.dkim.amazonses.com"
    }],
    [
      { name = "mail.${var.ses_mail_from_domain}", type = "MX", value = "10 feedback-smtp.${var.region}.amazonses.com" },
      { name = "mail.${var.ses_mail_from_domain}", type = "TXT", value = "v=spf1 include:amazonses.com -all" },
      { name = "_dmarc.${var.ses_mail_from_domain}", type = "TXT", value = "v=DMARC1; p=none; rua=mailto:dmarc@${var.ses_mail_from_domain}; fo=1" },
    ],
  )
}
