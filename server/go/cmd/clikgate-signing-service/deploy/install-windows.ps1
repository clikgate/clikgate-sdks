# Installs the Clikgate Signing Service on Windows as a scheduled task that starts at boot and runs as the built-in
# low-privilege LOCAL SERVICE account (no administrator rights, no password to keep). Run it in an Administrator
# PowerShell from the folder you unpacked the archive into:
#   .\deploy\install-windows.ps1 -ApiKey cg_live_... -SigningKey azure-kv://my-vault/clikgate-live/<version>
# With keys in a key vault (as above) no secret key is on the machine. Settings are kept in start.cmd, which only
# Administrators, SYSTEM and LOCAL SERVICE can read; the log is the only file the service writes.
param(
  [Parameter(Mandatory = $true)][string]$ApiKey,
  [Parameter(Mandatory = $true)][string]$SigningKey,
  [string]$TestKey = "",
  [string]$Folder = "$env:ProgramData\Clikgate"
)
$ErrorActionPreference = "Stop"
$account = "NT AUTHORITY\LOCAL SERVICE"

New-Item -ItemType Directory $Folder -Force | Out-Null
Copy-Item .\clikgate-signing-service.exe, .\clikgate-signing.yaml $Folder -Force
icacls $Folder /inheritance:r /grant:r "Administrators:(OI)(CI)F" "SYSTEM:(OI)(CI)F" "${account}:(OI)(CI)RX" | Out-Null

$lines = @(
  "@echo off",
  "set CLIKGATE_API_KEY=$ApiKey",
  "set CLIKGATE_SIGNING_KEY=$SigningKey"
)
if ($TestKey -ne "") { $lines += "set CLIKGATE_SIGNING_TEST_KEY=$TestKey" }
$lines += "set CLIKGATE_SIGNING_RULES=$Folder\clikgate-signing.yaml"
$lines += "`"$Folder\clikgate-signing-service.exe`" run >> `"$Folder\signing.log`" 2>&1"
Set-Content -Path "$Folder\start.cmd" -Value $lines
New-Item -ItemType File "$Folder\signing.log" -Force | Out-Null
icacls "$Folder\signing.log" /grant "${account}:M" | Out-Null

$action = New-ScheduledTaskAction -Execute "$Folder\start.cmd"
$trigger = New-ScheduledTaskTrigger -AtStartup
$settings = New-ScheduledTaskSettingsSet -RestartCount 999 -RestartInterval (New-TimeSpan -Minutes 1) -ExecutionTimeLimit ([TimeSpan]::Zero)
$principal = New-ScheduledTaskPrincipal -UserId $account -LogonType ServiceAccount -RunLevel Limited
Register-ScheduledTask -TaskName "Clikgate Signing Service" -Action $action -Trigger $trigger -Settings $settings -Principal $principal -Force | Out-Null
Start-ScheduledTask -TaskName "Clikgate Signing Service"
Write-Output "Clikgate Signing Service is installed in $Folder and runs as LOCAL SERVICE. Log: $Folder\signing.log"
