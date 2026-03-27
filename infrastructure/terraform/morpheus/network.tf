##################################################
# Private Subnets (shared NAT gateway from spacejam)
#
# Fargate tasks run in private subnets.
# We share spacejam's NAT gateway for outbound internet access
# (API calls to Anthropic, Google, etc. + Cloudflare tunnel).
#
# We create:
# 1. Private subnets for Fargate tasks (10.3.110-112.0/24)
# 2. A route table pointing to spacejam's existing NAT gateway
##################################################

# Look up spacejam's NAT gateway by tag — no cross-state dependency needed
data "aws_nat_gateway" "shared" {
  filter {
    name   = "tag:Name"
    values = ["spacejam_dev-nat"]
  }

  filter {
    name   = "state"
    values = ["available"]
  }
}

data "aws_vpc" "dev" {
  id = var.vpc_id
}

# Private subnets for Fargate tasks
# Offset by 110 to avoid colliding with spacejam's subnets (100-102)
resource "aws_subnet" "private" {
  count             = length(var.availability_zones)
  vpc_id            = var.vpc_id
  cidr_block        = cidrsubnet(data.aws_vpc.dev.cidr_block, 8, 110 + count.index)
  availability_zone = var.availability_zones[count.index]

  tags = {
    Name = "${var.name_prefix}-private-${var.availability_zones[count.index]}"
  }
}

# Route table for private subnets — internet via shared NAT
resource "aws_route_table" "private" {
  vpc_id = var.vpc_id

  route {
    cidr_block     = "0.0.0.0/0"
    nat_gateway_id = data.aws_nat_gateway.shared.id
  }

  tags = {
    Name = "${var.name_prefix}-private-rt"
  }
}

# Associate private subnets with the private route table
resource "aws_route_table_association" "private" {
  count          = length(aws_subnet.private)
  subnet_id      = aws_subnet.private[count.index].id
  route_table_id = aws_route_table.private.id
}
