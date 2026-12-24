# Jackline on single-node k3s + Cloudflare Tunnel

Self-contained Kustomize deploy for one k3s node. Public traffic enters only through an outbound Cloudflare Tunnel (`cloudflared`). Nothing in this overlay uses `hostPort`, `NodePort`, or `LoadBalancer`.

Images default to the published GHCR tags. Pin them in [`kustomization.yaml`](kustomization.yaml) (`images[].newTag`) before apply.

## What non-root means

A container process used to start as **UID 0 (root)** inside the image. Root in the container is not host root, but it can still bind privileged ports, write image files, and do more damage if the process is compromised.

Production images now drop that:

| Image | Runtime user | Listen |
| --- | --- | --- |
| `jackline-api`, `jackline-gateway`, `jackline-migrate` | UID/GID **10001** (`jackline`) | 8080 / 8081 |
| `jackline-web`, `jackline-docs` | nginx-unprivileged UID **101** | **8080** (was 80) |

Caddy, Compose health checks, the BYO-edge overlay, and the GKE Pulumi stack proxy to **web/docs `:8080`**. Host publish ports (`8088` / `8089`) are unchanged.

Kubernetes pods also set `runAsNonRoot`, `allowPrivilegeEscalation: false`, `capabilities.drop: ["ALL"]`, and `seccompProfile: RuntimeDefault`.

## Prerequisites

- Single-node [k3s](https://docs.k3s.io/) with the default `local-path` StorageClass and kube-router NetworkPolicy controller (k3s defaults).
- `kubectl` pointed at that cluster.
- A Cloudflare Tunnel token. In Zero Trust: **Networks → Tunnels → Create**, copy the token (`TUNNEL_TOKEN`).
- DNS hostnames on that tunnel, for example `jackline.example.com` and `docs.jackline.example.com`.

k3s ships Traefik. This overlay does **not** use it. Leave Traefik unused, or disable it (`--disable traefik`) so nothing else binds host ports 80/443.

## Configure

1. Edit public URLs in [`configmap.yaml`](configmap.yaml) (`jackline.example.com` placeholders).
2. Copy [`examples/secret.example.yaml`](examples/secret.example.yaml), replace every `CHANGE_ME`, apply it. Generate app secrets with `openssl rand -base64 32`.
3. Pin images if you do not want `:latest`:

```bash
cd deploy/k8s
# edit images[].newTag in kustomization.yaml, e.g. sha-abcdef0
```

4. In the Cloudflare tunnel, add public hostnames that both target the **same** in-cluster Service:

| Public hostname | Service |
| --- | --- |
| `jackline.example.com` | `http://caddy.jackline.svc.cluster.local:8080` |
| `docs.jackline.example.com` | `http://caddy.jackline.svc.cluster.local:8080` |

Caddy splits `/` (web), `/api`, `/mcp`, OAuth/SCIM/A2A, and the docs host the same way as [`deploy/Caddyfile`](../Caddyfile). TLS terminates at Cloudflare.

## Apply

Create Secrets **before** the rest of the stack (Deployments will not start without them):

```bash
kubectl apply -f deploy/k8s/examples/secret.example.yaml   # after replacing CHANGE_ME
kubectl apply -k deploy/k8s
kubectl -n jackline wait --for=condition=complete job/jackline-migrate --timeout=180s
kubectl -n jackline get pods
```

Jobs are immutable. To re-run migrations after an image bump:

```bash
kubectl -n jackline delete job jackline-migrate
kubectl apply -k deploy/k8s
```

## NetworkPolicy

Default-deny ingress and egress in `jackline`, then:

- DNS to CoreDNS (`kube-system` / `k8s-app=kube-dns`)
- cloudflared → Caddy `:8080`, plus public Cloudflare tunnel ports **7844 TCP/UDP** and **443**
- Caddy → api / gateway / web / docs
- api → Postgres, gateway, public **HTTPS (443)**
- gateway → Postgres, public HTTPS
- migrate / backup → Postgres
- backup → public HTTPS (R2 / S3)

Public egress **excludes**:

- `10.0.0.0/8`, `172.16.0.0/12`, `192.168.0.0/16` (RFC1918 LAN)
- `169.254.0.0/16` (link-local / cloud metadata)
- `100.64.0.0/10` (Tailscale CGNAT)

In-cluster Service traffic stays allowed by pod selectors (k3s pod/service CIDRs sit inside `10.0.0.0/8`, so they must not use the public ipBlock rule).

Implications:

- A managed Postgres on a **public** hostname works if you add an egress rule for that endpoint. A database on the LAN (`10.x`, `192.168.x`) is blocked until you add an explicit allow.
- SMTP (`587`) and plain HTTP upstreams are blocked. Add a narrow egress rule if you enable them.
- Upstream MCP / OAuth must be reachable on HTTPS 443.

## Nightly backups

[`backup-cronjob.yaml`](backup-cronjob.yaml) is a **suspended** template. It `pg_dump`s, encrypts with OpenSSL AES-256-CBC (PBKDF2), and uploads to S3-compatible storage such as Cloudflare R2.

1. Fill `jackline-backup` in the example Secret (`CHANGE_ME` values, R2 endpoint `https://CHANGE_ME.r2.cloudflarestorage.com`).
2. Apply the Secret.
3. Unsuspend:

```bash
kubectl -n jackline patch cronjob jackline-pg-backup -p '{"spec":{"suspend":false}}'
```

Keep `BACKUP_ENCRYPTION_PASSPHRASE` off-cluster. Decrypt with the `openssl enc -d` line in the CronJob comment.

## Image pins

```yaml
# deploy/k8s/kustomization.yaml
images:
  - name: ghcr.io/kvpendergast/jackline-api
    newTag: sha-abcdef0
```

While GHCR packages are private, create an imagePullSecret and attach it to the ServiceAccount, or make the packages public.

## Verify locally (no cluster)

```bash
kubectl kustomize deploy/k8s >/tmp/jackline-k8s.yaml
```
