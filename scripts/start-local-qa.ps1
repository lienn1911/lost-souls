param(
    [ValidateRange(1024, 65535)][int]$Port = 8030,
    [switch]$UseConfiguredIlmu
)

$ErrorActionPreference = 'Stop'
$Root = Split-Path -Parent $PSScriptRoot
$Python = Join-Path $Root '.venv\Scripts\python.exe'
if (!(Test-Path -LiteralPath $Python -PathType Leaf)) {
    $Python = (Get-Command python -ErrorAction Stop).Source
}
if ($UseConfiguredIlmu -and !$env:ILMU_API_KEY) {
    throw 'Set ILMU_API_KEY privately on the server before testing the real model.'
}
$names = @('THREADLINE_DATA_DIR','THREADLINE_SECURE_COOKIE','DATABASE_URL','DATABASE_SCHEMA','ILMU_API_KEY','ILMU_API_BASE','HOST','PORT','PYTHONDONTWRITEBYTECODE')
$prior = @{}
foreach ($name in $names) { $prior[$name] = [Environment]::GetEnvironmentVariable($name,'Process') }
try {
    $env:THREADLINE_DATA_DIR = Join-Path $Root "data\qa-$Port"
    $env:THREADLINE_SECURE_COOKIE = '0'
    $env:DATABASE_URL = ''
    $env:DATABASE_SCHEMA = ''
    if (!$UseConfiguredIlmu) {
        $env:ILMU_API_KEY = ''
        $env:ILMU_API_BASE = 'http://127.0.0.1:9'
    }
    $env:HOST = '127.0.0.1'
    $env:PORT = [string]$Port
    $env:PYTHONDONTWRITEBYTECODE = '1'
    Write-Host "Threadline QA: http://127.0.0.1:$Port"
    Write-Host 'This uses a separate local SQLite workspace. Press Ctrl+C to stop.'
    if (!$UseConfiguredIlmu) { Write-Host 'External AI is off. Use the checklist manual path, or opt in with -UseConfiguredIlmu.' }
    & $Python (Join-Path $Root 'server.py')
    if ($LASTEXITCODE -ne 0) { throw "Threadline stopped with exit code $LASTEXITCODE." }
}
finally {
    foreach ($name in $names) { [Environment]::SetEnvironmentVariable($name,$prior[$name],'Process') }
}
