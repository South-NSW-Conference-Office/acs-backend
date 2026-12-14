// A link someone typed, which a page puts in an href or src: http(s) only. A
// service's contactInfo.website held "javascript:fetch(...)", and the public site
// served it as a link that ran script for whoever clicked it. Browsers ignore case
// in a scheme and drop tabs and newlines inside it, so "JaVaScRiPt:" and
// "java\tscript:" are the same attack: the value must start with http:// or
// https:// and hold no space or control character anywhere.
const WEB_SCHEME = /^https?:\/\//i;

const hasSpaceOrControl = (value) =>
  [...value].some(
    (c) => c <= ' ' || (c >= '\x7f' && c <= '\x9f') || /\s/.test(c)
  );

function isWebUrl(value) {
  if (value === null || value === undefined || value === '') return true;
  if (
    typeof value !== 'string' ||
    !WEB_SCHEME.test(value) ||
    hasSpaceOrControl(value)
  ) {
    return false;
  }
  try {
    new URL(value);
    return true;
  } catch {
    return false;
  }
}

// An address typed without a scheme ("www.pantry.org") gets https://, as the
// admin forms already do for churches, so a missing scheme is not refused.
// Anything that names a scheme keeps it, so "javascript:..." is still refused.
const NAMES_A_SCHEME = /^[a-z][a-z0-9+.-]*:/i;
const withScheme = (value) => {
  if (typeof value !== 'string') return value;
  const trimmed = value.trim();
  return /^[a-z0-9]/i.test(trimmed) && !NAMES_A_SCHEME.test(trimmed)
    ? `https://${trimmed}`
    : trimmed;
};

// Schema options for a URL path. Trimmed first, so a pasted space is not refused.
const webUrl = (options = {}) => ({
  type: String,
  set: withScheme,
  ...options,
  validate: {
    validator: isWebUrl,
    message: (props) => `${props.path} must be an http:// or https:// address`,
  },
});

module.exports = { isWebUrl, webUrl };
