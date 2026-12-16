/**
 * electron-builder afterPack hook. Bundled Primer3 and aligner files keep the permissions they
 * have in the working tree, and a checkout made with a strict umask leaves them 0700/0600.
 * Installed by a .deb as root, such files cannot be read or run by anyone else, so Primer Design
 * and the aligners would fail for every normal user. Folders and executables become 0755, other
 * files 0644. Windows has no such modes, so it is skipped there.
 */
const fs = require("fs");
const path = require("path");

function normalize(target) {
  const stats = fs.lstatSync(target);
  if (stats.isSymbolicLink()) return;
  if (stats.isDirectory()) {
    fs.chmodSync(target, 0o755);
    for (const entry of fs.readdirSync(target)) normalize(path.join(target, entry));
    return;
  }
  fs.chmodSync(target, (stats.mode & 0o111) !== 0 ? 0o755 : 0o644);
}

exports.default = async function normalizeResourcePermissions(context) {
  if (context.electronPlatformName === "win32") return;
  const resources = context.electronPlatformName === "darwin"
    ? path.join(context.appOutDir, `${context.packager.appInfo.productFilename}.app`, "Contents", "Resources")
    : path.join(context.appOutDir, "resources");
  const bin = path.join(resources, "bin");
  if (fs.existsSync(bin)) normalize(bin);
};
