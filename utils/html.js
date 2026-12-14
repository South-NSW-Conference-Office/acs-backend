// Builds the HTML of a mail. Every value put in is escaped, so a name like
// "</p><a href=...>" arrives as text: an admin's name went into ACS invitations as
// markup. raw() is for a fixed fragment of our own markup, never anything a person
// typed (acs/html-mail-escaped checks both).
const RAW = Symbol('raw html');
const ESCAPES = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };

const escapeHtml = (value) => String(value ?? '').replace(/[&<>"']/g, (c) => ESCAPES[c]);

const raw = (markup) => ({ [RAW]: markup });

function html(strings, ...values) {
  let out = strings[0];
  values.forEach((value, i) => {
    out += (value?.[RAW] ?? escapeHtml(value)) + strings[i + 1];
  });
  return out;
}

module.exports = { html, raw };
