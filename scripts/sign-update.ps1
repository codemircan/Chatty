#Requires -Version 7.0
param([string]$Thumbprint)
$ErrorActionPreference = 'Stop'
Set-Location "$PSScriptRoot/.."
node tests/package.mjs
if ($LASTEXITCODE) { throw 'Package verification failed' }
$config = Get-Content src-tauri/tauri.conf.json -Raw | ConvertFrom-Json
$v = $config.version
$base = 'src-tauri/target/release'
$file = "Chatty_${v}_x64-setup.exe"
$setup = "$base/bundle/nsis/$file"
if ($Thumbprint) {
    foreach ($path in "$base/chatty.exe",$setup) {
        $sig = Get-AuthenticodeSignature $path
        if ($sig.Status -ne 'Valid' -or $sig.SignerCertificate.Thumbprint -ne $Thumbprint -or !$sig.TimeStamperCertificate) {
            throw "Publisher or timestamp verification failed for $path"
        }
    }
}
$key = "$env:LOCALAPPDATA/ChattySigning/chatty.key.dpapi"
if ($env:TAURI_SIGNING_PRIVATE_KEY) { throw 'Use the local DPAPI key store, with no inherited signing key.' }
try {
    $bytes = [Security.Cryptography.ProtectedData]::Unprotect([IO.File]::ReadAllBytes($key),$null,[Security.Cryptography.DataProtectionScope]::CurrentUser)
    $env:TAURI_SIGNING_PRIVATE_KEY = [Text.Encoding]::UTF8.GetString($bytes).Trim()
    $env:TAURI_SIGNING_PRIVATE_KEY_PASSWORD = ''
    node ./node_modules/@tauri-apps/cli/tauri.js signer sign $setup --app-version $v --password '' *> $null
    if ($LASTEXITCODE) { throw 'Tauri signing failed' }
} finally {
    Remove-Item Env:TAURI_SIGNING_PRIVATE_KEY,Env:TAURI_SIGNING_PRIVATE_KEY_PASSWORD -ErrorAction SilentlyContinue
    if ($bytes) { [Array]::Clear($bytes,0,$bytes.Length) }
}
$manifest = @{
    version=$v
    pub_date=[DateTime]::UtcNow.ToString("yyyy-MM-ddTHH:mm:ssZ")
    platforms=@{'windows-x86_64'=@{
        signature=(Get-Content "$setup.sig" -Raw).Trim()
        url="https://github.com/codemircan/Chatty/releases/download/v$v/$file"
    }}
}
$stage = "$base/updates-$v"
New-Item -Type Directory -Force $stage | Out-Null
Copy-Item $setup,"$base/chatty.exe","$setup.sig" $stage -Force
$manifest | ConvertTo-Json -Depth 5 | Set-Content "$stage/latest.json" -Encoding utf8NoBOM
$env:CHATTY_UPDATE_TEST_DIR = (Resolve-Path $stage).Path
try {
    cargo test --locked --manifest-path src-tauri/Cargo.toml --lib signed_update_roundtrip -- --ignored
    if ($LASTEXITCODE) { throw 'Updater verification failed. Do not publish.' }
} finally {
    Remove-Item Env:CHATTY_UPDATE_TEST_DIR -ErrorAction SilentlyContinue
}
$file,"$file.sig",'chatty.exe','latest.json' | ForEach-Object {
    (Get-FileHash "$stage/$_").Hash.ToLowerInvariant() + '  ' + $_
} | Set-Content "$stage/SHA256SUMS.txt" -Encoding ascii
Write-Host "Verified release assets in $stage"
