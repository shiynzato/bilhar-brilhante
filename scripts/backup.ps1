# =====================================================================
# BACKUP do banco Bilhar Brilhante (Supabase / PostgreSQL)
#
# Pré-requisitos (uma vez):
#  1. Instalar o PostgreSQL com "Command Line Tools" (só precisa do pg_dump):
#     https://www.postgresql.org/download/windows/
#  2. Definir a string de conexão como variável de ambiente do usuário
#     (ver README, seção "Backup"). NÃO grave a senha dentro deste arquivo.
#
# Uso manual:   powershell -ExecutionPolicy Bypass -File scripts\backup.ps1
# Uso agendado: ver scripts\registrar-backup.ps1
# =====================================================================
param(
    [string]$Destino = (Join-Path $PSScriptRoot '..\backups'),
    [int]$DiasRetencao = 30
)

$ErrorActionPreference = 'Stop'

$url = [Environment]::GetEnvironmentVariable('BILHAR_DB_URL', 'User')
if (-not $url) { $url = $env:BILHAR_DB_URL }
if (-not $url) { throw 'Variável BILHAR_DB_URL não definida. Veja o README (seção Backup).' }

$pgDump = (Get-Command pg_dump -ErrorAction SilentlyContinue).Source
if (-not $pgDump) {
    $candidatos = Get-ChildItem 'C:\Program Files\PostgreSQL' -Recurse -Filter pg_dump.exe -ErrorAction SilentlyContinue |
        Sort-Object FullName -Descending | Select-Object -First 1
    if ($candidatos) { $pgDump = $candidatos.FullName }
}
if (-not $pgDump) { throw 'pg_dump não encontrado. Instale o PostgreSQL (Command Line Tools).' }

New-Item -ItemType Directory -Force -Path $Destino | Out-Null
$destinoFull = (Resolve-Path $Destino).Path
$arquivo = Join-Path $destinoFull ('bilhar_' + (Get-Date -Format 'yyyy-MM-dd_HH-mm') + '.dump')

# public = dados do app | auth = funcionários e logins
& $pgDump --dbname=$url --format=custom --no-owner --no-privileges `
    --schema=public --schema=auth --file=$arquivo

if ($LASTEXITCODE -ne 0) { throw "pg_dump falhou (código $LASTEXITCODE). Backup NÃO foi gerado corretamente." }

$kb = [math]::Round((Get-Item $arquivo).Length / 1KB)
Write-Output "OK: backup gerado em $arquivo ($kb KB)"

# Retenção: apaga backups mais antigos que $DiasRetencao dias
Get-ChildItem $destinoFull -Filter 'bilhar_*.dump' |
    Where-Object { $_.LastWriteTime -lt (Get-Date).AddDays(-$DiasRetencao) } |
    Remove-Item -Force
Write-Output "Retenção: mantidos backups dos últimos $DiasRetencao dias."
