# Bug rules: every fixed bug becomes a check

Each rule here stops a bug we already shipped and fixed. `npm run guards` runs them, and the
Guards workflow runs the same command on every PR.

**Fixing a bug? Add its rule in the same PR.** See "Adding a rule" below.

## How it fits together

| Piece                          | What it does                                                                                                                                  |
| ------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------- |
| `lint/rules.mjs`               | The ESLint rules, plugin name `acs`. Plain JS. `acs/mongoose-paths` loads `models/*.js` to read the schemas. It never connects to a database. |
| `lint/rules.test.mjs`          | Each rule fails on its before-fix code and passes on its after-fix code.                                                                      |
| `lint/checks.mjs`              | Checks ESLint can't express: `.gitignore` and the workflow files. `node lint/checks.mjs [name...]`.                                           |
| `lint/checks.test.mjs`         | Each check fails on a temp folder that has its bug and passes on one that doesn't.                                                            |
| `eslint.config.mjs`            | Turns the rules on for every `.js` file. A helper that must use a flagged pattern gets the rule turned off here.                              |
| `eslint-suppressions.json`     | Hits that existed when a rule landed. They are allowed. A new hit fails.                                                                      |
| `npm run guards`               | `npm run lint`, then `npm run test:guards` (both self-tests), then `npm run check`.                                                           |
| `.github/workflows/guards.yml` | Runs `npm run guards` on every PR into `staging` or `main`, drafts included.                                                                  |
| `.github/workflows/test.yml`   | Runs `npm test` (jest) on PRs, after merges and by hand. The backend has no build step.                                                       |

Prettier is not part of the guards or CI. `npm run format:check` fails on 15 files in a Linux
checkout, and on many more in a Windows checkout, where git writes CRLF line endings. So
`npm run build` and `npm run validate` fail too. Fix that in its own PR before adding it.

## The register

| Rule                                         | Bug it stops                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  | Fix commit(s)                                                          |
| -------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------- |
| `no-undef` (core ESLint, raised to error)    | `permission is not defined` made every service edit by a non-super-admin return 500. ESLint warned, but nothing ran it.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       | 3ae9066                                                                |
| `acs/no-user-organizations`                  | `organizations` was removed from the User schema. Super-admin checks read undefined and quietly failed, resend-verification and the super-admin user page returned 500, and `populate('organizations.*')` threw. Role Limits showed 0 users for every role, `GET /api/users/:userId/roles` answered with nothing, the super-admin delete guard never fired, and Volunteer Opportunities showed nothing to anyone but a super admin. Flags `.organizations` on `user`, `req.user` or a name ending in `User`, and `organizations.*` paths in `populate()`, `select()` or a query key. Use `authorizationService.isSuperAdmin(user)` and the assignment arrays. | fc378f6, aa2ecb6, 21dc36e, 81cdf62, 6284d4b, e54b278, e039cfe, cdbaa6a |
| `acs/no-objectid-isvalid`                    | Creating a user with the role `church_admin` returned 400 "Invalid role specified". `ObjectId.isValid` accepts any 12-character string, so the role name was looked up as an id. Nine routes used it to reject a malformed `:id`, so a 12-character word reached the database. Use `isObjectIdHex` from `utils/objectId.js`.                                                                                                                                                                                                                                                                                                                                  | 6c9e95e, cc20378                                                       |
| `acs/authorize-before-user-permissions`      | Resending an invitation always returned 500. The route read `req.userPermissions`, which only `authorize()` sets, and the route did not run it. Flags a `router.<verb>(path, ...)` handler that reads `req.userPermissions` with no `authorize*()` call before it.                                                                                                                                                                                                                                                                                                                                                                                            | c18349d                                                                |
| `acs/error-handler-has-four-params`          | The global error handler had 3 parameters, so Express treated it as normal middleware and errors never reached it. Flags a function passed to `.use()`, or exported, whose first parameter is `err` or `error` and that has fewer than 4.                                                                                                                                                                                                                                                                                                                                                                                                                     | 3a1f3bc, eee2748                                                       |
| `acs/mongoose-paths`                         | The public teams endpoint selected and populated fields the Team schema does not have, so cover images and members came back empty. Later: creator names populated as `firstName lastName` (User has `name`), VolunteerRole and Story populated `organization` and `teamId` (both missing, so mongoose threw), and Team `type` and Church `address` were selected. Checks string paths in `Model.find(...).select()` and `.populate()`, in `doc.populate()` on a document loaded by `new Model()` or a single-document query, in nested `populate: { path }`, and the fields selected on each populated ref, against the loaded schema.                       | 6b9dd0f, 77cfda5, 2a4d16c, 7663391, 7a5ebe6, c4c5f8e, 290743f          |
| `checks.mjs tests-tracked`                   | `.gitignore` listed `__tests__/` and `*.test.js`, so no test reached git or CI, and jest's `setupFiles` pointed at a file that was never committed.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           | 8895d09                                                                |
| `checks.mjs deploy-never-cancels`            | `docker-deploy.yml` and `docker-deploy-staging.yml` had `cancel-in-progress: true`, so a second merge cancelled a running deploy halfway.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     | pending (claude/guards-ci)                                             |
| `checks.mjs ci-runner-safe`                  | `guards.yml` and `test.yml` run PR code on morpheus when the `CI_RUNNER` variable is set. They must not use a secret other than `GITHUB_TOKEN`, a deploy environment, write access, `pull_request_target` or the npm cache. No other workflow may name the CI runner. Copied from login-adventistbot's `self-hosted-runner` check.                                                                                                                                                                                                                                                                                                                            | pending (claude/guards-ci)                                             |
| CI's own `npm ci` (`guards.yml`, `test.yml`) | The lock file is written by npm 11 (the Dockerfile installs npm 11, 2e131ba). The first Guards and CI tests runs used Node 22's npm 10, which rejected the lock ("Missing: gcp-metadata"). Both workflows now install npm 11 first, like the Dockerfile.                                                                                                                                                                                                                                                                                                                                                                                                      | this branch                                                            |
| `.gitignore` lists `pnpm-lock.yaml`          | A pnpm lock was committed before `.gitignore` listed it and drifted from `package-lock.json`, which Docker and CI install from. Deleted; `.gitignore` keeps it out.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           | 4608954                                                                |

## Regression tests instead

These bugs were in authorization logic, seed data or mail settings, which no static rule can see.
Each has a jest test in `__tests__/` that fails on the old code.

For a route test, `__tests__/helpers/fakeModel.js` stands in for a mongoose model over an
in-memory array. Filters run through sift, the matcher mongoose ships, so the route's real query
decides what comes back, and a filter on a missing path matches what MongoDB would match.

| Bug a person saw                                                                                     | Test                                  | Fix commit |
| ---------------------------------------------------------------------------------------------------- | ------------------------------------- | ---------- |
| A church admin could not manage the teams in their church unless they were a member of the team.     | `authorizeWithTeam.test.js`           | 2da5144    |
| Church admins could not view or edit services in their own church.                                   | `canManageService.test.js`            | a824107    |
| Admins could not add teams, because the create level was compared the wrong way.                     | `authorizeHierarchicalCreate.test.js` | 010c068    |
| Creating a team or service was checked against the parent, as if the admin were creating a church.   | `createUnder.test.js`                 | af2eee4    |
| Same-level admins could not manage their own level, and the requested action was dropped.            | `hierarchicalAuthService.test.js`     | 8895d09    |
| Team leaders and service coordinators could not add images to what they could edit.                  | `adminCapabilityMatrix.test.js`       | d865f7c    |
| Opening the Media Gallery returned 403 for every admin except a super admin.                         | `checkPermissionManage.test.js`       | 826f681    |
| A request from an unlisted origin came back as "500 Internal server error".                          | `corsRefusal.test.js`                 | 54ce022    |
| A failed invitation email still said "User created successfully".                                    | `invitationFailureReported.test.js`   | 8d56fca    |
| The create-user response showed the raw mail server error.                                           | `invitationErrorNotLeaked.test.js`    | ac873b2    |
| Replacing a banner deleted an image that the media library still listed.                             | `releaseImage.test.js`                | 197ee57    |
| Public enquiries could only go to the sending mailbox.                                               | `contactRecipient.test.js`            | 8ab823f    |
| Assigning a further super administrator was refused at 5 of 5.                                       | `superAdminQuota.test.js`             | c952286    |
| Every API crash exited without a log line: `errorHandler.js` exited before index.js could log.       | `crashIsLogged.test.js`               | 332bf4e    |
| Settings > Role Limits showed 0 users for every role and accepted any limit.                         | `roleLimitsCount.test.js`             | e54b278    |
| An admin who could reach a super admin's account could delete it. The user roles endpoint was empty. | `userRolesAndDeleteGuard.test.js`     | e039cfe    |
| A church admin saw no volunteer opportunities and could not create, edit or delete one.              | `volunteerOpportunityScope.test.js`   | cdbaa6a    |
| The admin story list answered 500, and its scoping would have shown every church's stories.          | `adminStoriesScope.test.js`           | 2a4d16c    |

## Adding a rule

Do this with every bug fix.

1. Write the rule in `lint/rules.mjs`. Put the fix commit in `docs.url` and name the right helper in the message.
2. Add it to the `rules` map in `plugin`. `ruleConfig` turns it on as an error.
3. If the fix created a helper, turn the rule off for the helper's file in `eslint.config.mjs`.
4. Add before-fix (invalid) and after-fix (valid) cases to `lint/rules.test.mjs`.
5. Run `npm run lint`. If old code still has the pattern, fix it, or run `npx eslint . --suppress-rule acs/<rule>` and read every hit it adds to `eslint-suppressions.json`.
6. Add a row to the register above.
7. Run `npm run guards` and `npm test`.

For a check ESLint can't express, add an entry to `CHECKS` in `lint/checks.mjs` and a failing and a passing temp folder to `lint/checks.test.mjs`.

If no static rule can catch the bug, say so in the PR, add a jest test that fails on the old code, and add a row to "Regression tests instead".

## Old hits

`eslint-suppressions.json` lists the hits that existed when each rule landed. When the rules
landed there were 13 for `acs/no-user-organizations`, 12 for `acs/no-objectid-isvalid`, 2 for
`acs/error-handler-has-four-params` and 43 for `acs/mongoose-paths`. All of them are fixed or
deleted, so the list is empty (`{}`). Keep it that way: fix a new hit, never add it to the list.
When you fix a suppressed hit in a future rule, run `npx eslint . --prune-suppressions` so the
count goes down.

The rules cannot see two shapes:

- `this.find(...).populate(...)` inside a schema static (`models/*.js`), because `this` has no
  known model. Check those by hand.
- `doc.populate(...)` when `doc` came from a function call or was reassigned.
