# Runs the Feishu gateway for the scheduled task: project root as cwd, output to .pi/logs.
$ErrorActionPreference = "Stop"

$root = Split-Path -Parent $PSScriptRoot
Set-Location $root

$logDir = Join-Path $root ".pi\logs"
New-Item -ItemType Directory -Force -Path $logDir | Out-Null
$log = Join-Path $logDir "feishu-gateway.log"

# Keep the log bounded: one rollover at 5 MB.
if ((Test-Path $log) -and ((Get-Item $log).Length -gt 5MB)) {
	Move-Item -Force -Path $log -Destination "$log.1"
}

$node = Get-Command node -ErrorAction SilentlyContinue
if (-not $node) {
	"node not found on PATH" | Out-File -Append -Encoding utf8 $log
	exit 1
}

# Run the gateway entry directly (one node process) instead of the npm wrapper, so
# stopping the task kills the process that holds the gateway lock. The wrapper's
# extra parent would otherwise survive as an orphan.
# cmd redirection writes straight to the file; PowerShell 5.1's *>> on a native
# command buffers until exit, which leaves the log empty while the gateway runs.
$resolver = ([System.Uri](Join-Path $root "packages\coding-agent\src\experimental\source-resolver.ts")).AbsoluteUri
$entry = Join-Path $root "packages\coding-agent\src\gateway\feishu\main.ts"
$envFile = Join-Path $root ".env"
& cmd.exe /d /c "`"$($node.Source)`" --env-file-if-exists=`"$envFile`" --import `"$resolver`" `"$entry`" >> `"$log`" 2>&1"
exit $LASTEXITCODE
