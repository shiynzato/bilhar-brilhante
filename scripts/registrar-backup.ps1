# =====================================================================
# Agenda o backup diário do Bilhar Brilhante no Agendador de Tarefas do Windows.
# Rode UMA vez no PowerShell (não precisa ser administrador):
#   powershell -ExecutionPolicy Bypass -File scripts\registrar-backup.ps1
# Padrão: todos os dias às 04:00. Para mudar, edite o horário abaixo.
# =====================================================================
$ErrorActionPreference = 'Stop'

$script = Join-Path $PSScriptRoot 'backup.ps1'
$acao = New-ScheduledTaskAction -Execute 'powershell.exe' `
    -Argument "-NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File `"$script`""
$gatilho = New-ScheduledTaskTrigger -Daily -At '04:00'
$config = New-ScheduledTaskSettingsSet -StartWhenAvailable -ExecutionTimeLimit (New-TimeSpan -Hours 1)

Register-ScheduledTask -TaskName 'BilharBrilhante-Backup' -Action $acao -Trigger $gatilho `
    -Settings $config -Description 'Backup diario do banco Bilhar Brilhante' -Force | Out-Null

Write-Output 'Tarefa "BilharBrilhante-Backup" criada: backup todos os dias às 04:00.'
Write-Output 'Para testar agora: Start-ScheduledTask -TaskName BilharBrilhante-Backup'
