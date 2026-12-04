// Builds dist/CafeClient.exe: one portable Windows program that is the customer-PC client.
//   npm run build:client      (needs internet the first time; takes a few minutes)
const fs = require('fs'), path = require('path'), { spawnSync } = require('child_process');
const linux = process.argv.includes('--linux');
const root = path.join(__dirname, '..'), work = path.join(root, 'build-client'), out = path.join(root, 'dist');
fs.rmSync(work, { recursive: true, force: true }); fs.mkdirSync(work, { recursive: true });
fs.cpSync(path.join(root, 'client'), path.join(work, 'client'), { recursive: true, filter: (s) => !/config\.json$|ca\.pem$/.test(s) });
fs.cpSync(path.join(root, 'build-assets'), path.join(work, 'build-assets'), { recursive: true });
// Electron's own exe keeps its default icon unless we replace it (electron-builder needs Wine for that on Linux), so do it in pure JS.
fs.writeFileSync(path.join(work, 'afterPack.js'), `const fs = require('fs'), path = require('path');
exports.default = async (ctx) => {
  if (ctx.electronPlatformName !== 'win32') return;
  const R = require('resedit'), exe = path.join(ctx.appOutDir, ctx.packager.appInfo.productFilename + '.exe');
  const nt = R.NtExecutable.from(fs.readFileSync(exe)), res = R.NtExecutableResource.from(nt);
  const ico = R.Data.IconFile.from(fs.readFileSync(path.join(__dirname, 'build-assets', 'icon.ico')));
  const g = R.Resource.IconGroupEntry.fromEntries(res.entries)[0];
  R.Resource.IconGroupEntry.replaceIconsForResource(res.entries, g ? g.id : 1, g ? g.lang : 1033, ico.icons.map((i) => i.data));
  res.outputResource(nt); fs.writeFileSync(exe, Buffer.from(nt.generate()));
  console.log('  • icon replaced in ' + exe);
};
`);
fs.writeFileSync(path.join(work, 'package.json'), JSON.stringify({
  name: 'cafe-client', version: require('../package.json').version, main: 'client/main.js', description: 'Cafe Manager customer PC client',
  dependencies: { 'socket.io-client': '^4.8.0' }, devDependencies: { electron: '33.4.11', 'electron-builder': '25.1.8', resedit: '1.7.2' },
  build: { afterPack: './afterPack.js', appId: 'local.cafe.client', productName: 'CafeClient', files: ['client/**/*', 'build-assets/**/*', 'package.json'], directories: { output: '../dist' }, publish: [{ provider: 'generic', url: 'http://localhost/' }],
    win: { icon: 'build-assets/icon.ico', target: 'portable', signAndEditExecutable: false }, portable: { artifactName: 'CafeClient.exe' },
    linux: { icon: 'build-assets/icon.png', target: 'AppImage', category: 'Utility', artifactName: 'CafeClient.AppImage' } }
}, null, 2));
const run = (args) => { const r = spawnSync(process.platform === 'win32' ? 'npx.cmd' : 'npx', args, { cwd: work, stdio: 'inherit', shell: process.platform === 'win32' }); if (r.status) process.exit(r.status); };
const inst = spawnSync(process.platform === 'win32' ? 'npm.cmd' : 'npm', ['install', '--no-audit', '--no-fund'], { cwd: work, stdio: 'inherit', shell: process.platform === 'win32' });
if (inst.status) process.exit(inst.status);
run(['electron-builder', linux ? '--linux' : '--win', linux ? 'AppImage' : 'portable', '--publish', 'never']);
fs.rmSync(work, { recursive: true, force: true });
const f = linux ? 'CafeClient.AppImage' : 'CafeClient.exe';
console.log('\nDone: ' + path.join(out, f) + '\nPut it on the customer PC with config.json and ca.pem next to it (run ' + (linux ? 'Setup-Client.sh' : 'Setup-Client.bat') + ' there to create them).');
