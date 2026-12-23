# =============================================================
# veeam-agent-report.ps1 — Reporta jobs de Veeam Agent for Windows
# Para servidores/PCs standalone sin Veeam B&R central
# Lee sesiones desde el Event Log de Windows y las envía a Telemetría
# Requiere: config.ps1 en la misma carpeta
# =============================================================

. "$PSScriptRoot\config.ps1"
try { [Net.ServicePointManager]::SecurityProtocol = [Net.ServicePointManager]::SecurityProtocol -bor 3072 } catch {}   # TLS 1.2 (Windows 7 / 2008 R2 arrancan con TLS 1.0)
$SCRIPT_VERSION = "1.3.0"

# "manual" si lo corre una persona, "scheduled" si es una tarea o un reintento automatico (-NonInteractive o
# sesion 0). El portal solo carga la hora de trabajo de un ticket cuando la copia buena se corrio a mano.
$RunMode = "scheduled"
try {
    if (([Environment]::GetCommandLineArgs() -notcontains "-NonInteractive") -and
        ([System.Diagnostics.Process]::GetCurrentProcess().SessionId -ne 0)) { $RunMode = "manual" }
} catch {}
[System.Net.WebRequest]::DefaultWebProxy = New-Object System.Net.WebProxy

try { [Console]::OutputEncoding = [System.Text.Encoding]::UTF8 } catch {}
$OutputEncoding = [System.Text.Encoding]::UTF8

# ---------- Log local y Estado ----------
$LogDir    = "$PSScriptRoot\logs"
if (-not (Test-Path $LogDir)) { New-Item -ItemType Directory -Path $LogDir | Out-Null }
$LogFile   = "$LogDir\veeam-agent-report-$(Get-Date -Format 'yyyy-MM').log"
$StateFile = "$LogDir\last_processed_event.txt"

function Write-Log($msg) {
    $line = "$(Get-Date -Format 'yyyy-MM-dd HH:mm:ss') $msg"
    Add-Content -Path $LogFile -Value $line -Encoding UTF8
    Write-Host $line
}

# Limpieza de logs antiguos (>90 días)
Get-ChildItem "$LogDir\veeam-agent-report-*.log" -ErrorAction SilentlyContinue |
    Where-Object { $_.LastWriteTime -lt (Get-Date).AddDays(-90) } |
    Remove-Item -Force

# ---------- Leer Estado previo ----------
# Evita enviar duplicados a telemetría manteniendo el registro de la última ejecución
$lastProcessedTime = $null
if (Test-Path $StateFile) {
    $stateContent = Get-Content $StateFile -ErrorAction SilentlyContinue
    if ($stateContent) {
        try { $lastProcessedTime = [DateTime]::Parse($stateContent) } catch {}
    }
}

# Ventana de búsqueda (por defecto 25 hs)
$lookbackHours = if ($VEEAM_LOOKBACK_HOURS) { $VEEAM_LOOKBACK_HOURS } else { 25 }
$since = (Get-Date).AddHours(-$lookbackHours)

# Si el estado guardado es más reciente que el lookback, usamos esa fecha para no repetir
if ($lastProcessedTime -and $lastProcessedTime -gt $since) {
    $since = $lastProcessedTime.AddSeconds(1)
}

# ---------- Leer sesiones del Event Log ----------
$events = @()
# ID 190 = finished (Failed/Warning/Success), ID 191 = finished with Error and will be retried
$eventIds = @(190, 191)
try {
    # 1. Intentar en log dedicado 'Veeam Agent'
    $events = Get-WinEvent -FilterHashtable @{
        LogName   = 'Veeam Agent'
        Id        = $eventIds
        StartTime = $since
    } -ErrorAction Stop
} catch {
    # 2. Fallback a log 'Application' con Provider 'Veeam Agent' (común en Win Server)
    try {
        $events = Get-WinEvent -FilterHashtable @{
            LogName      = 'Application'
            ProviderName = 'Veeam Agent'
            Id           = $eventIds
            StartTime    = $since
        } -ErrorAction Stop
    } catch {
        $events = @()
    }
}

# Ordenar cronológicamente (del más antiguo al más reciente)
$events = @($events | Sort-Object TimeCreated)

# Reintentos (ID 191): Veeam reintenta cada ~10 min mientras falla. Mandar solo el último
# reintento de cada job; los anteriores se saltean (siguen en el Event Log).
$lastEventByJob = @{}
foreach ($ev in $events) {
    $j = if ($ev.Message -match "'([^']+)'\s+finished") { $Matches[1] } else { 'Veeam Agent' }
    $lastEventByJob[$j] = $ev
}
$skippedRetries = 0
$events = @($events | Where-Object {
    if ($_.Id -ne 191) { return $true }
    $j = if ($_.Message -match "'([^']+)'\s+finished") { $Matches[1] } else { 'Veeam Agent' }
    if ($lastEventByJob[$j] -eq $_) { return $true }
    $script:skippedRetries++
    return $false
})

if (-not $events -or $events.Count -eq 0) {
    Write-Log "Sin nuevos eventos de Veeam en las últimas $lookbackHours horas."
    if (Get-Command "Invoke-KumaBackup" -ErrorAction SilentlyContinue) {
        Invoke-KumaBackup -Status "warn" -Msg "Sin nuevos backups Veeam en $lookbackHours hs"
    }
    exit
}

# Servicio al que se reportan los backups (VEEAM_SERVICE_ID en config.ps1; vacío = $SERVICE_ID)
$BackupServiceId    = if ($VEEAM_SERVICE_ID)    { $VEEAM_SERVICE_ID }    else { $SERVICE_ID }
$BackupIngestSecret = if ($VEEAM_INGEST_SECRET) { $VEEAM_INGEST_SECRET } else { $INGEST_SECRET }

$headers = @{
    "Content-Type"    = "application/json; charset=utf-8"
    "apikey"          = $ANON_KEY
    "Authorization"   = "Bearer $ANON_KEY"
    "X-Ingest-Secret" = $BackupIngestSecret
}

$reported = 0
$latestEventTime = $lastProcessedTime

# 1.2.0: tamaño del respaldo. El evento de Windows no lo trae: con $VEEAM_AGENT_BACKUP_DIR (carpeta destino
# del Agent, local o compartida) se suman los .vbk/.vib CREADOS en esa corrida (ventana de 12 h hasta el fin).
$AgentBackupDir = if (Get-Variable VEEAM_AGENT_BACKUP_DIR -ErrorAction SilentlyContinue) { $VEEAM_AGENT_BACKUP_DIR } else { "" }
$AgentFiles = @()
if ($AgentBackupDir) {
    try { $AgentFiles = @(Get-ChildItem -Path $AgentBackupDir -Recurse -Include *.vbk, *.vib -ErrorAction Stop) }
    catch { Write-Log "⚠️ No se pudo leer $AgentBackupDir (tamaño en 0): $($_.Exception.Message)" }
}
function Get-RunSize($endTime) {
    $from = $endTime.AddHours(-12); $to = $endTime.AddMinutes(10)
    $sum = [long]0
    foreach ($f in $AgentFiles) { if ($f.CreationTime -ge $from -and $f.CreationTime -le $to) { $sum += [long]$f.Length } }
    return $sum
}

foreach ($ev in $events) {
    $msg = $ev.Message

    # Determinar Status
    $status = "warning"
    if ($msg -match 'finished successfully|finished with Success') { $status = "success" }
    elseif ($msg -match 'finished with Warning') { $status = "warning" }
    elseif ($msg -match 'finished with (Error|Fail)') { $status = "failed" }

    # Extraer Nombre del Job
    $jobName = "Veeam Agent"
    if ($msg -match "'([^']+)'\s+finished") { $jobName = $Matches[1] }

    # Formatear detalles y recortar a 500 caracteres
    $details = ($msg -replace '\r?\n', ' ').Trim()
    if ($details.Length -gt 500) { $details = $details.Substring(0, 497) + '...' }

    $backedUpAt = $ev.TimeCreated.ToUniversalTime().ToString("yyyy-MM-ddTHH:mm:ssZ")
    $runSize    = if ($AgentFiles.Count) { Get-RunSize $ev.TimeCreated } else { [long]0 }

    $body = @{
        service_id       = $BackupServiceId
        job_name         = $jobName
        status           = $status
        size_bytes       = $runSize
        duration_seconds = 0
        details          = $details
        backed_up_at     = $backedUpAt
        script_version   = $SCRIPT_VERSION
        run_mode         = $RunMode
    } | ConvertTo-Json -Compress

    try {
        Invoke-RestMethod -Uri $INGEST_URL -Method POST -Headers $headers -Body ([Text.Encoding]::UTF8.GetBytes($body)) -ErrorAction Stop | Out-Null
        $icon = if ($status -eq 'success') { '✅' } elseif ($status -eq 'warning') { '⚠️' } else { '❌' }
        Write-Log "$icon $jobName → $status ($backedUpAt)$(if ($runSize) { ' | ' + [math]::Round($runSize/1MB,1) + ' MB' })"
        $reported++

        # Actualizar puntero y guardarlo ya: si el script se corta, no se reenvía lo mandado
        if (-not $latestEventTime -or $ev.TimeCreated -gt $latestEventTime) {
            $latestEventTime = $ev.TimeCreated
            $latestEventTime.ToString("o") | Out-File -FilePath $StateFile -Encoding UTF8 -Force
        }
    } catch {
        Write-Log "❌ $jobName Error al enviar a telemetría: $($_.Exception.Message)"
    }
}

if ($skippedRetries -gt 0) { Write-Log "($skippedRetries reintentos anteriores salteados; se envió solo el último por job)" }

# Guardar estado para la próxima ejecución
if ($latestEventTime) {
    $latestEventTime.ToString("o") | Out-File -FilePath $StateFile -Encoding UTF8 -Force
}

# Notificación a Uptime Kuma con el estado del último evento
if ($events.Count -gt 0 -and (Get-Command "Invoke-KumaBackup" -ErrorAction SilentlyContinue)) {
    $lastMsg = $events[-1].Message
    $kumaStatus = if ($lastMsg -match 'finished with (Error|Fail)') { 'down' }
                  elseif ($lastMsg -match 'finished with Warning') { 'warn' }
                  else { 'up' }
    Invoke-KumaBackup -Status $kumaStatus -Msg "Veeam: $reported evento(s) enviado(s) | últimas $lookbackHours hs"
}

Write-Log "Fin - $reported evento(s) enviado(s) a telemetria."

# Re-intento si el último evento fue warning o failed
if ($events.Count -gt 0) {
    $lastStatus = if ($events[-1].Message -match 'finished with (Error|Fail)') { 'failed' }
                  elseif ($events[-1].Message -match 'finished with Warning') { 'warning' }
                  else { 'success' }
    if ($lastStatus -ne 'success' -and (Get-Command Start-BackupRetry -ErrorAction SilentlyContinue)) {
        Start-BackupRetry -ScriptPath $MyInvocation.MyCommand.Path -LogFile $LogFile -SearchPattern '⚠️|❌|warning|failed'
    }
}
