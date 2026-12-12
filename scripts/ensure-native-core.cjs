const fs = require('node:fs');
const path = require('node:path');
const { Arch } = require('builder-util');

module.exports = ({ packager, electronPlatformName, arch }) => {
  const resources = path.join(packager.projectDir, 'native', '.core-resources');
  const stampPath = path.join(resources, 'target.json');
  const revision = fs.readFileSync(path.join(packager.projectDir, 'native', 'core-revision.txt'), 'utf8').trim();
  if (fs.existsSync(stampPath)) {
    const target = JSON.parse(fs.readFileSync(stampPath, 'utf8'));
    const required = ['at_napi.node', 'COPYING', 'SOURCE.txt', 'archivetune-core-source.tar.gz'];
    if (target.platform === electronPlatformName && target.arch === Arch[arch] && target.revision === revision &&
        required.every(file => fs.existsSync(path.join(resources, file)))) return;
  }
  throw new Error(`Native ArchiveTune core is missing for ${electronPlatformName}/${Arch[arch]}. Run npm run build:native-core on that platform and architecture before packaging.`);
};
