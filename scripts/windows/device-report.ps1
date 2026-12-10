param([switch]$Console, [switch]$Apps)
# =============================================================
# device-report.ps1 — Inventario de equipo para Service Catalog
# v2.2.0
#
# ── Qué hace ─────────────────────────────────────────────────
# Junta los datos del equipo y del usuario logueado y los manda
# directo al portal (pestaña Software → "Reporte automático"):
#   Hostname, IP LAN, usuario Windows, usuario M365, usuario NAS,
#   SO, Office/M365, Copilot, fabricante/modelo/serie, RAM, disco,
#   licencia de Office/M365 en uso (2.1: producto, estado, cuenta).
# 2.2.0: fondo de pantalla con los datos del equipo (BgInfo de Sysinternals): nombre completo, usuario, IP y
#   el contacto de soporte. Se actualiza en cada corrida. $BGINFO = $false lo apaga.
# 2.1.9: nombre completo de la PC (hardware.full_name); COMPUTERNAME corta en 15 caracteres.
# 2.1.8: cuentas leídas de todos los campos de Office y de OneDrive.
# 2.1.7: todas las cuentas con sesión en Office (email, tenant, empresa o personal).
# 2.1.6: también IP y MAC de cada placa conectada (cable y Wi-Fi).
# 2.1: además crea la tarea "CenasIT apps en uso (<usuario>)", que cada 10 min
#   informa qué apps de $APPS_MAP tiene abiertas el usuario (Word, Excel,
#   Outlook, Teams, Zoho, navegadores…). Solo nombres de programas: ni títulos
#   de ventana, ni archivos, ni páginas. Se ve en /filtros/<token> del cliente.
# Cada equipo actualiza su propia fila (no duplica). Opcionalmente
# también escribe el CSV compartido de la v1 ($CSV_DESTINO).
#
# ── Correr como el USUARIO, no como SYSTEM ───────────────────
# M365, NAS y ubicaciones de confianza de Office se leen del perfil
# del usuario (HKCU / cmdkey). Como SYSTEM salen vacíos.
#   A) ManageEngine Endpoint Central → Custom Script → User,
#      en cada inicio de sesión:
#        powershell.exe -NoProfile -ExecutionPolicy Bypass -File device-report.ps1
#   B) GPO → Logon Script del usuario
#   C) Manual: .\device-report.ps1 -Console
#
# ── Configuración por cliente ────────────────────────────────
# Editar "CONFIGURAR POR CLIENTE" más abajo, o dejar al lado un
# device-report.config.ps1 con las mismas variables (pisa los valores
# de acá y sobrevive a update-scripts.ps1).
#   $PORTAL_URL / $ANON_KEY            — igual que en config.ps1
#   $DEVICE_SERVICE_ID / $DEVICE_INGEST_SECRET
#        Servicio del cliente al que se asocian los equipos. Usar uno
#        dedicado ("Inventario de equipos"): el secret queda en todas
#        las PCs, así no expone el de un server o backup.
#   $NAS_HOSTNAME, $OFFICE_TRUSTED_PATHS, $CSV_DESTINO (opcional)
# =============================================================

$SCRIPT_VERSION = "2.2.0"

# ╔══════════════════════════════════════════════════════════════╗
# ║               CONFIGURAR POR CLIENTE                        ║
# ╚══════════════════════════════════════════════════════════════╝

# Portal (mismos valores que en config.ps1 de los servers)
$PORTAL_URL           = "https://PROYECTO.supabase.co"
$ANON_KEY             = ""
$DEVICE_SERVICE_ID    = ""   # UUID del servicio "Inventario de equipos" del cliente
$DEVICE_INGEST_SECRET = ""   # Ingest secret de ese servicio (Editar servicio → Telemetría)

# CSV compartido (modo v1). Dejar vacío para reportar solo al portal.
$CSV_DESTINO = ""
#$CSV_DESTINO = "\\NAS\IT\device-report.csv"

# Nombre NetBIOS del NAS (para detectar credenciales guardadas y para
# agregar como ubicación de confianza en Office).
$NAS_HOSTNAME = "NAS"

# Carpetas del NAS que se agregan como ubicaciones de confianza en Office.
# Puede ser la raiz del share o una subcarpeta especifica.
# Dejar vacío (@()) para no tocar la configuracion de Office.
# Por defecto vacío: correrlo en una PC que no es del cliente no debe tocar su Office.
$OFFICE_TRUSTED_PATHS = @(
    #"\\$NAS_HOSTNAME\Documentos"
    #"\\$NAS_HOSTNAME\Compartido"
    #"\\$NAS_HOSTNAME\Proyectos"
)

# Apps en uso: cada 10 min el equipo informa cuáles de esta lista tiene abiertas el usuario
# (solo programas con ventana visible; nunca títulos de ventana, archivos ni páginas).
# Clave = nombre del proceso (regex, sin .exe) → nombre que se muestra. $APPS_TRACK = $false lo apaga.
$APPS_TRACK = $true
$APPS_MAP = [ordered]@{
    '^WINWORD$'           = 'Word'
    '^EXCEL$'             = 'Excel'
    '^POWERPNT$'          = 'PowerPoint'
    '^(OUTLOOK|olk)$'     = 'Outlook'
    '^(ms-teams|Teams)$'  = 'Teams'
    '^ONENOTE$'           = 'OneNote'
    '^MSACCESS$'          = 'Access'
    '^Zoho'               = 'Zoho'
    '^chrome$'            = 'Chrome'
    '^msedge$'            = 'Edge'
    '^firefox$'           = 'Firefox'
    '^WhatsApp'           = 'WhatsApp'
}

# Fondo de pantalla con los datos del equipo (BgInfo de Sysinternals). Cuando el usuario llama a soporte, lee
# en la pantalla el nombre del equipo y la IP. La configuración (qué se muestra y dónde) es un .bgi armado una vez
# con BgInfo y guardado en el repo; un cliente puede tener el suyo cambiando la URL en device-report.config.ps1.
$BGINFO            = $true
$BGINFO_CONFIG_URL = "https://raw.githubusercontent.com/mathcenas/service-catalog/main/scripts/windows/bginfo/cenas.bgi"

# ──────────────────────────────────────────────────────────────

# Override local (no lo pisa update-scripts.ps1)
if (Test-Path "$PSScriptRoot\device-report.config.ps1") { . "$PSScriptRoot\device-report.config.ps1" }

Set-StrictMode -Version Latest
$ErrorActionPreference = "SilentlyContinue"

# ── Hostname ──────────────────────────────────────────────────
$hostname = $env:COMPUTERNAME

$canSend = $DEVICE_SERVICE_ID -and $DEVICE_INGEST_SECRET -and $ANON_KEY -and $PORTAL_URL -notmatch 'PROYECTO'
function Send-Report($obj) {
    [Net.ServicePointManager]::SecurityProtocol = [Net.ServicePointManager]::SecurityProtocol -bor [Net.SecurityProtocolType]::Tls12
    $json = $obj | ConvertTo-Json -Compress -Depth 5
    $h = @{ "apikey" = $ANON_KEY; "Authorization" = "Bearer $ANON_KEY"; "X-Ingest-Secret" = $DEVICE_INGEST_SECRET }
    Invoke-RestMethod -Uri "$($PORTAL_URL.TrimEnd('/'))/functions/v1/ingest-device-report" -Method POST `
        -Headers $h -ContentType "application/json; charset=utf-8" `
        -Body ([Text.Encoding]::UTF8.GetBytes($json)) -ErrorAction Stop
}

# ── Modo -Apps (tarea programada cada 10 min) ─────────────────
# Apps de la lista abiertas en la sesión de este usuario, con ventana visible
# (Edge y Teams quedan corriendo en segundo plano sin ventana: eso no cuenta como uso).
if ($Apps) {
    if (-not $APPS_TRACK -or -not $canSend) { exit 0 }
    $sid = (Get-Process -Id $PID).SessionId
    $now = Get-Date -Format "HH:mm"
    $found = [ordered]@{}
    foreach ($p in (Get-Process -ErrorAction SilentlyContinue | Where-Object { $_.SessionId -eq $sid -and $_.MainWindowHandle -ne 0 })) {
        foreach ($k in $APPS_MAP.Keys) {
            if ($p.ProcessName -match $k) { $found[$APPS_MAP[$k]] = $true; break }
        }
    }
    $list = @($found.Keys | ForEach-Object { @{ app = $_; minutes = @($now) } })
    if ($Console) { Write-Host "[$hostname] apps abiertas: $(@($found.Keys) -join ', ')" }
    if ($list.Count -eq 0) { exit 0 }   # sin apps abiertas no se manda nada
    try {
        Send-Report @{ mode = "apps"; service_id = $DEVICE_SERVICE_ID; hostname = $hostname; local_user = $env:USERNAME; apps = $list; script_version = $SCRIPT_VERSION } | Out-Null
    } catch { if ($Console) { Write-Host "ERROR: $($_.Exception.Message)" -ForegroundColor Red } }
    exit 0
}

# ── Usuario Windows logueado ──────────────────────────────────
$localUser = $env:USERNAME

# ── Usuario M365 (cuenta firmada en Office) ───────────────────
# Lee las identidades guardadas en el perfil del usuario actual.
$m365User = ""
$idRoot = "HKCU:\SOFTWARE\Microsoft\Office\16.0\Common\Identity\Identities"
if (Test-Path $idRoot) {
    $accounts = Get-ChildItem $idRoot -ErrorAction SilentlyContinue |
        ForEach-Object { Get-ItemProperty $_.PSPath -ErrorAction SilentlyContinue } |
        Where-Object { $_.EmailAddress -or $_.FriendlyName } |
        Sort-Object { $_.ConnectedAccount } -Descending
    if ($accounts) {
        $best = $accounts | Where-Object { $_.EmailAddress } | Select-Object -First 1
        if (-not $best) { $best = $accounts[0] }
        $m365User = if ($best.EmailAddress) { $best.EmailAddress } else { $best.FriendlyName }
    }
}

# 2.1.7: TODAS las cuentas con sesión en Office en este perfil (no solo la principal), para ver cuentas
# personales en PCs de la empresa, cuentas de otro tenant y en cuántos equipos usa cada cuenta su licencia.
# Personal = cuenta Microsoft (LiveId / tenant de consumidores); empresa = cuenta de Entra ID con TenantId.
# 2.1.8: el mail no siempre está en EmailAddress (según la versión de Office está en SignInName, UserName o
# FriendlyName), y se suman las cuentas de OneDrive (empresa con su tenant, y la personal).
$MSA_TENANT = '9188040d-6c67-4c5b-b112-36a304b66dad'
$acctMap = [ordered]@{}
function Add-OfficeAccount([string]$email, [string]$tenant, [bool]$personal) {
    $email = "$email".Trim().ToLower()
    if ($email -notmatch '^[^@\s]+@[^@\s]+\.[^@\s]+$') { return }
    $tenant = "$tenant".Trim('{', '}', ' ').ToLower()
    if (-not $tenant -or $tenant -eq $MSA_TENANT) { $personal = $true }
    $prev = $acctMap[$email]
    # Si la misma cuenta aparece con y sin tenant, vale la que trae el tenant
    if ($prev -and $prev.tenant_id) { return }
    $script:acctMap[$email] = @{ email = $email; tenant_id = $(if ($personal) { "" } else { $tenant }); kind = $(if ($personal) { "personal" } else { "empresa" }) }
}
if (Test-Path $idRoot) {
    foreach ($idn in (Get-ChildItem $idRoot -ErrorAction SilentlyContinue | ForEach-Object { Get-ItemProperty $_.PSPath -ErrorAction SilentlyContinue })) {
        $email = ''
        foreach ($f in 'EmailAddress', 'SignInName', 'UserName', 'FriendlyName') {
            $pv = $idn.PSObject.Properties[$f]
            if ($pv -and "$($pv.Value)" -match '@') { $email = "$($pv.Value)"; break }
        }
        $tp = $idn.PSObject.Properties['TenantId']; $pp = $idn.PSObject.Properties['ProviderId']
        $personal = [bool]($pp -and "$($pp.Value)" -match 'LiveId|MSA|Consumer')
        Add-OfficeAccount $email $(if ($tp) { "$($tp.Value)" } else { "" }) $personal
    }
}
$odRoot = "HKCU:\SOFTWARE\Microsoft\OneDrive\Accounts"
if (Test-Path $odRoot) {
    foreach ($od in (Get-ChildItem $odRoot -ErrorAction SilentlyContinue)) {
        $op = Get-ItemProperty $od.PSPath -ErrorAction SilentlyContinue
        $ue = $op.PSObject.Properties['UserEmail']; if (-not $ue) { continue }
        $ct = $op.PSObject.Properties['ConfiguredTenantId']
        Add-OfficeAccount "$($ue.Value)" $(if ($ct) { "$($ct.Value)" } else { "" }) ($od.PSChildName -eq 'Personal')
    }
}
$officeAccounts = @($acctMap.Values)
if (-not $m365User -and $officeAccounts.Count) {
    $m365User = (@($officeAccounts | Where-Object { $_.kind -eq 'empresa' }) + @($officeAccounts))[0].email
}

# Fallback: leer de la clave Teams/OneDrive si Office no registra nada
if (-not $m365User) {
    $odPath = "HKCU:\SOFTWARE\Microsoft\OneDrive\Accounts"
    if (Test-Path $odPath) {
        $odAcct = Get-ChildItem $odPath -ErrorAction SilentlyContinue |
            ForEach-Object { Get-ItemProperty $_.PSPath } |
            Where-Object { $_.UserEmail } | Select-Object -First 1
        if ($odAcct) { $m365User = $odAcct.UserEmail }
    }
}

# ── Usuario NAS (credencial guardada en Windows) ──────────────
# Busca en el Credential Manager (cmdkey) la entrada que corresponde al NAS.
$nasUser = ""
if ($NAS_HOSTNAME) {
    $cmdkeyOut = (cmdkey /list 2>$null) -join "`n"
    # Credencial cuyo destino ES el NAS (target=NAS o NAS.dominio), no cualquiera que contenga "nas"
    # en el texto: antes tomaba el usuario de otra entrada (ej. una cuenta de Microsoft).
    foreach ($blk in ($cmdkeyOut -split "(?m)^\s*$")) {
        if ($blk -match "(?im)=\s*$([regex]::Escape($NAS_HOSTNAME))(?:\.[\w.-]+)?\s*$" -and $blk -match "(?im)^\s*(?:User|Usuario):\s*(\S+)") {
            $nasUser = $Matches[1]; break
        }
    }
}

# ── IPs LAN (excluir loopback y APIPA) ───────────────────────
$ips = @(Get-NetIPAddress -AddressFamily IPv4 -ErrorAction SilentlyContinue |
    Where-Object {
        $_.IPAddress -notmatch '^127\.' -and
        $_.IPAddress -notmatch '^169\.254\.' -and
        $_.PrefixOrigin -ne 'WellKnown'
    } | Select-Object -ExpandProperty IPAddress)
$lanIp = if ($ips.Count -gt 0) { $ips[0] } else { "" }
# 2.1.6: todas las placas conectadas (cable y Wi-Fi) con su IP y MAC, para cruzar el equipo con lo que ve el
# router (una misma PC puede aparecer con dos IP). Sin VPN ni adaptadores virtuales (Hyper-V, VMware, Tailscale…).
$nics = @(Get-NetAdapter -ErrorAction SilentlyContinue |
    Where-Object { $_.Status -eq 'Up' -and $_.MacAddress -and $_.InterfaceDescription -notmatch 'Virtual|VPN|Hyper-V|VMware|VirtualBox|TAP|Tailscale|WireGuard|Loopback|Bluetooth' } |
    ForEach-Object {
        $ip = @(Get-NetIPAddress -InterfaceIndex $_.ifIndex -AddressFamily IPv4 -ErrorAction SilentlyContinue |
            Where-Object { $_.IPAddress -notmatch '^(127|169\.254)\.' } | Select-Object -ExpandProperty IPAddress) | Select-Object -First 1
        @{ ip = "$ip"; mac = ($_.MacAddress -replace '-', ':').ToUpper(); kind = if ($_.NdisPhysicalMedium -eq 9 -or $_.InterfaceDescription -match 'Wi-?Fi|Wireless|802\.11|WLAN') { 'wifi' } else { 'cable' } }
    })

# ── Sistema Operativo ─────────────────────────────────────────
$osInfo = Get-CimInstance Win32_OperatingSystem -ErrorAction SilentlyContinue
$os = if ($osInfo) { $osInfo.Caption -replace '\s+', ' ' } else { "" }

# ── Office / M365 ─────────────────────────────────────────────
$officeVersion = ""
$c2rProd      = ""
$hasCopilot    = $false

# Click-to-Run (M365, Office 2019+)
$c2rPaths = @(
    "HKLM:\SOFTWARE\Microsoft\Office\ClickToRun\Configuration",
    "HKLM:\SOFTWARE\Wow6432Node\Microsoft\Office\ClickToRun\Configuration"
)
foreach ($path in $c2rPaths) {
    if (Test-Path $path) {
        $c2r  = Get-ItemProperty $path -ErrorAction SilentlyContinue
        $ver  = $c2r.VersionToReport
        $prod = $c2r.ProductReleaseIds
        $c2rProd = "$prod"
        if ($ver) {
            $build = ($ver -split '\.')[0..1] -join '.'
            if     ($prod -match 'O365')  { $officeVersion = "Microsoft 365 Apps ($build)" }
            elseif ($prod -match '2024')  { $officeVersion = "Office 2024 ($build)" }
            elseif ($prod -match '2021')  { $officeVersion = "Office 2021 ($build)" }
            elseif ($prod -match '2019')  { $officeVersion = "Office 2019 ($build)" }
            else                          { $officeVersion = "Office C2R ($build)" }
        }
        if ($prod -match 'Copilot') { $hasCopilot = $true }
        break
    }
}

# MSI legacy (Office 2013/2016)
if (-not $officeVersion) {
    $msiKeys = Get-ChildItem "HKLM:\SOFTWARE\Microsoft\Office" -ErrorAction SilentlyContinue |
        Where-Object { $_.PSChildName -match '^\d+\.\d+$' } |
        Sort-Object { [version]$_.PSChildName } -Descending
    if ($msiKeys) {
        $officeVersion = switch ($msiKeys[0].PSChildName) {
            "16.0" { "Office 2016/2019" }
            "15.0" { "Office 2013" }
            "14.0" { "Office 2010" }
            default { "Office $($msiKeys[0].PSChildName)" }
        }
    }
}

# Copilot via AppxPackage si no se detectó por C2R
if (-not $hasCopilot) {
    $hasCopilot = [bool](Get-AppxPackage -ErrorAction SilentlyContinue | Where-Object { $_.Name -match 'Copilot' })
}

# ── Licencia de Office / M365 ─────────────────────────────────
# M365 (suscripción, por usuario): el producto sale de la licencia que Office bajó al perfil
# (HKCU LicensingNext) y el estado de vnextdiag.ps1 (viene con Office). Office perpetuo o por
# volumen: SoftwareLicensingProduct. Desde la PC no se distingue Business Standard de Premium
# (las dos instalan "O365BusinessRetail"): para el plan exacto hace falta el admin de M365.
$LIC_NAMES = @{
    'o365businessretail'   = 'Microsoft 365 Apps para empresas (Business Standard/Premium)'
    'o365proplusretail'    = 'Microsoft 365 Apps para grandes empresas'
    'o365homepremretail'   = 'Microsoft 365 Familia/Personal'
    'o365appsbasicretail'  = 'Microsoft 365 Basic'
    'o365smallbusprem'     = 'Office 365 Small Business'
}
$officeLicense = $null
$licIds = @()
$lnPath = "HKCU:\SOFTWARE\Microsoft\Office\16.0\Common\Licensing\LicensingNext"
if (Test-Path $lnPath) {
    $licIds = @((Get-Item $lnPath).Property | Where-Object { $_ -match '(retail|volume)$' })
}
if ($licIds.Count -gt 0) {
    # Puede haber varias (ej. una "Familia" de una cuenta personal que alguna vez abrió Office):
    # primero la que coincide con el Office instalado, después una conocida, después cualquiera.
    $installed = @($c2rProd -split ',' | ForEach-Object { $_.Trim().ToLower() })
    $id = ($licIds | Sort-Object { if ($installed -contains $_.ToLower()) { 0 } elseif ($LIC_NAMES.ContainsKey($_.ToLower())) { 1 } else { 2 } } | Select-Object -First 1)
    $others = @($licIds | Where-Object { $_ -ne $id })
    # vnextdiag -action list devuelve un bloque JSON por licencia (Product, LicenseState, EntitlementStatus,
    # TenantId…). Con TenantId es de una empresa (cuenta M365); sin TenantId, de una cuenta personal (Microsoft
    # Account, ej. una "Familia"). NotAfter es la validez del token (se renueva solo), no el fin de la suscripción.
    $state = ""; $kind = "suscripcion"; $vlic = @{}
    $vnext = Get-ChildItem "$env:ProgramFiles\Microsoft Office\root\Office16\vnextdiag.ps1", "${env:ProgramFiles(x86)}\Microsoft Office\root\Office16\vnextdiag.ps1" -ErrorAction SilentlyContinue | Select-Object -First 1
    if ($vnext) {
        $out = (& powershell.exe -NoProfile -ExecutionPolicy Bypass -File $vnext.FullName -action list 2>$null) -join "`n"
        foreach ($m in [regex]::Matches($out, '(?s)\{[^{}]*"Product"[^{}]*\}')) {
            try { $j = $m.Value | ConvertFrom-Json } catch { continue }
            if ($j.Product) { $vlic["$($j.Product)".ToLower()] = $j }
        }
    }
    $mine = $vlic[$id.ToLower()]
    # Si la elegida es personal (Familia) y en el perfil hay una de empresa activa, manda la de empresa:
    # la personal queda en "otras" (LAPTOP-BELEN, 12/2026: Office corre con la de la empresa)
    if (-not ($mine -and $mine.TenantId)) {
        foreach ($k in @($licIds)) {
            $o = $vlic[$k.ToLower()]
            if ($o -and $o.TenantId -and "$($o.LicenseState)" -match 'Licensed') { $id = $k; $mine = $o; break }
        }
        $others = @($licIds | Where-Object { $_ -ne $id })
    }
    if ($mine) {
        $state = (@($mine.LicenseState, $mine.EntitlementStatus) | Where-Object { $_ }) -join ' / '
        $kind = if ($mine.TenantId) { "empresa" } else { "personal" }
    }
    # Cuenta de esa licencia: la identidad de Office del mismo tenant (con varias cuentas en el perfil,
    # ej. una de cristar.onmicrosoft.com y otra de chapalia, cada licencia queda con la suya)
    $licTenant = if ($mine -and $mine.TenantId) { "$($mine.TenantId)" } else { "" }
    $licAccount = $m365User
    # 2.1.8: la cuenta del mismo tenant entre todas las que tienen sesión (Office u OneDrive)
    $sameTenant = @($officeAccounts | Where-Object { $licTenant -and $_.tenant_id -eq $licTenant.ToLower() })
    if ($sameTenant.Count) { $licAccount = $sameTenant[0].email }
    elseif ($licTenant -and (Test-Path $idRoot)) {
        foreach ($idn in (Get-ChildItem $idRoot -ErrorAction SilentlyContinue | ForEach-Object { Get-ItemProperty $_.PSPath -ErrorAction SilentlyContinue })) {
            $tp = $idn.PSObject.Properties['TenantId']; $ep = $idn.PSObject.Properties['EmailAddress']
            if ($tp -and $ep -and "$($tp.Value)" -eq $licTenant -and $ep.Value) { $licAccount = "$($ep.Value)"; break }
        }
    }
    $othersTxt = @($others | ForEach-Object {
        $o = $vlic[$_.ToLower()]
        $n = if ($LIC_NAMES.ContainsKey($_.ToLower())) { $LIC_NAMES[$_.ToLower()] } else { $_ }
        if ($o) { "$n ($(if ($o.TenantId) { 'empresa' } else { 'personal' }), $($o.LicenseState))" } else { $n }
    }) -join '; '
    $officeLicense = @{
        kind = $kind; product_id = $id
        product = if ($LIC_NAMES.ContainsKey($id.ToLower())) { $LIC_NAMES[$id.ToLower()] } else { $id }
        state = $state; account = $licAccount; tenant_id = $licTenant; expires = ""
        others = $othersTxt
    }
} else {
    $slp = Get-CimInstance SoftwareLicensingProduct -Filter "ApplicationID='0ff1ce15-a989-479d-af46-f275c6370663' AND PartialProductKey IS NOT NULL" -ErrorAction SilentlyContinue |
        Sort-Object LicenseStatus | Select-Object -First 1
    if ($slp) {
        $st = switch ([int]$slp.LicenseStatus) { 1 { "Activado" } 0 { "Sin licencia" } 2 { "Período de gracia" } 5 { "Sin activar (aviso)" } default { "Estado $($slp.LicenseStatus)" } }
        $officeLicense = @{ kind = "perpetua/volumen"; product_id = "$($slp.Name)"; product = "$($slp.Name -replace '^Office \d+, ','')"; state = $st; account = ""; expires = "" }
    }
}

# ── Tarea "apps en uso" (cada 10 min, como el usuario) ────────
# Endpoint Central corre el script desde una carpeta temporal: se copia al perfil y la tarea apunta
# ahí. Lanzado con wscript para que no aparezca ninguna ventana.
if ($APPS_TRACK -and $canSend -and $PSCommandPath) {
    $home2 = Join-Path $env:LOCALAPPDATA "CenasIT"
    New-Item -ItemType Directory -Path $home2 -Force | Out-Null
    Copy-Item $PSCommandPath (Join-Path $home2 "device-report.ps1") -Force
    if (Test-Path "$PSScriptRoot\device-report.config.ps1") { Copy-Item "$PSScriptRoot\device-report.config.ps1" $home2 -Force }
    $vbs = Join-Path $home2 "apps.vbs"
    "CreateObject(""WScript.Shell"").Run ""powershell.exe -NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File """"$home2\device-report.ps1"""" -Apps"", 0, False" |
        Set-Content $vbs -Encoding ASCII
    $taskName = "CenasIT apps en uso ($env:USERNAME)"
    if (-not (Get-ScheduledTask -TaskName $taskName -ErrorAction SilentlyContinue)) {
        $act = New-ScheduledTaskAction -Execute "wscript.exe" -Argument "`"$vbs`""
        # Al iniciar sesión y desde ya, repitiendo cada 10 min sin fin (sin -RepetitionDuration = indefinido)
        $rep = (New-ScheduledTaskTrigger -Once -At (Get-Date) -RepetitionInterval (New-TimeSpan -Minutes 10)).Repetition
        $t1 = New-ScheduledTaskTrigger -AtLogOn -User "$env:USERDOMAIN\$env:USERNAME"; $t1.Repetition = $rep
        $t2 = New-ScheduledTaskTrigger -Once -At (Get-Date).AddMinutes(1); $t2.Repetition = $rep
        $trg = @($t1, $t2)
        $set = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -ExecutionTimeLimit (New-TimeSpan -Minutes 2) -MultipleInstances IgnoreNew
        $pri = New-ScheduledTaskPrincipal -UserId "$env:USERDOMAIN\$env:USERNAME" -LogonType Interactive -RunLevel Limited
        Register-ScheduledTask -TaskName $taskName -Action $act -Trigger $trg -Settings $set -Principal $pri -Force | Out-Null
        if ($Console) { Write-Host "[$hostname] tarea '$taskName' creada" -ForegroundColor Cyan }
    }
}

# ── Hardware ─────────────────────────────────────────────────
$cs   = Get-CimInstance Win32_ComputerSystem -ErrorAction SilentlyContinue
$bios = Get-CimInstance Win32_BIOS -ErrorAction SilentlyContinue
$disk = Get-CimInstance Win32_LogicalDisk -Filter "DeviceID='$($env:SystemDrive)'" -ErrorAction SilentlyContinue
$hardware = @{
    manufacturer  = if ($cs)   { "$($cs.Manufacturer)".Trim() } else { "" }
    model         = if ($cs)   { "$($cs.Model)".Trim() } else { "" }
    serial        = if ($bios) { "$($bios.SerialNumber)".Trim() } else { "" }
    ram_gb        = if ($cs -and $cs.TotalPhysicalMemory) { [math]::Round($cs.TotalPhysicalMemory / 1GB, 1) } else { $null }
    disk_total_gb = if ($disk -and $disk.Size) { [math]::Round($disk.Size / 1GB, 1) } else { $null }
    disk_free_gb  = if ($disk -and $disk.Size) { [math]::Round($disk.FreeSpace / 1GB, 1) } else { $null }
    os_build      = if ($osInfo) { "$($osInfo.Version)" } else { "" }
    last_boot     = if ($osInfo -and $osInfo.LastBootUpTime) { $osInfo.LastBootUpTime.ToUniversalTime().ToString("yyyy-MM-ddTHH:mm:ssZ") } else { "" }
    # Antivirus que Windows registra en el Centro de seguridad (solo en PCs; en servidores no existe)
    nics          = $nics
    # 2.1.9: nombre completo (COMPUTERNAME corta en 15 caracteres: LAPTOP-ASUS-ROS en vez de laptop-asus-rosana)
    full_name     = try { [System.Net.Dns]::GetHostName() } catch { "" }
    antivirus     = (@(Get-CimInstance -Namespace root/SecurityCenter2 -ClassName AntiVirusProduct -ErrorAction SilentlyContinue |
                      ForEach-Object { $_.displayName }) | Sort-Object -Unique) -join ', '
}

# ── Enviar al portal ──────────────────────────────────────────
if ($DEVICE_SERVICE_ID -and $DEVICE_INGEST_SECRET -and $ANON_KEY -and $PORTAL_URL -notmatch 'PROYECTO') {
    [Net.ServicePointManager]::SecurityProtocol = [Net.ServicePointManager]::SecurityProtocol -bor [Net.SecurityProtocolType]::Tls12
    $body = @{
        service_id     = $DEVICE_SERVICE_ID
        hostname       = $hostname
        ip             = $lanIp
        local_user     = $localUser
        m365_user      = $m365User
        nas_user       = $nasUser
        os             = $os
        office         = $officeVersion
        has_copilot    = [bool]$hasCopilot
        office_license = $officeLicense
        office_accounts = $officeAccounts
        hardware       = $hardware
        script_version = $SCRIPT_VERSION
    } | ConvertTo-Json -Compress -Depth 4
    $reqHeaders = @{
        "apikey"          = $ANON_KEY
        "Authorization"   = "Bearer $ANON_KEY"
        "X-Ingest-Secret" = $DEVICE_INGEST_SECRET
    }
    try {
        Invoke-RestMethod -Uri "$($PORTAL_URL.TrimEnd('/'))/functions/v1/ingest-device-report" -Method POST `
            -Headers $reqHeaders -ContentType "application/json; charset=utf-8" `
            -Body ([Text.Encoding]::UTF8.GetBytes($body)) -ErrorAction Stop | Out-Null
        Write-Host "[$hostname] reportado al portal" -ForegroundColor Green
    } catch {
        Write-Host "[$hostname] ERROR al reportar al portal: $($_.Exception.Message)" -ForegroundColor Red
    }
}

# ── Construir fila ─────────────────────────────────────────────
$ts = Get-Date -Format "yyyy-MM-dd HH:mm:ss"

$row = [PSCustomObject]@{
    Timestamp   = $ts
    Hostname    = $hostname
    IP          = $lanIp
    LocalUser   = $localUser
    M365User    = $m365User
    NASUser     = $nasUser
    OS          = $os
    Office      = $officeVersion
    Copilot     = if ($hasCopilot) { "true" } else { "false" }
    Licencia    = if ($officeLicense) { "$($officeLicense.product) · $($officeLicense.state)$(if ($officeLicense.others) { " · otras: $($officeLicense.others)" })" } else { "" }
}

if ($Console) { $row | Format-Table -AutoSize }
if ($Console -and $officeAccounts.Count) { Write-Host "Cuentas en Office: $(($officeAccounts | ForEach-Object { "$($_.email) ($($_.kind))" }) -join ', ')" }

# ── Escribir CSV (opcional, modo v1) ───────────────────────────
if ($CSV_DESTINO) {
$csvFile = $CSV_DESTINO
$dir = Split-Path $csvFile -Parent
if ($dir -and -not (Test-Path $dir)) {
    New-Item -ItemType Directory -Path $dir -Force | Out-Null
}

$headers = @("Timestamp","Hostname","IP","LocalUser","M365User","NASUser","OS","Office","Copilot")
$line    = ($headers | ForEach-Object { $row.$_ }) -join ","

if (Test-Path $csvFile) {
    $existing   = Get-Content $csvFile -Encoding UTF8
    $headerLine = $existing[0]
    $otherRows  = $existing[1..($existing.Count - 1)] | Where-Object { $_ -notmatch "^$([regex]::Escape($hostname))," }
    @($headerLine) + $otherRows + $line | Set-Content $csvFile -Encoding UTF8
} else {
    @(($headers -join ","), $line) | Set-Content $csvFile -Encoding UTF8
}

Write-Host "[$hostname] device-report actualizado: $csvFile" -ForegroundColor Green
}

# ── Ubicaciones de confianza en Office ────────────────────────
#
# PARA EL TÉCNICO:
#   Office bloquea archivos de red con la advertencia "Vista protegida" o
#   "Macros deshabilitadas" si la carpeta no está en la lista de ubicaciones
#   de confianza (Trusted Locations). Esta función la agrega por registro
#   para el usuario actual (HKCU), por lo que:
#     - No requiere permisos de administrador
#     - Se aplica solo al usuario que corre el script (ideal para GPO logon)
#     - Es permanente: sobrevive reinicios y actualizaciones de Office
#     - Efecto inmediato: no hace falta reiniciar Office, aplica en la
#       próxima apertura de un archivo desde esa ruta
#     - AllowSubFolders = 1 cubre todas las subcarpetas del share
#   Si el cliente tiene políticas de grupo (GPO) que bloquean Trusted
#   Locations personalizadas, esta escritura en HKCU no tendrá efecto
#   y habrá que configurarlo via GPO en Computer Configuration.

function Add-OfficeTrustedLocation {
    param([string]$Path, [string]$Description = "NAS compartido")

    # Detectar version instalada (prioriza la mas reciente)
    $officeVer = $null
    foreach ($v in @("16.0","15.0","14.0")) {
        if (Test-Path "HKCU:\SOFTWARE\Microsoft\Office\$v\Word\Security") {
            $officeVer = $v; break
        }
    }
    if (-not $officeVer) { return $false }

    $added = $false
    $apps = @("Word","Excel","PowerPoint")
    foreach ($app in $apps) {
        $root = "HKCU:\SOFTWARE\Microsoft\Office\$officeVer\$app\Security\Trusted Locations"
        if (-not (Test-Path $root)) { continue }

        # No duplicar si la ruta ya está registrada
        $alreadyExists = Get-ChildItem $root -ErrorAction SilentlyContinue |
            Where-Object {
                (Get-ItemProperty $_.PSPath -ErrorAction SilentlyContinue).Path -eq $Path
            }
        if ($alreadyExists) { continue }

        # Siguiente indice libre: Location0, Location1, ...
        $existing = (Get-ChildItem $root -ErrorAction SilentlyContinue |
            Where-Object { $_.PSChildName -match '^Location\d+$' } |
            ForEach-Object { [int]($_.PSChildName -replace 'Location','') } |
            Measure-Object -Maximum).Maximum
        $nextIdx = if ($null -eq $existing) { 0 } else { $existing + 1 }
        $newKey  = "$root\Location$nextIdx"

        New-Item -Path $newKey -Force | Out-Null
        Set-ItemProperty -Path $newKey -Name "Path"            -Value $Path
        Set-ItemProperty -Path $newKey -Name "Description"     -Value $Description
        Set-ItemProperty -Path $newKey -Name "AllowSubFolders" -Value 1 -Type DWord
        $added = $true
    }
    return $added
}

if ($OFFICE_TRUSTED_PATHS.Count -gt 0) {
    $newTrusted = [System.Collections.Generic.List[string]]::new()
    foreach ($p in $OFFICE_TRUSTED_PATHS) {
        $wasAdded = Add-OfficeTrustedLocation -Path $p -Description "NAS - $NAS_HOSTNAME"
        if ($wasAdded) { $newTrusted.Add($p) }
    }

    if ($newTrusted.Count -gt 0) {
        # Mensaje visible al usuario final (cuadro de diálogo de Windows)
        Add-Type -AssemblyName System.Windows.Forms
        $msg = "Se configuró correctamente tu acceso al servidor.$([Environment]::NewLine * 2)" +
               "Las siguientes carpetas de red ahora se abren sin advertencias en Word, Excel y PowerPoint:$([Environment]::NewLine)" +
               ($newTrusted | ForEach-Object { "  • $_" } | Out-String).TrimEnd() +
               "$([Environment]::NewLine * 2)No necesitás hacer nada más."
        [System.Windows.Forms.MessageBox]::Show(
            $msg,
            "Configuración completada",
            [System.Windows.Forms.MessageBoxButtons]::OK,
            [System.Windows.Forms.MessageBoxIcon]::Information
        ) | Out-Null
        Write-Host "[$hostname] Ubicaciones de confianza agregadas en Office." -ForegroundColor Cyan
    }
}

# ── Fondo de pantalla con los datos del equipo (BgInfo, 2.2.0) ─
#
# BgInfo (Sysinternals, Microsoft) dibuja sobre el fondo del usuario el nombre del equipo, la IP y el contacto de
# soporte. Se baja de live.sysinternals.com (sitio oficial) a la carpeta del usuario, sin instalar nada ni pedir
# permisos de administrador. El programa se renueva cada 30 días y la configuración (.bgi) una vez por día.
# Si no hay .bgi publicado todavía, o no hay internet, no hace nada.
function Update-BgInfo {
    $dir = Join-Path $env:LOCALAPPDATA "CenasIT\bginfo"
    New-Item -ItemType Directory -Path $dir -Force | Out-Null
    $exeName = if ([Environment]::Is64BitOperatingSystem) { "Bginfo64.exe" } else { "Bginfo.exe" }
    $exe = Join-Path $dir $exeName
    $bgi = Join-Path $dir "cenas.bgi"
    $stale = { param($f, $days) -not (Test-Path $f) -or (Get-Item $f).LastWriteTime -lt (Get-Date).AddDays(-$days) }
    try {
        [Net.ServicePointManager]::SecurityProtocol = [Net.ServicePointManager]::SecurityProtocol -bor [Net.SecurityProtocolType]::Tls12
        if (& $stale $exe 30) {
            Invoke-WebRequest -Uri "https://live.sysinternals.com/$exeName" -OutFile "$exe.tmp" -UseBasicParsing -TimeoutSec 60 -ErrorAction Stop
            Move-Item "$exe.tmp" $exe -Force -ErrorAction Stop
        }
        if (& $stale $bgi 1) {
            Invoke-WebRequest -Uri $BGINFO_CONFIG_URL -OutFile "$bgi.tmp" -UseBasicParsing -TimeoutSec 30 -ErrorAction Stop
            Move-Item "$bgi.tmp" $bgi -Force -ErrorAction Stop
        }
    } catch {
        Remove-Item "$exe.tmp", "$bgi.tmp" -Force -ErrorAction SilentlyContinue
        if ($Console) { Write-Host "BgInfo: no se pudo bajar ($($_.Exception.Message))" -ForegroundColor Yellow }
    }
    if (-not (Test-Path $exe) -or -not (Test-Path $bgi)) { return }
    # /timer:0 aplica sin mostrar la ventana; /nolicprompt acepta la licencia sin preguntar
    $p = Start-Process -FilePath $exe -ArgumentList "`"$bgi`" /timer:0 /silent /nolicprompt" -WindowStyle Hidden -PassThru
    if ($p -and -not $p.WaitForExit(60000)) { try { $p.Kill() } catch { } }
    if ($Console) { Write-Host "BgInfo: fondo actualizado" -ForegroundColor Cyan }
}
if ($BGINFO -and -not $Apps) { Update-BgInfo }
