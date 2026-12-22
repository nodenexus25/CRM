terraform {
  required_version = ">= 1.6"
  required_providers {
    aws    = { source = "hashicorp/aws", version = "~> 5.80" }
    random = { source = "hashicorp/random", version = "~> 3.6" }
  }
  # State lives in S3 with DynamoDB locking; one key per environment:
  #   terraform init -backend-config="key=talentflow/staging.tfstate"
  backend "s3" {
    bucket         = "talentflow-terraform-state"
    region         = "ap-south-1"
    dynamodb_table = "talentflow-terraform-locks"
    encrypt        = true
  }
}

provider "aws" {
  region = var.region
  default_tags {
    tags = { Project = "talentflow", Environment = var.environment, ManagedBy = "terraform" }
  }
}

# CloudFront and WAF for CloudFront need us-east-1; ALB WAF is regional.
provider "aws" {
  alias  = "us_east_1"
  region = "us-east-1"
}
