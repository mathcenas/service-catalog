# =============================================================
# cristar-backup-report.ps1 — Reporta backup del software Cristar
# Lee el log acumulado y filtra las entradas del día de hoy
# Schedulear en Task Scheduler después de que termina el backup
# Requiere: config.ps1 en la misma carpeta
# =============================================================

. "$PSScriptRoot\config.ps1"
try { [Net.ServicePointManager]::SecurityProtocol = [Net.ServicePointManager]::SecurityProtocol -bor 3072 } catch {}   # TLS 1.2 (Windows 7 / 2008 R2 arrancan con TLS 1.0)
[System.Net.WebRequest]::DefaultWebProxy = New-Object System.Net.WebProxy

$SCRIPT_VERSION = "1.0.1"

try { [Console]::OutputEncoding = [System.Text.Encoding]::UTF8 } catch {}
$OutputEncoding = [System.Text.Encoding]::UTF8

# ---------- Log local con retención mensual ----------
$LogDir  = "$PSScriptRoot\logs"
if (-not (Test-Path $LogDir)) { New-Item -ItemType Directory -Path $LogDir | Out-Null }
$LogFile = "$LogDir\cristar-backup-$(Get-Date -Format 'yyyy-MM').log"
function Write-Log($msg) {
    $line = "$(Get-Date -Format 'yyyy-MM-dd HH:mm:ss') $msg"
    Add-Content -Path $LogFile -Value $line
    Write-Host $line
}
Get-ChildItem "$LogDir\cristar-backup-*.log" | Where-Object { $_.LastWriteTime -lt (Get-Date).AddDays(-90) } | Remove-Item -Force

$LOG_PATH = "C:\Sistema\Temp\Backup_log"
$today    = (Get-Date).ToString("dd/MM/yyyy")

if (-not (Test-Path $LOG_PATH)) {
    Write-Log "❌ Log no encontrado: $LOG_PATH"
    exit 1
}

# Filtrar solo líneas de hoy
$lines = Get-Content $LOG_PATH | Where-Object { $_.StartsWith($today) }

if (-not $lines) {
    Write-Log "No hay entradas de hoy en el log"
    exit
}

# Detectar errores
$hasError = $lines | Where-Object { $_ -match "error|fallo|fail" -and $_ -notmatch "OK" }
$status   = if ($hasError) { "failed" } else { "success" }

# Contar archivos subidos OK
$uploaded = @($lines | Where-Object { $_ -match "Subido OK" })

# Sumar tamaños — formato: "(7,5 MiB)" o "(0,4 MiB)"
$totalBytes = 0
$lines | Where-Object { $_ -match "\((\d+[,\.]\d+)\s*(MiB|KiB|GiB)\)" } | ForEach-Object {
    if ($_ -match "\((\d+[,\.]\d+)\s*(MiB|KiB|GiB)\)") {
        $num  = [double]($matches[1] -replace ',', '.')
        $unit = $matches[2]
        $totalBytes += switch ($unit) {
            "GiB" { $num * 1073741824 }
            "MiB" { $num * 1048576 }
            "KiB" { $num * 1024 }
        }
    }
}

$body = @{
    service_id     = $SERVICE_ID
    job_name       = "Cristar - Respaldo BD + Nube"
    status         = $status
    size_bytes     = [long]$totalBytes
    details        = "archivos_subidos=$($uploaded.Count) log=$LOG_PATH"
    script_version = $SCRIPT_VERSION
} | ConvertTo-Json

$headers = @{
    "Content-Type"    = "application/json; charset=utf-8"
    "apikey"          = $ANON_KEY
    "Authorization"   = "Bearer $ANON_KEY"
    "X-Ingest-Secret" = $INGEST_SECRET
}

try {
    Invoke-RestMethod -Uri $INGEST_URL -Method POST -Headers $headers -Body ([Text.Encoding]::UTF8.GetBytes($body)) | Out-Null
    Write-Log "✅ Cristar backup → $status | $($uploaded.Count) archivos | $([math]::Round($totalBytes/1MB,1)) MB"
} catch {
    Write-Log "❌ Error: $($_.Exception.Message)"
}
