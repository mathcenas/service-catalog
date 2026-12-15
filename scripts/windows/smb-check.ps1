# =============================================================
# smb-check.ps1 — Monitoreo y reporte ACL de carpeta compartida SMB
#
# Corre en el mismo servidor que hostea la carpeta compartida.
# Hace dos cosas:
#   1. Health check: verifica acceso, items, espacio libre → heartbeat
#   2. ACL snapshot: usuarios locales + permisos por share → ingest-nas-acl
#
# Schedulear en Task Scheduler (ej: cada 1 hora para health, semanal para ACL):
#   powershell.exe -NoProfile -ExecutionPolicy Bypass -File "C:\Scripts\smb-check.ps1"
#
# Para correr solo el ACL snapshot manualmente:
#   powershell.exe -NoProfile -ExecutionPolicy Bypass -File "C:\Scripts\smb-check.ps1" -AclOnly
#
# Requiere en config.ps1:
#   $SMB_SERVICE_ID    — UUID del servicio en la app
#   $SMB_INGEST_SECRET — Ingest secret del servicio SMB
#   $SMB_KUMA_PUSH_URL — Push monitor de Kuma para el share
#   $SMB_PATH          — Ruta local de la carpeta, ej: C:\Compartidos\Ventas
#                        o ruta UNC local: \\localhost\Ventas
#   $SMB_PATHS         — (1.2.0, opcional) varias carpetas en el mismo reporte, ej:
#                        $SMB_PATHS = @("\\localhost\Clientes", "\\localhost\Contabilidad", "D:\Escaneos")
#                        Cada hora revisa todas: falla si alguna no se puede abrir, aviso si alguna está
#                        vacía o con poco disco. Si se completa, $SMB_PATH no hace falta.
#
# Carpeta de OTRO equipo (unidad de red Z: o \\nas\share):
#   Solo hace el health check (heartbeat del servicio del NAS). El ACL NO se
#   manda: este Windows no puede leer usuarios ni permisos del NAS, y antes
#   terminaba reportando las carpetas del propio Windows. El ACL del NAS lo
#   manda el NAS (scripts/nas/report-smb-acl.sh).
#   En tareas programadas usá la ruta UNC (\\nas\share): las letras de unidad
#   de red solo existen en la sesión del usuario que las mapeó.
# =============================================================

param([switch]$AclOnly)

. "$PSScriptRoot\config.ps1"
try { [Net.ServicePointManager]::SecurityProtocol = [Net.ServicePointManager]::SecurityProtocol -bor 3072 } catch {}   # TLS 1.2 (Windows 7 / 2008 R2 arrancan con TLS 1.0)
[System.Net.WebRequest]::DefaultWebProxy = New-Object System.Net.WebProxy

$SCRIPT_VERSION = "1.3.0"

if (-not (Get-Command Invoke-Kuma -ErrorAction SilentlyContinue)) {
    function Invoke-Kuma { param([string]$Status, [string]$Msg) }
}

function Invoke-SmbKuma {
    param([string]$Status, [string]$Msg)
    if (-not $SMB_KUMA_PUSH_URL) { return }
    $base = $SMB_KUMA_PUSH_URL -replace '\?.*', ''
    $url  = "${base}?status=${Status}&msg=$([uri]::EscapeDataString($Msg))&ping=0"
    try { Invoke-RestMethod -Uri $url -Method Get -TimeoutSec 10 | Out-Null } catch {}
}

try { [Console]::OutputEncoding = [System.Text.Encoding]::UTF8 } catch {}
$OutputEncoding = [System.Text.Encoding]::UTF8

# ---------- Log ----------
$LogDir  = "$PSScriptRoot\logs"
if (-not (Test-Path $LogDir)) { New-Item -ItemType Directory -Path $LogDir | Out-Null }
$LogFile = "$LogDir\smb-check-$(Get-Date -Format 'yyyy-MM').log"
function Write-Log($msg) {
    $line = "$(Get-Date -Format 'yyyy-MM-dd HH:mm:ss') $msg"
    Add-Content -Path $LogFile -Value $line -Encoding UTF8
    Write-Host $line
}
Get-ChildItem "$LogDir\smb-check-*.log" -ErrorAction SilentlyContinue |
    Where-Object { $_.LastWriteTime -lt (Get-Date).AddDays(-90) } |
    Remove-Item -Force

$BaseUrl          = ($INGEST_URL -replace '/functions/v1/.*', '')
if (-not $BaseUrl) { $BaseUrl = ($HEARTBEAT_URL -replace '/functions/v1/.*', '') }
$AclIngestUrl     = "$BaseUrl/functions/v1/ingest-nas-acl"

$headersHeartbeat = @{
    "Content-Type"    = "application/json; charset=utf-8"
    "apikey"          = $ANON_KEY
    "Authorization"   = "Bearer $ANON_KEY"
    "X-Ingest-Secret" = $SMB_INGEST_SECRET
}
$headersAcl = @{
    "Content-Type"    = "application/json; charset=utf-8"
    "apikey"          = $ANON_KEY
    "Authorization"   = "Bearer $ANON_KEY"
    "X-Ingest-Secret" = $SMB_INGEST_SECRET
}

Write-Log "=== inicio smb-check | HOST=$env:COMPUTERNAME | AclOnly=$AclOnly ==="

# 1.2.0: varias carpetas ($SMB_PATHS) o una sola ($SMB_PATH, como antes)
$SmbPaths = @()
if (Get-Variable SMB_PATHS -ErrorAction SilentlyContinue) { $SmbPaths = @($SMB_PATHS | Where-Object { $_ }) }
if (-not $SmbPaths.Count -and $SMB_PATH) { $SmbPaths = @($SMB_PATH) }
if (-not $SMB_PATH -and $SmbPaths.Count) { $SMB_PATH = $SmbPaths[0] }

# ¿La carpeta es de otro equipo? (unidad de red mapeada o UNC a otro host)
$SmbRemoteRoot = $null
if ($SMB_PATH) {
    if ($SMB_PATH -match '^\\\\([^\\]+)\\') {
        $uncHost = $Matches[1]
        if ($uncHost -notin @('localhost', '127.0.0.1', '.', $env:COMPUTERNAME)) { $SmbRemoteRoot = $SMB_PATH }
    } elseif ($SMB_PATH -match '^([A-Za-z]):') {
        $letter = $Matches[1]
        $psd = Get-PSDrive -Name $letter -ErrorAction SilentlyContinue
        if ($psd -and $psd.DisplayRoot -and $psd.DisplayRoot.StartsWith('\\')) {
            $SmbRemoteRoot = $psd.DisplayRoot
        } else {
            $ld = Get-CimInstance Win32_LogicalDisk -Filter "DeviceID='${letter}:'" -ErrorAction SilentlyContinue
            if ($ld -and $ld.DriveType -eq 4) { $SmbRemoteRoot = if ($ld.ProviderName) { $ld.ProviderName } else { "${letter}:" } }
        }
        # La letra no existe en esta sesión (tarea programada): un disco local siempre existe,
        # así que es una unidad de red que no está montada para este usuario
        if (-not $psd -and -not (Test-Path "${letter}:\")) {
            $SmbRemoteRoot = "${letter}: (unidad de red no montada en esta sesión)"
            Write-Log "WARN: la unidad ${letter}: no existe en esta sesión. En tareas programadas usá la ruta UNC (\\servidor\carpeta) en `$SMB_PATH."
        }
    }
}
if ($SmbRemoteRoot) { Write-Log "Carpeta remota: $SmbRemoteRoot — solo health check, el ACL lo reporta el equipo que la comparte" }

# ==============================================================
# PARTE 1 — HEALTH CHECK (omitir si -AclOnly)
# ==============================================================
if (-not $AclOnly) {

    if (-not $SmbPaths.Count) {
        Write-Log "ERROR: SMB_PATH / SMB_PATHS no configurado en config.ps1"
        exit 1
    }

    function Send-Heartbeat($status, $message, $payload) {
        $body = @{
            service_id = $SMB_SERVICE_ID
            source     = "smb-check"
            status     = $status
            message    = $message
            payload    = $payload
        } | ConvertTo-Json -Compress -Depth 6
        try {
            Invoke-RestMethod -Uri $HEARTBEAT_URL -Method POST -Headers $headersHeartbeat -Body ([Text.Encoding]::UTF8.GetBytes($body)) -ErrorAction Stop | Out-Null
            Write-Log "Heartbeat: $status — $message"
        } catch {
            Write-Log "ERROR heartbeat: $_"
        }
        Invoke-SmbKuma -Status $(if ($status -eq 'error') { 'down' } elseif ($status -eq 'warning') { 'warn' } else { 'up' }) -Msg $message
    }

    # Revisa una carpeta: se puede abrir, cuántos elementos tiene, el último modificado y el disco libre
    function Test-SmbFolder([string]$path) {
        $r = @{ path = $path; status = "ok"; issues = @(); item_count = $null; latest_item = $null; latest_date = $null; age_hours = $null; free_gb = $null; error = $null }
        if (-not (Test-Path $path)) { $r.status = "error"; $r.issues += "no se encuentra"; $r.error = "Ruta no encontrada"; return $r }
        try {
            $items = @(Get-ChildItem -Path $path -ErrorAction Stop)
            $r.item_count = $items.Count
            $latest = $items | Sort-Object LastWriteTime -Descending | Select-Object -First 1
            $r.latest_item = if ($latest) { $latest.Name } else { "(vacío)" }
            if ($latest) {
                $r.latest_date = $latest.LastWriteTime.ToString("yyyy-MM-ddTHH:mm:ss")
                $r.age_hours = [math]::Round(((Get-Date) - $latest.LastWriteTime).TotalHours, 1)
            }
        } catch {
            $r.status = "error"; $r.issues += "no se puede abrir"; $r.error = $_.Exception.Message; return $r
        }
        # Espacio libre: con \\localhost\Share se busca la carpeta real del share;
        # con una ruta de otro equipo no se puede saber desde acá (queda vacío)
        try {
            $localPath = $path
            if ($path -match '^\\\\([^\\]+)\\([^\\]+)') {
                $localPath = $null
                if ($Matches[1] -in @('localhost', '127.0.0.1', '.', $env:COMPUTERNAME)) {
                    $sh = Get-SmbShare -Name $Matches[2] -ErrorAction SilentlyContinue
                    if ($sh) { $localPath = $sh.Path }
                }
            }
            if ($localPath -and $localPath -match '^([A-Za-z]):') {
                $disk = Get-PSDrive -Name $Matches[1] -ErrorAction SilentlyContinue
                if ($disk -and $disk.Free) { $r.free_gb = [math]::Round($disk.Free / 1GB, 2) }
            }
        } catch {}
        if ($r.item_count -eq 0) { $r.status = "warning"; $r.issues += "vacía" }
        if ($r.free_gb -ne $null -and $r.free_gb -lt 1) { $r.status = "warning"; $r.issues += "espacio libre bajo: $($r.free_gb) GB" }
        return $r
    }

    $results = @()
    foreach ($pth in $SmbPaths) {
        $res = Test-SmbFolder $pth
        Write-Log "Path: $pth | $($res.status) | Items: $($res.item_count) | Último: $($res.latest_item) | Libre: $($res.free_gb) GB$(if ($res.error) { " | $($res.error)" })"
        $results += $res
    }
    $bad  = @($results | Where-Object { $_.status -eq "error" })
    $warn = @($results | Where-Object { $_.status -eq "warning" })
    $status = if ($bad.Count) { "error" } elseif ($warn.Count) { "warning" } else { "ok" }
    $label = { param($x) ($x.path -replace '^\\\\[^\\]+\\', '') }
    if ($SmbPaths.Count -eq 1) {
        $r0 = $results[0]
        $message = if ($r0.status -eq "error") { "Error en $($r0.path): $($r0.error)" }
            elseif ($r0.issues.Count) { ($r0.issues | ForEach-Object { if ($_ -eq "vacía") { "Carpeta vacía" } else { $_.Substring(0,1).ToUpper() + $_.Substring(1) } }) -join " | " }
            else { "Share OK — $($r0.item_count) elementos | Último: $($r0.latest_item)$(if ($r0.age_hours -ne $null) { " ($($r0.age_hours)h)" })" }
    } else {
        $okN = @($results | Where-Object { $_.status -eq "ok" }).Count
        $problems = @($bad + $warn | ForEach-Object { "$(& $label $_): $($_.issues -join ', ')" })
        $message = if ($problems.Count) { "$okN/$($results.Count) carpetas OK · " + ($problems -join " · ") } else { "$($results.Count) carpetas OK" }
    }

    # Sesiones SMB activas: solo si este equipo es el servidor de archivos. Agregado (cantidad), sin nombres,
    # así es seguro para el heartbeat que baja el cliente. El detalle de quién está conectado va solo al ACL (interno).
    $smbSessN = $null; $smbOpenN = $null
    if (-not $SmbRemoteRoot) {
        try { $smbSessN = @(Get-SmbSession -ErrorAction Stop | Select-Object -ExpandProperty ClientUserName -Unique).Count } catch {}
        try { $smbOpenN = @(Get-SmbOpenFile -ErrorAction SilentlyContinue).Count } catch {}
    }

    # Los campos de antes (path, item_count…) son los de la primera carpeta; "shares" trae todas
    $first = $results[0]
    Send-Heartbeat $status $message @{
        smb_sessions   = $smbSessN
        smb_open_files = $smbOpenN
        path           = $first.path
        item_count     = $first.item_count
        latest_item    = $first.latest_item
        latest_date    = $first.latest_date
        age_hours      = $first.age_hours
        free_gb        = $first.free_gb
        shares         = @($results | ForEach-Object { @{ path = $_.path; status = $_.status; issues = ($_.issues -join ', '); item_count = $_.item_count; latest_item = $_.latest_item; latest_date = $_.latest_date; age_hours = $_.age_hours; free_gb = $_.free_gb; error = $_.error } })
        script_version = $SCRIPT_VERSION
    }
}

# ==============================================================
# PARTE 2 — ACL SNAPSHOT (siempre corre, o solo con -AclOnly)
# ==============================================================
if ($SmbRemoteRoot) {
    Write-Log "ACL omitido: $SMB_PATH es de otro equipo ($SmbRemoteRoot). Get-SmbShare/Get-LocalUser leerían este Windows, no el NAS."
    Write-Log "=== fin smb-check ==="
    exit 0
}

Write-Log "Recopilando shares SMB y usuarios..."

$shares = @()
try {
    foreach ($share in (Get-SmbShare | Where-Object { $_.Special -eq $false })) {
        $perms = @()
        try {
            foreach ($ace in (Get-SmbShareAccess -Name $share.Name -ErrorAction Stop)) {
                $accessRight = switch ($ace.AccessRight) {
                    'Full'   { 'read/write' }
                    'Change' { 'read/write' }
                    'Read'   { 'read only' }
                    default  { 'no access' }
                }
                $aceName = if ($ace.AccountName -match '\\') { $ace.AccountName.Split('\')[1] } else { $ace.AccountName }
                $objType = 'user'
                try {
                    $grp = [ADSI]"WinNT://./$aceName,group" 2>$null
                    if ($grp.Name) { $objType = 'group' }
                } catch {}
                $perms += @{
                    type   = $objType
                    name   = $aceName
                    access = $accessRight
                    perms  = if ($ace.AccessRight -eq 'Read') { 5 } elseif ($ace.AccessRight -in 'Full','Change') { 7 } else { 0 }
                }
            }
        } catch {
            Write-Log "WARN: permisos de '$($share.Name)': $_"
        }

        # Espacio del disco donde vive el share
        $diskInfo = @{}
        if ($share.Path) {
            try {
                $qualifier = Split-Path -Qualifier $share.Path
                $driveObj  = Get-PSDrive -Name $qualifier.TrimEnd(':') -ErrorAction SilentlyContinue
                if ($driveObj) {
                    $totalGB = [math]::Round(($driveObj.Used + $driveObj.Free) / 1GB, 1)
                    $freeGB  = [math]::Round($driveObj.Free / 1GB, 2)
                    $usedPct = if (($driveObj.Used + $driveObj.Free) -gt 0) {
                        [math]::Round($driveObj.Used / ($driveObj.Used + $driveObj.Free) * 100)
                    } else { 0 }
                    $diskInfo = @{ disk_total_gb = $totalGB; disk_free_gb = $freeGB; disk_used_pct = $usedPct }
                }
            } catch {}
        }

        $entry = @{
            smb_name     = $share.Name
            folder_name  = $share.Name
            rel_path     = $share.Path
            comment      = $share.Description
            readonly     = $false
            guest_access = $false
            enabled      = $true
            users        = @($perms | Where-Object { $_.type -eq 'user' })
            groups       = @($perms | Where-Object { $_.type -eq 'group' })
        }
        foreach ($k in $diskInfo.Keys) { $entry[$k] = $diskInfo[$k] }
        $shares += $entry
    }
} catch {
    Write-Log "ERROR al obtener shares: $_"
}

$users = @()
try {
    foreach ($u in (Get-LocalUser | Where-Object { $_.Enabled -eq $true })) {
        $groups = @()
        try {
            $groups = @(Get-LocalGroup | Where-Object {
                (Get-LocalGroupMember -Group $_.Name -ErrorAction SilentlyContinue |
                    Where-Object { $_.Name -like "*\$($u.Name)" }).Count -gt 0
            } | Select-Object -ExpandProperty Name)
        } catch {}

        $lastLogin = $null
        if ($u.LastLogon -and $u.LastLogon -gt [datetime]'1970-01-01') {
            $lastLogin = $u.LastLogon.ToString('ddd, dd MMM yyyy HH:mm:ss UTC')
        }

        $users += @{
            name       = $u.Name
            uid        = $u.SID.Value
            comment    = $u.Description
            groups     = $groups
            last_login = $lastLogin
        }
    }
} catch {
    Write-Log "ERROR al obtener usuarios: $_"
}

# Sesiones SMB en vivo (quién está conectado AHORA). SOLO va al snapshot interno (ingest-nas-acl),
# nunca al heartbeat del cliente. Sirve para ver carga y destrabar Memory si alguien lo dejó abierto.
$smbSessions = @()
try {
    foreach ($se in (Get-SmbSession -ErrorAction SilentlyContinue)) {
        $u = if ("$($se.ClientUserName)" -match '\\') { $se.ClientUserName.Split('\')[1] } else { "$($se.ClientUserName)" }
        $smbSessions += @{ user = $u; computer = "$($se.ClientComputerName)"; num_opens = [int]$se.NumOpens }
    }
} catch { Write-Log "WARN: sesiones SMB: $_" }

Write-Log "Shares: $($shares.Count) | Usuarios: $($users.Count) | Sesiones: $($smbSessions.Count)"

$aclPayload = @{
    service_id   = $SMB_SERVICE_ID
    hostname     = $env:COMPUTERNAME
    generated_at = (Get-Date).ToUniversalTime().ToString('yyyy-MM-ddTHH:mm:ssZ')
    shares       = $shares
    users        = $users
    sessions     = $smbSessions
} | ConvertTo-Json -Depth 6 -Compress

Write-Log "Enviando ACL snapshot a $AclIngestUrl ..."
try {
    $response = Invoke-RestMethod -Uri $AclIngestUrl -Method Post -Headers $headersAcl -Body ([Text.Encoding]::UTF8.GetBytes($aclPayload)) -ErrorAction Stop
    Write-Log "ACL OK: shares=$($response.shares) usuarios=$($response.users)"
} catch {
    $code = $_.Exception.Response.StatusCode.value__
    Write-Log "ERROR ACL HTTP $code | $_"
}

Write-Log "=== fin smb-check ==="
