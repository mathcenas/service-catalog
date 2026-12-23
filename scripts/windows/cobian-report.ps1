# =============================================================
# cobian-report.ps1 — Parsea logs de Cobian Reflector y reporta
# al Service Catalog (ingest-backup).
#
# Schedulear en Task Scheduler justo después de que termine Cobian
# (ej: 5 minutos después de la hora programada del backup):
#   pwsh.exe -NonInteractive -ExecutionPolicy Bypass -File "C:\Scripts\cobian-report.ps1"
#
# Reporta TODAS las tasks del log del día (ej: Respaldo-DiscoK y
# Respaldo-DiscoV) en un único resumen. Si al correr hay una task
# todavía en curso, espera (cada 5 min, hasta -MaxWaitMinutes) a que
# termine antes de reportar, así se puede schedulear a la misma hora
# que arranca Cobian sin que una copia larga quede como "failed".
#
# Requiere: config.ps1 en la misma carpeta con $SMB_SERVICE_ID y
# $SMB_INGEST_SECRET configurados. Si lo que copia Cobian no es la carpeta
# compartida, $COBIAN_SERVICE_ID y $COBIAN_INGEST_SECRET mandan el reporte
# a otro servicio (1.4.0).
# =============================================================

param(
    [int]$MaxWaitMinutes = 600
)

. "$PSScriptRoot\config.ps1"
try { [Net.ServicePointManager]::SecurityProtocol = [Net.ServicePointManager]::SecurityProtocol -bor 3072 } catch {}   # TLS 1.2 (Windows 7 / 2008 R2 arrancan con TLS 1.0)
[System.Net.WebRequest]::DefaultWebProxy = New-Object System.Net.WebProxy

$SCRIPT_VERSION = "1.5.1"

# "manual" si lo corre una persona, "scheduled" si es una tarea o un reintento automatico (-NonInteractive o
# sesion 0). El portal solo carga la hora de trabajo de un ticket cuando la copia buena se corrio a mano.
$RunMode = "scheduled"
try {
    if (([Environment]::GetCommandLineArgs() -notcontains "-NonInteractive") -and
        ([System.Diagnostics.Process]::GetCurrentProcess().SessionId -ne 0)) { $RunMode = "manual" }
} catch {}

# Servicio al que se reporta: $COBIAN_* si están los dos, si no el de la carpeta compartida
$TargetServiceId = $SMB_SERVICE_ID
$TargetSecret    = $SMB_INGEST_SECRET
if ((Get-Variable 'COBIAN_SERVICE_ID' -ErrorAction SilentlyContinue) -and $COBIAN_SERVICE_ID -and
    (Get-Variable 'COBIAN_INGEST_SECRET' -ErrorAction SilentlyContinue) -and $COBIAN_INGEST_SECRET) {
    $TargetServiceId = $COBIAN_SERVICE_ID
    $TargetSecret    = $COBIAN_INGEST_SECRET
}

if (-not (Get-Command Invoke-Kuma -ErrorAction SilentlyContinue)) {
    function Invoke-Kuma { param([string]$Status, [string]$Msg) }
}

try { [Console]::OutputEncoding = [System.Text.Encoding]::UTF8 } catch {}
$OutputEncoding = [System.Text.Encoding]::UTF8

# ---------- Config ----------
$COBIAN_LOG_DIR = "C:\Program Files\Cobian Reflector\Logs"

# Filtro opcional: si está vacío reporta todas las tasks del día.
# Si se completa (ej: "Compartida"), solo reporta tasks cuyo nombre contenga ese texto.
$TASK_FILTER = ""

# ---------- Log ----------
$LogDir  = "$PSScriptRoot\logs"
if (-not (Test-Path $LogDir)) { New-Item -ItemType Directory -Path $LogDir | Out-Null }
$ScriptLog = "$LogDir\cobian-report-$(Get-Date -Format 'yyyy-MM').log"
function Write-Log($msg) {
    $line = "$(Get-Date -Format 'yyyy-MM-dd HH:mm:ss') $msg"
    Add-Content -Path $ScriptLog -Value $line
    Write-Host $line
}
Get-ChildItem "$LogDir\cobian-report-*.log" | Where-Object { $_.LastWriteTime -lt (Get-Date).AddDays(-90) } | Remove-Item -Force

$headers = @{
    "Content-Type"    = "application/json; charset=utf-8"
    "apikey"          = $ANON_KEY
    "Authorization"   = "Bearer $ANON_KEY"
    "X-Ingest-Secret" = $TargetSecret
}

function Send-BackupReport($status, $jobName, $tasks, $totalBytes, $totalSeconds, $backedUpAt) {
    # $tasks = array de PSCustomObject con campos job, status, size (GB), dur (min)
    # -AsArray no existe en Windows PowerShell 5.1: el detalle por destino llegaba vacío
    $detailsJson = ConvertTo-Json -Compress -Depth 3 -InputObject @($tasks | ForEach-Object {
        @{
            job    = $_.job
            status = $_.status
            size   = [math]::Round($_.sizeBytes / 1GB, 2)
            dur    = [math]::Round($_.durationSeconds / 60, 1)
        }
    })

    $body = @{
        service_id       = $TargetServiceId
        job_name         = $jobName
        status           = $status
        size_bytes       = $totalBytes
        duration_seconds = $totalSeconds
        details          = $detailsJson
        backed_up_at     = $backedUpAt
        script_version   = $SCRIPT_VERSION
        run_mode         = $RunMode
    } | ConvertTo-Json -Compress -Depth 5
    try {
        Invoke-RestMethod -Uri $INGEST_URL -Method POST -Headers $headers -Body ([Text.Encoding]::UTF8.GetBytes($body)) -ErrorAction Stop | Out-Null
        Write-Log "  ✅ Reportado: [$status] $jobName ($($tasks.Count) tarea(s))"
    } catch {
        Write-Log "  ❌ ERROR al reportar: $_"
    }
    Invoke-Kuma -Status $(if ($status -eq 'failed') { 'down' } elseif ($status -eq 'warning') { 'warn' } else { 'up' }) -Msg $jobName
}

# Windows en español escribe "14,12 GB": con la coma el tamaño quedaba siempre en 0 (1.5.1).
# El último separador es el decimal; los anteriores, de miles.
function ConvertTo-LogNumber($text) {
    $i = $text.LastIndexOfAny([char[]]'.,')
    if ($i -ge 0) { $text = ($text.Substring(0, $i) -replace '[\.,]', '') + '.' + $text.Substring($i + 1) }
    return [double]::Parse($text, [Globalization.CultureInfo]::InvariantCulture)
}

function Parse-TaskBlock($block) {
    # Nombre de la task — aparece al inicio: Backing up the task "Files-task"
    $taskNameMatch = [regex]::Match($block, 'Backing up the task "([^"]+)"')
    $taskName = if ($taskNameMatch.Success) { $taskNameMatch.Groups[1].Value } else { "Unknown" }

    # Timestamp de inicio
    $startMatch = [regex]::Match($block, '(\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}) Backing up the task')
    $backedUpAt = if ($startMatch.Success) {
        [datetime]::ParseExact($startMatch.Groups[1].Value, 'yyyy-MM-dd HH:mm:ss', $null).ToUniversalTime().ToString("yyyy-MM-ddTHH:mm:ssZ")
    } else {
        (Get-Date).ToUniversalTime().ToString("yyyy-MM-ddTHH:mm:ssZ")
    }

    # Stats globales del bloque
    $statsMatch = [regex]::Match($block, 'Processed files:\s*(\d+).*?Backed up files:\s*(\d+).*?Backup size:\s*([\d\.,]+)\s*(MB|GB|KB|TB)')
    $processedFiles = if ($statsMatch.Success) { [int]$statsMatch.Groups[1].Value } else { 0 }
    $backedUpFiles  = if ($statsMatch.Success) { [int]$statsMatch.Groups[2].Value } else { 0 }
    $sizeValue      = if ($statsMatch.Success) { ConvertTo-LogNumber $statsMatch.Groups[3].Value } else { 0 }
    $sizeUnit       = if ($statsMatch.Success) { $statsMatch.Groups[4].Value } else { "MB" }
    $totalSizeBytes = switch ($sizeUnit) {
        "KB" { [long]($sizeValue * 1KB) }
        "MB" { [long]($sizeValue * 1MB) }
        "GB" { [long]($sizeValue * 1GB) }
        "TB" { [long]($sizeValue * 1TB) }
        default { 0 }
    }

    # Duración total
    $errMatch = [regex]::Match($block, 'Number of errors:\s*(\d+).*?Time elapsed:\s*(\d+)\s*hours?,\s*(\d+)\s*minutes?,\s*(\d+)\s*seconds?')
    $errorCount      = if ($errMatch.Success) { [int]$errMatch.Groups[1].Value } else { 0 }
    $durationSeconds = if ($errMatch.Success) {
        [int]$errMatch.Groups[2].Value * 3600 + [int]$errMatch.Groups[3].Value * 60 + [int]$errMatch.Groups[4].Value
    } else { 0 }

    $hasEnded = $block -match '\*\* Backup for the task .+ has ended \*\*'

    # ── Parsear por destino ──────────────────────────────────────────────────
    # Cada destino aparece como: Backing up "..." to "X:\ruta\..."
    # Extraemos todas las letras de unidad únicas mencionadas como destino
    $destDrives = [regex]::Matches($block, 'to "([A-Za-z]):\\') |
        ForEach-Object { $_.Groups[1].Value.ToUpper() } |
        Select-Object -Unique

    # Destinos con errores de creación de directorio (disco lleno, ruta no existe, etc.)
    # Formato: "V:\ruta" couldn't be created: (112) mensaje: [V:\ruta]
    $failedDrives = [regex]::Matches($block, '"([A-Za-z]):\\[^"]*" couldn''t be created') |
        ForEach-Object { $_.Groups[1].Value.ToUpper() } |
        Select-Object -Unique

    # Errores de acceso denegado (copia o listado de directorio fuente)
    # Se asocian a los destinos del bloque completo ya que ocurren al leer la fuente
    $accessDeniedCount = ([regex]::Matches($block, 'Acceso denegado|Access is denied|\(5\) Acceso') | Measure-Object).Count

    # Disco lleno por destino — línea: "V:\ruta..." couldn't be created: (112) Espacio en disco insuficiente
    $diskFullDrives = [regex]::Matches($block, '"([A-Za-z]):\\[^"]*" couldn''t be created:[^`n]*(?:Espacio en disco insuficiente|insufficient disk space|not enough space|112)') |
        ForEach-Object { $_.Groups[1].Value.ToUpper() } |
        Select-Object -Unique

    # Si no se detectaron destinos, caer en modo legacy (un solo reporte global)
    if ($destDrives.Count -eq 0) {
        $diskFull = $block -match 'Espacio en disco insuficiente|insufficient disk space|not enough space|\(112\)'
        $pathFail = $block -match "couldn't be created.*?\(3\)|El sistema no puede encontrar la ruta"
        $status = if (-not $hasEnded) { "failed" }
                  elseif ($diskFull)  { "failed" }
                  elseif ($pathFail -or ($errorCount -gt 0)) { "warning" }
                  else { "success" }
        $sizeMB = [math]::Round($totalSizeBytes / 1MB, 1)
        $details = "$backedUpFiles archivos — ${sizeMB} MB"
        if ($errorCount -gt 0) { $details += " — $errorCount errores" }
        return @([PSCustomObject]@{
            TaskName        = $taskName
            JobName         = $taskName
            Status          = $status
            SizeBytes       = $totalSizeBytes
            DurationSeconds = $durationSeconds
            Details         = $details
            BackedUpAt      = $backedUpAt
        })
    }

    # Cobian informa el tamaño sumando todos los destinos: se reparte entre los que copiaron
    $okDrives = @($destDrives | Where-Object { $failedDrives -notcontains $_ })

    # Construir un resultado por destino
    $results = @()
    foreach ($drive in ($destDrives + $failedDrives | Select-Object -Unique | Sort-Object)) {
        $isFailed   = $failedDrives -contains $drive
        $isDiskFull = $diskFullDrives -contains $drive

        $destStatus = if (-not $hasEnded) { "failed" }
                      elseif ($isDiskFull) { "failed" }
                      elseif ($isFailed)   { "warning" }
                      elseif ($accessDeniedCount -gt 0) { "warning" }
                      else { "success" }

        # Tamaño: los destinos fallidos (disco lleno o que no está) no recibieron datos
        $destSize = if ($isFailed) { 0 } else { [long]($totalSizeBytes / [math]::Max($okDrives.Count, 1)) }

        $destDetails = if ($isDiskFull)                  { "Disco lleno — backup no completado ($errorCount errores)" }
                       elseif ($isFailed)                { "Destino con errores de escritura" }
                       elseif ($accessDeniedCount -gt 0) { "$backedUpFiles archivos copiados — $accessDeniedCount archivo(s) con acceso denegado" }
                       else                              { "$backedUpFiles archivos copiados" }

        $results += [PSCustomObject]@{
            TaskName        = $taskName
            JobName         = "$taskName → ${drive}:"
            Status          = $destStatus
            SizeBytes       = $destSize
            DurationSeconds = if ($isFailed) { 0 } else { $durationSeconds }
            Details         = $destDetails
            BackedUpAt      = $backedUpAt
        }
    }

    return $results
}

# ---------- Parsear log de hoy ----------
# Cobian escribe el log en UTF-16 y lo deja abierto mientras corre: se abre compartido
# (ReadAllText falla con el archivo en uso) y se detecta la codificación por el BOM.
function Read-CobianLog($path) {
    $fs = $null; $sr = $null
    try {
        $fs = [System.IO.File]::Open($path, [System.IO.FileMode]::Open, [System.IO.FileAccess]::Read, [System.IO.FileShare]::ReadWrite)
        $sr = New-Object System.IO.StreamReader($fs, [System.Text.Encoding]::UTF8, $true)
        $text = $sr.ReadToEnd()
        # UTF-16 sin BOM: el texto queda lleno de caracteres nulos; se vuelve a leer como Unicode
        if ($text.Length -gt 0 -and ($text.ToCharArray() | Select-Object -First 200 | Where-Object { $_ -eq [char]0 }).Count -gt 20) {
            $fs.Position = 0
            $text = (New-Object System.IO.StreamReader($fs, [System.Text.Encoding]::Unicode, $false)).ReadToEnd()
        }
        return $text
    } catch { return "" }
    finally { if ($sr) { $sr.Dispose() } elseif ($fs) { $fs.Dispose() } }
}

# Un bloque por task: desde cada "Backing up the task" hasta el siguiente (o el final).
# (La expresión con lookahead que había antes devolvía bloques vacíos en .NET: todo salía "Unknown".)
function Split-CobianBlocks([string]$text) {
    $starts = @([regex]::Matches($text, '\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2} Backing up the task') | ForEach-Object { $_.Index })
    $out = @()
    for ($i = 0; $i -lt $starts.Count; $i++) {
        $end = if ($i -lt $starts.Count - 1) { $starts[$i + 1] } else { $text.Length }
        $out += [PSCustomObject]@{ Value = $text.Substring($starts[$i], $end - $starts[$i]) }
    }
    return ,$out
}

$today   = Get-Date -Format 'yyyy-MM-dd'
$logPath = Join-Path $COBIAN_LOG_DIR "Cobian Reflector $today.txt"

# Pasada la medianoche el log del día todavía no tiene ninguna task: usar el de ayer.
# ingest-backup descarta lo que ya se había cargado (mismo job y hora).
$todayContent = if (Test-Path $logPath) { Read-CobianLog $logPath } else { "" }
if ($todayContent -notmatch 'Backing up the task') {
    $yesterdayPath = Join-Path $COBIAN_LOG_DIR ("Cobian Reflector " + (Get-Date).AddDays(-1).ToString('yyyy-MM-dd') + ".txt")
    if (Test-Path $yesterdayPath) {
        Write-Log "El log de hoy no tiene tasks todavía — se usa el de ayer: $yesterdayPath"
        $logPath = $yesterdayPath
    }
}

if (-not (Test-Path $logPath)) {
    Write-Log "No se encontró log de hoy: $logPath"
    $fallbackTask = @([PSCustomObject]@{ job = "Cobian Reflector"; status = "failed"; sizeBytes = 0; durationSeconds = 0 })
    Send-BackupReport "failed" "Cobian Reflector — Resumen diario" $fallbackTask 0 0 (Get-Date).ToUniversalTime().ToString("yyyy-MM-ddTHH:mm:ssZ")
    exit 1
}

$content = Read-CobianLog $logPath

# Si la última task del log todavía no terminó, esperar. Durante una copia larga
# Cobian no escribe nada en el log por horas, así que no se puede usar la fecha
# de modificación del archivo para decidir: se espera hasta MaxWaitMinutes.
$waited = 0
while (-not [string]::IsNullOrWhiteSpace($content)) {
    $lastStart = [regex]::Matches($content, 'Backing up the task "([^"]+)"') | Select-Object -Last 1
    if (-not $lastStart) { break }
    $tail = $content.Substring($lastStart.Index)
    if ($tail -match '\*\* Backup for the task .+ has ended \*\*') { break }
    if ($waited -ge $MaxWaitMinutes) {
        Write-Log "La task '$($lastStart.Groups[1].Value)' sigue sin terminar después de $waited min — se reporta como fallida"
        break
    }
    Write-Log "Task '$($lastStart.Groups[1].Value)' en curso — esperando 5 min ($waited/$MaxWaitMinutes)"
    Start-Sleep -Seconds 300
    $waited += 5
    $content = Read-CobianLog $logPath
}

if ([string]::IsNullOrWhiteSpace($content)) {
    Write-Log "Log de hoy existe pero está vacío: $logPath — backup aún no ejecutado"
    exit 0
}

# Separar en bloques por task (cada "Backing up the task" abre uno)
# El cierre es la línea "** Backup for the task ... has ended **" + las dos líneas de stats
$blocks = Split-CobianBlocks $content

if ($blocks.Count -eq 0) {
    Write-Log "No se encontraron bloques de tarea en el log"
    $fallbackTask = @([PSCustomObject]@{ job = "Cobian Reflector"; status = "failed"; sizeBytes = 0; durationSeconds = 0 })
    Send-BackupReport "failed" "Cobian Reflector — Resumen diario" $fallbackTask 0 0 (Get-Date).ToUniversalTime().ToString("yyyy-MM-ddTHH:mm:ssZ")
    exit 1
}

Write-Log "Log de hoy: $logPath — $($blocks.Count) bloque(s) encontrado(s)"

# Parsear bloques — múltiples ejecuciones del mismo job_name: quedarse con la última
$seen = @{}
foreach ($m in $blocks) {
    $parsed = @(Parse-TaskBlock $m.Value)
    foreach ($p in $parsed) {
        $seen[$p.JobName] = $p
    }
}

$toReport = @($seen.Values | Sort-Object BackedUpAt)
if ($TASK_FILTER -ne "") {
    $toReport = @($toReport | Where-Object { $_.TaskName -match [regex]::Escape($TASK_FILTER) })
}

if ($toReport.Count -eq 0) {
    Write-Log "Ninguna task coincide con el filtro '$TASK_FILTER'"
    exit 0
}

foreach ($t in $toReport) {
    Write-Log "Job: $($t.JobName) | $($t.Status) | $($t.Details)"
}

# Armar array de rows para el JSON (tabla en el email/portal)
$taskRows = @($toReport | ForEach-Object {
    [PSCustomObject]@{
        job             = $_.JobName
        status          = $_.Status
        sizeBytes       = $_.SizeBytes
        durationSeconds = $_.DurationSeconds
    }
})

# Status global: failed si alguno falló, warning si alguno tuvo warning, success si todos OK
$globalStatus = if ($taskRows | Where-Object { $_.status -eq 'failed' }) { 'failed' }
               elseif ($taskRows | Where-Object { $_.status -eq 'warning' }) { 'warning' }
               else { 'success' }

$totalBytes   = ($taskRows | Measure-Object -Property sizeBytes -Sum).Sum
# Cobian informa una sola duración por task, no por destino: se suma una vez por corrida (1.5.1;
# antes una copia de 63 min a dos discos figuraba como 127)
$totalSeconds = 0
$toReport | Group-Object TaskName, BackedUpAt | ForEach-Object {
    $totalSeconds += ($_.Group | Measure-Object -Property DurationSeconds -Maximum).Maximum
}
$backedUpAt   = ($toReport | Sort-Object BackedUpAt | Select-Object -Last 1).BackedUpAt
$jobCount     = $taskRows.Count
# Nombre fijo: con la cantidad de destinos en el nombre, cada alta o baja de un destino creaba un job nuevo
$jobLabel     = "Cobian Reflector — Resumen diario"

Send-BackupReport $globalStatus $jobLabel $taskRows $totalBytes $totalSeconds $backedUpAt

Write-Log "Listo — $jobCount destino(s) reportados [$globalStatus]"
