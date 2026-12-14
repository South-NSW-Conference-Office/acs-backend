# acs-backend: rules for every bot and developer

The Adventist Community Services API. Express and Mongoose, plain CommonJS JavaScript, no build step.

## Branch flow

- Branch from `staging` in your own worktree and open the PR into `staging`. Merge your own PR
  when `Guards` and `CI tests` are green and nothing is running on `staging`
  (`gh run list --branch staging --status in_progress`). Every merge redeploys the staging API.
- `main` is production. `.github/workflows/release.yml` releases it on weekdays at 12:30 and
  17:30 Sydney: it opens one `release/auto-*` PR from the newest green `staging` commit, and
  GitHub merges it when `Guards` and `CI tests` pass. A failed release opens a "Release is
  blocked" issue; fix it on `staging`. Never push to `main` or merge into it yourself.
- Since 2026-12-11. Before that, PRs went straight into `main` and `staging` fell three months
  behind. If `staging` ever lacks a commit that is on `main`, merge `main` into `staging` first
  (a merge commit, never a force push).

## Rules

1. Every bug fix ships with a lint rule that would have caught it, in the same PR
   (`lint/BUG-RULES.md`, "Adding a rule"). If no static rule can catch it, say so in the PR and
   add a regression test instead: a jest test in `__tests__/` that fails on the old code.
2. Before shipping, run `npm run guards` and `npm test`. Both must pass.
3. Hits that existed when a rule landed are listed in `eslint-suppressions.json`. A new hit fails.
   Fix it. Never add it to the list.
4. Tests are jest files in `__tests__/`. They need no database and no network.

## Checks

`npm run guards` runs every static check below. CI runs the same command on every PR.

| Rule                                                                                                                                             | Enforced by                                                             |
| ------------------------------------------------------------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------- |
| Each fixed bug stays fixed (register: `lint/BUG-RULES.md`)                                                                                       | `npm run lint`                                                          |
| An undefined name is an error, not a warning                                                                                                     | `no-undef`                                                              |
| Nothing reads the removed User `organizations` field. Use `authorizationService.isSuperAdmin(user)` and the assignment arrays                    | `acs/no-user-organizations`                                             |
| Tell an id from a name with `isObjectIdHex` (`utils/objectId.js`), never `ObjectId.isValid`                                                      | `acs/no-objectid-isvalid`                                               |
| A route that reads `req.userPermissions` runs `authorize()` first                                                                                | `acs/authorize-before-user-permissions`                                 |
| Express error handlers take `(err, req, res, next)`                                                                                              | `acs/error-handler-has-four-params`                                     |
| `select()` and `populate()` name paths that are in the model schema                                                                              | `acs/mongoose-paths`                                                    |
| Decide super admin with `authorizationService.isSuperAdmin(user)`, never the flag, a role name or hierarchy level 0 (union_admin is level 0 too) | `acs/super-admin-via-service`, `superAdminGate.test.js`                 |
| Authorization reads union/conference/church assignments through `authorizationService.liveOrgAssignments(user)`, so an expired grant counts nowhere | `acs/org-assignments-via-service`, `expiredAssignment.test.js` |
| `authorizeHierarchical` finds its target in the route path; creates check the parent named in the body; admin lists show only the caller's branch | `acs/hierarchical-auth-reads-param`, `createAndListScope.test.js` |
| The team or service in the URL decides what is authorized, never a header (`X-Team-Id`, `X-Organization-Id`, ...) or a body field the caller sets | `acs/no-context-header`, `teamFromUrl.test.js` |
| Events and volunteer opportunities are read and changed by whoever may edit their service: `canManageServiceItems` | `adminEventsScope.test.js`, `volunteerOpportunityScope.test.js` |
| A record lets go of an image with `storageService.releaseImage(key, record._id)`; only the media library deletes its files outright; the body never sets a storage key | `acs/release-owned-images`, `releaseImage.test.js`, `storageKeysNotFromBody.test.js` |
| A media file named in a request goes on a record only through `findUsableMedia` (the caller's own, any for a super admin) | `acs/media-usable-by-caller`, `mediaAccess.test.js` |
| Only an active team membership counts; only a team's managers assign to it, never above their own role; a team role adds only reads outside its team | `teamRoleScope.test.js` |
| A team's members are its active rows: filter them with `activeMembersOf(teamId, role)` or one `$elemMatch`, never dotted `teamAssignments.*` keys; team roles come from `utils/teamRoles.js` | `acs/team-row-elem-match`, `acs/team-roles-one-list`, `teamMembersActiveOnly.test.js` |
| A call on a model or the authorization services names a member it has | `acs/member-exists` |
| A system-wide catalogue (team types, service types, permissions, site pages, testimonies) is never written on a branch-scoped permission; site pages change only for a super admin or through a union or conference assignment | `acs/catalogue-write-not-branch-scoped`, `sitePagesWriters.test.js` |
| Putting a user in a team asks `authorizationService.canAddToTeam`; a user with no role is only for the admin who left them so (`unassignedBy`); `GET /api/users` lists exactly whom `GET /api/users/:id` shows | `acs/team-row-needs-can-add-to-team`, `userAuthority.test.js`, `userListMatchesRead.test.js` |
| Sign-in and the super-admin gate (`authenticateToken`, `requireSuperAdmin`) live in `middleware/auth.js` only                                    | `acs/auth-middleware-from-auth-js`, `appLoads.test.js`                  |
| A token or password goes in the request body, never in a route path or query string | `acs/secret-not-in-url` |
| Request and error logs name the route pattern (`routeOf(req)`, `utils/requestRoute.js`), never the URL | `acs/log-route-not-url` |
| An email has one stored form (trimmed, lowercased, by the User model); look it up with `emailLookup` and key limits with `emailBucket` (`utils/email.js`), never `normalizeEmail` | `acs/email-one-form` |
| Sign-in and forgot-password answer the same, at the same moment, for any email; guessing is limited by the rate limiter alone, never an account lock | `signinOneAnswer.test.js`, `signinLimits.test.js`, `forgotPasswordAnswersFirst.test.js` |
| Every endpoint that sends mail without sign-in has a rate limit | `contactLimits.test.js`, `rateLimitersRun.test.js` |
| Failed sign-ins, limiter refusals and password resets leave a WARN line and an audit entry with the email and `req.ip` (`recordSecurityEvent`) | `authEventsLogged.test.js` |
| `.gitignore` never hides tests                                                                                                                   | `checks.mjs tests-tracked`                                              |
| The next merge never cancels a running deploy                                                                                                    | `checks.mjs deploy-never-cancels`                                       |
| Workflows that can run on morpheus hold no secrets (in any syntax), credential variables, deploy environment or write access                      | `checks.mjs ci-runner-safe`                                             |
| A job that publishes or deploys production runs only from `main` | `checks.mjs production-from-main` |
| Third-party actions are pinned to a commit, with the tag in a comment | `checks.mjs actions-pinned` |
| A Dockerfile copies `package-lock.json` and installs with `npm ci` | `checks.mjs dockerfile-uses-lock` |
| No tracked file holds a database or mail password; read addresses from the environment | `checks.mjs no-inline-passwords` |
| The release bot merges only a release PR it opened, from this repo, whose head is on `staging` | `lint/release-to-main.test.mjs` |
| Every rule and check fails on its bug                                                                                                            | `npm run test:guards`                                                   |
| Prettier formatting                                                                                                                              | Nothing yet. `format:check` fails on old files, see `lint/BUG-RULES.md` |

## CI

- **Guards** (`.github/workflows/guards.yml`) runs `npm run guards` on every PR into `staging` or
  `main`, drafts included.
- **CI tests** (`.github/workflows/test.yml`) runs `npm test` on every PR, after every merge into
  `staging` or `main`, and by hand. Its last job, `CI tests`, always reports, so make it the
  required check. On a draft PR it fails with "Not tested yet". Run `gh pr ready` and the tests run once.
- Both run on morpheus while the repository variable `CI_RUNNER` is set (for example
  `["self-hosted","morpheus-ci"]`), and on GitHub's machines when it is not set. They run PR code,
  so they never use secrets or write access.
- A failed `CI tests` run after a merge opens a "<branch> is red" issue (`red-alert.yml`). Fix it
  before you merge anything else.
- Deploys (`docker-deploy.yml` for `main`, `docker-deploy-staging.yml` for `staging`) queue. They
  never cancel each other.
- The repository variable `ACS_PRODUCTION_HOST` (`morpheus`, `both` or `gcp`) picks where `main`
  releases go. Production on Google: `deploy/gcp/README.md`.
