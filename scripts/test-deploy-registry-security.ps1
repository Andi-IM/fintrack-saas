# ==============================================================================
# Script: test-deploy-registry-security.ps1
# Description: Exercises scripts/deploy-vps.ps1 and mcp-server/scripts/deploy-vps.ps1
#              against disposable stub ssh/scp binaries to verify GHCR PAT handling
#              (stdin only, fail-closed partial credentials, failed login skips deploy).
# ==============================================================================

$ErrorActionPreference = 'Stop'

$Root = Split-Path -Parent $PSScriptRoot
$Pwsh = (Get-Process -Id $PID).Path
$Token = 'ghp_STUB_SENTINEL_7f3c9a1e'
$Temp = Join-Path ([IO.Path]::GetTempPath()) ("deploy-registry-test-" + [Guid]::NewGuid().ToString('N'))
$StubDir = Join-Path $Temp 'bin'
$WorkDir = Join-Path $Temp 'work'
$StubLog = Join-Path $Temp 'stub.log'

$EnvNames = @('PATH', 'STUB_LOG', 'STUB_FAIL_MATCH', 'GHCR_USER', 'GHCR_PAT', 'VPS_HOST', 'VPS_USER', 'VPS_PORT', 'SSH_KEY_PATH', 'REMOTE_APP_DIR', 'LOCAL_ENV_FILE')
$SavedEnv = @{}
foreach ($Name in $EnvNames) {
    $SavedEnv[$Name] = [Environment]::GetEnvironmentVariable($Name)
}

function Assert-Check {
    param([bool]$Condition, [string]$Message)
    if (-not $Condition) { throw "FAIL: $Message" }
    Write-Host "PASS: $Message"
}

function Reset-Stub {
    Remove-Item -LiteralPath $StubLog -ErrorAction SilentlyContinue
    $env:STUB_FAIL_MATCH = $null
    $env:GHCR_USER = $null
    $env:GHCR_PAT = $null
    $env:VPS_HOST = $null
    $env:VPS_USER = $null
    $env:VPS_PORT = $null
    $env:SSH_KEY_PATH = $null
    $env:REMOTE_APP_DIR = $null
    $env:LOCAL_ENV_FILE = $null
}

function Invoke-Deploy {
    param([string]$ScriptPath, [string[]]$Arguments)
    Push-Location -LiteralPath $WorkDir
    try {
        $out = & $Pwsh -NoProfile -File $ScriptPath @Arguments 2>&1 | Out-String
        $code = $LASTEXITCODE
    } finally {
        Pop-Location
    }
    [pscustomobject]@{ ExitCode = $code; Output = $out }
}

function Get-StubEntries {
    if (-not (Test-Path -LiteralPath $StubLog)) { return @() }
    $entries = @()
    foreach ($line in @(Get-Content -LiteralPath $StubLog)) {
        if ($line.Trim()) { $entries += ($line | ConvertFrom-Json) }
    }
    return $entries
}

try {
    New-Item -ItemType Directory -Path $StubDir, $WorkDir -Force | Out-Null

    $KeyFile = Join-Path $Temp 'id_test'
    $EnvFile = Join-Path $Temp '.env.local'
    $ComposeFile = Join-Path $Temp 'docker-compose.yml'
    Set-Content -LiteralPath $KeyFile -Value 'dummy-key'
    Set-Content -LiteralPath $EnvFile -Value 'DUMMY=1'
    Set-Content -LiteralPath $ComposeFile -Value 'services: {}'

    $StubScript = Join-Path $StubDir 'stub.ps1'
    Set-Content -LiteralPath $StubScript -Value @'
$tool = $args[0]
$rest = @($args | Select-Object -Skip 1)
$stdin = ''
if ([Console]::IsInputRedirected) { $stdin = [Console]::In.ReadToEnd() }
$entry = [ordered]@{ tool = $tool; args = $rest; stdin = $stdin }
Add-Content -LiteralPath $env:STUB_LOG -Value ($entry | ConvertTo-Json -Compress -Depth 4)
if ($env:STUB_FAIL_MATCH) {
    $combined = ($rest -join "`n") + "`n" + $stdin
    if ($combined -match $env:STUB_FAIL_MATCH) { exit 42 }
}
if ($tool -eq 'ssh' -and (($rest -join ' ') -match 'mktemp \.env\.XXXXXX')) { Write-Output '.env.STUBTMP' }
exit 0
'@

    if ($IsWindows) {
        foreach ($Tool in @('ssh', 'scp')) {
            $Wrapper = Join-Path $StubDir "$Tool.cmd"
            $Content = "@echo off`r`n`"$Pwsh`" -NoProfile -File `"%~dp0stub.ps1`" $Tool %*`r`nexit /b %ERRORLEVEL%`r`n"
            Set-Content -LiteralPath $Wrapper -Value $Content -Encoding ascii
        }
    } else {
        foreach ($Tool in @('ssh', 'scp')) {
            $Wrapper = Join-Path $StubDir $Tool
            $Content = "#!/bin/sh`nexec '$Pwsh' -NoProfile -File '$StubScript' $Tool `"`$@`"`n"
            Set-Content -LiteralPath $Wrapper -Value $Content -Encoding utf8
            & chmod +x $Wrapper
        }
    }

    $env:PATH = "$StubDir$([IO.Path]::PathSeparator)$($SavedEnv['PATH'])"
    $env:STUB_LOG = $StubLog

    $BaseArgs = @(
        '-VpsHost', 'vps.invalid',
        '-VpsUser', 'deploy',
        '-VpsPort', '2222',
        '-SshKeyPath', $KeyFile,
        '-RemoteAppDir', '/opt/fintrack-test',
        '-LocalEnvFile', $EnvFile,
        '-ComposeFile', $ComposeFile
    )

    foreach ($Rel in @('scripts/deploy-vps.ps1', 'mcp-server/scripts/deploy-vps.ps1')) {
        $ScriptPath = Join-Path $Root $Rel
        Write-Host "`n== $Rel =="

        # 1. No registry credentials: unauthenticated pull path still works.
        Reset-Stub
        $r = Invoke-Deploy -ScriptPath $ScriptPath -Arguments $BaseArgs
        $entries = @(Get-StubEntries)
        Assert-Check ($r.ExitCode -eq 0) "$Rel exits 0 without registry credentials"
        Assert-Check ($entries.Count -gt 0) "$Rel invokes stub ssh/scp"
        Assert-Check (@($entries | Where-Object { ($_.args -join ' ') -match 'docker login' }).Count -eq 0) "$Rel does not attempt docker login without credentials"
        Assert-Check (@($entries | Where-Object { ($_.args -join ' ') -match 'docker compose pull' }).Count -eq 1) "$Rel still pulls image without credentials"
        Assert-Check (-not $r.Output.Contains($Token)) "$Rel output contains no token"

        # 2. Valid credentials: separate login over stdin, token never in argv/output.
        Reset-Stub
        $CredArgs = $BaseArgs + @('-GhcrUser', 'octocat', '-GhcrPat', $Token)
        $r = Invoke-Deploy -ScriptPath $ScriptPath -Arguments $CredArgs
        $entries = @(Get-StubEntries)
        Assert-Check ($r.ExitCode -eq 0) "$Rel exits 0 with registry credentials"
        $login = @($entries | Where-Object { ($_.args -join ' ') -match "docker login ghcr\.io -u 'octocat' --password-stdin" })
        Assert-Check ($login.Count -eq 1) "$Rel performs exactly one separate docker login command"
        Assert-Check ((@($login[0].args)[-1]) -eq "docker login ghcr.io -u 'octocat' --password-stdin") "$Rel login remote command is exact"
        Assert-Check (([string]$login[0].stdin).Trim() -eq $Token) "$Rel sends PAT only via stdin"
        Assert-Check (@($entries | Where-Object { ($_.args -join ' ') -match [regex]::Escape($Token) }).Count -eq 0) "$Rel never places token in ssh argv"
        Assert-Check (@($entries | Where-Object { ($_.args -join ' ') -notmatch 'docker login' -and -not [string]::IsNullOrWhiteSpace([string]$_.stdin) }).Count -eq 0) "$Rel sends no stdin to non-login commands"
        $loginIndex = -1
        $pullIndex = -1
        for ($i = 0; $i -lt $entries.Count; $i++) {
            $joined = $entries[$i].args -join ' '
            if ($loginIndex -lt 0 -and $joined -match 'docker login') { $loginIndex = $i }
            if ($pullIndex -lt 0 -and $joined -match 'docker compose pull') { $pullIndex = $i }
        }
        Assert-Check ($loginIndex -ge 0 -and $pullIndex -gt $loginIndex) "$Rel performs login before deployment command"
        $pullArgs = $entries[$pullIndex].args -join ' '
        Assert-Check ($pullArgs -notmatch 'docker login') "$Rel deployment command does not include login"
        Assert-Check ($pullArgs -match 'docker compose up -d') "$Rel runs remote deployment command separately"
        Assert-Check (-not $r.Output.Contains($Token)) "$Rel output contains no token"

        # 3. Failed login stops before pull/deploy.
        Reset-Stub
        $env:STUB_FAIL_MATCH = 'docker login'
        $r = Invoke-Deploy -ScriptPath $ScriptPath -Arguments $CredArgs
        $entries = @(Get-StubEntries)
        Assert-Check ($r.ExitCode -ne 0) "$Rel fails when registry login fails"
        Assert-Check (@($entries | Where-Object { ($_.args -join ' ') -match 'docker compose (pull|down|up)' }).Count -eq 0) "$Rel skips pull/deploy after failed login"
        Assert-Check (-not $r.Output.Contains($Token)) "$Rel failed login output contains no token"

        # 4. Partial credentials rejected before any remote command.
        $partialCases = @(
            [pscustomobject]@{ Name = 'user only'; Args = @('-GhcrUser', 'octocat') },
            [pscustomobject]@{ Name = 'pat only'; Args = @('-GhcrPat', $Token) }
        )
        foreach ($case in $partialCases) {
            Reset-Stub
            $r = Invoke-Deploy -ScriptPath $ScriptPath -Arguments ($BaseArgs + $case.Args)
            $entries = @(Get-StubEntries)
            Assert-Check ($r.ExitCode -ne 0) "$Rel rejects partial registry credentials ($($case.Name))"
            Assert-Check ($entries.Count -eq 0) "$Rel performs no remote command with partial credentials ($($case.Name))"
            Assert-Check (-not $r.Output.Contains($Token)) "$Rel partial-credentials output contains no token ($($case.Name))"
        }

        # 4b. Unsafe REMOTE_APP_DIR rejected before any remote command.
        foreach ($dir in @('/', 'opt/relative', "/opt/fin'track")) {
            Reset-Stub
            $r = Invoke-Deploy -ScriptPath $ScriptPath -Arguments ($BaseArgs -replace '^/opt/fintrack-test$', $dir)
            $entries = @(Get-StubEntries)
            Assert-Check ($r.ExitCode -ne 0) "$Rel rejects unsafe REMOTE_APP_DIR ($dir)"
            Assert-Check ($entries.Count -eq 0) "$Rel performs no remote command for unsafe REMOTE_APP_DIR ($dir)"
        }

        # 5a. .env upload stages to a remote temp path, then atomically renames with mode checks.
        Reset-Stub
        $r = Invoke-Deploy -ScriptPath $ScriptPath -Arguments $BaseArgs
        $entries = @(Get-StubEntries)
        Assert-Check ($r.ExitCode -eq 0) "$Rel exits 0 when staging .env"
        Assert-Check (@($entries | Where-Object { $_.tool -eq 'ssh' -and (($_.args -join ' ') -match 'mktemp \.env\.XXXXXX') }).Count -eq 1) "$Rel creates remote temp env file with mktemp"
        Assert-Check (@($entries | Where-Object { $_.tool -eq 'scp' -and (($_.args -join ' ') -match '\.env$') }).Count -eq 0) "$Rel never scps directly to final .env"
        $envScps = @($entries | Where-Object { $_.tool -eq 'scp' -and (($_.args -join ' ') -match '\.env\.[A-Za-z0-9]+$') })
        Assert-Check ($envScps.Count -eq 1) "$Rel scps .env only to a validated remote temp name"
        $finalize = @($entries | Where-Object { $_.tool -eq 'ssh' -and (($_.args -join ' ') -match "mv -fT -- '\.env\.STUBTMP' \.env") })
        Assert-Check ($finalize.Count -eq 1) "$Rel atomically renames staged .env"
        $finalizeCmd = ($finalize[0].args -join ' ')
        Assert-Check ($finalizeCmd -match "chmod 600 -- '\.env\.STUBTMP'") "$Rel sets staged .env mode 600 before rename"
        Assert-Check (($finalizeCmd -match 'stat -c %a \.env\)') -and ($finalizeCmd -match 'stat -c %a \.\)') -and ($finalizeCmd -match '= 600') -and ($finalizeCmd -match '= 700')) "$Rel verifies final .env 600 and directory 700 modes"

        # 5b. Failed .env upload prevents registry login and restart.
        Reset-Stub
        $env:STUB_FAIL_MATCH = 'STUBTMP'
        $r = Invoke-Deploy -ScriptPath $ScriptPath -Arguments $CredArgs
        $entries = @(Get-StubEntries)
        Assert-Check ($r.ExitCode -ne 0) "$Rel fails when .env upload fails"
        Assert-Check (@($entries | Where-Object { ($_.args -join ' ') -match 'docker login|docker compose (pull|down|up)' }).Count -eq 0) "$Rel skips registry login and restart after failed .env upload"
        Assert-Check (-not $r.Output.Contains($Token)) "$Rel failed .env upload output contains no token"

        # 5. Invalid GHCR usernames rejected before any remote command.
        foreach ($BadUser in @("bad'user", 'bad user', '-leading', ('a' * 40))) {
            Reset-Stub
            $r = Invoke-Deploy -ScriptPath $ScriptPath -Arguments ($BaseArgs + @('-GhcrUser', $BadUser, '-GhcrPat', $Token))
            $entries = @(Get-StubEntries)
            Assert-Check ($r.ExitCode -ne 0) "$Rel rejects invalid GHCR username '$BadUser'"
            Assert-Check ($entries.Count -eq 0) "$Rel performs no remote command for invalid GHCR username '$BadUser'"
            Assert-Check (-not $r.Output.Contains($Token)) "$Rel invalid-username output contains no token"
        }
    }
} finally {
    foreach ($Name in $EnvNames) {
        [Environment]::SetEnvironmentVariable($Name, $SavedEnv[$Name])
    }
    Remove-Item -LiteralPath $Temp -Recurse -Force -ErrorAction SilentlyContinue
}

Write-Host "`nAll deploy registry security tests passed."
