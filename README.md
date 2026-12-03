# sops-demo

A short tour of [SOPS](https://github.com/getsops/sops): keep secrets in git, encrypted, with a separate key for dev and prod, and let the app read them at runtime. Config that is not secret stays plain.

All values in this repo are fake.

## What SOPS does

- It encrypts the **values** of a YAML, JSON or dotenv file and leaves the **keys** (the setting names) readable, so a diff still shows which setting changed.
- It creates one random data key per file, encrypts every value with it (AES-256-GCM), and stores that data key in the same file, encrypted once for each recipient (AWS KMS, age, GCP KMS, PGP, ...).
- It stores a checksum over all values in the file (the `mac` line), so a hand edit or a bad merge is detected at the next decrypt.
- "Who can read the secrets" therefore means "who may use the key". With KMS that is an IAM permission, so there is no key file to hand around.
- `.sops.yaml` says which key encrypts which file.

```bash
cat secrets.dev.yaml         # what git stores
sops -d secrets.dev.yaml     # what you see when IAM lets you use the key
sops edit secrets.dev.yaml   # decrypt, open $EDITOR, encrypt again on save
```

## Setup

You need `sops`, `jq`, the AWS CLI, Node 20+, and an AWS account with CDK bootstrapped in `eu-central-1`.

```bash
npm install
```

The secrets files are encrypted with KMS keys in my account. To run the demo in yours, create one key per environment, put the ARNs in `.sops.yaml`, then write your own `secrets.dev.yaml` and `secrets.prod.yaml` as plain `KEY: value` lines and run `sops -e -i` on each.

```bash
aws kms create-key --region eu-central-1 --description sops-demo-dev --query KeyMetadata.Arn --output text
aws kms create-key --region eu-central-1 --description sops-demo-prod --query KeyMetadata.Arn --output text
```

Give each key a name, so the console shows `sops-demo-dev` instead of an ID:

```bash
aws kms create-alias --region eu-central-1 --alias-name alias/sops-demo-dev --target-key-id <dev key ARN>
aws kms create-alias --region eu-central-1 --alias-name alias/sops-demo-prod --target-key-id <prod key ARN>
```

`.sops.yaml` keeps the key ARN on purpose. An alias can be pointed at another key later, and a secrets file should pin the exact key that encrypted it.

As an admin you can now run everything. The two roles in section 3 are only needed to show the boundary between dev and prod.

## 1. Config and secrets

Only real secrets go into SOPS. Encrypting a value that is not secret protects nothing: it hides the value from reviewers, and everyone who changes it needs the key.

| | Config | Secrets |
|---|---|---|
| Examples | `DB_HOST`, `DB_NAME`, `DB_USER`, `PUBLIC_API_URL` | `DB_PASSWORD`, `JWT_SIGNING_KEY` |
| Lives in | `infra.mjs`, as plain code, one block per environment | `secrets.<env>.yaml`, encrypted |
| A reviewer sees | the key and the value | the key, not the value |
| Reaches the app as | Lambda environment variables | one Secrets Manager secret, fetched while the app runs |
| A change needs | a deploy that updates the Lambda (about 26 s) | no Lambda update (about 4 s) |

```bash
make deploy   # cdk deploys the stack, then one `sops -d` copies the secrets to Secrets Manager
make invoke
```

```json
{
  "config":  { "PUBLIC_API_URL": "https://api.dev.example.com", "DB_HOST": "db.dev.internal.example.com", "DB_NAME": "shop_dev", "DB_USER": "app_dev" },
  "secrets": { "DB_PASSWORD": "dev***", "JWT_SIGNING_KEY": "dev***" }
}
```

The app fetches its secrets at runtime because of where the plain text ends up otherwise:

| If the app gets a secret | The plain text ends up in |
|---|---|
| at build time, baked into the artifact | the zip, the image or the bundle |
| at deploy time, passed in by CDK | the CloudFormation template and the Lambda environment variables, which anyone with console access can read |
| at runtime, fetched from Secrets Manager | Secrets Manager and the app's memory |

So this repo decrypts in one place, the `deploy` target of the `Makefile`, and pipes the result straight to Secrets Manager. CDK never sees a secret. You can check that the generated templates hold none of the secret values:

```bash
grep -r 'not-a-real' cdk.out/ || echo 'cdk.out is clean'
```

## 2. Add a new key

```bash
sops set secrets.dev.yaml '["API_TOKEN"]' '"tok_demo_123"'
git diff secrets.dev.yaml   # reviewers see the new key, not its value
make deploy
make invoke                 # API_TOKEN is there, and the Lambda was not redeployed
```

`sops unset` removes a key.

A new config value is an ordinary code change: add it to the environment's block in `infra.mjs` and run `make deploy`. The diff shows the value, and this time the Lambda is updated.

## 3. Dev and prod

Each environment has its own secrets file, its own KMS key, its own IAM role and its own stack. `.sops.yaml` picks the key from the file name. A role may use only the key of its own environment.

| | dev | prod |
|---|---|---|
| Secrets file | `secrets.dev.yaml` | `secrets.prod.yaml` |
| Config | `config.dev` in `infra.mjs` | `config.prod` in `infra.mjs` |
| AWS profile | `sops-dev` | `sops-prod` |
| IAM role | `sops-demo-dev` | `sops-demo-prod` |
| Stack | `SopsDemo-dev` | `SopsDemo-prod` |

You switch environment by switching the AWS profile. A profile says which role to assume. Add both to `~/.aws/config` once:

```ini
[profile sops-dev]
role_arn = arn:aws:iam::644789169398:role/sops-demo-dev
source_profile = default
region = eu-central-1

[profile sops-prod]
role_arn = arn:aws:iam::644789169398:role/sops-demo-prod
source_profile = default
region = eu-central-1
```

```bash
export AWS_PROFILE=sops-dev
aws sts get-caller-identity --query Arn --output text   # ...assumed-role/sops-demo-dev/...
sops -d secrets.dev.yaml                                # works
sops -d secrets.prod.yaml                               # AccessDenied: the dev role may not use the prod key

export AWS_PROFILE=sops-prod
sops -d secrets.prod.yaml                               # works
make deploy ENV=prod
make invoke ENV=prod
```

`ENV` picks the secrets file and the stack, and defaults to `dev`. The profile and `ENV` change together. With the dev profile, `make deploy ENV=prod` fails at `sops -d` and the prod secret is not touched. With the prod profile, a `make` command without `ENV=prod` targets dev and is denied. To switch for a single command, prefix it: `AWS_PROFILE=sops-prod sops edit secrets.prod.yaml`.

The statement that matters in each role's policy:

```json
{ "Effect": "Allow", "Action": ["kms:Decrypt", "kms:Encrypt"], "Resource": "<ARN of this environment's key>" }
```

A role also needs to deploy its own stack: `sts:AssumeRole` on the `cdk-*` roles, `secretsmanager:PutSecretValue` on `sops-demo/<env>/*`, and `lambda:InvokeFunction` on `sops-demo-<env>`.

Both roles live in one AWS account here to keep the demo small. That makes the KMS key the only boundary: the dev role cannot read prod secrets, but it shares the CDK deploy roles, so it could still deploy the prod stack's code and config. In a real setup each environment is its own account, and the account is the boundary for everything. The commands stay the same. Only the account ID in `role_arn` and in the key ARN changes.

## 4. Give a person or CI access

- **KMS:** let them assume the role of that environment, or grant `kms:Decrypt` on its key to their own IAM role (and `kms:Encrypt` if they will create new files). Nothing changes in the repo. A pipeline works the same way: its prod role gets the prod key and it runs `make deploy ENV=prod`.
- **Any other recipient** (an age key, a second KMS key): add it to `.sops.yaml`, then run `sops updatekeys` on the file.

## 5. Rotate keys

"Key rotation" can mean three things. Only the last two change anything in git.

| What rotates | How | What changes in the file |
|---|---|---|
| The key material inside the KMS key | `aws kms enable-key-rotation --key-id <key-id>`, then KMS rotates it once a year | nothing: the ARN stays and old files still decrypt |
| The data key of one file | `sops rotate -i secrets.dev.yaml` | the `enc` line and every encrypted value; the ARN stays |
| The KMS key itself | put the new ARN in `.sops.yaml`, then `sops updatekeys secrets.dev.yaml` and `sops rotate -i secrets.dev.yaml` | the `arn` line, the `enc` line and every encrypted value |

None of these changes a secret's value, so nothing needs a deploy. They also don't protect a password that someone has already seen. When a person leaves, remove their access in IAM and change the secrets themselves with `sops set`.

## Optional: Argo CD

With GitOps the cluster pulls from git, so the decryption happens inside Argo CD. [KSOPS](https://github.com/viaduct-ai/kustomize-sops) is a kustomize plugin that runs `sops -d` on `k8s/app/secret.enc.yaml` while Argo CD renders the manifests. A local kind cluster has no AWS identity, so this file has two recipients (third rule in `.sops.yaml`): the dev KMS key and an [age](https://github.com/FiloSottile/age) key that belongs to the cluster. People edit the file through KMS and never need the age key. The cluster decrypts with age. On EKS you would give Argo CD an IAM role and drop age altogether.

You need Docker, `kind`, `kubectl` and the cluster's private key `age.key`, which is not in git. For a cluster of your own, run `age-keygen -o age.key`, replace the age public key in `.sops.yaml` and run `sops updatekeys k8s/app/secret.enc.yaml`.

```bash
kind create cluster --name sops-demo
kubectl create namespace argocd
kubectl -n argocd create secret generic sops-age --from-file=keys.txt=age.key
kubectl apply -k k8s/argocd                    # Argo CD with the KSOPS plugin
kubectl apply -f k8s/argocd/application.yaml   # points Argo CD at k8s/app in this repo
kubectl -n sops-demo get secret sops-demo -o jsonpath='{.data.DB_PASSWORD}' | base64 -d
```

Adding a key is the same idea as before: `sops set k8s/app/secret.enc.yaml '["stringData"]["API_TOKEN"]' '"tok_demo_123"'`, commit, push. Argo CD syncs the new Secret.

```bash
kind delete cluster --name sops-demo
```

## Teardown

Run this as an admin, not as one of the two roles.

```bash
unset AWS_PROFILE
make destroy ENV=dev
make destroy ENV=prod
aws iam delete-role-policy --role-name sops-demo-dev --policy-name sops-demo && aws iam delete-role --role-name sops-demo-dev
aws iam delete-role-policy --role-name sops-demo-prod --policy-name sops-demo && aws iam delete-role --role-name sops-demo-prod
aws kms schedule-key-deletion --region eu-central-1 --pending-window-in-days 7 --key-id 1235bddd-1d5d-4517-9b09-9f9d40f0557a
aws kms schedule-key-deletion --region eu-central-1 --pending-window-in-days 7 --key-id e8f7f8b2-6af6-4f4e-b2c3-815bc240ab08
```

While deployed it costs about $2.80 a month: $1 for each KMS key, $0.40 for each secret.
