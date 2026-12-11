# ACS production on Google Cloud

The ACS production API is moving from morpheus to the Google Cloud VMs that
already run the portal (login-adventistbot `deploy/gcp/`):

| Machine | Job | Address |
|---|---|---|
| `adventist-apps-backend` | ACS container `acs-backend`, beside the portal | Tailscale `100.107.227.13`, private `10.152.0.2` |
| `adventist-apps-db` | MongoDB 9, database `adventistcommunityservices` | private `10.152.0.3` only, TLS required |

Both are in project `adventist-apps`, zone `australia-southeast1-b`. SSH goes
through Google IAP (`/gcpbackend`, `/gcpdb`). ACS staging stays on morpheus.

```
api.communityservices.org.au
  -> snswserver acs-api-proxy (nginx, /etc/site-pull/acs-api-proxy/)
  -> over Tailscale: 100.107.227.13:5000  (since 2026-12-11; before that morpheus 100.87.6.30:5000)
  -> acs-backend container
  -> adventist-apps-db 10.152.0.3:27017, TLS, user acs_app
```

## Files

| In git | On the backend VM |
|---|---|
| `docker-compose.yml` | `/opt/acs-backend/docker-compose.yml` |
| `acs-release` | `/usr/local/sbin/acs-release` (root) |
| `acs-deploy-gate` | `/usr/local/sbin/acs-deploy-gate`, forced command for the `acs-deploy` user's CI key |
| `install.sh` | sets up the files above, the `acs-deploy` user and `/etc/sudoers.d/acs-deploy`. Re-runnable. Never writes `.env.backend`, `.env` or keys |
| `test-locally.sh` | not installed. Tests the gate and the release script with a fake docker. Linux only (needs `flock`) |
| not in git | `/opt/acs-backend/.env.backend` (root, 600): the app settings, see below |
| not in git | `/opt/acs-backend/.env`: one line `IMAGE_TAG=<sha>`, written only by `acs-release` |
| shared with the portal | `/etc/mongo-tls/ca.pem` (the database CA), `/opt/login-adventistbot/.docker` (read-only GHCR token) |

On the DB VM, `/root/acs-app-mongo.txt` (root, 600) holds the `acs_app`
password. `acs_app` has `readWrite` on `adventistcommunityservices` and nothing
else. The nightly local and offsite backups already cover every database there.

### Settings file

`.env.backend` is the morpheus production file
(`/home/morpheus/adventist-community-services/.env.backend`) with only the two
database lines changed:

```
MONGO_URI=mongodb://acs_app:<password>@10.152.0.3:27017/adventistcommunityservices?authSource=adventistcommunityservices&tls=true&tlsCAFile=/etc/mongo-tls/ca.pem
MONGODB_URI=<the same>
```

## How a release works

1. `docker-deploy.yml` builds `acs-backend:<7-char sha>` on `main` and pushes it to GHCR.
2. The repository variable `ACS_PRODUCTION_HOST` picks the hosts:

   | Value | morpheus job | Google job |
   |---|---|---|
   | unset, `morpheus` or anything else | runs | skipped |
   | `both` | runs | runs |
   | `gcp` | skipped | runs |

3. The Google job (environment `production`, main only) joins Tailscale as
   `tag:acs-backend-deploy` and runs `ssh acs-deploy@100.107.227.13 "release <sha>"`
   with the secret `ACS_GCP_DEPLOY_KEY`.
4. The key is forced to `acs-deploy-gate` (`restrict`: no shell, no tunnels).
   The gate accepts only `release <hex sha>` and runs
   `sudo /usr/local/sbin/acs-release <sha>`, the only sudo rule for `acs-deploy`.
5. `acs-release` pulls the image, pins `IMAGE_TAG`, recreates the container,
   and fails the job unless the container runs that image and turns healthy
   within 3 minutes. A failed pull leaves the old version pinned and running.

Manual release or rollback, on the VM:

```
sudo /usr/local/sbin/acs-release <sha>      # any sha built on main
sudo tail /var/log/acs-release.log
```

## One-time setup (by hand; no agent reads or types key values)

`R=South-NSW-Conference-Office/acs-backend`

1. Make the deploy key on your PC, outside the repo:
   `ssh-keygen -t ed25519 -N '' -C gha-acs-deploy -f ./acs_gcp_deploy_key`
2. Backend VM: copy this folder up
   (`gcloud compute scp --recurse deploy/gcp adventist-apps-backend:~/acs-gcp-deploy --project adventist-apps --zone australia-southeast1-b --tunnel-through-iap`),
   then:
   ```
   cd ~/acs-gcp-deploy && sudo bash install.sh
   echo 'restrict,command="/usr/local/sbin/acs-deploy-gate" <acs_gcp_deploy_key.pub contents>' | sudo tee /home/acs-deploy/.ssh/authorized_keys
   sudo chown acs-deploy:acs-deploy /home/acs-deploy/.ssh/authorized_keys && sudo chmod 600 /home/acs-deploy/.ssh/authorized_keys
   sudo -u acs-deploy env SSH_ORIGINAL_COMMAND="release 6677989" /usr/local/sbin/acs-deploy-gate
   ```
   The last line pins what production runs today through the gate. It ends with
   `serving ... healthy`. `sudo -u acs-deploy env SSH_ORIGINAL_COMMAND="id" /usr/local/sbin/acs-deploy-gate`
   must print `refused`.
3. Tailscale admin console:
   - `tagOwners`: add `"tag:acs-backend-deploy"` with the same owners as `tag:portal-backend-deploy`.
   - Rule: `{"action": "accept", "src": ["tag:acs-backend-deploy"], "dst": ["100.107.227.13:22"]}`.
   - Trust credentials: add a GitHub credential (or extend the portal's) with subject
     `repo:South-NSW-Conference-Office/acs-backend:environment:production` and tag
     `tag:acs-backend-deploy`. This repo uses GitHub's default subject format.
4. GitHub:
   ```
   gh api -X PUT repos/$R/environments/production -F 'deployment_branch_policy[protected_branches]=false' -F 'deployment_branch_policy[custom_branch_policies]=true'
   gh api -X POST repos/$R/environments/production/deployment-branch-policies -f name=main
   gh secret set ACS_GCP_DEPLOY_KEY --env production --repo $R < acs_gcp_deploy_key
   gh variable set GCP_BACKEND_SSH_HOST_KEY --env production --repo $R --body "ssh-ed25519 AAAA..."   # sudo cut -d' ' -f1,2 /etc/ssh/ssh_host_ed25519_key.pub on the VM
   gh variable set GCP_TAILSCALE_CLIENT_ID --env production --repo $R --body "<the credential's client id>"
   gh variable set GCP_TAILSCALE_AUDIENCE --env production --repo $R --body "<the credential's audience>"
   gh variable set ACS_PRODUCTION_HOST --repo $R --body both
   rm acs_gcp_deploy_key acs_gcp_deploy_key.pub
   ```
5. The next release to `main` runs both deploy jobs. Check `Deploy backend on the
   Google Cloud VM` succeeds and `sudo tail /var/log/acs-release.log` on the VM.

## Switch-over (done 2026-12-11; the API was down for about 50 seconds)

Kept as the record of what was done, and for a repeat (for example a new VM).

Before: the one-time setup is done and both hosts run the same sha
(`docker inspect -f '{{.Config.Image}}' acs-backend` on each).

1. Tailscale: allow snswserver to reach `100.107.227.13:5000`. Done as an `acls`
   rule `snswserver -> tag:gcp-backend:5000`, with tests (snswserver accepts it,
   promaxgb10 is denied).
   snswserver also has two guards of its own that drop container traffic to the
   tailnet. Both need `acs-api-proxy` before the proxy can use the new address:
   - `/etc/tailnet-egress-guard.conf`: the line `acs-api-proxy 100.107.227.13 5000`.
   - `/usr/local/sbin/gcp-backend-guard`: its `ALLOW` list holds
     `"acs-api-proxy 5000"` next to the portal's `"login-adventistbot-frontend 4100"`.
     Before 2026-12-11 it allowed only the portal frontend.
   Then `sudo systemctl restart tailnet-egress-guard gcp-backend-guard` and check
   `docker exec acs-api-proxy wget -q -O- http://100.107.227.13:5000/health`.
2. Backend VM: in `/opt/acs-backend/docker-compose.yml` enable the
   `100.107.227.13:5000:5000` port line, then
   `cd /opt/acs-backend && sudo docker compose up -d`. From snswserver,
   `curl -s http://100.107.227.13:5000/health` returns 200.
3. morpheus: `cd ~/adventist-community-services && docker compose stop backend`.
   Nothing writes to the morpheus database after this.
4. Copy the database again. On morpheus, `mongodump` of
   `adventistcommunityservices` (`--archive --gzip`; mongodump wants
   `tlsInsecure=true` in place of `tlsAllowInvalidCertificates=true`). On the DB VM,
   `mongorestore` as `acs_app` with `--nsInclude 'adventistcommunityservices.*' --drop`.
   Compare `countDocuments` per collection on both sides.
5. snswserver: in `/etc/site-pull/acs-api-proxy/nginx-api-proxy.conf` change the
   production `proxy_pass` to `http://100.107.227.13:5000`. Staging keeps
   `100.87.6.30:5050`. The file is bind-mounted alone, so write it in place
   (`cat new > file`; `sed -i` swaps the inode and the container keeps the old
   one), then `docker exec acs-api-proxy nginx -t && docker exec acs-api-proxy nginx -s reload`.
   `site-pull` does not reload it: it only recreates containers whose image changed.
6. Check `https://api.communityservices.org.au/health`, the public pages
   (`/api/services/public`, `/api/page-content`, `/api/public/fellowship`) and an
   admin sign-in at `https://admin.communityservices.org.au`.
7. `gh variable set ACS_PRODUCTION_HOST --repo $R --body gcp`, so releases stop
   restarting the morpheus copy. Then a PR updates `deploy/nginx-api-proxy.conf`
   and the compose port line here to match.

## Rollback

1. snswserver: set `proxy_pass` back to `http://100.87.6.30:5000` (in place, as in
   step 5), then `docker exec acs-api-proxy nginx -s reload`. The switch-over
   backups are in `/root/acs-cutover-backup-20261211-053952/`.
2. If anything was written on Google since step 3, dump it on the DB VM and
   restore it into morpheus first.
3. morpheus: `docker compose start backend`.
4. `gh variable set ACS_PRODUCTION_HOST --repo $R --body both`.
