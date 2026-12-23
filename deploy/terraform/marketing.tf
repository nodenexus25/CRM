# Marketing site (Phase 5 / Module 7): talentflow.app and www.
#
# ecs profile: the static export (apps/marketing/out) lives in a private S3
# bucket behind CloudFront (Origin Access Control, so the bucket is never
# public). The deploy workflow syncs it with scripts/marketing-publish.sh.
#
# ec2 profile: Caddy on the host serves the same files (deploy/vps/Caddyfile),
# so only the apex DNS records are created here.

locals {
  marketing_domains = [var.root_domain, "www.${var.root_domain}"]
}

resource "aws_s3_bucket" "marketing" {
  count  = local.is_ecs ? 1 : 0
  bucket = "${local.name}-marketing"
}

resource "aws_s3_bucket_public_access_block" "marketing" {
  count                   = local.is_ecs ? 1 : 0
  bucket                  = aws_s3_bucket.marketing[0].id
  block_public_acls       = true
  block_public_policy     = true
  ignore_public_acls      = true
  restrict_public_buckets = true
}

resource "aws_s3_bucket_server_side_encryption_configuration" "marketing" {
  count  = local.is_ecs ? 1 : 0
  bucket = aws_s3_bucket.marketing[0].id
  rule {
    apply_server_side_encryption_by_default {
      sse_algorithm = "AES256"
    }
  }
}

resource "aws_s3_bucket_versioning" "marketing" {
  count  = local.is_ecs ? 1 : 0
  bucket = aws_s3_bucket.marketing[0].id
  versioning_configuration {
    status = "Enabled"
  }
}

resource "aws_s3_bucket_lifecycle_configuration" "marketing" {
  count  = local.is_ecs ? 1 : 0
  bucket = aws_s3_bucket.marketing[0].id
  rule {
    id     = "expire-old-versions"
    status = "Enabled"
    filter {}
    noncurrent_version_expiration {
      noncurrent_days = 30
    }
  }
}

# CloudFront certificates must be issued in us-east-1.
resource "aws_acm_certificate" "marketing" {
  count                     = local.is_ecs ? 1 : 0
  provider                  = aws.us_east_1
  domain_name               = var.root_domain
  subject_alternative_names = ["www.${var.root_domain}"]
  validation_method         = "DNS"
  lifecycle {
    create_before_destroy = true
  }
}

resource "aws_route53_record" "marketing_cert_validation" {
  for_each = local.is_ecs && var.route53_zone_id != "" ? {
    for option in aws_acm_certificate.marketing[0].domain_validation_options : option.domain_name => option
  } : {}
  zone_id         = var.route53_zone_id
  name            = each.value.resource_record_name
  type            = each.value.resource_record_type
  records         = [each.value.resource_record_value]
  ttl             = 300
  allow_overwrite = true
}

resource "aws_acm_certificate_validation" "marketing" {
  count                   = local.is_ecs ? 1 : 0
  provider                = aws.us_east_1
  certificate_arn         = aws_acm_certificate.marketing[0].arn
  validation_record_fqdns = var.route53_zone_id == "" ? null : [for record in aws_route53_record.marketing_cert_validation : record.fqdn]
}

resource "aws_cloudfront_origin_access_control" "marketing" {
  count                             = local.is_ecs ? 1 : 0
  name                              = "talentflow-marketing-${var.environment}"
  origin_access_control_origin_type = "s3"
  signing_behavior                  = "always"
  signing_protocol                  = "sigv4"
}

# The export writes /pricing/index.html for /pricing/ (trailingSlash). S3 has no
# directory index behind OAC, so map "/x/" → "/x/index.html", redirect "/x" →
# "/x/" for paths without an extension, and send www to the apex.
resource "aws_cloudfront_function" "marketing_rewrite" {
  count   = local.is_ecs ? 1 : 0
  name    = "talentflow-marketing-rewrite-${var.environment}"
  runtime = "cloudfront-js-2.0"
  publish = true
  code    = <<-JS
    function handler(event) {
      var request = event.request;
      var host = request.headers.host ? request.headers.host.value : '';
      if (host.indexOf('www.') === 0) {
        return { statusCode: 301, statusDescription: 'Moved Permanently', headers: { location: { value: 'https://' + host.slice(4) + request.uri } } };
      }
      var uri = request.uri;
      if (uri.endsWith('/')) {
        request.uri = uri + 'index.html';
      } else if (uri.split('/').pop().indexOf('.') === -1) {
        return { statusCode: 301, statusDescription: 'Moved Permanently', headers: { location: { value: uri + '/' } } };
      }
      return request;
    }
  JS
}

resource "aws_cloudfront_response_headers_policy" "marketing" {
  count = local.is_ecs ? 1 : 0
  name  = "talentflow-marketing-${var.environment}"
  security_headers_config {
    strict_transport_security {
      access_control_max_age_sec = 31536000
      include_subdomains         = true
      override                   = true
    }
    content_type_options {
      override = true
    }
    frame_options {
      frame_option = "DENY"
      override     = true
    }
    referrer_policy {
      referrer_policy = "strict-origin-when-cross-origin"
      override        = true
    }
  }
}

data "aws_cloudfront_cache_policy" "optimized" {
  name = "Managed-CachingOptimized"
}

resource "aws_cloudfront_distribution" "marketing" {
  count               = local.is_ecs ? 1 : 0
  enabled             = true
  is_ipv6_enabled     = true
  http_version        = "http2and3"
  comment             = "TalentFlow marketing (${var.environment})"
  aliases             = local.marketing_domains
  default_root_object = "index.html"
  price_class         = "PriceClass_200" # includes India

  origin {
    origin_id                = "marketing-s3"
    domain_name              = aws_s3_bucket.marketing[0].bucket_regional_domain_name
    origin_access_control_id = aws_cloudfront_origin_access_control.marketing[0].id
  }

  default_cache_behavior {
    target_origin_id           = "marketing-s3"
    viewer_protocol_policy     = "redirect-to-https"
    allowed_methods            = ["GET", "HEAD"]
    cached_methods             = ["GET", "HEAD"]
    compress                   = true
    cache_policy_id            = data.aws_cloudfront_cache_policy.optimized.id
    response_headers_policy_id = aws_cloudfront_response_headers_policy.marketing[0].id
    function_association {
      event_type   = "viewer-request"
      function_arn = aws_cloudfront_function.marketing_rewrite[0].arn
    }
  }

  # OAC answers 403 for a missing key; both become the site's 404 page.
  custom_error_response {
    error_code            = 403
    response_code         = 404
    response_page_path    = "/404.html"
    error_caching_min_ttl = 60
  }
  custom_error_response {
    error_code            = 404
    response_code         = 404
    response_page_path    = "/404.html"
    error_caching_min_ttl = 60
  }

  restrictions {
    geo_restriction {
      restriction_type = "none"
    }
  }

  viewer_certificate {
    acm_certificate_arn      = aws_acm_certificate_validation.marketing[0].certificate_arn
    ssl_support_method       = "sni-only"
    minimum_protocol_version = "TLSv1.2_2021"
  }
}

resource "aws_s3_bucket_policy" "marketing" {
  count  = local.is_ecs ? 1 : 0
  bucket = aws_s3_bucket.marketing[0].id
  policy = jsonencode({
    Version = "2012-10-17"
    Statement = [{
      Sid       = "CloudFrontRead"
      Effect    = "Allow"
      Principal = { Service = "cloudfront.amazonaws.com" }
      Action    = "s3:GetObject"
      Resource  = "${aws_s3_bucket.marketing[0].arn}/*"
      Condition = { StringEquals = { "AWS:SourceArn" = aws_cloudfront_distribution.marketing[0].arn } }
    }]
  })
}

resource "aws_route53_record" "marketing" {
  for_each = var.route53_zone_id == "" ? toset([]) : toset(local.marketing_domains)
  zone_id  = var.route53_zone_id
  name     = each.value
  type     = "A"
  dynamic "alias" {
    for_each = local.is_ecs ? [1] : []
    content {
      name                   = aws_cloudfront_distribution.marketing[0].domain_name
      zone_id                = aws_cloudfront_distribution.marketing[0].hosted_zone_id
      evaluate_target_health = false
    }
  }
  ttl     = local.is_ecs ? null : 300
  records = local.is_ecs ? null : [aws_eip.host[0].public_ip]
}

resource "aws_route53_record" "marketing_ipv6" {
  for_each = local.is_ecs && var.route53_zone_id != "" ? toset(local.marketing_domains) : toset([])
  zone_id  = var.route53_zone_id
  name     = each.value
  type     = "AAAA"
  alias {
    name                   = aws_cloudfront_distribution.marketing[0].domain_name
    zone_id                = aws_cloudfront_distribution.marketing[0].hosted_zone_id
    evaluate_target_health = false
  }
}

output "marketing_bucket" {
  description = "GitHub environment variable MARKETING_BUCKET."
  value       = local.is_ecs ? aws_s3_bucket.marketing[0].bucket : null
}

output "marketing_distribution_id" {
  description = "GitHub environment variable MARKETING_DISTRIBUTION_ID."
  value       = local.is_ecs ? aws_cloudfront_distribution.marketing[0].id : null
}

output "marketing_cloudfront_domain" {
  description = "Point the apex and www here (ALIAS/CNAME) when DNS is not in Route 53."
  value       = local.is_ecs ? aws_cloudfront_distribution.marketing[0].domain_name : null
}

output "marketing_acm_validation_records" {
  description = "Create these when DNS is outside Route 53 (us-east-1 certificate for CloudFront)."
  value = local.is_ecs ? [
    for option in aws_acm_certificate.marketing[0].domain_validation_options : {
      name  = option.resource_record_name
      type  = option.resource_record_type
      value = option.resource_record_value
    }
  ] : []
}
