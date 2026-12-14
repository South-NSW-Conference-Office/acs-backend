# Attack scripts

Each script boots the real `app.js` on a throwaway in-memory MongoDB (mongodb-memory-server),
stubs the mail transport, and tries one attack from the 2026-12-11 auth review. It prints
`[VULNERABLE]` or `[ok]` per check and exits 1 when a hole reproduces.

```
npm run test:attacks                       # every script
node security/attacks/run-all.js 03 12     # only scripts whose names start so
node security/attacks/03-nosql-injection-set-password.js
```

Not part of `npm test`: jest tests use no database. `18-legit-admins-keep-their-powers.js` is the
other way round: each check is a normal admin task that must keep working. So are `20-` and
`36-` to `38-`: admin tasks that answered 500, or listed, counted or offered the wrong things.

`39-` to `44-` come from the 2026-12-14 OWASP review: an invitation token in the request log,
the sign-in lock, Gmail spellings of one email, forgot-password timing, the contact forms, and
sign-in events that left no trace. `40-`, `43-` and `44-` set `trust proxy` to true in their own
process, so each request can come from the address its `X-Forwarded-For` names.

The review's `15-public-site-logout-keeps-token-alive.js` is not here. It exercises the public
site's and the admin panel's source, which live in other repositories.
