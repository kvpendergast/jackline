# Jackline on GCP (Pulumi)

Hobbyist-first deploy paths for Jackline on Google Cloud.

| Path | Who it's for | Cost shape |
| --- | --- | --- |
| **[`vm/`](vm/)** (default) | Weekend demos, personal instances | One small VM + **Cloud SQL `db-f1-micro`** (~$10/mo DB + ~$12–15/mo VM). Fixed sizes = **compute bill stays flat** under bot traffic. |
| **[`gke/`](gke/)** (advanced) | Learning Kubernetes / Autopilot | Autopilot + global HTTP LB keep burning while up. **Not** the overnight hobbyist default. |

GCP spend caps do not cover Compute Engine or Cloud SQL, and unlinking billing can delete the Cloud SQL instance (the only copy of prod data). The VM path deploys a **budget shutoff** that stops the VM and the database when spend hits the budget. Disks, the static IP, and database data stay. See [Budget shutoff](#budget-shutoff-circuit-breaker).

## Quick start (VM — recommended)

```bash
cd deploy/pulumi/vm
npm install
pulumi login gs://YOUR_PULUMI_STATE_BUCKET   # or pulumi login for Pulumi Cloud
pulumi stack init prod                       # once
cp Pulumi.prod.example.yaml Pulumi.prod.yaml # then edit; file is gitignored
pulumi config set gcp:project YOUR_PROJECT
pulumi config set domain jackline.example.com
pulumi config set gitRepo https://github.com/YOUR_ORG_OR_USER/jackline.git
pulumi config set --secret jacklineMasterKey "$(openssl rand -base64 32)"
pulumi config set --secret betterAuthSecret "$(openssl rand -base64 32)"
# optional: pulumi config set machineType e2-medium
# optional: pulumi config set caddyEmail you@example.com
pulumi up
```

Point DNS A/AAAA for your domain (and `docs.<domain>` unless you set `docsDomain`) at the **`publicIp`** stack output **before** (or immediately after) the first HTTPS deploy so Caddy can finish Let’s Encrypt. Pulumi creates a **regional** static external IP (`jackline-vm-ip` by default in `gcp:region`) and attaches it to the VM — do **not** reuse a global GKE address like `jackline-ip`. First boot installs Docker, clones the repo, and runs [`compose.prod.yml`](../compose.prod.yml) + [`compose.otel.yml`](../compose.otel.yml) with Caddy TLS. Postgres runs on **Cloud SQL** (`jackline-db`, private IP only); the VM connects over the default VPC. If the browser shows `ERR_SSL_PROTOCOL_ERROR` after a DNS cutover, re-run **Deploy prod** — remote-deploy reloads Caddy, and **recreates** it only when TLS is not serving a certificate (so ACME retries).

### Logs (Cloud Logging)

Apps always emit structured JSON to **stdout**. Every service uses Docker's `json-file` driver (rotated at 10 MB × 5, see `x-logging` in [`compose.prod.yml`](../compose.prod.yml)), so `docker compose logs` keeps working on the VM. The driver's `tag` / `labels` options stamp each line with the container name and Compose service. [OpenTelemetry Collector Contrib](../compose.otel.yml) tails `/var/lib/docker/containers/*/*-json.log` and exports to **Cloud Logging** with log name `jackline`. It also receives OTLP traces on `:4318` for **Cloud Trace**.

What lands in Cloud Logging ([`logging/otel-collector-config.yaml`](../logging/otel-collector-config.yaml)):

| LogEntry field | Source |
| --- | --- |
| `jsonPayload` | The pino JSON line (`msg`, `service`, `serverId`, `secretId`, `oauthError`, `level`, `err`, `stack_trace`, …). Non-JSON lines (nginx) become `textPayload`. |
| `severity` | Pino's numeric `level` (30 is INFO, 40 is WARNING, 50 is ERROR, 60 is CRITICAL). Caddy's string levels map too. |
| `labels.compose_service` / `labels.container_name` | `api`, `gateway`, `web`, `docs`, `migrate`, `caddy`, `otel-collector` / `jackline-gateway-1`, … |
| `trace` / `spanId` | `trace_id` / `span_id` from the line, written as `projects/<project>/traces/<id>`, so Logs Explorer links to the Cloud Trace span. Needs OTLP tracing on (it is on this recipe). |
| `timestamp` | Docker's write time |
| `resource` | `gce_instance` (needed for Error Reporting) |

The collector runs as **uid 0 with all capabilities dropped**. Docker keeps container log directories `root:root 0710` with files `0640`, which the image's default non-root user cannot read. Before this change, filelog matched nothing and no app logs reached Cloud Logging. File offsets persist in the `otelcol-storage` volume, so a collector restart resumes where it left off.

Credential-shaped keys (`authorization`, `cookie`, `token`, `access_token`, `refresh_token`, `id_token`, `password`, `secret`, `client_secret`, `apiKey`, `x-api-key`, …) are redacted by pino at the top level, one level down, and under `headers` (see `LOG_REDACT_PATHS` in `packages/observability/src/logger.ts`). IDs such as `secretId` are kept.

**One-time IAM** (Pulumi does not bind project roles because the CI deploy SA lacks `resourcemanager.projectIamAdmin`; grant once as a project owner):

```bash
PROJECT=mesh-505410   # or: "$(gcloud config get-value project)"
VM_SA="jackline-vm@${PROJECT}.iam.gserviceaccount.com"
gcloud projects add-iam-policy-binding "$PROJECT" \
  --member="serviceAccount:${VM_SA}" --role="roles/logging.logWriter" --condition=None
gcloud projects add-iam-policy-binding "$PROJECT" \
  --member="serviceAccount:${VM_SA}" --role="roles/cloudtrace.agent" --condition=None
# Check what the SA already has:
gcloud projects get-iam-policy "$PROJECT" --flatten="bindings[].members" \
  --filter="bindings.members:serviceAccount:${VM_SA}" --format="value(bindings.role)"
```

The VM's access scopes already include `logging.write` and `trace.append` (`vm/index.ts`).

**Logs Explorer** (project that owns the VM):

```text
logName="projects/YOUR_PROJECT/logs/jackline"
labels.compose_service="gateway"
jsonPayload.msg="upstream OAuth token refresh failed"
```

```text
logName="projects/YOUR_PROJECT/logs/jackline"
jsonPayload.service="jackline-api" AND severity>=ERROR
```

```text
logName="projects/YOUR_PROJECT/logs/jackline"
jsonPayload.secretId="SECRET_ID" OR jsonPayload.serverId="SERVER_ID"
```

```text
logName="projects/YOUR_PROJECT/logs/jackline"
trace="projects/YOUR_PROJECT/traces/TRACE_ID"
```

Collector health, if logs stop: `sudo docker compose -p jackline logs --tail=100 otel-collector` on the VM. Look for `permission denied` (log dir) or `PermissionDenied` from the exporter (IAM).

Self-host / non-GCP: omit `-f deploy/compose.otel.yml`, or edit [`logging/otel-collector-config.yaml`](../logging/otel-collector-config.yaml) exporters (Loki, OTLP, Jaeger, …). Jackline does not depend on a cloud logging SDK.

**Later app updates** (and CI) use [`../scripts/remote-deploy.sh`](../scripts/remote-deploy.sh) — startup scripts do **not** re-run on every deploy. Do **not** run `docker compose up --build -d` on a live VM: that replaces containers in place. remote-deploy builds new images first, starts a second replica (`--scale 2 --no-recreate`), waits until Docker health is green, and only then stops the old replica. If the new replica fails health, it is removed and the old one keeps serving. The script re-execs under `systemd-run` so a cancelled CI SSH session does not SIGKILL the build.

```bash
# after pulumi up
gcloud compute ssh jackline --zone=ZONE --command='sudo GIT_SHA=main bash -s' \
  < ../scripts/remote-deploy.sh
```

**VM rebuilds are explicit.** The instance ignores boot disk changes (`ignoreChanges: ["bootDisk"]` in [`vm/index.ts`](vm/index.ts)), so a newly published Ubuntu image (or a changed disk size/type) no longer makes `pulumi up` delete and recreate the VM on every deploy. The existing VM keeps its current image and patches in place. To rebuild it on purpose, pick a quiet window (replacement is delete-first: fixed name + static IP, roughly 20 minutes of downtime while the new VM bootstraps) and run:

```bash
cd vm
pulumi stack --show-urns | grep 'gcp:compute/instance:Instance'
pulumi up --replace '<that URN>'
```

## GKE (advanced)

```bash
cd deploy/pulumi/gke
npm install
# Local Docker required (image builds during pulumi up)
pulumi login gs://YOUR_PULUMI_STATE_BUCKET
pulumi stack select prod   # or init
cp Pulumi.prod.example.yaml Pulumi.prod.yaml
# configure domain + secrets; reserved global IP name jackline-ip by default
pulumi up
```

Expect higher idle cost (Autopilot + LB). Destroy when not demoing publicly.

If you previously used project name `jackline-infra`, config keys in `Pulumi.prod.yaml` must use the `jackline-gke:` prefix (matching [`Pulumi.yaml`](gke/Pulumi.yaml)). Create a fresh `prod` stack under the new project name after destroy, or migrate state carefully.

## Budget shutoff (circuit breaker)

Billing notifications are estimates and can lag by many hours (sometimes up to about two days), so this is a backstop, not a realtime cap. While the VM and database are stopped, **disk, Cloud SQL storage, and the reserved static IP keep billing**.

```text
Cloud Billing budget
  -> Pub/Sub topic jackline-budget
  -> Eventarc push as jackline-budget-invoker (OIDC, not public)
  -> Cloud Run function jackline-budget-shutoff (ingress internal only)
  -> stop VM jackline (if it is not already stopping / stopped)
  -> Cloud SQL jackline-db settings.activationPolicy = NEVER (if it is not already)
```

The function compares `costAmount` and `budgetAmount` on the [budget notification JSON](https://cloud.google.com/billing/docs/how-to/budgets-programmatic-notifications). Under budget it logs and returns. At or over budget it stops both targets. A forecast-only alert (`forecastThresholdExceeded` while cost is still under the budget) does not stop anything. Pub/Sub delivery is at-least-once: if the VM is already `TERMINATED` / `STOPPING` / `SUSPENDED` the stop is skipped, and if Cloud SQL is already `NEVER` the patch is skipped. If one call fails, the invocation returns an error so Pub/Sub retries; the side that already succeeded is left alone.

The runtime service account can `get` and `stop` the VM, and `get` / `patch` that one Cloud SQL instance (`projects/PROJECT_ID/instances/jackline-db` only). It cannot delete instances, release the static IP, or change billing. The function is not invokable anonymously. If a shutoff log shows 403 from Cloud SQL, the condition did not match the instance resource name.

`pulumi up` does not undo a shutoff: the VM resource does not set `desiredStatus`, and the Cloud SQL resource ignores `settings.activationPolicy`. The next Deploy prod will still fail at SSH until you start the VM.

Stack outputs: `budgetTopicName`, `budgetTopicId`, `budgetShutoffFunctionName`.

### Wiring the budget

The topic and function are created on every VM `pulumi up`. The `gcp.billing.Budget` resource is created **only** when the secret Pulumi config `billingAccountId` is set (in CI: the Secret Manager secret `jackline-pulumi-billingAccountId`), so a deploy SA without billing-account permission does not fail the apply.

**Before the first apply**, two one-time steps, both run by a **project owner** (not CI). The deploy SA never gets `roles/resourcemanager.projectIamAdmin` or `roles/iam.roleAdmin`, so it cannot grant itself or anyone else project roles. Pulumi creates no project-level IAM or custom roles for the shutoff; it references what the owner creates below by name/email and puts every other binding on the resource it protects (the VM instance, the function's Cloud Run service, the Artifact Registry repository, the source bucket, and the service accounts).

**1. Custom role for the deploy SA.** Do not grant the predefined admin roles (`roles/pubsub.admin`, `roles/cloudfunctions.admin`, `roles/run.admin`, `roles/eventarc.admin`, `roles/artifactregistry.admin`, `roles/storage.admin`, `roles/cloudbuild.builds.editor`, or `roles/serviceusage.serviceUsageAdmin`). The deploy SA already has Compute, Cloud SQL, and service-account admin for the rest of the VM stack. Create and bind this one custom role instead:

```bash
# PROJECT and DEPLOY_SA are the CI deploy service account's project and email.
gcloud iam roles create jackline.deployer --project="$PROJECT" --file=- <<'EOF'
title: Jackline deployer
description: Least-privilege permissions for the CI deploy SA to apply the budget shutoff. No project IAM or custom-role admin.
stage: GA
includedPermissions:
- pubsub.topics.create
- pubsub.topics.get
- pubsub.topics.update
- pubsub.topics.delete
- pubsub.topics.getIamPolicy
- pubsub.topics.setIamPolicy
- pubsub.topics.attachSubscription
- pubsub.subscriptions.create
- pubsub.subscriptions.get
- pubsub.subscriptions.update
- pubsub.subscriptions.delete
- cloudfunctions.functions.create
- cloudfunctions.functions.get
- cloudfunctions.functions.update
- cloudfunctions.functions.delete
- cloudfunctions.operations.get
- serviceusage.services.use
- run.services.get
- run.services.getIamPolicy
- run.services.setIamPolicy
- eventarc.triggers.create
- eventarc.triggers.get
- eventarc.triggers.update
- eventarc.triggers.delete
- eventarc.operations.get
- artifactregistry.repositories.create
- artifactregistry.repositories.get
- artifactregistry.repositories.update
- artifactregistry.repositories.delete
- artifactregistry.repositories.getIamPolicy
- artifactregistry.repositories.setIamPolicy
- storage.buckets.create
- storage.buckets.get
- storage.buckets.update
- storage.buckets.delete
- storage.buckets.getIamPolicy
- storage.buckets.setIamPolicy
- storage.objects.create
- storage.objects.get
- storage.objects.list
- storage.objects.delete
EOF

gcloud projects add-iam-policy-binding "$PROJECT" \
  --member="serviceAccount:${DEPLOY_SA}" \
  --role="projects/${PROJECT}/roles/jackline.deployer" \
  --condition=None
```

If a later apply needs another permission, add only that permission and retry:

```bash
gcloud iam roles update jackline.deployer --project="$PROJECT" \
  --add-permissions=PERMISSION
```

If a deploy fails on `iam.serviceAccounts.actAs`, grant Service Account User to the deploy SA on `jackline-budget-fn` and `jackline-budget-build` only, not project-wide (Pulumi also tries to grant this when `deployServiceAccount` is set; do it by hand if the first apply loses that race):

```bash
for sa in jackline-budget-fn jackline-budget-build; do
  gcloud iam service-accounts add-iam-policy-binding \
    "${sa}@${PROJECT}.iam.gserviceaccount.com" --project="$PROJECT" \
    --member="serviceAccount:${DEPLOY_SA}" \
    --role="roles/iam.serviceAccountUser"
done
```

The first apply may surface a missing permission; add it to `jackline.deployer` and retry. `serviceusage.services.use` is included because Eventarc trigger validation requires it. The role still does not include `serviceusage.services.enable` / `get`: the deploy SA already enables APIs for the rest of the VM stack (Compute, Cloud SQL, IAM). Do not add `roles/serviceusage.serviceUsageAdmin` unless a first apply actually fails on enabling an API.

Cloud Functions gen2 also stages source in a Google-managed bucket named `gcf-v2-sources-<projectNumber>-<region>`. Pulumi grants the build SA `roles/storage.objectViewer` on that bucket (the deploy SA already has `storage.buckets.getIamPolicy` / `setIamPolicy` in `jackline.deployer`). Cloud Functions creates the bucket on the first gen2 deploy in the region; Pulumi does not create it. If the first apply 404s because the bucket does not exist yet, retry after a function deploy has been attempted — that attempt creates the bucket even when the build itself fails.

**2. Owner script: custom roles, service accounts, and the two project-level bindings.** Cloud SQL has no per-instance IAM and Cloud Build's log writer has no resource to bind to, so these two bindings must be project-level. Run once as a project owner. It is safe to re-run (create commands fail harmlessly if the object already exists):

```bash
PROJECT=your-gcp-project-id
SQL_INSTANCE=jackline-db

# Custom roles (narrowest permissions; no delete).
gcloud iam roles create jackline.budgetShutoffVm --project="$PROJECT" \
  --title="Jackline budget shutoff VM stop" \
  --description="Read and stop a Compute Engine instance. No delete, start, or metadata write." \
  --permissions=compute.instances.get,compute.instances.stop --stage=GA
gcloud iam roles create jackline.budgetShutoffSql --project="$PROJECT" \
  --title="Jackline budget shutoff Cloud SQL stop" \
  --description="Read a Cloud SQL instance and patch settings.activationPolicy. No delete." \
  --permissions=cloudsql.instances.get,cloudsql.instances.update --stage=GA

# Runtime and build service accounts (the invoker SA is created by Pulumi).
gcloud iam service-accounts create jackline-budget-fn --project="$PROJECT" \
  --display-name="Jackline budget shutoff runtime"
gcloud iam service-accounts create jackline-budget-build --project="$PROJECT" \
  --display-name="Jackline budget shutoff build"

# Project-level binding 1: Cloud SQL role, only on the Jackline instance.
gcloud projects add-iam-policy-binding "$PROJECT" \
  --member="serviceAccount:jackline-budget-fn@${PROJECT}.iam.gserviceaccount.com" \
  --role="projects/${PROJECT}/roles/jackline.budgetShutoffSql" \
  --condition="title=jackline-db-only,description=Patch only the Jackline Cloud SQL instance,expression=resource.type == \"sqladmin.googleapis.com/Instance\" && resource.name == \"projects/${PROJECT}/instances/${SQL_INSTANCE}\""

# Project-level binding 2: Cloud Build log writer for the build SA.
gcloud projects add-iam-policy-binding "$PROJECT" \
  --member="serviceAccount:jackline-budget-build@${PROJECT}.iam.gserviceaccount.com" \
  --role="roles/logging.logWriter" --condition=None
```

Pulumi expects these exact names by default: roles `jackline.budgetShutoffVm` (bound on the VM by Pulumi) and `jackline.budgetShutoffSql`, accounts `jackline-budget-fn` and `jackline-budget-build`. To use other service accounts, set Pulumi config `budgetRuntimeServiceAccount` / `budgetBuildServiceAccount` (account id or full email). If the accounts or the roles do not exist at apply time, the apply fails on the first binding that references them.

**Option A — Pulumi creates the $35 budget** (the setup for prod). Two things, both outside the repo:

1. **The billing account ID is a secret, never in code or config files.** Create a Secret Manager secret named `jackline-pulumi-billingAccountId` whose value is the billing account ID (for example `012345-6789AB-CDEF01`; a `billingAccounts/` prefix is accepted). CI already loads every `jackline-pulumi-<key>` secret with `pulumi config set --secret <key>` ([`deploy/scripts/ci-pulumi-apply-config.sh`](../scripts/ci-pulumi-apply-config.sh)), so no workflow change is needed. The program reads it with `config.getSecret` and keeps it an `Output<string>`: it is encrypted in the stack state and masked in Pulumi output, and the CI script also registers it as a GitHub Actions log mask. Without the secret, no budget resource is created (Option B).

   ```bash
   PROJECT=your-gcp-project-id
   printf '%s' '012345-6789AB-CDEF01' | gcloud secrets create jackline-pulumi-billingAccountId \
     --project="$PROJECT" --replication-policy=automatic --data-file=-
   # The deploy SA already reads the other jackline-pulumi-* secrets; confirm it can read this one.
   ```

2. **The deploy SA needs `roles/billing.costsManager` on the billing account** (not the project). It includes `billing.budgets.create`/`update`. A billing account admin runs:

   ```bash
   BILLING_ACCOUNT=012345-6789AB-CDEF01
   gcloud billing accounts add-iam-policy-binding "$BILLING_ACCOUNT" \
     --member="serviceAccount:${DEPLOY_SA}" --role="roles/billing.costsManager"
   ```

   The SA also needs `pubsub.topics.setIamPolicy` on the topic (already in `jackline.deployer`). Cloud Billing then grants itself `roles/pubsub.publisher` on the topic to `billing-budget-alert@system.gserviceaccount.com`. Budget creation fails until that grant exists.

   **Workspace orgs with Domain restricted sharing** (`iam.allowedPolicyMemberDomains`, often on by default): that Google-owned account is outside your domain, so the automatic grant is rejected (`FAILED_PRECONDITION`: "One or more users named in the policy do not belong to a permitted customer."). An Organization Policy Administrator (`roles/orgpolicy.policyAdmin` at the org, with the Organization Policy API enabled) should:

   1. Temporarily override the policy on the project: allow all (`allowAll: true`), not inherit.
   2. Grant the publisher role, then restore inheritance. The grant stays.

   ```bash
   # After the temporary project-level allowAll override (and waiting a few minutes):
   gcloud pubsub topics add-iam-policy-binding jackline-budget \
     --project="$PROJECT" \
     --member="serviceAccount:billing-budget-alert@system.gserviceaccount.com" \
     --role="roles/pubsub.publisher"
   # Then set the project policy back to inherit the parent.
   ```

For a local run instead of CI: `pulumi config set --secret billingAccountId 012345-6789AB-CDEF01`, then `pulumi up` from `deploy/pulumi/vm` (optionally `pulumi config set budgetAmountUsd 35`). The budget resource ID (`billingAccounts/…/budgets/…`) is the one place the account ID can still appear, as the Pulumi resource ID in the state file and in diffs. Keep the state bucket private; CI masks the value in logs.

Thresholds are 50%, 80%, 90%, and 100% of current spend (not forecast). Billing account admins still get the usual emails. The budget is filtered to this project, monthly, USD, credits included.

**Option B — create the budget yourself** and point it at the topic (use this when the deploy SA must not touch the billing account). Leave the `jackline-pulumi-billingAccountId` secret absent. After `pulumi up`, `budgetTopicId` looks like `projects/PROJECT/topics/jackline-budget`.

Console: Billing → Budgets & alerts → create a $35 / month budget for this project, thresholds 50 / 80 / 90 / 100, then **Connect a Pub/Sub topic** and select `jackline-budget`.

gcloud (billing-account admin):

```bash
BILLING_ACCOUNT=012345-6789AB-CDEF01
PROJECT=your-gcp-project-id
TOPIC="projects/${PROJECT}/topics/jackline-budget"
gcloud billing budgets create \
  --billing-account="$BILLING_ACCOUNT" \
  --display-name="Jackline monthly budget" \
  --budget-amount=35USD \
  --calendar-period=month \
  --filter-projects="projects/${PROJECT}" \
  --threshold-rule=percent=0.5 \
  --threshold-rule=percent=0.8 \
  --threshold-rule=percent=0.9 \
  --threshold-rule=percent=1.0 \
  --notifications-rule-pubsub-topic="$TOPIC"
```

`--filter-projects` takes `projects/PROJECT_ID`. The Pulumi budget resource uses the project **number** (`projects/123…`), which is what the Billing API stores.

### Safe test, then start things again

Pub/Sub messages are delivered several times a day once a budget is connected, including when spend is under the cap. To rehearse without stopping prod, turn dry run on (the function logs the stop it would perform and does not call Compute or Cloud SQL):

```bash
cd deploy/pulumi/vm
pulumi config set budgetShutoffDryRun true
pulumi up
```

Publish a synthetic over-budget payload (dry run must be on, or this **stops production**):

```bash
gcloud pubsub topics publish jackline-budget --project="$PROJECT" \
  --message='{"budgetDisplayName":"Jackline monthly budget","alertThresholdExceeded":1.0,"costAmount":35,"costIntervalStart":"2026-11-01T00:00:00Z","budgetAmount":35,"budgetAmountType":"SPECIFIED_AMOUNT","currencyCode":"USD"}'
gcloud logging read \
  'resource.type="cloud_run_revision" AND resource.labels.service_name="jackline-budget-shutoff"' \
  --project="$PROJECT" --limit=20 --freshness=1h --format='value(textPayload,jsonPayload.message)'
```

Logs Explorer:

```text
resource.type="cloud_run_revision"
resource.labels.service_name="jackline-budget-shutoff"
```

An under-budget message (`"costAmount":1`) should log and return. A malformed message is logged and acknowledged so Pub/Sub does not retry it forever.

When you are satisfied, set `budgetShutoffDryRun` to `false` and `pulumi up` again.

**Start prod after a real shutoff** (disks and data are still there; this does not restore from backup):

```bash
gcloud compute instances start jackline --zone=us-central1-a --project="$PROJECT"
gcloud sql instances patch jackline-db --activation-policy=ALWAYS --project="$PROJECT"
```

Use the real zone if it is not `us-central1-a`. Cloud SQL can take several minutes to become `RUNNABLE`. Then re-run Deploy prod or `remote-deploy.sh` if the app containers are not up.

From the repo root, `pnpm install` once before a local `pulumi up`. The Pulumi program packages the function (compiled JavaScript plus a lockfile, no `node_modules`) so Cloud Build installs real dependencies and does not see pnpm symlinks.

## Cost / abuse notes

- **VM:** bot traffic saturates CPU/RAM; bill stays roughly machine-sized (egress can still grow if scraped). Primary safety: fixed size, the [budget shutoff](#budget-shutoff-circuit-breaker), and destroy/stop when idle. Stopped disks and the static IP still cost money.
- **GKE:** day-scale bills are often dominated by Autopilot, then load balancing. Removing the Ingress alone does not stop Autopilot burn.
- Illustration only (one partial day on Autopilot): ~72% GKE / ~10% LB of ~$1.22 — not a guarantee for your project.

## Secrets hygiene

- Personal `Pulumi.*.yaml` stack files are **gitignored**. Commit only `Pulumi.*.example.yaml`.
- Prefer secrets in Pulumi config (`--secret`), GitHub Actions secrets, or GCP Secret Manager — never in git.
- VM startup script embeds app secrets in **instance metadata** (readable with `compute.instances.get`). Restrict who can read instances; rotate keys if metadata leaked.

## CI/CD (merge to `main`)

Workflows:

- [`.github/workflows/deploy-prod.yml`](../../.github/workflows/deploy-prod.yml) — `pulumi up` on push to `main`; VM path then SSH-runs `remote-deploy.sh`
- [`.github/workflows/pulumi-preview.yml`](../../.github/workflows/pulumi-preview.yml) — `pulumi preview` on PRs that touch deploy paths

Isolation is **per-repo configuration**: forks do not inherit your GitHub secrets, so their merges cannot deploy to your GCP.

### How CI authenticates to GCP (WIF)

CI does **not** use your personal `gcloud` login or a long-lived JSON key.

1. In **GCP Console** → **IAM & Admin → Workload Identity Federation**: create a pool + **OIDC provider** for GitHub (`https://token.actions.githubusercontent.com`), restricted to your repo.
2. Create a **deploy service account**; grant the WIF principal `roles/iam.workloadIdentityUser` on that SA.
3. Grant the SA: Compute (`instanceAdmin`, `securityAdmin`, `osAdminLogin`, **`publicIpAdmin`** for the regional static address), IAP tunnel, **`roles/iam.serviceAccountAdmin`** (create the dedicated `jackline-vm` SA), **`roles/cloudsql.admin`** (provision Cloud SQL + VPC peering), **`roles/servicenetworking.networksAdmin`** (private services connection on `default`), Pulumi state bucket R/W, KMS decrypt if used, Secret Manager list/access.

   ```bash
   # Regional static IP (jackline-vm-ip) — required after #29
   gcloud projects add-iam-policy-binding "$GCP_PROJECT_ID" \
     --member="serviceAccount:$GCP_SERVICE_ACCOUNT" \
     --role="roles/compute.publicIpAdmin"
   ```

4. Enable **`iap.googleapis.com`** and **`oslogin.googleapis.com`** (IAP tunnel + OS Login SSH).
5. The VM path creates a dedicated **`jackline-vm@…`** runtime SA (not the default Compute Engine SA) and attaches it to the instance. Set Pulumi config `deployServiceAccount` to your CI deploy SA email (CI does this automatically from `GCP_SERVICE_ACCOUNT`) so Pulumi grants `roles/iam.serviceAccountUser` on `jackline-vm` — required for OS Login and for attaching the SA at create/update time. The [budget shutoff](#budget-shutoff-circuit-breaker) needs the custom `jackline.deployer` role on this same deploy SA before its first apply (no predefined admin roles, no project IAM or custom-role admin). A project owner also runs the one-time owner script there.
6. Put secrets and variables on the GitHub **`production` Environment** (both workflows set `environment: production`):
   **Settings → Environments → production**.

   **Public repo:** GitHub prints Environment *variables* in every step’s `env:` block. Keep hostnames and ACME email as **secrets** so Actions masks them. Workflows still accept the old variable names as a fallback.

| Secret / variable | Purpose |
| --- | --- |
| `GCP_WORKLOAD_IDENTITY_PROVIDER` | `projects/…/locations/global/workloadIdentityPools/…/providers/…` |
| `GCP_SERVICE_ACCOUNT` | Deploy SA email |
| `GCP_PROJECT_ID` | GCP project id |
| `PULUMI_STATE_BUCKET` | e.g. `gs://your-pulumi-state` |
| `PULUMI_CONFIG_PASSPHRASE` | Only if the stack uses passphrase encryption |
| `JACKLINE_DOMAIN` (**secret**) | App hostname (variable fallback still works, but leaks in logs) |
| `JACKLINE_DOCS_DOMAIN` (**secret**, optional) | Docs hostname |
| `JACKLINE_CADDY_EMAIL` (**secret**, optional) | Let’s Encrypt contact |
| `JACKLINE_GIT_REPO` (variable) | Git URL the VM clones (required for `vm`) |
| `JACKLINE_DEPLOY_PATH` (variable) | `vm` (default) or `gke` |
| `JACKLINE_VM_ZONE` / `JACKLINE_VM_NAME` (**secrets**) | Zone / instance name (variable fallback still works, but leaks in logs) |
| `JACKLINE_SECRET_PREFIX` (variable) | Default `jackline-pulumi-` |

Forks do not inherit your `production` Environment secrets, so their runs cannot deploy to your GCP.

Enable **IAP** tunnel access for the deploy SA (`roles/iap.tunnelResourceAccessor`) so Actions can `gcloud compute ssh --tunnel-through-iap` without opening SSH to the world.

### App / Pulumi secrets (Secret Manager prefix)

Do **not** put rotating secrets in GitHub. Create Secret Manager secrets whose IDs start with the prefix (default `jackline-pulumi-`). CI runs [`deploy/scripts/ci-pulumi-apply-config.sh`](../scripts/ci-pulumi-apply-config.sh), which lists that prefix and runs `pulumi config set --secret <key>` for each.

| Secret Manager ID | Pulumi config key |
| --- | --- |
| `jackline-pulumi-jacklineMasterKey` | `jacklineMasterKey` |
| `jackline-pulumi-betterAuthSecret` | `betterAuthSecret` |
| `jackline-pulumi-postgresPassword` | `postgresPassword` (Cloud SQL user `jackline`) |
| `jackline-pulumi-cloudSqlPrivateIp` | optional fallback for `ci-render-env-prod.sh` if not using pulumi outputs |
| `jackline-pulumi-cloudSqlConnectionName` | optional fallback (`project:region:jackline-db`) |
| `jackline-pulumi-tenancy` | `tenancy` (`single` or `multi`) |
| `jackline-pulumi-githubDeployToken` | `githubDeployToken` (PAT with repo read — first-boot clone on private repos) |
| `jackline-pulumi-googleClientId` | `googleClientId` (optional — platform Google login; rendered to `GOOGLE_CLIENT_ID` on deploy) |
| `jackline-pulumi-googleClientSecret` | `googleClientSecret` (optional — pair with `googleClientId`) |
| `jackline-pulumi-emailConnector` | `emailConnector` (optional — `resend`, `smtp`, or `console`; defaults from other email secrets) |
| `jackline-pulumi-resendApiKey` | `resendApiKey` (optional — Resend API key; pair with `emailFrom`) |
| `jackline-pulumi-emailFrom` | `emailFrom` (optional — platform from address) |
| `jackline-pulumi-smtpHost` | `smtpHost` (optional — SMTP connector host; pair with `emailFrom`) |
| `jackline-pulumi-smtpPort` | `smtpPort` (optional — defaults to `587` when host/from are set) |
| `jackline-pulumi-smtpUser` | `smtpUser` (optional — SMTP auth) |
| `jackline-pulumi-smtpPass` | `smtpPass` (optional — pair with `smtpUser`) |

```bash
# example
echo -n "$(openssl rand -base64 32)" | \
  gcloud secrets create jackline-pulumi-jacklineMasterKey \
    --data-file=- --replication-policy=automatic
# rotate later: gcloud secrets versions add jackline-pulumi-jacklineMasterKey --data-file=-
```

Add a new required Pulumi secret later by creating another `jackline-pulumi-<key>` in GCP — **no workflow edit**. Plain knobs (`domain`, `gitRepo`, …) stay GitHub **variables**.

### Cloud SQL (managed Postgres)

The VM path provisions **`jackline-db`** (`db-f1-micro`, 10 GB HDD by default, zonal, private IP on the `default` VPC). Stack outputs:

| Output | Purpose |
| --- | --- |
| `cloudSqlPrivateIp` | `DATABASE_URL` host (CI reads this each deploy) |
| `cloudSqlConnectionName` | `project:region:jackline-db` — for `gcloud sql connect` / proxy |
| `cloudSqlInstanceName` | Instance id |

**Run SQL manually** — the instance has **private IP only** (not reachable from the public internet). SSH to the VM, then use `psql`:

```bash
gcloud compute ssh jackline --project=YOUR_PROJECT --zone=us-central1-a --tunnel-through-iap
sudo apt-get install -y postgresql-client   # once
psql "$(grep ^DATABASE_URL= /opt/jackline/.env.prod | cut -d= -f2-)"
```

From a machine on the same VPC you can also use `gcloud sql connect jackline-db --user=jackline`.

Optional Pulumi config: `cloudSqlTier` (default `db-f1-micro`), `cloudSqlDiskSize` (default `10`), `cloudSqlDiskType` (`PD_HDD` or `PD_SSD`).

### Pre-deploy backup

Each prod deploy creates a **Cloud SQL on-demand backup** in CI (`gcloud sql backups create`) before the app is updated. If backup fails, deploy aborts. Backups are stored by Google and survive VM loss.

**Retention (cost control):**

| Backup type | Limit | How |
| --- | --- | --- |
| **Automated** (daily 04:00 UTC) | **7** (default) | Pulumi `backupRetentionSettings.retainedBackups` |
| **On-demand** (pre-deploy) | **7** (default) | CI deletes oldest after each new backup |

Tune via Pulumi config `cloudSqlAutomatedBackupRetain` / `cloudSqlOnDemandBackupKeep`, or env `JACKLINE_CLOUDSQL_ON_DEMAND_KEEP` in CI.

Backup storage is billed at ~$0.08/GB-month beyond the free allowance (backups up to DB size are often free). With a small DB and capped retention, expect **well under $1/mo** for backup storage.

**Restore** after a bad deploy:

```bash
gcloud sql backups list --instance=jackline-db --project=YOUR_PROJECT
gcloud sql backups restore BACKUP_ID --restore-instance=jackline-db --project=YOUR_PROJECT
```

**Private GitHub repos / incomplete first boot:** Deploy CI renders `.env.prod` from Secret Manager (`ci-render-env-prod.sh`), scp’s it over IAP, and runs `remote-deploy.sh` with a short-lived `GITHUB_TOKEN` file (not persisted in git remotes). First-boot startup can still embed `jackline-pulumi-githubDeployToken` for an unattended private clone, but CI no longer depends on startup having succeeded.

## Layout

```text
deploy/pulumi/
  README.md          ← you are here
  vm/                ← hobbyist default (includes the budget shutoff)
  gke/               ← advanced Autopilot path
deploy/functions/
  budget-shutoff/    ← Pub/Sub Cloud Run function packaged by the VM stack
deploy/scripts/
  remote-deploy.sh              ← VM app update (CI + manual)
  ci-pulumi-apply-config.sh     ← vars + SM prefix → pulumi config
```
