#!/usr/bin/env bash
set -euo pipefail

project_dir="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd)"
region="${AWS_DAY_REGION:-ca-central-1}"
stack="${AWS_DAY_STACK:-awsday-global}"
: "${AWS_DAY_ADMIN_EMAILS:?Set this to the bootstrap administrator email or comma-separated list.}"
: "${AWS_DAY_REVIEW_EMAIL:?Set this to the email address that reviews city requests.}"
: "${AWS_DAY_MAIL_FROM:?Set this to the verified AWS Day sender address.}"
: "${AWS_DAY_MAIL_IDENTITY:?Set this to the SES verified sender email or domain identity.}"

# Omit each optional parameter to preserve its previous setting on updates.
# An explicitly empty provider name removes its client credentials.
optional_params=()
if [[ ${AWS_DAY_MAIL_RULE_SET+x} ]]; then
  optional_params+=("MailRuleSet=$AWS_DAY_MAIL_RULE_SET")
fi
if [[ ${AWS_DAY_MASTER_ADMIN_EMAIL+x} ]]; then
  optional_params+=("MasterAdminEmail=$AWS_DAY_MASTER_ADMIN_EMAIL")
fi
if [[ ${AWS_DAY_EVENTBRITE_SECRET_NAME+x} ]]; then
  optional_params+=("EventbriteSecretName=$AWS_DAY_EVENTBRITE_SECRET_NAME")
fi
if [[ ${AWS_DAY_GOOGLE_OAUTH_SECRET_NAME+x} ]]; then
  if [[ ! $AWS_DAY_GOOGLE_OAUTH_SECRET_NAME =~ ^(awsday-global/oauth/google(-[A-Za-z0-9][A-Za-z0-9_-]{0,62})?)?$ ]]; then
    echo 'Set AWS_DAY_GOOGLE_OAUTH_SECRET_NAME to the Google secret name or an empty string.' >&2
    exit 1
  fi
  optional_params+=("GoogleOAuthSecretName=$AWS_DAY_GOOGLE_OAUTH_SECRET_NAME")
fi
if [[ ${AWS_DAY_MICROSOFT_OAUTH_SECRET_NAME+x} ]]; then
  if [[ ! $AWS_DAY_MICROSOFT_OAUTH_SECRET_NAME =~ ^(awsday-global/oauth/microsoft(-[A-Za-z0-9][A-Za-z0-9_-]{0,62})?)?$ ]]; then
    echo 'Set AWS_DAY_MICROSOFT_OAUTH_SECRET_NAME to the Microsoft secret name or an empty string.' >&2
    exit 1
  fi
  optional_params+=("MicrosoftOAuthSecretName=$AWS_DAY_MICROSOFT_OAUTH_SECRET_NAME")
fi

for executable in aws node npm zip openssl; do
  command -v "$executable" >/dev/null || { echo "Install $executable before deploying." >&2; exit 1; }
done
node --input-type=module -e 'if (Number(process.versions.node.split(".")[0]) < 22) throw new Error("Use Node.js 22 or later.")'

verify_identity="$(aws sesv2 get-email-identity --region "$region" --email-identity "$AWS_DAY_MAIL_IDENTITY" --query VerifiedForSendingStatus --output text || true)"
sending_state="$(aws sesv2 get-account --region "$region" --query '[SendingEnabled,ProductionAccessEnabled]' --output text)"
if [[ "$verify_identity" != "True" || "$sending_state" != $'True\tTrue' ]]; then
  echo "SES production email is pending in $region. Verify sign-in before pointing visitor traffic here." >&2
fi

if [[ -n "${AWS_DAY_CERTIFICATE_ARN:-}" ]]; then
  cert_state="$(aws acm describe-certificate --region us-east-1 --certificate-arn "$AWS_DAY_CERTIFICATE_ARN" --query Certificate.Status --output text)"
  if [[ "$cert_state" != "ISSUED" ]]; then
    echo 'The CloudFront certificate must be issued before attaching domain aliases.' >&2
    exit 1
  fi
fi

account="$(aws sts get-caller-identity --query Account --output text)"
bucket="${AWS_DAY_ARTIFACT_BUCKET:-awsday-global-artifacts-$account-$region}"
if ! aws s3api head-bucket --bucket "$bucket" --expected-bucket-owner "$account" --region "$region" >/dev/null 2>&1; then
  bucket_args=(--bucket "$bucket" --region "$region")
  if [[ "$region" != us-east-1 ]]; then
    bucket_args+=(--create-bucket-configuration "LocationConstraint=$region")
  fi
  aws s3api create-bucket "${bucket_args[@]}" >/dev/null
fi

build_dir="$(mktemp -d "${TMPDIR:-/tmp}/awsday-build.XXXXXXXX")"
trap 'rm -rf -- "$build_dir"' EXIT
cp -R "$project_dir/platform" "$project_dir/public" "$project_dir/package.json" "$build_dir/"
if [[ -f "$project_dir/package-lock.json" ]]; then
  cp "$project_dir/package-lock.json" "$build_dir/"
fi
(
  cd "$build_dir"
  npm ci --ignore-scripts --omit=dev --no-audit --no-fund
  zip -qr platform.zip platform public node_modules package.json package-lock.json
)
digest="$(openssl dgst -sha256 -r "$build_dir/platform.zip" | cut -d ' ' -f 1)"
key="releases/$digest.zip"
aws s3api put-object --bucket "$bucket" --key "$key" --body "$build_dir/platform.zip" \
  --expected-bucket-owner "$account" --server-side-encryption AES256 --region "$region" >/dev/null

aws cloudformation deploy --region "$region" --stack-name "$stack" --template-file "$project_dir/infra/stack.yaml" \
  --capabilities CAPABILITY_IAM --no-fail-on-empty-changeset \
  --parameter-overrides "${optional_params[@]}" "ArtifactBucket=$bucket" "ArtifactKey=$key" "MailFrom=$AWS_DAY_MAIL_FROM" \
  "MailIdentity=$AWS_DAY_MAIL_IDENTITY" "AdminEmails=$AWS_DAY_ADMIN_EMAILS" \
  "ReviewEmail=$AWS_DAY_REVIEW_EMAIL" \
  "CertificateArn=${AWS_DAY_CERTIFICATE_ARN:-}" "IncludeCaAlias=${AWS_DAY_INCLUDE_CA_ALIAS:-false}"
aws cloudformation describe-stacks --region "$region" --stack-name "$stack" --query 'Stacks[0].Outputs' --output table
