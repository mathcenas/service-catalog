# ==============================================================
# mk-config-backup.rsc  v1.0.0
# Backup de la configuración del router, en dos partes:
#   1. Todos los días: /export (texto, SIN contraseñas: RouterOS 7 las oculta) al portal Cenas IT.
#      El portal guarda una versión nueva solo si cambió y dice qué secciones cambiaron
#      ("/ip firewall filter", "/interface wireguard"…). Sirve para ver cambios y para copiar la
#      config a otro router, aunque sea de otro modelo.
#   2. Una vez por semana (opcional): backup COMPLETO a la nube de MikroTik (Cloud Backup), cifrado
#      con la contraseña de abajo. Incluye usuarios, contraseñas, certificados y claves de VPN: es el
#      restore si el router muere. MikroTik guarda UNO solo por equipo: cada subida pisa la anterior.
#      Se activa solo si $cloudPassword tiene algo. Esa contraseña va en el gestor de contraseñas
#      (una por router); sin ella el backup no se puede abrir.
# El portal avisa si el backup en la nube falló o tiene más de 8 días.
#
# NO manda contraseñas ni claves privadas al portal, ni la clave de descarga del backup en la nube.
#
# INSTALACIÓN:
#   1. Completá las variables de abajo (mismo service id e ingest secret que mk-network-report).
#   2. System → Scripts → Add: nombre "mk-config-backup", pegar este contenido.
#   3. System → Scheduler:
#        - "mk-config-backup"        intervalo 1d, hora 03:30
#          On Event: /system/script/run mk-config-backup
#        - "mk-config-backup-cloud"  intervalo 7d, hora 04:00 (solo si usás la nube)
#          On Event: :global cenasCloudNow true; /system/script/run mk-config-backup
#   4. Probá: /system/script/run mk-config-backup   y mirá: /log print where message~"mk-backup"
#
# Requiere RouterOS 7.13 o más nuevo (/file/read y :serialize).
# ==============================================================

# ── Configuración (editá estos valores) ──────────────────────
:local serviceId     "SERVICE_ID_AQUI"
:local ingestSecret  "INGEST_SECRET_AQUI"
:local supabaseUrl   "https://TU_PROJECT.supabase.co"
:local supabaseAnon  "TU_ANON_KEY_AQUI"
# Contraseña para cifrar el backup en la nube de MikroTik. Vacío = no se usa la nube.
:local cloudPassword ""
# ─────────────────────────────────────────────────────────────

:local scriptVersion "1.0.0"
:local chunk 16384
:local fname "cenas-config"

# ¿Subir a la nube en esta corrida? Lo pide el scheduler semanal con la global cenasCloudNow
:global cenasCloudNow
:local doCloud false
:if ($cenasCloudNow = true && [:len $cloudPassword] > 0) do={ :set doCloud true }
:set cenasCloudNow false

# ── 1. Export a un archivo ────────────────────────────────────
:do { /file/remove [find where name~"cenas-config.rsc\$"] } on-error={}
/export file=$fname
:delay 5s
:local fid [/file/find where name~"cenas-config.rsc\$"]
:if ([:len $fid] = 0) do={
  :log error "[mk-backup] no se generó el export"
  :error "mk-backup: sin export"
}
:local fpath [/file/get ($fid->0) name]
:local size  [/file/get ($fid->0) size]

# Leer el archivo en pedazos y cortarlos en saltos de línea (así no se parte una línea ni un acento)
:local pieces [:toarray ""]
:local buf ""
:local off 0
:do {
  :while ($off < $size) do={
    :local r [/file/read file=$fpath offset=$off chunk-size=$chunk as-value]
    :set buf ($buf . ($r->"data"))
    :set off ($off + $chunk)
    :if ($off < $size) do={
      :local p -1
      :local q [:find $buf "\n" -1]
      :while ([:typeof $q] = "num") do={ :set p $q; :set q [:find $buf "\n" $q] }
      :if ($p >= 0) do={
        :set pieces ($pieces, [:pick $buf 0 ($p + 1)])
        :set buf [:pick $buf ($p + 1) [:len $buf]]
      }
    }
  }
} on-error={
  :log error "[mk-backup] no se pudo leer el export: hace falta RouterOS 7.13 o más nuevo"
  :error "mk-backup: RouterOS viejo"
}
:if ([:len $buf] > 0) do={ :set pieces ($pieces, $buf) }
:do { /file/remove $fpath } on-error={}

# ── 2. Backup en la nube de MikroTik (semanal, opcional) ──────
:local cloud {"configured"=([:len $cloudPassword] > 0); "uploaded"=false}
:if ($doCloud) do={
  :do {
    :local ex [/system/backup/cloud/find]
    :if ([:len $ex] > 0) do={
      /system/backup/cloud/upload-file action=create-and-upload password=$cloudPassword replace=[/system/backup/cloud/get ($ex->0) name]
    } else={
      /system/backup/cloud/upload-file action=create-and-upload password=$cloudPassword
    }
    :delay 10s
    :set ($cloud->"uploaded") true
    :log info "[mk-backup] backup subido a la nube de MikroTik"
  } on-error={
    :set ($cloud->"error") "falló la subida a la nube (ver el log del router)"
    :log error "[mk-backup] no se pudo subir el backup a la nube de MikroTik"
  }
}
# Qué hay hoy en la nube: nombre, tamaño y fecha (nunca la clave de descarga)
:if ([:len $cloudPassword] > 0) do={
  :do {
    :local ex [/system/backup/cloud/find]
    :if ([:len $ex] > 0) do={
      :local b [/system/backup/cloud/get ($ex->0)]
      :set ($cloud->"name") ($b->"name")
      :set ($cloud->"size") [:tostr ($b->"size")]
      :local dt ($b->"date")
      :if ([:typeof $dt] = "nothing") do={ :set dt ($b->"creation-date") }
      :set ($cloud->"date") [:tostr $dt]
    }
  } on-error={}
}

# ── 3. Mandar al portal, de a una parte ───────────────────────
:local ver [/system/resource/get version]
:local run ([/system/identity/get name] . " " . [/system/clock/get date] . " " . [/system/clock/get time])
:local n [:len $pieces]
:local ok true
:for i from=0 to=($n - 1) do={
  :local body {"service_id"=$serviceId; "run"=$run; "part"=($i + 1); "parts"=$n; "data"=($pieces->$i); "routeros_version"=$ver; "script_version"=$scriptVersion}
  :if ($i = $n - 1) do={ :set ($body->"cloud") $cloud }
  :do {
    /tool/fetch url=($supabaseUrl . "/functions/v1/ingest-mk-config") http-method=post \
      http-header-field=("Content-Type: application/json,X-Ingest-Secret: " . $ingestSecret . ",apikey: " . $supabaseAnon . ",Authorization: Bearer " . $supabaseAnon) \
      http-data=[:serialize to=json value=$body] output=none
  } on-error={ :set ok false }
}
:if ($ok) do={
  :log info ("[mk-backup] export enviado al portal: " . $size . " bytes en " . $n . " partes")
} else={
  :log error "[mk-backup] error al enviar el export al portal"
}
