# =====================================================================
# RESTAURAÇÃO de um backup. ATENÇÃO: apaga e recria os dados do banco
# apontado por BILHAR_DB_URL. Use somente em um projeto de teste ou em
# uma emergência, e só depois de conferir o arquivo.
#
# Uso:
#   powershell -ExecutionPolicy Bypass -File scripts\restaurar.ps1 -Arquivo backups\bilhar_2026-12-01_04-00.dump -Confirmar
# =====================================================================
param(
    [Parameter(Mandatory = $true)][string]$Arquivo,
    [switch]$Confirmar
)

$ErrorActionPreference = 'Stop'
if (-not $Confirmar) { throw 'Restauração cancelada: inclua -Confirmar para executar.' }
if (-not (Test-Path $Arquivo)) { throw "Arquivo não encontrado: $Arquivo" }

$url = [Environment]::GetEnvironmentVariable('BILHAR_DB_URL', 'User')
if (-not $url) { $url = $env:BILHAR_DB_URL }
if (-not $url) { throw 'Variável BILHAR_DB_URL não definida.' }

$pgRestore = (Get-Command pg_restore -ErrorAction SilentlyContinue).Source
if (-not $pgRestore) {
    $c = Get-ChildItem 'C:\Program Files\PostgreSQL' -Recurse -Filter pg_restore.exe -ErrorAction SilentlyContinue |
        Sort-Object FullName -Descending | Select-Object -First 1
    if ($c) { $pgRestore = $c.FullName }
}
if (-not $pgRestore) { throw 'pg_restore não encontrado (instale o PostgreSQL Command Line Tools).' }

& $pgRestore --dbname=$url --clean --if-exists --no-owner --no-privileges --single-transaction $Arquivo
if ($LASTEXITCODE -ne 0) { throw "pg_restore terminou com erro (código $LASTEXITCODE)." }
Write-Output 'Restauração concluída. Confira os dados no app antes de voltar a operar.'
