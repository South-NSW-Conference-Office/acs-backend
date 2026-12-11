const MediaFile = require('../models/MediaFile');
const authorizationService = require('./authorizationService');

/**
 * The media file a caller may put on a record: one they uploaded, or any for a
 * super admin, the rule GET /api/media/:id and the library list apply. The team,
 * church, conference and service banner routes took any id, so a team leader put
 * another union's library file on their own team.
 *
 * @returns {Promise<{mediaFile: object} | {status: number, message: string}>}
 */
async function findUsableMedia(user, mediaFileId) {
  const mediaFile = await MediaFile.findOne({ _id: mediaFileId, isActive: true });
  if (!mediaFile) {
    return { status: 404, message: 'Media file not found' };
  }
  if (
    !authorizationService.isSuperAdmin(user) &&
    String(mediaFile.uploadedBy) !== String(user._id)
  ) {
    return { status: 403, message: 'You can only use media files you uploaded' };
  }
  return { mediaFile };
}

module.exports = { findUsableMedia };
