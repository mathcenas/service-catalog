# =============================================================
# system-health.ps1 — Hardware + red + speedtest (opcional)
# Schedulear en Task Scheduler cada 1 hora
# Requiere: config.ps1 en la misma carpeta
#
# ACTUALIZAR (PowerShell, correr como Admin):
#   $dest = "C:\Scripts\system-health.ps1"
#   Invoke-WebRequest -Uri "https://raw.githubusercontent.com/mathcenas/service-catalog/main/scripts/windows/system-health.ps1" -OutFile $dest
# =============================================================

. "$PSScriptRoot\config.ps1"
[System.Net.WebRequest]::DefaultWebProxy = New-Object System.Net.WebProxy
# TLS 1.2 desde el principio: Windows 7 / Server 2008 R2 (.NET 4.x) arrancan solo con TLS 1.0 y Supabase lo rechaza
# ("Could not create SSL/TLS secure channel"). 3072 = Tls12 (el nombre no existe en .NET 4.0).
try { [Net.ServicePointManager]::SecurityProtocol = [Net.ServicePointManager]::SecurityProtocol -bor 3072 } catch {}
# Puerto escuchando: Get-NetTCPConnection no existe en Windows 7 → netstat
function Test-PortListening([int]$port) {
    if (Get-Command Get-NetTCPConnection -ErrorAction SilentlyContinue) {
        return (@(Get-NetTCPConnection -LocalPort $port -State Listen -ErrorAction SilentlyContinue).Count -gt 0)
    }
    return [bool](netstat -an | Select-String -Pattern "^\s*TCP\s+\S+:$port\s+\S+\s+(LISTENING|ESCUCHANDO)" -Quiet)
}

$SCRIPT_VERSION = "1.25.0"

try { [Console]::OutputEncoding = [System.Text.Encoding]::UTF8 } catch {}
$OutputEncoding = [System.Text.Encoding]::UTF8

# ---------- Log local con retención mensual ----------
$LogDir  = "$PSScriptRoot\logs"
if (-not (Test-Path $LogDir)) { New-Item -ItemType Directory -Path $LogDir | Out-Null }
$LogFile = "$LogDir\system-health-$(Get-Date -Format 'yyyy-MM').log"
function Write-Log($msg) {
    $line = "$(Get-Date -Format 'yyyy-MM-dd HH:mm:ss') $msg"
    Add-Content -Path $LogFile -Value $line
    Write-Host $line
}
# Borrar logs de más de 31 días
Get-ChildItem "$LogDir\system-health-*.log" | Where-Object { $_.LastWriteTime -lt (Get-Date).AddDays(-90) } | Remove-Item -Force

$headers = @{
    "Content-Type"    = "application/json; charset=utf-8"
    "apikey"          = $ANON_KEY
    "Authorization"   = "Bearer $ANON_KEY"
    "X-Ingest-Secret" = $INGEST_SECRET
}

# ---------- IPs (pública WAN + local) ----------
$publicIp = $null
try {
    $publicIp = (Invoke-RestMethod -Uri "https://api.ipify.org" -TimeoutSec 5 -ErrorAction Stop).Trim()
} catch {
    try {
        $publicIp = (Invoke-RestMethod -Uri "https://checkip.amazonaws.com" -TimeoutSec 5 -ErrorAction Stop).Trim()
    } catch {}
}

$localIp = $null
$tailscaleIp = $null
$macAddress = $null
try {
    # IP de la placa que tiene la ruta por defecto (la LAN real): evita los adaptadores virtuales
    # de Hyper-V/WSL/Docker (172.x, 192.168.x internos), Tailscale y APIPA
    $route = Get-NetRoute -DestinationPrefix '0.0.0.0/0' -ErrorAction Stop |
        Sort-Object { $_.RouteMetric + $_.InterfaceMetric } | Select-Object -First 1
    if ($route) {
        $localIp = (Get-NetIPAddress -AddressFamily IPv4 -InterfaceIndex $route.ifIndex -ErrorAction Stop |
            Where-Object { $_.IPAddress -notmatch '^(127\.|169\.254\.)' } | Select-Object -First 1).IPAddress
        try { $macAddress = ((Get-NetAdapter -InterfaceIndex $route.ifIndex -ErrorAction Stop).MacAddress -replace '-', ':') } catch {}
    }
} catch {}
if (-not $localIp) {
    try {
        $localIp = (Get-NetIPAddress -AddressFamily IPv4 -ErrorAction Stop |
            Where-Object { $_.PrefixOrigin -ne 'WellKnown' -and $_.IPAddress -notmatch '^(127\.|169\.254\.|100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\.)' } |
            Sort-Object { $_.InterfaceMetric } |
            Select-Object -First 1).IPAddress
    } catch {}
}
try {
    # IP de Tailscale (100.64.0.0/10), si está instalado
    $tailscaleIp = (Get-NetIPAddress -AddressFamily IPv4 -ErrorAction Stop |
        Where-Object { $_.IPAddress -match '^100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\.' -or $_.InterfaceAlias -match 'Tailscale' } |
        Select-Object -First 1).IPAddress
} catch {}
try {
    # Todas las IPv4 del equipo (sin loopback, APIPA ni Tailscale): el portal corrige la "Server IP"
    # cargada a mano si el equipo ya no la tiene
    $localIps = @(Get-NetIPAddress -AddressFamily IPv4 -ErrorAction Stop |
        Where-Object { $_.IPAddress -notmatch '^(127\.|169\.254\.|100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\.)' } |
        ForEach-Object { $_.IPAddress } | Sort-Object -Unique)
} catch { $localIps = @() }
if (-not (Get-Command Get-NetIPAddress -ErrorAction SilentlyContinue)) {
    # Windows 7 / 2008 R2 no tienen Get-NetIPAddress: mismos datos por WMI (1.23.0). La LAN es la placa con puerta de enlace
    try {
        $tsRx  = '^100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\.'
        $nics  = @(Get-WmiObject Win32_NetworkAdapterConfiguration -Filter 'IPEnabled=True' -ErrorAction Stop)
        $allV4 = @($nics | ForEach-Object { $_.IPAddress } | Where-Object { $_ -match '^\d+\.\d+\.\d+\.\d+$' -and $_ -notmatch '^(127\.|169\.254\.)' })
        $tailscaleIp = $allV4 | Where-Object { $_ -match $tsRx } | Select-Object -First 1
        $localIps = @($allV4 | Where-Object { $_ -notmatch $tsRx } | Sort-Object -Unique)
        $lanNic = $nics | Where-Object { $_.DefaultIPGateway } | Sort-Object { $_.IPConnectionMetric } | Select-Object -First 1
        if ($lanNic) {
            $localIp = $lanNic.IPAddress | Where-Object { $localIps -contains $_ } | Select-Object -First 1
            if ($localIp) { $macAddress = $lanNic.MACAddress }
        }
        if (-not $localIp) { $localIp = $localIps | Select-Object -First 1 }
    } catch {}
}

# ---------- 1. HARDWARE (CPU / RAM / Disco C:) ----------
# Uso real del procesador: promedio de 15 s con este script quieto (1.22.0). LoadPercentage mide el último segundo,
# justo cuando arranca PowerShell: un equipo sin uso figuraba en 35-40 % todo el día.
function Get-CpuAverage([int]$Seconds = 15) {
    try {
        $q = { Get-CimInstance Win32_PerfRawData_PerfOS_Processor -Filter "Name='_Total'" -ErrorAction Stop }
        Start-Sleep -Seconds 3
        $a = & $q; Start-Sleep -Seconds $Seconds; $b = & $q
        $time = [double]$b.Timestamp_Sys100NS - [double]$a.Timestamp_Sys100NS
        if ($time -le 0) { return $null }
        # El contador guarda el tiempo libre: lo usado es el resto
        $pct = 100 * (1 - ([double]$b.PercentProcessorTime - [double]$a.PercentProcessorTime) / $time)
        return [math]::Round([math]::Min(100, [math]::Max(0, $pct)), 1)
    } catch { return $null }
}
$cpuAverage = Get-CpuAverage
try {
    $cpuObj    = Get-CimInstance Win32_Processor
    $cpuUsage  = if ($null -ne $cpuAverage) { $cpuAverage } else { ($cpuObj | Measure-Object -Property LoadPercentage -Average).Average }
    $cpuName   = ($cpuObj | Select-Object -First 1).Name -replace '\s+', ' '
    $cpuCores  = ($cpuObj | Measure-Object -Property NumberOfCores -Sum).Sum
    $cpuThreads = ($cpuObj | Measure-Object -Property NumberOfLogicalProcessors -Sum).Sum

    $os        = Get-CimInstance Win32_OperatingSystem
    $ramUsePct = [math]::Round((($os.TotalVisibleMemorySize - $os.FreePhysicalMemory) / $os.TotalVisibleMemorySize) * 100, 1)
    $ramTotalGB = [math]::Round($os.TotalVisibleMemorySize / 1MB, 1)

    $diskC      = Get-CimInstance Win32_LogicalDisk -Filter "DeviceID='C:'"
    $diskUsePct = [math]::Round((($diskC.Size - $diskC.FreeSpace) / $diskC.Size) * 100, 1)
    $diskFreeGB = [math]::Round($diskC.FreeSpace / 1GB, 1)
} catch {
    $cpuUsage = 0; $cpuName = $null; $cpuCores = 0; $cpuThreads = 0
    $ramUsePct = 0; $ramTotalGB = 0; $diskUsePct = 0; $diskFreeGB = 0
}

# ---------- Memoria instalada y placa ----------
# Para saber si se puede ampliar (Roadmap → Mejoras). El máximo es el que declara el BIOS: puede no ser exacto.
function Get-HardwareInfo {
    try {
        $cs = Get-CimInstance Win32_ComputerSystem -ErrorAction Stop
        $id = "$($cs.Manufacturer) $($cs.Model)"
        $info = [ordered]@{ virtual = [bool]($id -match 'VMware|Virtual|QEMU|KVM|Xen|innotek|Bochs'); model = ($id -replace '\s+', ' ').Trim() }
        if ($info.virtual) { return $info }
        $slots = 0; $maxKB = [double]0
        foreach ($a in @(Get-CimInstance Win32_PhysicalMemoryArray -ErrorAction Stop | Where-Object { $_.Use -eq 3 })) {
            $slots += [int]$a.MemoryDevices
            $maxKB += if ($a.MaxCapacityEx) { [double]$a.MaxCapacityEx } else { [double]$a.MaxCapacity }   # Windows 7 no trae MaxCapacityEx
        }
        $types = @{ 20 = 'DDR'; 21 = 'DDR2'; 24 = 'DDR3'; 26 = 'DDR4'; 34 = 'DDR5' }
        $forms = @{ 8 = 'DIMM'; 12 = 'SO-DIMM' }   # SO-DIMM = la de notebooks y mini PC
        $info.ram_slots  = $slots
        $info.ram_max_gb = [math]::Round($maxKB / 1MB)
        $info.ram_modules = @(Get-CimInstance Win32_PhysicalMemory -ErrorAction Stop | ForEach-Object {
            [ordered]@{ slot = "$($_.DeviceLocator)".Trim(); gb = [math]::Round($_.Capacity / 1GB, 1); type = $types[[int]$_.SMBIOSMemoryType]; form = $forms[[int]$_.FormFactor]
                        mhz = [int]$_.Speed; part = "$($_.PartNumber)".Trim() }
        })
        return $info
    } catch { return $null }
}
$hardware = Get-HardwareInfo

$hwStatus = if   ($diskUsePct -gt 90 -or $ramUsePct -gt 92 -or $cpuUsage -gt 95) { "failed" }
            elseif ($diskUsePct -gt 75 -or $ramUsePct -gt 80 -or $cpuUsage -gt 80) { "warning" }
            else { "success" }

# ---------- SMART (salud de discos físicos) ----------
$CHECK_SMART = if (
    Get-Variable 'CHECK_SMART' -ErrorAction SilentlyContinue
) { $CHECK_SMART } else { $true }

$diskSmartList = @()

if (-not $CHECK_SMART) {

    Write-Log "⏭️ SMART — omitido (CHECK_SMART = false en config.ps1)"

} else {

    try {

        # Windows 7 / 2008 R2 no tienen Get-PhysicalDisk: sin SMART por esta vía (no es un error)
        if (-not (Get-Command Get-PhysicalDisk -ErrorAction SilentlyContinue)) { throw "no disponible en este Windows (sin Get-PhysicalDisk)" }
        $physDisks = Get-PhysicalDisk -ErrorAction Stop

        foreach ($pd in $physDisks) {

            if ($pd.BusType -eq 'NVMe') { $devType = 'NVMe' }
            elseif ($pd.MediaType -eq 'SSD') { $devType = 'SSD' }
            elseif ($pd.MediaType -eq 'HDD') { $devType = 'HDD' }
            else { $devType = [string]$pd.MediaType }

            $smartStatus = [string]$pd.HealthStatus
            $opStatus    = [string]$pd.OperationalStatus

            $tempC       = $null
            $pohours     = $null
            $readErrors  = $null
            $writeErrors = $null
            $wearLevel   = $null

            try {
                $rel = Get-StorageReliabilityCounter `
                    -PhysicalDisk $pd `
                    -ErrorAction Stop

                if ($null -ne $rel.Temperature -and $rel.Temperature -gt 0) {
                    $tempC = [int]$rel.Temperature
                }
                if ($null -ne $rel.PowerOnHours) {
                    $pohours = [int]$rel.PowerOnHours
                }
                if ($null -ne $rel.ReadErrorsUncorrected) {
                    $readErrors = [int]$rel.ReadErrorsUncorrected
                }
                if ($null -ne $rel.WriteErrorsUncorrected) {
                    $writeErrors = [int]$rel.WriteErrorsUncorrected
                }
                if ($null -ne $rel.Wear -and $rel.Wear -ge 0) {
                    $wearLevel = [int]$rel.Wear
                }
            } catch {}

            $capGB  = if ($pd.Size -gt 0) { [math]::Round($pd.Size / 1GB, 0) } else { $null }
            $capStr = if ($capGB) { "${capGB} GB" } else { "" }

            switch ($smartStatus) {
                'Healthy'   { $dStatus = 'ok' }
                'Warning'   { $dStatus = 'warning' }
                'Unhealthy' { $dStatus = 'error' }
                default     { $dStatus = 'warning' }
            }

            if ($null -ne $tempC) {
                # NVMe trabaja normalmente a 60-70 °C; SATA/HDD más frescos
                $tWarn = if ($devType -eq 'NVMe') { 70 } else { 55 }
                $tErr  = if ($devType -eq 'NVMe') { 80 } else { 65 }
                if ($tempC -gt $tErr) { $dStatus = 'error' }
                elseif ($tempC -gt $tWarn -and $dStatus -eq 'ok') { $dStatus = 'warning' }
            }
            if ($null -ne $wearLevel) {
                if ($wearLevel -gt 90) { $dStatus = 'error' }
                elseif ($wearLevel -gt 75 -and $dStatus -eq 'ok') { $dStatus = 'warning' }
            }

            $uncorrectableErrors = 0
            if ($null -ne $readErrors)  { $uncorrectableErrors += $readErrors }
            if ($null -ne $writeErrors) { $uncorrectableErrors += $writeErrors }
            if ($uncorrectableErrors -gt 0 -and $dStatus -eq 'ok') { $dStatus = 'warning' }

            if ($dStatus -eq 'warning' -and $hwStatus -eq 'success') { $hwStatus = 'warning' }
            if ($dStatus -eq 'error') { $hwStatus = 'failed' }

            $diskSmartList += @{
                dev                  = [string]$pd.DeviceId
                type                 = $devType
                model                = [string]$pd.FriendlyName
                serial               = [string]$pd.SerialNumber
                capacity             = $capStr
                smart_health         = $smartStatus
                operational_status   = $opStatus
                status               = $dStatus
                temp_c               = $tempC
                power_on_hours       = $pohours
                pct_used             = $wearLevel
                read_uncorrectable   = $readErrors
                write_uncorrectable  = $writeErrors
                uncorrectable_errors = $uncorrectableErrors
            }
        }

    } catch {
        Write-Log "⚠️ SMART: $($_.Exception.Message)"
    }
} # end CHECK_SMART

# ---------- RAID / Storage Spaces ----------
$raidList = @()
try {
    $pools = Get-StoragePool -ErrorAction Stop | Where-Object { $_.IsPrimordial -eq $false }
    foreach ($pool in $pools) {
        $vdisks = Get-VirtualDisk -StoragePool $pool -ErrorAction SilentlyContinue
        foreach ($vd in $vdisks) {
            $rStatus = switch ($vd.HealthStatus) {
                'Healthy'   { 'ok' }
                'Warning'   { 'warning' }
                'Unhealthy' { 'error' }
                default     { 'warning' }
            }
            if ($rStatus -ne 'ok' -and $hwStatus -eq 'success') { $hwStatus = 'warning' }
            if ($rStatus -eq 'error') { $hwStatus = 'warning' }
            $sizeGB  = if ($vd.Size      -gt 0) { [math]::Round($vd.Size      / 1GB, 1) } else { $null }
            $allocGB = if ($vd.FootprintOnPool -gt 0) { [math]::Round($vd.FootprintOnPool / 1GB, 1) } else { $null }
            $raidList += @{
                pool             = $pool.FriendlyName
                name             = $vd.FriendlyName
                resiliency       = $vd.ResiliencySettingName   # Mirror / Parity / Simple
                health           = $vd.HealthStatus
                operational      = $vd.OperationalStatus
                status           = $rStatus
                size_gb          = $sizeGB
                allocated_gb     = $allocGB
            }
        }
    }
} catch {}

# ---------- Espejos de Windows (discos dinámicos, Administración de discos) ----------
# Un espejo armado desde Administración de discos (discos dinámicos) no es un "Espacio de
# almacenamiento": Get-StoragePool / Get-VirtualDisk no lo ven. Se lee con diskpart (list volume).
# Funciona con Windows en inglés y en español. $CHECK_DYNAMIC_RAID = $false en config.ps1 para omitirlo.
$CHECK_DYNAMIC_RAID = if (Get-Variable 'CHECK_DYNAMIC_RAID' -ErrorAction SilentlyContinue) { $CHECK_DYNAMIC_RAID } else { $true }
$dynamicRaidRaw = @()
# Recién arrancado (menos de 3 h): un espejo que todavía no muestra "Correcto" suele estar verificándose
# después de un apagado de golpe. Ese estado no es una falla.
$recentBoot = $false
try { $recentBoot = ((Get-Date) - (Get-CimInstance Win32_OperatingSystem -ErrorAction Stop).LastBootUpTime).TotalHours -lt 3 } catch {}
if ($CHECK_DYNAMIC_RAID) {
    try {
        $dpScript = Join-Path $env:TEMP "sc-diskpart-list.txt"
        "list volume" | Set-Content -Path $dpScript -Encoding ASCII
        # diskpart puede tardar o colgarse con un disco que falla: se corre aparte con tiempo máximo
        # Proceso aparte con salida a archivo (Start-Job con un ejecutable fallaba en pwsh de la Microsoft Store:
        # "StandardOutputEncoding is only supported when standard output is redirected")
        $dpOutFile = Join-Path $env:TEMP "sc-diskpart-out.txt"
        $dpProc = Start-Process -FilePath "$env:SystemRoot\System32\diskpart.exe" -ArgumentList "/s `"$dpScript`"" `
                    -RedirectStandardOutput $dpOutFile -NoNewWindow -PassThru
        $dpOut = if ($dpProc.WaitForExit(60000)) { @(Get-Content $dpOutFile -ErrorAction SilentlyContinue) }
                 else { try { $dpProc.Kill() } catch {}; Write-Log "⚠️ diskpart no respondió en 60 s"; @() }
        Remove-Item $dpScript, $dpOutFile -Force -ErrorAction SilentlyContinue
        foreach ($line in $dpOut) {
            $l = [string]$line
            if ($l -notmatch '^\s*(Volume|Volumen)\s+\d+\s') { continue }
            # Tipo: Mirror / RAID-5 (inglés) · Reflejado / Espejo / RAID-5 (español)
            if ($l -notmatch '(?i)\b(Mirror|Reflej\w*|Espejo|RAID-5)\b') { continue }
            $vType = $Matches[1]
            $rest  = ($l -replace '^\s*(Volume|Volumen)\s+\d+\s+', '')
            $ltr   = if ($rest -match '^([A-Za-z])\s{2,}') { $Matches[1].ToUpper() + ':' } else { '' }
            $okRx  = '(?i)\b(Healthy|Correcto|En buen estado)\b'
            $badRx = '(?i)(Failed Rd|Failed|At Risk|Rebuild|Resynching|Regenerating|Error de redundancia|Error|En riesgo|Regenerando|Resincronizando|Sincronizando)'
            $vStatus = if ($rest -match $badRx) { $Matches[1] } elseif ($rest -match $okRx) { $Matches[1] } else { 'desconocido' }
            $isOk  = $rest -match $okRx -and $rest -notmatch $badRx
            $isResync = $vStatus -match '(?i)Rebuild|Resynch|Regener|Resincron|Sincron'
            $isUnknownAfterBoot = ($vStatus -eq 'desconocido') -and $recentBoot
            $rStatus = if ($isOk) { 'ok' } elseif ($isResync -or $isUnknownAfterBoot) { 'warning' } else { 'error' }
            if ($isUnknownAfterBoot) { $vStatus = 'verificando tras el reinicio' }
            if ($rStatus -ne 'ok' -and $hwStatus -eq 'success') { $hwStatus = 'warning' }
            if ($rStatus -eq 'error') { $hwStatus = 'failed' }
            $raidList += @{
                pool        = 'Windows (discos dinámicos)'
                name        = $(if ($ltr) { "$ltr (espejo de Windows)" } else { 'Volumen espejado de Windows' })
                resiliency  = $(if ($vType -match '(?i)RAID-5') { 'Parity' } else { 'Mirror' })
                health      = $vStatus
                operational = $vStatus
                status      = $rStatus
                raw         = $l.Trim()   # la línea de diskpart tal cual (para reconocer estados nuevos)
            }
            $dynamicRaidRaw += $l.Trim()
        }
        if ($dynamicRaidRaw.Count) { Write-Log "Espejos de Windows: $($dynamicRaidRaw -join ' | ')" }
    } catch { Write-Log "⚠️ Espejos de Windows (diskpart): $($_.Exception.Message)" }
}

# ---------- Errores de disco en el Visor de eventos ----------
# Discos detrás de una controladora RAID (Intel RST / iaStor, PERC, etc.) aparecen como un solo
# disco "Healthy" para Get-PhysicalDisk, aunque un disco físico esté fallando. Windows sí lo
# registra en el log System: se cuentan esos eventos de las últimas $DISK_EVENT_HOURS horas.
$CHECK_DISK_EVENTS = if (Get-Variable 'CHECK_DISK_EVENTS' -ErrorAction SilentlyContinue) { $CHECK_DISK_EVENTS } else { $true }
$DISK_EVENT_HOURS = if (Get-Variable 'DISK_EVENT_HOURS' -ErrorAction SilentlyContinue) { [int]$DISK_EVENT_HOURS } else { 24 }
$diskEvents = @()
$diskEventIssues = @()
if ($CHECK_DISK_EVENTS) { try {
    $evSince = (Get-Date).AddHours(-$DISK_EVENT_HOURS)
    # Proveedor → IDs graves (falla) y leves (aviso). Las controladoras RAID: cualquier error.
    $evRules = @(
        @{ p = 'disk';                   bad = @(7, 154);        warn = @(11, 51, 153) },
        @{ p = 'Microsoft-Windows-Ntfs'; bad = @(55, 140, 137);  warn = @(98) },
        @{ p = 'Ntfs';                   bad = @(55, 140, 137);  warn = @(98) }
    )
    # Discos dinámicos (espejos de Windows): dmio avisa cuando un espejo pierde redundancia
    $evRules += @(
        @{ p = 'dmio'; bad = 'error'; warn = @() }
    )
    foreach ($ctl in 'iaStorVD', 'iaStorAC', 'iaStorA', 'iaStorAVC', 'iaStorV', 'megasas', 'megasas2i', 'percsas2i', 'percsas3i', 'arcsas', 'HpCISSs3', 'SmartPqi') {
        $evRules += @{ p = $ctl; bad = 'error'; warn = @() }
    }
    foreach ($rule in $evRules) {
        $evs = $null
        try {
            $evs = Get-WinEvent -FilterHashtable @{ LogName = 'System'; ProviderName = $rule.p; Level = 1, 2, 3; StartTime = $evSince } -MaxEvents 5000 -ErrorAction Stop
        } catch { continue }   # proveedor inexistente o sin eventos
        foreach ($g in ($evs | Group-Object Id)) {
            $id = [int]$g.Name
            $first = $g.Group | Select-Object -Last 1
            $last  = $g.Group | Select-Object -First 1
            if ($rule.bad -eq 'error') { $sev = if ($last.Level -le 2) { 'error' } else { $null } }
            elseif ($id -in $rule.bad)  { $sev = 'error' }
            elseif ($id -in $rule.warn) { $sev = 'warning' }
            else { $sev = $null }
            if (-not $sev) { continue }
            $msg = [string]$last.Message
            $vol    = if ($msg -match 'Volum(?:e|en)Id:\s*([^;\s]+)') { $Matches[1] } else { $null }
            $serial = if ($msg -match '(?:serie del dispositivo|Device Serial Number):\s*(\S+)') { $Matches[1] }
                      elseif ($msg -match 'disk\s*:\s*(\S+)') { $Matches[1] } else { $null }
            $diskNo = if ($msg -match '(?:disco|disk)\s+(\d+)\b') { $Matches[1] } else { $null }
            $model  = if ($msg -match '(?:Modelo de dispositivo|Device Model):\s*(.+)') { $Matches[1].Trim() } else { $null }
            $diskEvents += @{
                source = $rule.p; id = $id; severity = $sev; count = $g.Count
                first  = $first.TimeCreated.ToUniversalTime().ToString("yyyy-MM-dd'T'HH:mm:ss'Z'")
                last   = $last.TimeCreated.ToUniversalTime().ToString("yyyy-MM-dd'T'HH:mm:ss'Z'")
                volume = $vol; serial = $serial; disk = $diskNo; model = $model
                sample = ($msg -split "`r?`n")[0].Trim()
            }
        }
    }
    foreach ($e in $diskEvents) {
        $what = switch -Regex ($e.source) {
            '^disk$' { if ($e.id -in 7, 154) { "error de hardware" } elseif ($e.id -eq 153) { "reintentos de lectura/escritura" } else { "errores de E/S" } }
            'Ntfs'   { "NTFS no pudo escribir" }
            '^dmio$' { "espejo de Windows (discos dinámicos) con errores" }
            default  { "controladora RAID ($($e.source))" }
        }
        $where = @()
        if ($e.disk)   { $where += "disco $($e.disk)" }
        if ($e.volume) { $where += $e.volume }
        if ($e.model)  { $where += $e.model }
        if ($e.serial) { $where += "serie $($e.serial)" }
        $diskEventIssues += "Visor de eventos: $($e.count)× $what$(if ($where) { ' (' + ($where -join ', ') + ')' })"
        if ($e.severity -eq 'error') { $hwStatus = 'failed' }
        elseif ($hwStatus -eq 'success') { $hwStatus = 'warning' }
    }
    if ($diskEvents.Count) { Write-Log "⚠️ Errores de disco en el Visor de eventos: $($diskEventIssues -join ' · ')" }
} catch {
    Write-Log "⚠️ Visor de eventos (discos): $($_.Exception.Message)"
} }

# ---------- Discos que Windows no puede usar ----------
# Un disco sin inicializar (RAW) o desconectado (Offline) suele ser un disco que falló o que
# salió de un RAID.
$CHECK_DISK_INIT = if (Get-Variable 'CHECK_DISK_INIT' -ErrorAction SilentlyContinue) { $CHECK_DISK_INIT } else { $true }
$diskInitIssues = @()
if ($CHECK_DISK_INIT -and -not (Get-Command Get-Disk -ErrorAction SilentlyContinue)) { $CHECK_DISK_INIT = $false }   # Windows 7
if ($CHECK_DISK_INIT) {
    try {
        $wDisks = @(Get-Disk -ErrorAction Stop)
        foreach ($d in $wDisks) {
            $label = "Disco $($d.Number) $([string]$d.FriendlyName)$(if ($d.SerialNumber) { ' (serie ' + ([string]$d.SerialNumber).Trim() + ')' })"
            if ($d.PartitionStyle -eq 'RAW')        { $diskInitIssues += "${label}: sin inicializar" }
            elseif ($d.OperationalStatus -ne 'Online') { $diskInitIssues += "${label}: $($d.OperationalStatus)" }
        }
        # (No se compara Get-PhysicalDisk con Get-Disk: los discos detrás de una controladora RAID
        #  aparecen en uno y no en el otro aunque estén sanos, y daba falsos avisos.)
        if ($diskInitIssues.Count -and $hwStatus -eq 'success') { $hwStatus = 'warning' }
    } catch { Write-Log "⚠️ Discos: $($_.Exception.Message)" }
}

# ---------- Puntos de control viejos de Hyper-V ----------
# Una VM con un punto de control abierto escribe todo en un .avhdx que crece sin límite y
# puede llenar el disco del host (Hyper-V pausa la VM). Las réplicas (Veeam / Hyper-V Replica)
# usan puntos de control a propósito: se ignoran por nombre con $CHECKPOINT_IGNORE.
$CHECK_HYPERV_CHECKPOINTS = if (Get-Variable 'CHECK_HYPERV_CHECKPOINTS' -ErrorAction SilentlyContinue) { $CHECK_HYPERV_CHECKPOINTS } else { $true }
$CHECKPOINT_MAX_DAYS = if (Get-Variable 'CHECKPOINT_MAX_DAYS' -ErrorAction SilentlyContinue) { [int]$CHECKPOINT_MAX_DAYS } else { 7 }
$CHECKPOINT_IGNORE   = if (Get-Variable 'CHECKPOINT_IGNORE' -ErrorAction SilentlyContinue) { [string]$CHECKPOINT_IGNORE } else { '*_replica,*replica*' }
$hvCheckpoints = @()
$hvIssues = @()
if ($CHECK_HYPERV_CHECKPOINTS -and (Get-Command Get-VMSnapshot -ErrorAction SilentlyContinue)) {
    try {
        $cpIgnore = @($CHECKPOINT_IGNORE -split ',' | ForEach-Object { $_.Trim() } | Where-Object { $_ })
        $cpLimit = (Get-Date).AddDays(-$CHECKPOINT_MAX_DAYS)
        foreach ($vm in @(Get-VM -ErrorAction Stop)) {
            if (@($cpIgnore | Where-Object { $vm.Name -like $_ }).Count) { continue }
            $snaps = @(Get-VMSnapshot -VMName $vm.Name -ErrorAction SilentlyContinue | Where-Object { $_.SnapshotType -ne 'Replica' -and $_.CreationTime -lt $cpLimit })
            if (-not $snaps.Count) { continue }
            $oldest = ($snaps | Sort-Object CreationTime | Select-Object -First 1).CreationTime
            $avhdxGB = 0
            foreach ($dir in @(Get-VMHardDiskDrive -VMName $vm.Name -ErrorAction SilentlyContinue | ForEach-Object { Split-Path $_.Path -Parent } | Sort-Object -Unique)) {
                $avhdxGB += (Get-ChildItem $dir -Filter *.avhdx -ErrorAction SilentlyContinue | Measure-Object Length -Sum).Sum / 1GB
            }
            $avhdxGB = [math]::Round($avhdxGB, 1)
            $days = [int]((Get-Date) - $oldest).TotalDays
            $hvCheckpoints += @{ vm = $vm.Name; count = $snaps.Count; oldest = $oldest.ToUniversalTime().ToString("yyyy-MM-dd'T'HH:mm:ss'Z'"); days = $days; avhdx_gb = $avhdxGB }
            $hvIssues += "VM $($vm.Name): $($snaps.Count) punto(s) de control, el más viejo de hace $days días$(if ($avhdxGB) { " ($avhdxGB GB en .avhdx)" })"
        }
        if ($hvIssues.Count -and $hwStatus -eq 'success') { $hwStatus = 'warning' }
    } catch { Write-Log "⚠️ Hyper-V: $($_.Exception.Message)" }
}


# ---------- Máquinas virtuales: ¿están prendidas? (1.18.0) ----------
# Hyper-V (Get-VM) y VMware Workstation (procesos vmware-vmx.exe + las .vmx conocidas). Si una VM que estuvo
# prendida en los últimos 7 días ahora está apagada (ej. el equipo se reinició por Windows Update y la VM no
# arranca sola) → falla. Además avisa si una VM prendida no arranca sola: en Hyper-V por AutomaticStartAction;
# en VMware si no es una VM compartida con auto-arranque ni la arranca una tarea programada con vmrun.
# Recuerda qué VMs vio prendidas en logs\vms-seen.json. $CHECK_VMS = $false en config.ps1 para no revisar.
$CHECK_VMS = if (Get-Variable 'CHECK_VMS' -ErrorAction SilentlyContinue) { $CHECK_VMS } else { $true }
$vmList = @()
$vmIssues = @()
if ($CHECK_VMS) {
    $vmSeenFile = Join-Path $LogDir 'vms-seen.json'
    $vmSeen = @{}
    try { if (Test-Path $vmSeenFile) { (Get-Content $vmSeenFile -Raw | ConvertFrom-Json).PSObject.Properties | ForEach-Object { $vmSeen[$_.Name] = [datetime]$_.Value } } } catch {}
    # Hyper-V
    if (Get-Command Get-VM -ErrorAction SilentlyContinue) {
        try {
            foreach ($vm in @(Get-VM -ErrorAction Stop)) {
                $vmList += [ordered]@{ name = $vm.Name; hypervisor = 'hyperv'; running = ("$($vm.State)" -eq 'Running'); state = "$($vm.State)"; autostart = "$($vm.AutomaticStartAction)" }
            }
        } catch { Write-Log "⚠️ Hyper-V (VMs): $($_.Exception.Message)" }
    }
    # VMware Workstation: las que corren (proceso vmware-vmx.exe con la ruta de la .vmx) y las conocidas
    # (inventario de cada usuario y $VM_ROOT_DIR de config.ps1, la misma que usa Backup-WorkstationVMs.ps1)
    try {
        $vmxProcs   = @(Get-CimInstance Win32_Process -Filter "Name='vmware-vmx.exe'" -ErrorAction SilentlyContinue)
        $runningVmx = @($vmxProcs | ForEach-Object { if ("$($_.CommandLine)" -match '"?([A-Za-z]:\\[^"]+?\.vmx)"?\s*$') { $Matches[1].ToLower() } })
        # Una VM de OTRO usuario de Windows: sin permisos de administrador la línea de comandos de su proceso viene
        # vacía y la VM parecería apagada. En ese caso no se avisa "VM apagada" (no se sabe).
        $script:vmxUnreadable = @($vmxProcs | Where-Object { -not $_.CommandLine }).Count
        $knownVmx = @()
        foreach ($inv in @(Get-ChildItem 'C:\Users\*\AppData\Roaming\VMware\inventory.vmls' -ErrorAction SilentlyContinue)) {
            $knownVmx += @(Select-String -Path $inv.FullName -Pattern '^vmlist\d+\.config\s*=\s*"(.+\.vmx)"' -ErrorAction SilentlyContinue | ForEach-Object { $_.Matches[0].Groups[1].Value })
        }
        $vmRoot = if (Get-Variable 'VM_ROOT_DIR' -ErrorAction SilentlyContinue) { $VM_ROOT_DIR } else { '' }
        if ($vmRoot -and (Test-Path $vmRoot)) { $knownVmx += @(Get-ChildItem $vmRoot -Filter *.vmx -Recurse -Depth 1 -ErrorAction SilentlyContinue | ForEach-Object FullName) }
        # ¿Arranca sola? Dos formas en Workstation:
        #  - "VM compartida" (Shared VMs, servicio VMware Workstation Server/hostd) con auto-arranque:
        #    C:\ProgramData\VMware\hostd\vmInventory.xml (objID → .vmx) y vmAutoStart.xml (objID → startAction)
        #  - una tarea programada que corre "vmrun start <.vmx>" al iniciar el equipo
        $sharedAuto = @{}
        $hostd = Join-Path $env:ProgramData 'VMware\hostd'
        $hostdSvc = Get-Service -Name 'VMwareHostd' -ErrorAction SilentlyContinue
        if ((Test-Path "$hostd\vmInventory.xml") -and (Test-Path "$hostd\vmAutoStart.xml")) {
            $invXml = Get-Content "$hostd\vmInventory.xml" -Raw -ErrorAction SilentlyContinue
            $autoXml = Get-Content "$hostd\vmAutoStart.xml" -Raw -ErrorAction SilentlyContinue
            foreach ($m in [regex]::Matches("$invXml", '(?s)<ConfigEntry[^>]*>.*?<objID>\s*(\d+)\s*</objID>.*?<vmxCfgPath>\s*(.+?)\s*</vmxCfgPath>.*?</ConfigEntry>')) {
                $objId = $m.Groups[1].Value; $path = $m.Groups[2].Value.ToLower()
                # Dos formatos según la versión: <key>vim.VirtualMachine:4</key> o <key><_type>…</_type><moid>4</moid></key>
                $act = [regex]::Match("$autoXml", "(?s)<e\b[^>]*>(?:(?!</e>).)*?<moid>\s*$objId\s*</moid>(?:(?!</e>).)*?<startAction>\s*(\w+)\s*</startAction>")
                if (-not $act.Success) { $act = [regex]::Match("$autoXml", "(?s)<key>\s*(?:vim\.VirtualMachine:)?$objId\s*</key>.*?<startAction>\s*(\w+)\s*</startAction>") }
                $on = $act.Success -and $act.Groups[1].Value -match '(?i)power(ed)?on'
                # Sin el servicio en automático, el auto-arranque de las compartidas no corre
                $sharedAuto[$path] = $on -and $hostdSvc -and "$($hostdSvc.StartType)" -eq 'Automatic'
            }
        }
        $taskVmx = @()
        try {
            foreach ($t in @(Get-ScheduledTask -ErrorAction SilentlyContinue | Where-Object { $_.State -ne 'Disabled' })) {
                foreach ($act in @($t.Actions)) {
                    $line = "$($act.Execute) $($act.Arguments)"
                    if ($line -match '(?i)vmrun' -and $line -match '(?i)\bstart\b') {
                        foreach ($mm in [regex]::Matches($line, '(?i)[A-Za-z]:\\[^"]+?\.vmx')) { $taskVmx += $mm.Value.ToLower() }
                    }
                }
            }
        } catch {}
        foreach ($vmx in @(($knownVmx + $runningVmx + @($sharedAuto.Keys)) | Where-Object { $_ -and (Test-Path $_) } | ForEach-Object { $_.ToLower() } | Sort-Object -Unique)) {
            $vmName = [IO.Path]::GetFileNameWithoutExtension($vmx)
            $dn = Select-String -Path $vmx -Pattern '^displayName\s*=\s*"(.+)"' -ErrorAction SilentlyContinue | Select-Object -First 1
            if ($dn) { $vmName = $dn.Matches[0].Groups[1].Value }
            $auto = if ($sharedAuto[$vmx]) { 'shared' } elseif ($taskVmx -contains $vmx) { 'task' } else { 'none' }
            $vmList += [ordered]@{ name = $vmName; hypervisor = 'vmware'; running = ($runningVmx -contains $vmx); state = $(if ($runningVmx -contains $vmx) { 'Running' } else { 'Off' }); autostart = $auto; shared = $sharedAuto.ContainsKey($vmx); path = $vmx }
        }
    } catch { Write-Log "⚠️ VMware (VMs): $($_.Exception.Message)" }

    $now = Get-Date
    # Recién prendido: se le dan 15 min a las VMs para arrancar solas antes de avisar
    $vmBoot = (Get-CimInstance Win32_OperatingSystem -ErrorAction SilentlyContinue).LastBootUpTime
    $vmGrace = $vmBoot -and ($now - $vmBoot).TotalMinutes -lt 15
    foreach ($v in $vmList) {
        $key = "$($v.hypervisor)|$($v.name)"
        if ($v.running) {
            $vmSeen[$key] = $now
            if (($v.hypervisor -eq 'hyperv' -and $v.autostart -eq 'Nothing') -or ($v.hypervisor -eq 'vmware' -and $v.autostart -eq 'none')) {
                $vmIssues += "VM $($v.name): no arranca sola si el equipo se reinicia"
                if ($hwStatus -eq 'success') { $hwStatus = 'warning' }
            }
        } elseif (-not $vmGrace -and -not ($v.hypervisor -eq 'vmware' -and $script:vmxUnreadable) -and $vmSeen.ContainsKey($key) -and $vmSeen[$key] -gt $now.AddDays(-7)) {
            $v.last_running = $vmSeen[$key].ToUniversalTime().ToString("yyyy-MM-dd'T'HH:mm:ss'Z'")
            $vmIssues += "VM $($v.name) apagada (estaba prendida el $($vmSeen[$key].ToString('dd/MM HH:mm')))"
            $hwStatus = 'failed'
        }
    }
    foreach ($k in @($vmSeen.Keys)) { if ($vmSeen[$k] -lt $now.AddDays(-30)) { $vmSeen.Remove($k) } }
    try { $vmSeen.GetEnumerator() | ForEach-Object -Begin { $o = [ordered]@{} } -Process { $o[$_.Key] = $_.Value.ToString('o') } -End { $o } | ConvertTo-Json | Set-Content $vmSeenFile -Encoding UTF8 } catch {}
    foreach ($i in $vmIssues) { Write-Log "⚠️ $i" }
}


# ---------- Actualizaciones del SO (solo lectura, no instala nada) ----------
# La consulta a Windows Update es lenta: se hace 1 vez por día y el resultado queda en cache.
function ConvertTo-UtcDate($v) {
    if (-not $v) { return $null }
    if ($v -is [datetime]) { return $v.ToUniversalTime() }
    try { return [datetime]::Parse([string]$v, [Globalization.CultureInfo]::InvariantCulture, [Globalization.DateTimeStyles]'AssumeUniversal,AdjustToUniversal') } catch { return $null }
}
function Format-UtcDate($d) { if ($d) { $d.ToString("yyyy-MM-dd'T'HH:mm:ss'Z'") } else { $null } }

$osUpdates = $null
$osuIssues = @()
if ($CHECK_OS_UPDATES -ne $false) {
    $osuCacheFile = Join-Path $PSScriptRoot "os-updates-cache.json"
    $osuCache = $null
    if (Test-Path $osuCacheFile) { try { $osuCache = Get-Content $osuCacheFile -Raw | ConvertFrom-Json } catch {} }
    $nowUtc     = (Get-Date).ToUniversalTime()
    $prevCheck  = if ($osuCache) { ConvertTo-UtcDate $osuCache.checked_at } else { $null }
    $osuFresh   = $prevCheck -and ($nowUtc - $prevCheck).TotalHours -lt 20

    $osuPending = $null; $osuSecurity = $null; $osuLast = $null; $checkedAt = $nowUtc
    if ($osuFresh) {
        $osuPending = $osuCache.pending; $osuSecurity = $osuCache.security
        $osuLast = $osuCache.last_installed_at; $checkedAt = $prevCheck
    } else {
        $osuJob = Start-Job -ScriptBlock {
            $searcher = (New-Object -ComObject Microsoft.Update.Session).CreateUpdateSearcher()
            $res = $searcher.Search("IsInstalled=0 and IsHidden=0 and Type='Software'")
            # Categorías "Security Updates" y "Critical Updates" (por GUID: el nombre depende del idioma)
            $secCats = @('0fa1201d-4330-4fa8-8ae9-b877473b6441', 'e6cf1350-c01b-414d-a61f-263d14d133b4')
            $sec = 0
            foreach ($u in $res.Updates) {
                $isSec = @('Critical', 'Important') -contains $u.MsrcSeverity
                foreach ($c in $u.Categories) { if ($secCats -contains ([string]$c.CategoryID).ToLower()) { $isSec = $true } }
                if ($isSec) { $sec++ }
            }
            $last = $null
            $n = $searcher.GetTotalHistoryCount()
            if ($n -gt 0) {
                foreach ($h in $searcher.QueryHistory(0, [math]::Min($n, 200))) {
                    # Operation 1 = instalación, ResultCode 2 = exitosa
                    if ($h.Operation -eq 1 -and $h.ResultCode -eq 2 -and ($null -eq $last -or $h.Date -gt $last)) { $last = $h.Date }
                }
            }
            [pscustomobject]@{ pending = $res.Updates.Count; security = $sec; last = if ($last) { $last.ToString('yyyy-MM-dd') } else { $null } }
        }
        $osuError = $null
        if (Wait-Job $osuJob -Timeout 300) {
            try {
                $r = Receive-Job $osuJob -ErrorAction Stop
                $osuPending = $r.pending; $osuSecurity = $r.security; $osuLast = $r.last
            } catch { $osuError = $_.Exception.Message }
        } else {
            $osuError = "timeout consultando Windows Update"
        }
        Remove-Job $osuJob -Force -ErrorAction SilentlyContinue
        if ($osuError) {
            Write-Log "⚠️ os-updates: $osuError"
            if ($osuCache) { $osuPending = $osuCache.pending; $osuSecurity = $osuCache.security; $osuLast = $osuCache.last_installed_at }
        }
        if (-not $osuLast) {
            try {
                $hf = Get-HotFix -ErrorAction Stop | Where-Object { $_.InstalledOn } | Sort-Object InstalledOn -Descending | Select-Object -First 1
                if ($hf) { $osuLast = $hf.InstalledOn.ToString('yyyy-MM-dd') }
            } catch {}
        }
    }

    $osuReboot = (Test-Path 'HKLM:\SOFTWARE\Microsoft\Windows\CurrentVersion\WindowsUpdate\Auto Update\RebootRequired') -or
                 (Test-Path 'HKLM:\SOFTWARE\Microsoft\Windows\CurrentVersion\Component Based Servicing\RebootPending')

    if ($null -eq $osuPending) { Write-Log "⚠️ os-updates: sin datos (la consulta no devolvió resultados)" }
    if ($null -ne $osuPending) {
        $lastBoot = $null
        try { $lastBoot = (Get-CimInstance Win32_OperatingSystem -ErrorAction Stop).LastBootUpTime.ToUniversalTime() } catch {}
        $prevRebootSince = if ($osuCache) { ConvertTo-UtcDate $osuCache.reboot_since } else { $null }
        if ($prevRebootSince -and $lastBoot -and $prevRebootSince -lt $lastBoot) { $prevRebootSince = $null }
        $rebootSince = if ($osuReboot) { if ($prevRebootSince) { $prevRebootSince } else { $nowUtc } } else { $null }
        $prevSecSince = if ($osuCache) { ConvertTo-UtcDate $osuCache.security_since } else { $null }
        $secSince = if ([int]$osuSecurity -gt 0) { if ($prevSecSince) { $prevSecSince } else { $nowUtc } } else { $null }

        $osUpdates = [ordered]@{
            pending           = [int]$osuPending
            security          = [int]$osuSecurity
            reboot_required   = [bool]$osuReboot
            reboot_since      = Format-UtcDate $rebootSince
            security_since    = Format-UtcDate $secSince
            last_installed_at = $osuLast
            checked_at        = Format-UtcDate $checkedAt
        }
        try { $osUpdates | ConvertTo-Json | Set-Content -Path $osuCacheFile -Encoding UTF8 } catch {}
        $osuSrc = if ($osuFresh) { "cache" } else { "Windows Update" }
        Write-Log "✅ os-updates → $([int]$osuPending) pendientes ($([int]$osuSecurity) de seguridad) | reinicio: $(if ($osuReboot) {'sí'} else {'no'}) | último parche: $osuLast | fuente: $osuSrc"

        if ($secSince -and ($nowUtc - $secSince).TotalDays -ge 14) {
            $osuIssues += "$([int]$osuSecurity) parches de seguridad pendientes"
        }
        if ($rebootSince -and ($nowUtc - $rebootSince).TotalDays -ge 7) {
            $osuIssues += "Reinicio pendiente hace $([int][math]::Floor(($nowUtc - $rebootSince).TotalDays)) días"
        }
        if ($osuIssues.Count -gt 0 -and $hwStatus -eq 'success') { $hwStatus = 'warning' }
    }
}

# ---------- Uptime / issues (mismo formato que system-health.sh) ----------
$uptimeStr = $null; $uptimeSecs = $null; $bootTimeUtc = $null
try {
    $boot       = (Get-CimInstance Win32_OperatingSystem -ErrorAction Stop).LastBootUpTime
    $up         = (Get-Date) - $boot
    $uptimeSecs = [int][math]::Floor($up.TotalSeconds)
    $uptimeStr  = if ($up.Days -gt 0) { "$($up.Days)d $($up.Hours)h" } else { "$($up.Hours)h" }
    $bootTimeUtc = $boot.ToUniversalTime().ToString("yyyy-MM-dd'T'HH:mm:ss'Z'")
} catch {}

# ---------- Apagados y arranques (registro de Windows, últimos 7 días) ----------
# Con la hora exacta de cada corte el portal arma la línea de tiempo de un incidente (corte de luz,
# apagado a mano, cuelgue) sin entrar al equipo. 41 = se apagó de golpe · 6008 = el apagado anterior
# fue inesperado (trae su hora) · 6005 = arranque · 6006 = apagado normal · 1074 = alguien o algo lo
# apagó o reinició.
$powerEvents = @()
try {
    $pEvs = Get-WinEvent -FilterHashtable @{ LogName = 'System'; Id = 41, 6008, 6005, 6006, 1074; StartTime = (Get-Date).AddDays(-7) } -MaxEvents 30 -ErrorAction Stop
    foreach ($e in $pEvs) {
        $kind = switch ($e.Id) { 41 { 'unexpected' } 6008 { 'unexpected_prev' } 6005 { 'boot' } 6006 { 'clean_shutdown' } 1074 { 'requested' } }
        $detail = $null
        try {
            if ($e.Id -eq 6008) { $detail = (("$($e.Properties[1].Value) $($e.Properties[0].Value)") -replace '[\u200E\u200F]', '').Trim() }
            if ($e.Id -eq 1074) { $detail = "$($e.Properties[4].Value) · $($e.Properties[6].Value) · $($e.Properties[0].Value)" }
        } catch {}
        $powerEvents += @{ id = $e.Id; kind = $kind; at = $e.TimeCreated.ToUniversalTime().ToString("yyyy-MM-dd'T'HH:mm:ss'Z'"); detail = $detail }
    }
} catch {}   # sin eventos en el período, Get-WinEvent tira error: queda la lista vacía

# 1.18.0: reinicio en las últimas 24 h → aviso con la causa (un corte inesperado es falla).
# Con eso se ve en el portal un reinicio de Windows Update a mitad de semana aunque todo haya vuelto bien.
$rebootIssues = @()
$lastBoot = $powerEvents | Where-Object { $_.kind -eq 'boot' } | Sort-Object { $_.at } -Descending | Select-Object -First 1
if ($lastBoot -and ([datetime]::Parse($lastBoot.at).ToUniversalTime() -gt (Get-Date).ToUniversalTime().AddHours(-24))) {
    $bootAt = [datetime]::Parse($lastBoot.at).ToLocalTime()
    $before = @($powerEvents | Where-Object { $_.at -le $lastBoot.at -and $_.at -ge ([datetime]::Parse($lastBoot.at).ToUniversalTime().AddMinutes(-30).ToString("yyyy-MM-dd'T'HH:mm:ss'Z'")) })
    $req = $before | Where-Object { $_.kind -eq 'requested' } | Select-Object -First 1
    $why = if ($before | Where-Object { $_.kind -in 'unexpected', 'unexpected_prev' }) { 'se apagó de golpe (corte de luz o cuelgue)' }
           elseif ($req -and "$($req.detail)" -match '(?i)svchost|TrustedInstaller|MoUsoCoreWorker|wuauclt|usoclient') { 'reinicio por Windows Update' }
           elseif ($req) { "reinicio pedido ($(("$($req.detail)" -split ' · ')[1]))" }
           else { 'reinicio' }
    $rebootIssues += "Se reinició el $($bootAt.ToString('dd/MM HH:mm')): $why"
    if ($why -like 'se apagó*') { $hwStatus = 'failed' } elseif ($hwStatus -eq 'success') { $hwStatus = 'warning' }
}

$issueList = @()
if     ($cpuUsage   -gt 80) { $issueList += "CPU alta ($cpuUsage%)" }
if     ($ramUsePct  -gt 80) { $issueList += "RAM alta ($ramUsePct%)" }
if     ($diskUsePct -gt 90) { $issueList += "Disco C lleno ($diskUsePct%)" }
elseif ($diskUsePct -gt 75) { $issueList += "Disco C alto ($diskUsePct%)" }
foreach ($d in $diskSmartList) {
    if ($d.status -eq 'ok') { continue }
    $why = @()
    if ($d.smart_health -and $d.smart_health -ne 'Healthy') { $why += $d.smart_health }
    if ($null -ne $d.temp_c -and $d.temp_c -gt $(if ($d.type -eq 'NVMe') { 70 } else { 55 })) { $why += "$($d.temp_c)°C" }
    if ($null -ne $d.pct_used -and $d.pct_used -gt 75) { $why += "desgaste $($d.pct_used)%" }
    if ($d.uncorrectable_errors -gt 0)                 { $why += "$($d.uncorrectable_errors) errores de lectura/escritura" }
    $issueList += "Disco $($d.model): $(if ($why) { $why -join ', ' } else { $d.smart_health })"
}
foreach ($r in $raidList) {
    if ($r.status -ne 'ok') { $issueList += "Volumen $($r.name): $($r.health)" }
}
$issueList += $diskEventIssues
$issueList += $diskInitIssues
$issueList += $hvIssues
$issueList += $vmIssues
$issueList += $rebootIssues
# ---------- Tailscale: sesión y vencimiento de claves ----------
# Avisa si la sesión de este equipo venció o si la clave de este equipo o de otro del túnel
# vence en 7 días o menos (o ya venció). $TAILSCALE_IGNORE (config.ps1): nombres a ignorar,
# separados por coma (por ejemplo notebooks que se dejan con vencimiento a propósito).
$tailscale = $null
$tsExe = @("$env:ProgramFiles\Tailscale\tailscale.exe", "${env:ProgramFiles(x86)}\Tailscale\tailscale.exe") | Where-Object { Test-Path $_ } | Select-Object -First 1
if (-not $tsExe) { $tsCmd = Get-Command tailscale -ErrorAction SilentlyContinue; if ($tsCmd) { $tsExe = $tsCmd.Source } }
if ($tsExe) {
    try {
        $tsStatus = (& $tsExe status --json 2>$null | Out-String) | ConvertFrom-Json -ErrorAction Stop
        $tsIgnore = @("$TAILSCALE_IGNORE" -split ',' | ForEach-Object { $_.Trim().ToLower() } | Where-Object { $_ })
        $tsNow = (Get-Date).ToUniversalTime()
        function Get-TsDays($exp) {
            if (-not $exp) { return $null }
            try { return [math]::Floor(([datetime]::Parse($exp).ToUniversalTime() - $tsNow).TotalDays) } catch { return $null }
        }
        $tsIssues = @()
        if ($tsStatus.BackendState -eq 'NeedsLogin') { $tsIssues += "Tailscale: la sesión de este equipo venció, hay que volver a iniciar sesión" }
        $selfDays = Get-TsDays $tsStatus.Self.KeyExpiry
        if ($null -ne $selfDays -and $selfDays -le 7) {
            $tsIssues += if ($selfDays -lt 0) { "Tailscale: la clave de este equipo venció" } else { "Tailscale: la clave de este equipo vence en $selfDays días" }
        }
        $tsPeers = @()
        if ($tsStatus.Peer) {
            foreach ($prop in $tsStatus.Peer.PSObject.Properties) {
                $pr = $prop.Value
                $pDays = Get-TsDays $pr.KeyExpiry
                $tsPeers += [ordered]@{
                    name = $pr.HostName; ip = @($pr.TailscaleIPs)[0]; os = $pr.OS; online = [bool]$pr.Online
                    last_seen = $pr.LastSeen; key_expiry = $pr.KeyExpiry; key_days_left = $pDays
                }
                if ($null -ne $pDays -and $pDays -le 7 -and $tsIgnore -notcontains "$($pr.HostName)".ToLower()) {
                    $tsIssues += if ($pDays -lt 0) { "Tailscale: la clave de $($pr.HostName) venció" } else { "Tailscale: la clave de $($pr.HostName) vence en $pDays días" }
                }
            }
        }
        $tailscale = [ordered]@{
            backend = $tsStatus.BackendState
            self    = [ordered]@{ name = $tsStatus.Self.HostName; ip = @($tsStatus.Self.TailscaleIPs)[0]; online = [bool]$tsStatus.Self.Online; key_expiry = $tsStatus.Self.KeyExpiry; key_days_left = $selfDays }
            peers   = $tsPeers
        }
        if ($tsIssues.Count -gt 0) {
            $issueList += $tsIssues
            if ($hwStatus -eq 'success') { $hwStatus = 'warning' }
        }
    } catch { Write-Log "Tailscale: no se pudo leer el estado ($($_.Exception.Message))" }
}

# ---------- VPN: llegar a un equipo del otro lado del túnel ----------
# $VPN_CHECKS (config.ps1): prueba un puerto TCP por la VPN, como lo usa la gente (ej. el RDP de
# Facturación por WireGuard). Dos intentos de 3 s; si los dos fallan, ticket "Problema en el equipo".
$vpnChecks = @()
foreach ($vc in @($VPN_CHECKS)) {
    if (-not $vc -or -not $vc.host) { continue }
    $vcPort = if ($vc.port) { [int]$vc.port } else { 3389 }
    $vcName = if ($vc.name) { "$($vc.name)" } else { "$($vc.host):$vcPort" }
    $vcOk = $false; $vcMs = $null
    foreach ($try in 1..2) {
        $sw = [Diagnostics.Stopwatch]::StartNew()
        try {
            $cli = New-Object Net.Sockets.TcpClient
            $iar = $cli.BeginConnect("$($vc.host)", $vcPort, $null, $null)
            if ($iar.AsyncWaitHandle.WaitOne(3000) -and $cli.Connected) { $cli.EndConnect($iar); $vcOk = $true }
            $cli.Close()
        } catch {}
        $vcMs = [int]$sw.ElapsedMilliseconds
        if ($vcOk) { break }
        Start-Sleep -Seconds 2
    }
    $vpnChecks += [ordered]@{ name = $vcName; host = "$($vc.host)"; port = $vcPort; ok = $vcOk; ms = $(if ($vcOk) { $vcMs } else { $null }) }
    if ($vcOk) { Write-Log "VPN ${vcName}: OK ($vcMs ms)" }
    else {
        Write-Log "VPN ${vcName}: sin respuesta de $($vc.host):$vcPort"
        $issueList += "VPN ${vcName}: sin respuesta de $($vc.host):$vcPort"
        $hwStatus = 'failed'
    }
}

# ---------- Servicios y puertos que tienen que estar andando ----------
# $SERVICE_CHECKS (config.ps1): la lista se carga en cada equipo, nunca desde la web. Si algo falla se vuelve
# a probar al minuto (un reinicio del servicio no avisa); si sigue caído, ticket "Problema en el equipo".
function Test-ServiceCheck($c) {
    if ($c.service) {
        $sv = Get-Service -Name "$($c.service)" -ErrorAction SilentlyContinue
        if (-not $sv) { return "no existe el servicio $($c.service)" }
        if ("$($sv.Status)" -ne 'Running') { return 'detenido' }
    }
    if ($c.port) {
        $scHost = if ($c.host) { "$($c.host)" } else { '127.0.0.1' }
        $ok = $false
        $cli = New-Object Net.Sockets.TcpClient
        try {
            $iar = $cli.BeginConnect($scHost, [int]$c.port, $null, $null)
            if ($iar.AsyncWaitHandle.WaitOne(3000) -and $cli.Connected) { $cli.EndConnect($iar); $ok = $true }
        } catch {} finally { $cli.Close() }
        if (-not $ok) { return "no responde el puerto $($c.port)" }
    }
    return ''
}
$serviceChecks = @()
$scList = @(@($SERVICE_CHECKS) | Where-Object { $_ -and ($_.service -or $_.port) })
if ($scList.Count -gt 0) {
    $scFail = @{}
    for ($i = 0; $i -lt $scList.Count; $i++) { $scFail[$i] = Test-ServiceCheck $scList[$i] }
    if (@($scFail.Values | Where-Object { $_ }).Count -gt 0) {
        Start-Sleep -Seconds $(if ($null -ne $SERVICE_CHECK_WAIT) { [int]$SERVICE_CHECK_WAIT } else { 60 })
        for ($i = 0; $i -lt $scList.Count; $i++) { if ($scFail[$i]) { $scFail[$i] = Test-ServiceCheck $scList[$i] } }
    }
    for ($i = 0; $i -lt $scList.Count; $i++) {
        $sc = $scList[$i]
        $scName = if ($sc.name) { "$($sc.name)" } elseif ($sc.service) { "$($sc.service)" } else { "Puerto $($sc.port)" }
        $serviceChecks += [ordered]@{ name = $scName; ok = (-not $scFail[$i]) }
        if ($scFail[$i]) {
            Write-Log "Servicio ${scName}: $($scFail[$i])"
            $issueList += "Servicio ${scName}: $($scFail[$i])"
            $hwStatus = 'failed'
        } else { Write-Log "Servicio ${scName}: OK" }
    }
}

$issueList += $osuIssues
$issues = if ($issueList.Count -gt 0) { $issueList -join ' · ' } else { 'Normal' }

# ---------- Qué corre en este equipo (sugerencias para el portal) ----------
# Carpetas compartidas (sin las del sistema), impresoras compartidas y servicios conocidos.
# En el portal aparecen como "Detectado en el equipo" para sumarlos con un clic.
$serverRoles = [ordered]@{ shares = @(); printers = @(); services = @() }
try {
    $serverRoles.shares = @(Get-SmbShare -ErrorAction Stop | Where-Object { -not $_.Special -and $_.Name -notmatch '\$$' -and $_.Name -notin @('print$', 'IPC$') } |
        ForEach-Object { [ordered]@{ name = $_.Name; path = $_.Path; description = $_.Description } })
} catch {}
try {
    $serverRoles.printers = @(Get-Printer -ErrorAction Stop | Where-Object { $_.Shared } |
        ForEach-Object { [ordered]@{ name = $_.Name; share_name = $_.ShareName; driver = $_.DriverName } })
} catch {}
$knownServices = [ordered]@{
    'MSSQL*'            = 'SQL Server';       'postgresql*'   = 'PostgreSQL';        'MySQL*'       = 'MySQL'
    'W3SVC'             = 'IIS (sitios web)'; 'NTDS'          = 'Active Directory';  'DNS'          = 'DNS'
    'DHCPServer'        = 'DHCP';             'vmms'          = 'Hyper-V';           'Veeam*'       = 'Veeam'
    'Kopia*'            = 'Kopia';            'CobianReflector*' = 'Cobian Reflector'; 'AnyDesk'    = 'AnyDesk'
    'TeamViewer'        = 'TeamViewer';       'FileZilla*'    = 'FileZilla Server';  'Apache*'      = 'Apache'
}
try {
    $allSvc = Get-Service -ErrorAction Stop
    foreach ($pattern in $knownServices.Keys) {
        $hit = $allSvc | Where-Object { $_.Name -like $pattern } | Select-Object -First 1
        if ($hit) { $serverRoles.services += [ordered]@{ name = $knownServices[$pattern]; svc = $hit.Name; status = $hit.Status.ToString() } }
    }
} catch {}

$hwData = @{
    service_id = $SERVICE_ID
    source     = "system-health"
    status     = $hwStatus
    message    = "CPU: $cpuUsage% | RAM: $ramUsePct% | Disk C: $diskUsePct%"
    payload    = @{
        hostname       = $env:COMPUTERNAME
        cpu_pct        = $cpuUsage
        cpu_name       = $cpuName
        cpu_cores      = $cpuCores
        cpu_threads    = $cpuThreads
        ram_pct        = $ramUsePct
        ram_total_gb   = $ramTotalGB
        hardware       = $hardware
        disk_pct       = $diskUsePct
        disk_free_gb   = $diskFreeGB
        uptime_str     = $uptimeStr
        uptime_seconds = $uptimeSecs
        boot_time      = $bootTimeUtc
        power_events   = $powerEvents
        issues         = $issues
        vpn_checks     = $vpnChecks
        service_checks = $serviceChecks
        script_name    = 'system-health.ps1'
        os_updates     = $osUpdates
        tailscale      = $tailscale
        server_roles   = $serverRoles
        disk_smart     = $diskSmartList
        disk_raid      = $raidList
        disk_events    = $diskEvents
        hyperv_checkpoints = $hvCheckpoints
        vms            = $vmList
        public_ip      = $publicIp
        local_ip       = $localIp
        local_ips      = $localIps
        tailscale_ip   = $tailscaleIp
        mac_address    = $macAddress
        is_server      = $false
        os_caption     = (Get-CimInstance Win32_OperatingSystem -ErrorAction SilentlyContinue).Caption
        script_version = $SCRIPT_VERSION
    }
}
$hwBody = $hwData | ConvertTo-Json -Depth 5

try {
    Invoke-RestMethod -Uri $HEARTBEAT_URL -Method POST -Headers $headers -Body ([Text.Encoding]::UTF8.GetBytes($hwBody)) | Out-Null
    Write-Log "✅ system-health → $hwStatus | CPU: $cpuUsage% | RAM: $ramUsePct% | Disk: $diskUsePct%"
} catch {
    Write-Log "❌ system-health Error: $($_.Exception.Message)"
}

# ---------- Qué publica este equipo ----------
# Tailscale Serve/Funnel y túnel de Cloudflare, para el inventario del portal interno (Red -> Publicado).
# Va aparte del reporte de salud. Un túnel administrado desde el panel de Cloudflare no dice acá sus dominios.
try {
    $pubItems = @()
    if ($tsExe) {
        $srv = $null
        try { $srv = (& $tsExe serve status --json 2>$null | Out-String) | ConvertFrom-Json -ErrorAction Stop } catch {}
        if ($srv -and $srv.Web) {
            foreach ($w in $srv.Web.PSObject.Properties) {
                $isFunnel = [bool]($srv.AllowFunnel -and $srv.AllowFunnel.PSObject.Properties[$w.Name] -and $srv.AllowFunnel.PSObject.Properties[$w.Name].Value)
                foreach ($hd in $w.Value.Handlers.PSObject.Properties) {
                    $pubPath = if ($hd.Name -eq '/') { '' } else { $hd.Name }
                    $pubTo = if ($hd.Value.Proxy) { $hd.Value.Proxy } elseif ($hd.Value.Path) { $hd.Value.Path } else { 'texto' }
                    $pubItems += [ordered]@{ source = $(if ($isFunnel) { 'tailscale-funnel' } else { 'tailscale-serve' }); address = ($w.Name -replace ':443$', '') + $pubPath; scheme = 'https'; target = "$pubTo"; public = $isFunnel; restricted = $false }
                }
            }
        }
        if ($srv -and $srv.TCP) {
            foreach ($t in $srv.TCP.PSObject.Properties) {
                if ($t.Value.TCPForward) { $pubItems += [ordered]@{ source = 'tailscale-serve'; address = "$($tailscale.self.ip):$($t.Name)"; scheme = 'tcp'; target = "$($t.Value.TCPForward)"; public = $false; restricted = $false } }
            }
        }
    }
    if (Get-Process -Name cloudflared -ErrorAction SilentlyContinue) {
        $cfFile = @("$env:SystemRoot\System32\config\systemprofile\.cloudflared\config.yml", "$env:USERPROFILE\.cloudflared\config.yml") | Where-Object { Test-Path $_ } | Select-Object -First 1
        $cfHost = ''; $cfCount = 0
        if ($cfFile) {
            foreach ($ln in Get-Content $cfFile) {
                if ($ln -match '^[\s-]*hostname:\s*["'']?([^"''\s]+)') { $cfHost = $Matches[1] }
                elseif ($ln -match '^[\s-]*service:\s*["'']?([^"''\s]+)' -and $cfHost) { $pubItems += [ordered]@{ source = 'cloudflared'; address = $cfHost; scheme = 'https'; target = $Matches[1]; public = $true; restricted = $false }; $cfHost = ''; $cfCount++ }
            }
        }
        if ($cfCount -eq 0) { $pubItems += [ordered]@{ source = 'cloudflared'; address = 'túnel de cloudflare (dominio no visible)'; scheme = 'https'; target = $null; public = $true; restricted = $false } }
    }
    if ($pubItems.Count -gt 0) {
        $pubBody = [ordered]@{ service_id = $SERVICE_ID; items = @($pubItems) } | ConvertTo-Json -Depth 4
        Invoke-RestMethod -Uri ($HEARTBEAT_URL -replace 'ingest-heartbeat', 'ingest-published') -Method POST -Headers $headers -Body ([Text.Encoding]::UTF8.GetBytes($pubBody)) -ErrorAction Stop | Out-Null
        Write-Log "✅ publicado → $($pubItems.Count) direcciones"
    }
} catch { Write-Log "❌ publicado Error: $($_.Exception.Message)" }

# ---------- Restos del agente de monitoreo viejo ----------
# Busca monitor-agent (portal anterior: bajaba comandos y los ejecutaba como administrador) en servicios, tareas,
# procesos y carpetas. Solo avisa al portal interno dónde está: no detiene ni borra nada.
function Find-LegacyAgent {
    $rx = 'monitor-agent|MonitorAgent'
    Get-CimInstance Win32_Service -ErrorAction SilentlyContinue | Where-Object { $_.Name -match $rx -or $_.PathName -match $rx } |
        ForEach-Object { "servicio: $($_.Name) ($($_.State))" }
    Get-ScheduledTask -ErrorAction SilentlyContinue | Where-Object { $_.TaskName -match '^Monitor ?Agent$' -or (@($_.Actions | ForEach-Object { "$($_.Execute) $($_.Arguments)" }) -join ' ') -match $rx } |
        ForEach-Object { "tarea: $($_.TaskPath)$($_.TaskName) ($($_.State))" }
    $n = @(Get-CimInstance Win32_Process -ErrorAction SilentlyContinue | Where-Object { $_.CommandLine -match 'monitor-agent[a-z-]*\.ps1' }).Count
    if ($n -gt 0) { "proceso: $n corriendo" }
    foreach ($d in 'C:\MonitorAgent', 'C:\Scripts\monitor-agent.ps1') { if (Test-Path -LiteralPath $d) { "archivo: $d" } }
}
try {
    $legacyFound = @(Find-LegacyAgent | Where-Object { $_ })
    $legBody = ConvertTo-Json -InputObject ([ordered]@{ service_id = $SERVICE_ID; items = @(); legacy = $legacyFound }) -Depth 4
    Invoke-RestMethod -Uri ($HEARTBEAT_URL -replace 'ingest-heartbeat', 'ingest-published') -Method POST -Headers $headers -Body ([Text.Encoding]::UTF8.GetBytes($legBody)) -ErrorAction Stop | Out-Null
    Write-Log "Agente viejo: $(if ($legacyFound.Count) { $legacyFound -join ' | ' } else { 'no hay' })"
} catch { Write-Log "❌ agente viejo Error: $($_.Exception.Message)" }

# ---------- Servicios extra en este mismo host ----------
# Cada servicio de $EXTRA_HEALTH_SERVICES (config.ps1) recibe una copia del heartbeat de hardware.
foreach ($extra in @($EXTRA_HEALTH_SERVICES)) {
    if (-not $extra -or -not $extra.ServiceId -or -not $extra.IngestSecret) { continue }
    $label = if ($extra.Name) { $extra.Name } else { $extra.ServiceId }
    $hwData.service_id = $extra.ServiceId
    $extraHeaders = $headers.Clone()
    $extraHeaders["X-Ingest-Secret"] = $extra.IngestSecret
    try {
        Invoke-RestMethod -Uri $HEARTBEAT_URL -Method POST -Headers $extraHeaders -Body ([Text.Encoding]::UTF8.GetBytes(($hwData | ConvertTo-Json -Depth 5))) | Out-Null
        Write-Log "✅ system-health [$label] → $hwStatus"
    } catch {
        Write-Log "❌ system-health [$label] Error: $($_.Exception.Message)"
    }
}

# ---------- 2. RED (ping + speedtest) ----------
$targetHost = "1.1.1.1"
$pingCount  = 5

$pingResult = Test-Connection `
    -ComputerName $targetHost `
    -Count $pingCount `
    -ErrorAction SilentlyContinue

if ($pingResult) {
    $received   = @($pingResult).Count
    $packetLoss = [math]::Round((($pingCount - $received) / $pingCount) * 100, 1)
    $avgPing    = [math]::Round(
        ($pingResult | Measure-Object -Property ResponseTime -Average).Average, 1)
} else {
    $packetLoss = 100
    $avgPing    = 0
}

# Speedtest (opcional — requiere speedtest.exe en la misma carpeta)
$CHECK_SPEEDTEST = if (
    Get-Variable 'CHECK_SPEEDTEST' -ErrorAction SilentlyContinue
) { $CHECK_SPEEDTEST } else { $true }

$downloadMbps  = 0
$uploadMbps    = 0
$speedtestPath = "$PSScriptRoot\speedtest.exe"

if ($CHECK_SPEEDTEST -and (Test-Path $speedtestPath)) {
    try {
        $speedData    = & $speedtestPath --format=json --accept-license --accept-gdpr 2>$null | ConvertFrom-Json
        $downloadMbps = [math]::Round($speedData.download.bandwidth / 125000, 1)
        $uploadMbps   = [math]::Round($speedData.upload.bandwidth / 125000, 1)
    } catch {}
}

if ($CHECK_SPEEDTEST) {

    # Determinar disponibilidad de ICMP y evaluación de calidad
    $icmpAvailable  = ($packetLoss -lt 100)
    $speedAvailable = ($downloadMbps -gt 0)

    if (!$icmpAvailable -and !$speedAvailable) {
        $netStatus = "failed"
        $quality   = "offline"
    } elseif (!$icmpAvailable -and $speedAvailable) {
        # ICMP bloqueado por firewall pero internet funciona — no es falla real
        $netStatus = "success"
        $quality   = "good"
    } elseif ($packetLoss -gt 15 -or $avgPing -gt 150) {
        $netStatus = "warning"
        $quality   = "degraded"
    } elseif ($packetLoss -gt 0 -or $avgPing -gt 80) {
        $netStatus = "warning"
        $quality   = "fair"
    } else {
        $netStatus = "success"
        $quality   = "good"
    }

    $netPayload = @{
        ping_ms         = $avgPing
        packet_loss_pct = $packetLoss
        quality         = $quality
        icmp_available  = $icmpAvailable
        script_version  = $SCRIPT_VERSION
    }
    if ($downloadMbps -gt 0) {
        $netPayload.download_mbps = $downloadMbps
        $netPayload.upload_mbps   = $uploadMbps
    }

    if (!$icmpAvailable -and $speedAvailable) {
        $netMsg = "Quality: $quality | ICMP: unavailable | Down: ${downloadMbps} Mbps | Up: ${uploadMbps} Mbps"
    } else {
        $netMsg = "Quality: $quality | Ping: ${avgPing}ms | Loss: ${packetLoss}%"
        if ($downloadMbps -gt 0) { $netMsg += " | Down: ${downloadMbps} Mbps | Up: ${uploadMbps} Mbps" }
    }

    $netBody = @{
        service_id = $SERVICE_ID
        source     = "speedtest"
        status     = $netStatus
        message    = $netMsg
        payload    = $netPayload
    } | ConvertTo-Json -Depth 3

    try {
        Invoke-RestMethod -Uri $HEARTBEAT_URL -Method POST -Headers $headers -Body ([Text.Encoding]::UTF8.GetBytes($netBody)) | Out-Null
        Write-Log "✅ speedtest → $netStatus | $netMsg"
    } catch {
        Write-Log "❌ speedtest Error: $($_.Exception.Message)"
    }
} else {
    $disabledBody = @{
        service_id = $SERVICE_ID; source = "speedtest"; status = "success"
        message = "Deshabilitado (CHECK_SPEEDTEST = false)"
        payload = @{ disabled = $true; script_version = $SCRIPT_VERSION }
    } | ConvertTo-Json -Depth 3
    try { Invoke-RestMethod -Uri $HEARTBEAT_URL -Method POST -Headers $headers -Body ([Text.Encoding]::UTF8.GetBytes($disabledBody)) | Out-Null } catch {}
    Write-Log "⏭️ speedtest — omitido (CHECK_SPEEDTEST = false en config.ps1)"
}

# ---------- 3. Servicios de acceso remoto (RDP + AnyDesk) ----------

$CHECK_RDP = if (Get-Variable 'CHECK_RDP' -ErrorAction SilentlyContinue) { $CHECK_RDP } else { $true }

# AnyDesk: el ID se busca siempre, no depende de CHECK_RDP. ". { }" corre en este mismo scope.
. {
    # AnyDesk — leer ID con múltiples estrategias (v6, v7, por usuario, CLI)
    $anydeskId = $null

    # 1. Registro (instalación nativa 64-bit y 32-bit WOW6432Node)
    foreach ($regPath in @("HKLM:\SOFTWARE\AnyDesk", "HKLM:\SOFTWARE\WOW6432Node\AnyDesk")) {
        if ($anydeskId) { break }
        try { $anydeskId = (Get-ItemProperty -Path $regPath -Name "ad_id" -ErrorAction Stop).ad_id } catch {}
    }

    # 2. Archivos de configuración del sistema (ProgramData)
    if (-not $anydeskId) {
        $adFixed = @(
            "$env:ProgramData\AnyDesk\service.conf",
            "$env:ProgramData\AnyDesk\system.conf",
            "$env:ProgramData\AnyDesk\ad_anynet.cfg"
        )
        foreach ($c in $adFixed) {
            if ($anydeskId) { break }
            if (Test-Path $c) {
                # Soporta "ad.anynet.id=XXX" (v6) y "id=XXX" bajo sección [identity] (v7)
                $adLine = Get-Content $c -ErrorAction SilentlyContinue | Where-Object { $_ -match '^(ad\.anynet\.id|id)\s*=' }
                if ($adLine) { $anydeskId = (@($adLine)[0] -replace '^(ad\.anynet\.id|id)\s*=\s*', '').Trim() }
            }
        }
    }

    # 3. Instalación por usuario — escanear todos los perfiles en C:\Users
    if (-not $anydeskId) {
        $usersRoot = "$env:SystemDrive\Users"
        Get-ChildItem $usersRoot -Directory -ErrorAction SilentlyContinue | ForEach-Object {
            if ($anydeskId) { return }
            $candidates = @(
                "$($_.FullName)\AppData\Roaming\AnyDesk\service.conf",
                "$($_.FullName)\AppData\Roaming\AnyDesk\system.conf",
                "$($_.FullName)\AppData\Roaming\AnyDesk\ad_anynet.cfg"
            )
            foreach ($c in $candidates) {
                if ($anydeskId) { break }
                if (Test-Path $c) {
                    $adLine = Get-Content $c -ErrorAction SilentlyContinue | Where-Object { $_ -match '^(ad\.anynet\.id|id)\s*=' }
                    if ($adLine) { $anydeskId = (@($adLine)[0] -replace '^(ad\.anynet\.id|id)\s*=\s*', '').Trim() }
                }
            }
        }
    }

    # 4. Fallback: llamar al ejecutable directamente (más confiable con v8+)
    if (-not $anydeskId) {
        $adExePaths = @(
            "$env:ProgramFiles\AnyDesk\AnyDesk.exe",
            "${env:ProgramFiles(x86)}\AnyDesk\AnyDesk.exe",
            "$env:LocalAppData\Programs\AnyDesk\AnyDesk.exe"
        )
        foreach ($adExe in $adExePaths) {
            if ($anydeskId) { break }
            if (Test-Path $adExe) {
                try {
                    $rawId = (& $adExe --get-id 2>$null | Out-String).Trim()
                    if ($rawId -match '^\d+$') { $anydeskId = $rawId }
                } catch {}
            }
        }
    }

    # Solo IDs válidos: numérico (con o sin espacios) o alias tipo nombre@ad
    if ($anydeskId) { $anydeskId = ([string]$anydeskId -replace '\s', '') }
    if ($anydeskId -and $anydeskId -notmatch '^(\d{6,12}|[\w.-]+@[\w.-]+)$') {
        Write-Log "⚠️ AnyDesk: ID con formato raro ignorado: '$anydeskId'"
        $anydeskId = $null
    }
    $adService = Get-Service -Name "AnyDesk" -ErrorAction SilentlyContinue
    $adStatus  = if ($adService) { $adService.Status.ToString() } else { "NotFound" }
}

if ($CHECK_RDP) {
    # AnyDesk — reiniciar si esta caido
    if ($adService -and $adService.Status -ne 'Running') {
        try {
            Restart-Service -Name "AnyDesk" -Force -ErrorAction Stop
            $adStatus = "Restarted"
            Write-Log "⚠️ AnyDesk: servicio reiniciado automaticamente"
        } catch {
            Write-Log "❌ AnyDesk: no se pudo reiniciar: $($_.Exception.Message)"
        }
    }

    # RDP — verificar TermService + puerto
    $rdpService   = Get-Service -Name "TermService" -ErrorAction SilentlyContinue
    $rdpSvcStatus = if ($rdpService) { $rdpService.Status.ToString() } else { "NotFound" }
    $rdpListening = (Test-PortListening 3389)
    $rdpRestarted = $false

    if ($rdpService -and $rdpService.Status -ne 'Running') {
        try {
            Restart-Service -Name "TermService" -Force -ErrorAction Stop
            Start-Sleep -Seconds 3
            $rdpService   = Get-Service -Name "TermService" -ErrorAction SilentlyContinue
            $rdpSvcStatus = $rdpService.Status.ToString()
            $rdpListening = (Test-PortListening 3389)
            $rdpRestarted = $true
            Write-Log "⚠️ RDP: TermService estaba detenido - reiniciado automaticamente"
        } catch {
            Write-Log "❌ RDP: no se pudo reiniciar TermService: $($_.Exception.Message)"
        }
    }

    $rdpStatus = if   ($rdpSvcStatus -ne 'Running' -or -not $rdpListening) { "failed" }
                 elseif ($rdpRestarted)                                      { "warning" }
                 else                                                         { "success" }

    $rdpMsg = "TermService: $rdpSvcStatus | Puerto 3389: $(if ($rdpListening) {'escuchando'} else {'cerrado'})"
    if ($rdpRestarted) { $rdpMsg += " | AUTO-REINICIADO" }

    $rdpBody = @{
        service_id = $SERVICE_ID
        source     = "rdp"
        status     = $rdpStatus
        message    = $rdpMsg
        payload    = @{
            service_status   = $rdpSvcStatus
            port_listening   = $rdpListening
            auto_restarted   = $rdpRestarted
            anydesk_id       = $anydeskId
            anydesk_status   = $adStatus
            script_version   = $SCRIPT_VERSION
        }
    } | ConvertTo-Json -Depth 3

    try {
        Invoke-RestMethod -Uri $HEARTBEAT_URL -Method POST -Headers $headers -Body ([Text.Encoding]::UTF8.GetBytes($rdpBody)) | Out-Null
        $icon = if ($rdpStatus -eq 'failed') {'❌'} elseif ($rdpStatus -eq 'warning') {'⚠️'} else {'✅'}
        Write-Log "$icon rdp → $rdpStatus | $rdpMsg"
    } catch {
        Write-Log "❌ rdp Error: $($_.Exception.Message)"
    }
} else {
    $disabledBody = @{
        service_id = $SERVICE_ID; source = "rdp"; status = "success"
        message = "Deshabilitado (CHECK_RDP = false)"
        payload = @{ disabled = $true; anydesk_id = $anydeskId; anydesk_status = $adStatus; script_version = $SCRIPT_VERSION }
    } | ConvertTo-Json -Depth 3
    try { Invoke-RestMethod -Uri $HEARTBEAT_URL -Method POST -Headers $headers -Body ([Text.Encoding]::UTF8.GetBytes($disabledBody)) | Out-Null } catch {}
    Write-Log "⏭️ rdp — omitido (CHECK_RDP = false en config.ps1)"
}

Invoke-KumaHealth -Status "up" -Msg "system-health OK"


# ---------- Fondo de pantalla con los datos del equipo (BgInfo, 1.19.0) ----------
# BgInfo (Sysinternals, Microsoft) dibuja sobre el fondo el nombre completo del equipo, el usuario, la IP y el
# contacto de soporte (la misma configuración que las PCs: scripts/windows/bginfo/cenas.bgi). Esta tarea corre como
# SYSTEM, que no puede cambiar el fondo de un usuario: deja BgInfo en C:\ProgramData\CenasIT\bginfo y un acceso
# directo en el Inicio de todos los usuarios, que lo aplica en cada inicio de sesión (consola o RDP).
# El programa se renueva cada 30 días y la configuración una vez por día. $BGINFO = $false en config.ps1 lo apaga
# (y saca el acceso directo); $BGINFO_CONFIG_URL cambia la configuración para ese cliente.
try {
    $bgOn  = -not ((Get-Variable BGINFO -ValueOnly -ErrorAction SilentlyContinue) -eq $false)
    $bgUrl = Get-Variable BGINFO_CONFIG_URL -ValueOnly -ErrorAction SilentlyContinue
    if (-not $bgUrl) { $bgUrl = 'https://raw.githubusercontent.com/mathcenas/service-catalog/main/scripts/windows/bginfo/cenas.bgi' }
    $bgDir = Join-Path $env:ProgramData 'CenasIT\bginfo'
    $bgLnk = Join-Path $env:ProgramData 'Microsoft\Windows\Start Menu\Programs\StartUp\CenasIT datos del equipo.lnk'
    if (-not $bgOn) {
        Remove-Item $bgLnk -Force -ErrorAction SilentlyContinue
    } else {
        New-Item -ItemType Directory -Path $bgDir -Force | Out-Null
        $bgName = if ([Environment]::Is64BitOperatingSystem) { 'Bginfo64.exe' } else { 'Bginfo.exe' }
        $bgExe = Join-Path $bgDir $bgName
        $bgCfg = Join-Path $bgDir 'cenas.bgi'
        $stale = { param($f, $days) -not (Test-Path $f) -or (Get-Item $f).LastWriteTime -lt (Get-Date).AddDays(-$days) }
        [Net.ServicePointManager]::SecurityProtocol = [Net.ServicePointManager]::SecurityProtocol -bor [Net.SecurityProtocolType]::Tls12
        try {
            if (& $stale $bgExe 30) {
                Invoke-WebRequest -Uri "https://live.sysinternals.com/$bgName" -OutFile "$bgExe.tmp" -UseBasicParsing -TimeoutSec 60 -ErrorAction Stop
                Move-Item "$bgExe.tmp" $bgExe -Force -ErrorAction Stop
            }
            if (& $stale $bgCfg 1) {
                Invoke-WebRequest -Uri $bgUrl -OutFile "$bgCfg.tmp" -UseBasicParsing -TimeoutSec 30 -ErrorAction Stop
                Move-Item "$bgCfg.tmp" $bgCfg -Force -ErrorAction Stop
            }
        } catch {
            Remove-Item "$bgExe.tmp", "$bgCfg.tmp" -Force -ErrorAction SilentlyContinue
            Write-Log "BgInfo: no se pudo bajar ($($_.Exception.Message))"
        }
        # El acceso directo se crea recién cuando están el programa y la configuración
        if ((Test-Path $bgExe) -and (Test-Path $bgCfg) -and -not (Test-Path $bgLnk)) {
            $sc = (New-Object -ComObject WScript.Shell).CreateShortcut($bgLnk)
            $sc.TargetPath = $bgExe
            $sc.Arguments = "`"$bgCfg`" /timer:0 /silent /nolicprompt"
            $sc.WorkingDirectory = $bgDir
            $sc.WindowStyle = 7
            $sc.Save()
            Write-Log "BgInfo: acceso directo creado en el Inicio de todos los usuarios"
        }
    }
} catch { Write-Log "BgInfo: $($_.Exception.Message)" }

# ---------- Red de seguridad del actualizador ----------
# Si update-scripts.ps1 no corrió en 3 días (tarea programada borrada, deshabilitada o que falla)
# o ni siquiera está, lo baja de GitHub y lo lanza en segundo plano. update-scripts deja su log
# al correr, así que esto no se repite hasta dentro de 3 días.
try {
    $updPath = Join-Path $PSScriptRoot 'update-scripts.ps1'
    $updLog  = Join-Path $PSScriptRoot 'update-scripts.log'
    $lastRun = if (Test-Path $updLog) { (Get-Item $updLog).LastWriteTime } else { $null }
    if (-not $lastRun -or ((Get-Date) - $lastRun).TotalDays -gt 3) {
        if (-not (Test-Path $updPath)) {
            [Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12
            Invoke-WebRequest -Uri 'https://raw.githubusercontent.com/mathcenas/service-catalog/main/scripts/windows/update-scripts.ps1' -OutFile $updPath -UseBasicParsing -ErrorAction Stop
            Write-Log "update-scripts.ps1 no estaba: descargado de GitHub"
        }
        $psExe = if (Get-Command pwsh -ErrorAction SilentlyContinue) { 'pwsh' } else { 'powershell' }
        Start-Process -FilePath $psExe -ArgumentList @('-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', "`"$updPath`"") -WindowStyle Hidden
        Write-Log "update-scripts no corre hace $(if ($lastRun) { [int]((Get-Date) - $lastRun).TotalDays } else { '?' }) días: lanzado en segundo plano"
    }
} catch { Write-Log "No se pudo lanzar update-scripts: $($_.Exception.Message)" }
