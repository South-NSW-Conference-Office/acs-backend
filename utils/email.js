const { normalizeEmail } = require('validator');

// The one place that decides what an email address is.
//
// Until 2026-12-14 sign-in, register and forgot-password ran express-validator's
// normalizeEmail(), which strips Gmail dots and +tags, while POST /api/users stored
// the address as typed and the rate limiters keyed on it lower-cased. So an admin
// created as first.last@gmail.com could never sign in, and victim+1@, victim+2@ ...
// skipped the reset limit while each mailed the same person.

// The form an address is stored and looked up in: trimmed, lower case, nothing
// else. Dots and +tags stay: for most mail providers they are different mailboxes.
// models/User.js stores every address through this.
const storedEmail = (raw) => String(raw ?? '').trim().toLowerCase();

// One bucket per mailbox, for rate-limit keys: Gmail dots, +tags and googlemail.com
// all count against the same person.
const emailBucket = (raw) => normalizeEmail(storedEmail(raw)) || storedEmail(raw);

// The filter that finds an account by its email: the stored form, or the stripped
// form that register stored before 2026-12-14 (no migration has rewritten those).
const emailLookup = (raw) => ({ $in: [...new Set([storedEmail(raw), emailBucket(raw)])] });

module.exports = { storedEmail, emailBucket, emailLookup };
