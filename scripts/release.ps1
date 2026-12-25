#Requires -Version 7.0
[CmdletBinding(DefaultParameterSetName='Authenticode')]
param(
    [Parameter(ParameterSetName='Authenticode',Mandatory)]
    [ValidatePattern('^[a-fA-F0-9]{40}$')][string]$Thumbprint,
    [Parameter(ParameterSetName='UpdaterOnly',Mandatory)][switch]$UpdaterOnly
)
$ErrorActionPreference = 'Stop'
Set-Location "$PSScriptRoot/.."
if (!$UpdaterOnly) {
    $cert = Get-Item "Cert:\CurrentUser\My\$Thumbprint"
    if (!$cert.HasPrivateKey -or !$cert.Verify()) { throw 'A trusted code signing certificate with a private key is required.' }
    $config = @{bundle=@{windows=@{
        certificateThumbprint=$Thumbprint
        digestAlgorithm='sha256'
        timestampUrl='http://timestamp.digicert.com'
        tsp=$true
    }}} | ConvertTo-Json -Depth 5 -Compress
    pnpm tauri build --config $config
} else {
    Write-Warning 'Updater signatures only. No Windows publisher certificate.'
    pnpm tauri build
}
if ($LASTEXITCODE) { throw 'Build failed' }
& "$PSScriptRoot/sign-update.ps1" -Thumbprint $Thumbprint
