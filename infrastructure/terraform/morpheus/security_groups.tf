##################################################
# Security Groups
#
# No ALB — traffic enters via Cloudflare Tunnel (outbound connection
# from cloudflared sidecar). Fargate tasks only need egress.
##################################################

# Fargate tasks — egress only (tunnel + NAT for API calls)
# No ingress needed — cloudflared makes outbound connections to Cloudflare edge.
resource "aws_security_group" "morpheus_fargate" {
  name        = "${var.name_prefix}-fargate"
  description = "Security group for morpheus Fargate tasks"
  vpc_id      = var.vpc_id

  egress {
    from_port   = 0
    to_port     = 0
    protocol    = "-1"
    cidr_blocks = ["0.0.0.0/0"]
  }

  tags = {
    Name = "${var.name_prefix}-fargate"
  }
}
