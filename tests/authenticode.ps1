#Requires -Version 7.0
# Only sign disposable copies. Never import the test certificate into a trust store.
$ErrorActionPreference = 'Stop'
Set-Location "$PSScriptRoot/.."
$tool = Get-ChildItem 'C:\Program Files (x86)\Windows Kits\10\bin\*\x64\signtool.exe' | Sort-Object FullName -Descending | Select-Object -First 1
if (!$tool) { throw 'Windows SDK SignTool is required' }
$v = (Get-Content package.json -Raw | ConvertFrom-Json).version
$root = 'src-tauri/target/release'
$tmp = New-Item -ItemType Directory -Path (Join-Path $env:TEMP ([guid]::NewGuid().ToString()))
try {
    $cert = New-SelfSignedCertificate -Type CodeSigningCert -Subject 'CN=Chatty disposable test only' -CertStoreLocation Cert:\CurrentUser\My -KeyExportPolicy NonExportable -NotAfter (Get-Date).AddDays(1)
    foreach ($src in "$root/chatty.exe","$root/bundle/nsis/Chatty_${v}_x64-setup.exe") {
        $copy = Copy-Item $src -Destination $tmp -PassThru
        & $tool.FullName sign /fd SHA256 /sha1 $cert.Thumbprint $copy.FullName
        if ($LASTEXITCODE) { throw 'SignTool failed' }
        $signed = Get-AuthenticodeSignature $copy.FullName
        if ($signed.SignerCertificate.Thumbprint -ne $cert.Thumbprint -or $signed.Status -notin 'UnknownError','NotTrusted') {
            throw "Unexpected test signature status: $($signed.Status)"
        }
        Write-Host "Embedded test signature verified on $($copy.Name), chain is intentionally untrusted"
        Remove-Item -LiteralPath $copy.FullName
    }
} finally {
    if ($cert) { Remove-Item -LiteralPath "Cert:\CurrentUser\My\$($cert.Thumbprint)" -DeleteKey }
    if (!(Get-ChildItem -LiteralPath $tmp.FullName -Force)) { Remove-Item -LiteralPath $tmp.FullName }
}
