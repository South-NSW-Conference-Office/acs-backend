// True only for a 24-hex-character id (a string or an ObjectId). Use this, not
// mongoose's ObjectId.isValid, which also accepts any 12-character string: the
// role name 'church_admin' passed as an id (6c9e95e).
const isObjectIdHex = (value) => /^[0-9a-fA-F]{24}$/.test(String(value));

module.exports = { isObjectIdHex };
