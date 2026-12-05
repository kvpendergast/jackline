import * as path from "path";
import { spawnSync } from "child_process";
import * as pulumi from "@pulumi/pulumi";
import * as gcp from "@pulumi/gcp";

/**
 * Budget circuit breaker.
 *
 * Cloud Billing -> Pub/Sub topic `jackline-budget` -> Eventarc push
 * (authenticated, internal-only) -> Cloud Run function `budgetShutoff`.
 * At or over the budget the function stops the VM and sets Cloud SQL
 * activationPolicy to NEVER. Disks, the static IP, and database data stay.
 * Billing is not unlinked and nothing is deleted.
 *
 * Least privilege for the deploy SA: this program creates NO project-level
 * IAM (no gcp.projects.IAMMember / IAMCustomRole), so the deploy SA does not
 * need roles/resourcemanager.projectIamAdmin or roles/iam.roleAdmin. The
 * project owner runs a one-time script (deploy/pulumi/README.md, "Budget
 * shutoff") that creates the two custom roles, the runtime and build service
 * accounts, and the two bindings that GCP only allows at project level (the
 * Cloud SQL role, conditioned to one instance, and the build SA's
 * logging.logWriter). This program references those by name and puts every
 * other binding on the resource it protects.
 *
 * The Cloud Billing budget itself is created only when `billingAccountId`
 * is set (a secret Pulumi config, loaded from Secret Manager in CI), so
 * `pulumi up` still works when the deploy SA cannot administer the billing
 * account. Without that config, attach a console / gcloud
 * budget to the exported topic. See deploy/pulumi/README.md.
 */

export interface BudgetShutoffArgs {
  project: string;
  region: string;
  zone: string;
  instanceName: pulumi.Input<string>;
  sqlInstanceName: pulumi.Input<string>;
  deployServiceAccount?: string | undefined;
  /** Owner-created runtime SA: account id (default jackline-budget-fn) or full email. */
  runtimeServiceAccount?: string | undefined;
  /** Owner-created build SA: account id (default jackline-budget-build) or full email. */
  buildServiceAccount?: string | undefined;
  /** Secret Pulumi config (`pulumi config set --secret billingAccountId`). Never a plain string. */
  billingAccountId?: pulumi.Output<string> | undefined;
  budgetAmountUsd: number;
  dryRun: boolean;
}

export interface BudgetShutoff {
  topicName: pulumi.Output<string>;
  topicId: pulumi.Output<string>;
  functionName: pulumi.Output<string>;
}

const FUNCTION_NAME = "jackline-budget-shutoff";
const TOPIC_NAME = "jackline-budget";
const DEFAULT_RUNTIME_SA_ID = "jackline-budget-fn";
const DEFAULT_BUILD_SA_ID = "jackline-budget-build";
// Custom role created once by the project owner (README). Referenced by name.
const VM_ROLE_ID = "jackline.budgetShutoffVm";

function serviceAccountEmail(project: string, idOrEmail: string): string {
  return idOrEmail.includes("@") ? idOrEmail : `${idOrEmail}@${project}.iam.gserviceaccount.com`;
}

/** Short Cloud Run service name from Function.serviceConfig.service (full resource name or bare id). */
function cloudRunServiceName(service: string | undefined): string {
  const value = (service ?? "").trim();
  if (!value) {
    // Preview (and a failed prior deploy still in state) may have no service
    // yet. A successful function create fills serviceConfig.service. Falling
    // back keeps preview serializable; prod pulumi up --refresh drops a
    // deleted or failed function from state before apply.
    return FUNCTION_NAME;
  }
  const parts = value.split("/");
  const idx = parts.lastIndexOf("services");
  const name = idx >= 0 ? parts[idx + 1] : parts[parts.length - 1];
  if (!name) {
    throw new Error(`Could not parse Cloud Run service name from ${value}`);
  }
  return name;
}

function packageBudgetShutoffSource(): string {
  const functionDir = path.resolve(__dirname, "../../functions/budget-shutoff");
  const script = path.join(functionDir, "scripts/package.mjs");
  const outDir = path.join(functionDir, "build/gcp");
  const result = spawnSync(process.execPath, [script], {
    cwd: functionDir,
    stdio: "inherit",
  });
  if (result.error) {
    throw new Error(`Failed to start budget shutoff packager: ${result.error.message}`);
  }
  if (result.status !== 0) {
    throw new Error(
      "Failed to package the budget shutoff function. From the repo root run `pnpm install` " +
        "before `pulumi up` (deploy/functions/budget-shutoff/scripts/package.mjs).",
    );
  }
  return outDir;
}

function usdSpecifiedAmount(amount: number): { units: string; nanos?: number } {
  const units = Math.trunc(amount);
  const nanos = Math.round((amount - units) * 1_000_000_000);
  if (nanos === 0) return { units: String(units) };
  return { units: String(units), nanos };
}

function normalizeBillingAccountId(id: string): string {
  const prefix = "billingAccounts/";
  const trimmed = id.trim();
  return trimmed.startsWith(prefix) ? trimmed.slice(prefix.length) : trimmed;
}

function enableApi(name: string, service: string): gcp.projects.Service {
  return new gcp.projects.Service(
    name,
    { service, disableOnDestroy: false },
  );
}

export function createBudgetShutoff(args: BudgetShutoffArgs): BudgetShutoff {
  if (!Number.isFinite(args.budgetAmountUsd) || args.budgetAmountUsd <= 0) {
    throw new Error(`budgetAmountUsd must be a positive number (got ${args.budgetAmountUsd})`);
  }

  const pubsubApi = enableApi("pubsub", "pubsub.googleapis.com");
  const cloudFunctionsApi = enableApi("cloudfunctions", "cloudfunctions.googleapis.com");
  const runApi = enableApi("run", "run.googleapis.com");
  const eventarcApi = enableApi("eventarc", "eventarc.googleapis.com");
  const cloudBuildApi = enableApi("cloudbuild", "cloudbuild.googleapis.com");
  const artifactRegistryApi = enableApi("artifactregistry", "artifactregistry.googleapis.com");
  const storageApi = enableApi("storage", "storage.googleapis.com");

  const pubsubAgent = new gcp.projects.ServiceIdentity(
    "budget-pubsub-agent",
    { project: args.project, service: "pubsub.googleapis.com" },
    { dependsOn: [pubsubApi] },
  );
  const cloudFunctionsAgent = new gcp.projects.ServiceIdentity(
    "budget-cloudfunctions-agent",
    { project: args.project, service: "cloudfunctions.googleapis.com" },
    { dependsOn: [cloudFunctionsApi] },
  );
  const cloudBuildAgent = new gcp.projects.ServiceIdentity(
    "budget-cloudbuild-agent",
    { project: args.project, service: "cloudbuild.googleapis.com" },
    { dependsOn: [cloudBuildApi] },
  );

  // Owner-created service accounts (README owner script). They are referenced
  // by email, not created or looked up, so `pulumi preview` needs no extra
  // permission and Pulumi never owns something the owner made. The project
  // bindings the owner makes for them must exist before the first apply.
  const runtimeSa = {
    email: serviceAccountEmail(args.project, args.runtimeServiceAccount?.trim() || DEFAULT_RUNTIME_SA_ID),
  };
  const buildSa = {
    email: serviceAccountEmail(args.project, args.buildServiceAccount?.trim() || DEFAULT_BUILD_SA_ID),
  };
  const runtimeSaName = `projects/${args.project}/serviceAccounts/${runtimeSa.email}`;
  const buildSaName = `projects/${args.project}/serviceAccounts/${buildSa.email}`;

  // Only the invoker SA is Pulumi-created: nothing project-level is bound to it.
  const invokerSa = new gcp.serviceaccount.Account(
    "jackline-budget-invoker",
    {
      accountId: "jackline-budget-invoker",
      displayName: "Jackline budget shutoff invoker",
      description: "Eventarc/Pub/Sub push identity. Can invoke only the budget shutoff function.",
    },
    { dependsOn: [eventarcApi] },
  );

  // Owner-created custom role (get + stop on a VM; no delete, start, or
  // metadata write). Bound here at the instance, which GCP allows.
  const vmBinding = new gcp.compute.InstanceIAMMember(
    "jackline-budget-shutoff-vm",
    {
      project: args.project,
      zone: args.zone,
      instanceName: args.instanceName,
      role: `projects/${args.project}/roles/${VM_ROLE_ID}`,
      member: `serviceAccount:${runtimeSa.email}`,
    },
  );

  // Pub/Sub push mints an OIDC token as the invoker SA. Project-level token
  // creator is automatic on newer projects; bind it on this SA so a missing
  // default grant cannot make the trigger anonymous or undeliverable.
  const pubsubTokenCreator = new gcp.serviceaccount.IAMMember(
    "jackline-budget-invoker-pubsub-token",
    {
      serviceAccountId: invokerSa.name,
      role: "roles/iam.serviceAccountTokenCreator",
      member: pulumi.interpolate`serviceAccount:${pubsubAgent.email}`,
    },
    { dependsOn: [invokerSa, pubsubAgent] },
  );

  const gcfActAsRuntime = new gcp.serviceaccount.IAMMember(
    "jackline-budget-runtime-gcf-actas",
    {
      serviceAccountId: runtimeSaName,
      role: "roles/iam.serviceAccountUser",
      member: pulumi.interpolate`serviceAccount:${cloudFunctionsAgent.email}`,
    },
    { dependsOn: [cloudFunctionsAgent] },
  );
  const gcfActAsBuild = new gcp.serviceaccount.IAMMember(
    "jackline-budget-build-gcf-actas",
    {
      serviceAccountId: buildSaName,
      role: "roles/iam.serviceAccountUser",
      member: pulumi.interpolate`serviceAccount:${cloudFunctionsAgent.email}`,
    },
    { dependsOn: [cloudFunctionsAgent] },
  );
  const cloudBuildActAs = new gcp.serviceaccount.IAMMember(
    "jackline-budget-build-cloudbuild-actas",
    {
      serviceAccountId: buildSaName,
      role: "roles/iam.serviceAccountUser",
      member: pulumi.interpolate`serviceAccount:${cloudBuildAgent.email}`,
    },
    { dependsOn: [cloudBuildAgent] },
  );

  const deployActAs: pulumi.Resource[] = [];
  if (args.deployServiceAccount) {
    for (const [name, account] of [
      ["jackline-budget-runtime-deploy-actas", runtimeSaName],
      ["jackline-budget-build-deploy-actas", buildSaName],
      ["jackline-budget-invoker-deploy-actas", invokerSa.name],
    ] as const) {
      deployActAs.push(
        new gcp.serviceaccount.IAMMember(name, {
          serviceAccountId: account,
          role: "roles/iam.serviceAccountUser",
          member: `serviceAccount:${args.deployServiceAccount}`,
        }),
      );
    }
  }

  const sourceBucket = new gcp.storage.Bucket(
    "jackline-budget-source",
    {
      name: `${args.project}-jackline-budget-src`,
      location: args.region,
      uniformBucketLevelAccess: true,
      publicAccessPrevention: "enforced",
      forceDestroy: true,
      labels: { app: "jackline", component: "budget-shutoff" },
    },
    { dependsOn: [storageApi] },
  );

  // Compiled JS + package.json + lockfile. node_modules are not in the archive;
  // Cloud Build npm ci installs them. See scripts/package.mjs.
  const sourceObject = new gcp.storage.BucketObject("jackline-budget-shutoff-src", {
    bucket: sourceBucket.name,
    name: "budget-shutoff/source.zip",
    source: new pulumi.asset.FileArchive(packageBudgetShutoffSource()),
  });

  // Build SA reads the uploaded source: bucket-level, not project-level.
  const buildStorage = new gcp.storage.BucketIAMMember("jackline-budget-build-storage", {
    bucket: sourceBucket.name,
    role: "roles/storage.objectAdmin",
    member: `serviceAccount:${buildSa.email}`,
  });

  // Dedicated, Pulumi-managed image repository (instead of the unmanaged
  // gcf-artifacts) so the build SA's writer role binds to the repository.
  const buildRepo = new gcp.artifactregistry.Repository(
    "jackline-budget-shutoff",
    {
      repositoryId: "jackline-budget-shutoff",
      location: args.region,
      format: "DOCKER",
      description: "Budget shutoff function images",
      labels: { app: "jackline", component: "budget-shutoff" },
    },
    { dependsOn: [artifactRegistryApi] },
  );
  const buildRepoWriter = new gcp.artifactregistry.RepositoryIamMember("jackline-budget-build-ar", {
    project: args.project,
    location: args.region,
    repository: buildRepo.repositoryId,
    role: "roles/artifactregistry.writer",
    member: `serviceAccount:${buildSa.email}`,
  });

  const topic = new gcp.pubsub.Topic(
    "jackline-budget",
    {
      name: TOPIC_NAME,
      labels: { app: "jackline", component: "budget-shutoff" },
    },
    { dependsOn: [pubsubApi] },
  );

  const amount = usdSpecifiedAmount(args.budgetAmountUsd);
  const projectInfo = gcp.organizations.getProjectOutput({ projectId: args.project });

  // Gen2 functions stage source in this Google-managed bucket, not only the
  // Pulumi source bucket. Cloud Functions creates it on the first deploy in
  // the region; we do not create it (it may already exist, and the name is
  // reserved). IAM is applied by name. If the bucket is not there yet, this
  // binding 404s; a function deploy attempt still creates the bucket, and the
  // next apply succeeds. The function does not dependOn this binding, so a
  // missing bucket cannot deadlock the first function create.
  const gcfSourcesBucket = pulumi.interpolate`gcf-v2-sources-${projectInfo.number}-${args.region}`;
  new gcp.storage.BucketIAMMember(
    "jackline-budget-build-gcf-sources",
    {
      bucket: gcfSourcesBucket,
      role: "roles/storage.objectViewer",
      member: `serviceAccount:${buildSa.email}`,
    },
    { dependsOn: [storageApi, cloudFunctionsApi] },
  );

  // Stays an Output<string> (secret) end to end: encrypted in state, masked in logs.
  const billingAccount = args.billingAccountId?.apply(normalizeBillingAccountId);
  if (billingAccount) {
    const billingBudgetsApi = enableApi("billingbudgets", "billingbudgets.googleapis.com");
    new gcp.billing.Budget(
      "jackline-monthly",
      {
        billingAccount,
        displayName: "Jackline monthly budget",
        budgetFilter: {
          projects: [pulumi.interpolate`projects/${projectInfo.number}`],
          creditTypesTreatment: "INCLUDE_ALL_CREDITS",
          calendarPeriod: "MONTH",
        },
        amount: {
          specifiedAmount: {
            currencyCode: "USD",
            units: amount.units,
            ...(amount.nanos === undefined ? {} : { nanos: amount.nanos }),
          },
        },
        thresholdRules: [0.5, 0.8, 0.9, 1].map((thresholdPercent) => ({
          thresholdPercent,
          spendBasis: "CURRENT_SPEND",
        })),
        allUpdatesRule: {
          pubsubTopic: topic.id,
          schemaVersion: "1.0",
        },
      },
      // The budget's `name` embeds the billing account id; keep it secret in state too.
      { dependsOn: [topic, billingBudgetsApi], additionalSecretOutputs: ["name"] },
    );
  }

  const func = new gcp.cloudfunctionsv2.Function(
    "jackline-budget-shutoff",
    {
      name: FUNCTION_NAME,
      location: args.region,
      description:
        "Stops the Jackline VM and sets Cloud SQL activationPolicy to NEVER when the GCP budget is exhausted. Does not delete data, release the static IP, or unlink billing.",
      labels: { app: "jackline", component: "budget-shutoff" },
      buildConfig: {
        runtime: "nodejs22",
        entryPoint: "budgetShutoff",
        serviceAccount: buildSaName,
        dockerRepository: buildRepo.id,
        source: {
          storageSource: {
            bucket: sourceBucket.name,
            object: sourceObject.name,
            generation: sourceObject.generation,
          },
        },
      },
      serviceConfig: {
        maxInstanceCount: 1,
        minInstanceCount: 0,
        availableMemory: "256M",
        timeoutSeconds: 60,
        maxInstanceRequestConcurrency: 1,
        serviceAccountEmail: runtimeSa.email,
        // Eventarc/Pub/Sub only. Do not grant allUsers or allAuthenticatedUsers.
        ingressSettings: "ALLOW_INTERNAL_ONLY",
        environmentVariables: {
          GCP_PROJECT: args.project,
          VM_NAME: args.instanceName,
          VM_ZONE: args.zone,
          SQL_INSTANCE: args.sqlInstanceName,
          DRY_RUN: args.dryRun ? "true" : "false",
        },
      },
      eventTrigger: {
        triggerRegion: args.region,
        eventType: "google.cloud.pubsub.topic.v1.messagePublished",
        pubsubTopic: topic.id,
        retryPolicy: "RETRY_POLICY_RETRY",
        serviceAccountEmail: invokerSa.email,
      },
    },
    {
      dependsOn: [
        pubsubApi,
        cloudFunctionsApi,
        runApi,
        eventarcApi,
        cloudBuildApi,
        artifactRegistryApi,
        storageApi,
        topic,
        sourceObject,
        invokerSa,
        vmBinding,
        buildStorage,
        buildRepo,
        buildRepoWriter,
        pubsubTokenCreator,
        gcfActAsRuntime,
        gcfActAsBuild,
        cloudBuildActAs,
        ...deployActAs,
      ],
    },
  );

  // run.invoker on the function's own Cloud Run service. Use the service
  // name the function reports after a successful build, not a hardcoded id,
  // so this cannot be applied until the service actually exists.
  const runServiceName = func.serviceConfig.apply((cfg) => cloudRunServiceName(cfg?.service));
  new gcp.cloudrunv2.ServiceIamMember(
    "jackline-budget-invoker-run",
    {
      project: args.project,
      location: args.region,
      name: runServiceName,
      role: "roles/run.invoker",
      member: pulumi.interpolate`serviceAccount:${invokerSa.email}`,
    },
  );

  return {
    topicName: topic.name,
    topicId: topic.id,
    functionName: func.name,
  };
}
