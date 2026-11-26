# Manages the pi314 Feishu gateway as a Windows scheduled task (runs at logon).
# Usage: powershell -NoProfile -ExecutionPolicy Bypass -File scripts/feishu-service.ps1 -Action install|start|stop|status|uninstall
param(
	[ValidateSet("install", "start", "stop", "status", "uninstall")]
	[string]$Action = "status",
	[string]$TaskName = "pi314-feishu-gateway"
)

$ErrorActionPreference = "Stop"
$root = Split-Path -Parent $PSScriptRoot
$runner = Join-Path $PSScriptRoot "feishu-gateway-run.ps1"
$user = "$env:USERDOMAIN\$env:USERNAME"

switch ($Action) {
	"install" {
		$taskAction = New-ScheduledTaskAction -Execute "powershell.exe" `
			-Argument "-NoProfile -WindowStyle Hidden -ExecutionPolicy Bypass -File `"$runner`""
		$taskTrigger = New-ScheduledTaskTrigger -AtLogOn -User $user
		$taskSettings = New-ScheduledTaskSettingsSet `
			-StartWhenAvailable `
			-RestartCount 5 `
			-RestartInterval (New-TimeSpan -Minutes 1) `
			-ExecutionTimeLimit ([TimeSpan]::Zero) `
			-MultipleInstances IgnoreNew `
			-AllowStartIfOnBatteries `
			-DontStopIfGoingOnBatteries
		Register-ScheduledTask -TaskName $TaskName -Action $taskAction -Trigger $taskTrigger -Settings $taskSettings `
			-Description "pi314 Feishu gateway (run at logon)" -Force | Out-Null
		Write-Host "已注册计划任务：$TaskName（登录时自动启动）"
		Write-Host "现在启动：npm run service:start"
	}
	"start" {
		Start-ScheduledTask -TaskName $TaskName
		Write-Host "已启动：$TaskName"
		Write-Host "日志：$root\.pi\logs\feishu-gateway.log"
	}
	"stop" {
		# Stopping the task kills the PowerShell runner only; a node child survives as an
		# orphan and keeps the gateway lock. Match both the npm wrapper and the direct entry.
		Stop-ScheduledTask -TaskName $TaskName -ErrorAction SilentlyContinue
		Start-Sleep -Milliseconds 500
		Get-CimInstance Win32_Process |
			Where-Object {
				$_.Name -eq "node.exe" -and
				($_.CommandLine -like "*feishu-gateway*" -or $_.CommandLine -like "*gateway*feishu*")
			} |
			ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }
		Write-Host "已停止：$TaskName"
	}
	"status" {
		$task = Get-ScheduledTask -TaskName $TaskName -ErrorAction SilentlyContinue
		if (-not $task) {
			Write-Host "未安装计划任务：$TaskName"
			exit 1
		}
		$info = Get-ScheduledTaskInfo -TaskName $TaskName
		Write-Host "任务：$TaskName"
		Write-Host "状态：$($task.State)"
		Write-Host "上次运行：$($info.LastRunTime)  结果：$($info.LastTaskResult)"
		Write-Host "日志：$root\.pi\logs\feishu-gateway.log"
	}
	"uninstall" {
		Stop-ScheduledTask -TaskName $TaskName -ErrorAction SilentlyContinue
		Start-Sleep -Milliseconds 500
		Get-CimInstance Win32_Process |
			Where-Object {
				$_.Name -eq "node.exe" -and
				($_.CommandLine -like "*feishu-gateway*" -or $_.CommandLine -like "*gateway*feishu*")
			} |
			ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }
		Unregister-ScheduledTask -TaskName $TaskName -Confirm:$false -ErrorAction SilentlyContinue
		Write-Host "已卸载计划任务：$TaskName"
	}
}
