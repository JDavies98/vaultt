// Builds the Microsoft Store package (MSIX) from dist/win-unpacked. Copy the values for store.json from
// Partner Center > the app > Product management > Product identity. The Store signs the package itself.
// Needs makemsix (github.com/microsoft/msix-packaging, MSIX_PACK=on) in MAKEMSIX, or makeappx on Windows.
const fs = require('fs'), path = require('path'), { execFileSync } = require('child_process'), root = path.join(__dirname, '..'), out = path.join(root, 'dist/msix'), s = require('./store.json');
const ver = require('../package.json').version + '.0', x = t => String(t).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
fs.rmSync(out, { recursive: true, force: true }); fs.cpSync(path.join(root, 'dist/win-unpacked'), out, { recursive: true }); fs.cpSync(path.join(__dirname, 'assets'), path.join(out, 'assets'), { recursive: true });
fs.writeFileSync(path.join(out, 'AppxManifest.xml'), `<?xml version="1.0" encoding="utf-8"?>
<Package xmlns="http://schemas.microsoft.com/appx/manifest/foundation/windows10" xmlns:uap="http://schemas.microsoft.com/appx/manifest/uap/windows10" xmlns:rescap="http://schemas.microsoft.com/appx/manifest/foundation/windows10/restrictedcapabilities" IgnorableNamespaces="uap rescap">
  <Identity Name="${x(s.identityName)}" ProcessorArchitecture="x64" Publisher="${x(s.publisher)}" Version="${ver}" />
  <Properties>
    <DisplayName>${x(s.displayName)}</DisplayName>
    <PublisherDisplayName>${x(s.publisherDisplayName)}</PublisherDisplayName>
    <Description>A TV and media player for your own playlists</Description>
    <Logo>assets\\StoreLogo.png</Logo>
  </Properties>
  <Resources><Resource Language="en-GB" /><Resource Language="en-US" /></Resources>
  <Dependencies><TargetDeviceFamily Name="Windows.Desktop" MinVersion="10.0.17763.0" MaxVersionTested="10.0.26100.0" /></Dependencies>
  <Capabilities><Capability Name="internetClient" /><Capability Name="privateNetworkClientServer" /><rescap:Capability Name="runFullTrust" /></Capabilities>
  <Applications>
    <Application Id="Vaultt" Executable="Vaultt.exe" EntryPoint="Windows.FullTrustApplication">
      <uap:VisualElements DisplayName="${x(s.displayName)}" Description="A TV and media player for your own playlists" BackgroundColor="#000000" Square150x150Logo="assets\\Square150x150Logo.png" Square44x44Logo="assets\\Square44x44Logo.png">
        <uap:DefaultTile Wide310x150Logo="assets\\Wide310x150Logo.png" Square71x71Logo="assets\\Square71x71Logo.png" Square310x310Logo="assets\\Square310x310Logo.png" ShortName="${x(s.displayName)}" />
      </uap:VisualElements>
    </Application>
  </Applications>
</Package>
`);
const pkg = path.join(root, 'dist', `Vaultt-Store-${ver}.msix`); fs.rmSync(pkg, { force: true });
if (process.env.MAKEMSIX) execFileSync(process.env.MAKEMSIX, ['pack', '-d', out, '-p', pkg], { stdio: 'inherit' }); else execFileSync('makeappx', ['pack', '/d', out, '/p', pkg, '/o'], { stdio: 'inherit' });
console.log(pkg); if (/REPLACE/.test(JSON.stringify(s))) console.log('store.json still has placeholder values: this package is for testing only');
