param(
    [switch]$SetupCredentials,
    [switch]$DownloadOnly,
    [switch]$NoWait,
    [ValidateRange(1, 1440)][int]$WaitMinutes = 30,
    [ValidateRange(1, 300)][int]$PollSeconds = 15,
    [switch]$NoDownload
)

$ErrorActionPreference = 'Stop'
try {
    $credentialPath = Join-Path $env:LOCALAPPDATA 'FirefoxCodexMcp\amo-credentials.xml'
    if ($SetupCredentials) {
        Write-Host 'AMO-Zugangsdaten: https://addons.mozilla.org/de/developers/addon/api/key/'
        $apiKey = Read-Host 'JWT issuer / API key'
        $apiSecret = Read-Host 'JWT secret / API secret' -AsSecureString
        if (-not $apiKey.Trim() -or $apiSecret.Length -eq 0) { throw 'Leere Zugangsdaten.' }
        $credentials = New-Object System.Management.Automation.PSCredential($apiKey.Trim(), $apiSecret)
        New-Item -ItemType Directory -Path ([IO.Path]::GetDirectoryName($credentialPath)) -Force | Out-Null
        # Windows PowerShell encrypts the password with DPAPI for this Windows user.
        $credentials | Export-Clixml -LiteralPath $credentialPath
        Write-Host ('Zugangsdaten fuer diesen Windows-Benutzer verschluesselt gespeichert: ' + $credentialPath)
        return
    }
    . (Join-Path $PSScriptRoot 'scripts\node-runtime.ps1')
    $runtime = Resolve-FirefoxNodeRuntime -ProjectRoot $PSScriptRoot -NoDownload:$NoDownload
    $previousKey = $env:WEB_EXT_API_KEY
    $previousSecret = $env:WEB_EXT_API_SECRET
    try {
        if (-not $env:WEB_EXT_API_KEY -and -not $env:WEB_EXT_API_SECRET -and (Test-Path -LiteralPath $credentialPath)) {
            $credentials = Import-Clixml -LiteralPath $credentialPath
            $env:WEB_EXT_API_KEY = $credentials.UserName
            $env:WEB_EXT_API_SECRET = $credentials.GetNetworkCredential().Password
        }
        if (-not $env:WEB_EXT_API_KEY -or -not $env:WEB_EXT_API_SECRET) {
            throw 'AMO-Zugangsdaten fehlen. Einmal SIGN.cmd -SetupCredentials ausfuehren oder WEB_EXT_API_KEY und WEB_EXT_API_SECRET setzen.'
        }
        $signArguments = @((Join-Path $PSScriptRoot 'scripts\amo-sign.mjs'), '--wait-ms', ([string]($WaitMinutes * 60000)), '--poll-ms', ([string]($PollSeconds * 1000)))
        if ($DownloadOnly) { $signArguments += '--download-only' }
        if ($NoWait) { $signArguments += '--no-wait' }
        & $runtime.NodePath @signArguments
        $signExitCode = $LASTEXITCODE
    } finally {
        $env:WEB_EXT_API_KEY = $previousKey
        $env:WEB_EXT_API_SECRET = $previousSecret
    }
    exit $signExitCode
} catch {
    Write-Host ('AMO-Signierung: ' + $_.Exception.Message) -ForegroundColor Red
    exit 1
}
