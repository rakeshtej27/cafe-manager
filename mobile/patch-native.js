// Run after `cap add android` / `cap add ios`: lets the app talk to a LAN server over http, or https with a certificate you installed on the phone.
const fs = require('fs'), path = require('path');
const a = path.join(__dirname, 'android', 'app', 'src', 'main');
if (fs.existsSync(a)) {
  fs.mkdirSync(path.join(a, 'res', 'xml'), { recursive: true });
  fs.writeFileSync(path.join(a, 'res', 'xml', 'network_security_config.xml'),
    '<?xml version="1.0" encoding="utf-8"?>\n<network-security-config>\n  <base-config cleartextTrafficPermitted="true">\n    <trust-anchors><certificates src="system"/><certificates src="user"/></trust-anchors>\n  </base-config>\n</network-security-config>\n');
  const mf = path.join(a, 'AndroidManifest.xml'); let x = fs.readFileSync(mf, 'utf8');
  if (!x.includes('networkSecurityConfig')) x = x.replace('<application', '<application android:networkSecurityConfig="@xml/network_security_config" android:usesCleartextTraffic="true"');
  fs.writeFileSync(mf, x); console.log('Android patched');
}
const i = path.join(__dirname, 'ios', 'App', 'App', 'Info.plist');
if (fs.existsSync(i)) {
  let x = fs.readFileSync(i, 'utf8');
  if (!x.includes('NSAllowsArbitraryLoads')) x = x.replace('</dict>\n</plist>', '\t<key>NSAppTransportSecurity</key>\n\t<dict><key>NSAllowsArbitraryLoads</key><true/></dict>\n</dict>\n</plist>');
  fs.writeFileSync(i, x); console.log('iOS patched');
}
