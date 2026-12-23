param(
    [Parameter(Mandatory)][string]$Checkout,
    [Parameter(Mandatory)][string]$Config,
    [ValidateSet('development', 'production')][string]$Environment = 'development'
)
$ErrorActionPreference = 'Stop'
$checkoutPath = (Resolve-Path -LiteralPath $Checkout).Path
$configPath = (Resolve-Path -LiteralPath $Config).Path
$nodePath = (Get-Command node.exe).Source
$scriptPath = Join-Path $checkoutPath 'scripts/database.cjs'
$launcherPath = Join-Path $PSScriptRoot 'run-hidden.vbs'
$scriptHost = Join-Path $env:SystemRoot 'System32/wscript.exe'
if (-not (Test-Path -LiteralPath $scriptPath)) { throw 'Database operator script missing' }
if (-not (Test-Path -LiteralPath $launcherPath) -or -not (Test-Path -LiteralPath $scriptHost)) { throw 'Hidden Windows script launcher missing' }
foreach ($taskPath in @($configPath, $scriptPath, $launcherPath, $nodePath)) {
    if ($taskPath.Contains('"')) { throw 'Invalid task path' }
}
$identity = [System.Security.Principal.WindowsIdentity]::GetCurrent().Name
# Interactive Docker Desktop session: do not put account passwords in a task.
$principal = New-ScheduledTaskPrincipal -UserId $identity -LogonType Interactive -RunLevel Limited
$settings = New-ScheduledTaskSettingsSet -StartWhenAvailable -MultipleInstances IgnoreNew `
    -ExecutionTimeLimit (New-TimeSpan -Minutes 25) -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries
$backupAction = New-ScheduledTaskAction -Execute $scriptHost `
    -Argument ('//B //NoLogo "{0}" "{1}" "{2}" backup "{3}" {4}' -f $launcherPath, $nodePath, $scriptPath, $configPath, $Environment) -WorkingDirectory $checkoutPath
$currentTime = Get-Date
$nextBackup = $currentTime.Date.AddMinutes(([math]::Floor($currentTime.TimeOfDay.TotalMinutes / 30) + 1) * 30)
$backupTrigger = New-ScheduledTaskTrigger -Once -At $nextBackup `
    -RepetitionInterval (New-TimeSpan -Minutes 30)
$verifyAction = New-ScheduledTaskAction -Execute $scriptHost `
    -Argument ('//B //NoLogo "{0}" "{1}" "{2}" verify "{3}" {4}' -f $launcherPath, $nodePath, $scriptPath, $configPath, $Environment) -WorkingDirectory $checkoutPath
$verifyTrigger = New-ScheduledTaskTrigger -Weekly -DaysOfWeek Sunday -At '11:20'
Register-ScheduledTask -TaskName "Botlog-$Environment-Backup" -Action $backupAction `
    -Trigger $backupTrigger -Principal $principal -Settings $settings
Register-ScheduledTask -TaskName "Botlog-$Environment-Verify" -Action $verifyAction `
    -Trigger $verifyTrigger -Principal $principal -Settings $settings
