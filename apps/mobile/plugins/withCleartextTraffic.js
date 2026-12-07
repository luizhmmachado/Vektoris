// The companion talks to the desktop bridge over ws:// (LAN or a WireGuard
// tailnet), so the release APK must allow cleartext. Debug builds already did;
// this keeps `expo prebuild` from dropping the flag in CI.
const { withAndroidManifest } = require('expo/config-plugins');

module.exports = function withCleartextTraffic(config) {
  return withAndroidManifest(config, (next) => {
    const application = next.modResults.manifest.application?.[0];
    if (application) {
      application.$['android:usesCleartextTraffic'] = 'true';
    }
    return next;
  });
};
