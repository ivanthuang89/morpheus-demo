resource "aws_kms_key" "morpheus" {
  enable_key_rotation     = true
  description             = "KMS Key ${var.name_prefix} for data encryption"
  deletion_window_in_days = 30
  key_usage               = "ENCRYPT_DECRYPT"
  tags = {
    Env = var.name_prefix
  }
}
