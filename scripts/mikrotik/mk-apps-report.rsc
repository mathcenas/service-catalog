# ==============================================================
# mk-apps-report.rsc  v1.4.1
# Cada 5 minutos: qué apps intentaron usar los equipos filtrados (por sus consultas DNS) y cuáles se les
# bloquearon. Lo muestra la página del cliente /filtros/<token> (Cenas IT), una sección por equipo.
#
# EQUIPOS (1.4.0): los de la address list $deviceList, con el nombre que diga su comentario:
#   /ip firewall address-list add list=EQUIPOS_FILTRADOS address=192.168.1.180 comment="PC Ventas"
# El script ajusta solo el filtro del registro en memoria ($logBuffer) para que capture a todos los de la
# lista. Si la lista está vacía o no existe, usa $device / $deviceName (como en 1.3.0).
#
# Qué sale del router: SOLO nombres de apps (YouTube, Microsoft 365…) con los minutos en que hubo
# actividad. Ningún dominio, ninguna IP de destino, nada de la navegación que no esté en la lista de
# abajo: eso no se cuenta ni se manda. Las apps bloqueadas son las de la address list $blockList
# (las entradas cargadas a mano); su nombre sale de $apps, o del comentario de la entrada.
#
# REQUISITOS EN EL ROUTER (una vez):
#   1) Que el equipo use el DNS del router (y que DoH esté bloqueado: si no, sus consultas no se ven).
#   2) Un registro en memoria solo con las consultas DNS de esos equipos (no se escribe en la flash):
#        /system logging action add name=dnsapps target=memory memory-lines=3000
#        /system logging add topics=dns action=dnsapps regex="192.168.1.176"
#      (el script después ajusta solo el regex a los equipos de la lista; si "regex" no existe,
#       actualizar RouterOS a 7.13 o más nuevo)
#   3) Apagar el log de DNS a disco, si lo hay:  /system logging print where topics~"dns"
#        y deshabilitar la línea que tenga action con target=disk.
#
# INSTALACIÓN:
#   System → Scripts → Add: nombre "mk-apps-report", pegar este contenido y completar la configuración.
#   System → Scheduler → Add: nombre "mk-apps-report", intervalo 5m,
#     On Event: /system/script/run mk-apps-report
#   Prueba sin mandar nada (muestra lo que mandaría):
#     :global cenasAppsDry true; /system/script/run mk-apps-report; :set cenasAppsDry false
# ==============================================================

# ── Configuración ────────────────────────────────────────────
:local serviceId    "SERVICE_ID_AQUI"
:local ingestSecret "INGEST_SECRET_AQUI"
:local supabaseUrl  "https://TU_PROJECT.supabase.co"
:local deviceList "EQUIPOS_FILTRADOS"
# Equipo por defecto si la lista está vacía o no existe
:local device "192.168.1.176"
:local deviceName "PC Recepción"
:local blockList "BLOQUEO_APPS"
:local logBuffer "dnsapps"
# Apps que se nombran: nombre = terminaciones de dominio separadas por coma. Lo que no esté acá no se cuenta.
# Para las de trabajo van solo dominios que se consultan al USAR la app (correo, archivos, Teams), no los de
# inicio de sesión ni telemetría, que Windows y Office consultan solos en segundo plano.
:local apps {
  "YouTube"="youtube.com,googlevideo.com,ytimg.com,youtu.be,youtube-nocookie.com,yt3.ggpht.com";
  "Spotify"="spotify.com,scdn.co,spotifycdn.com,spotify.design";
  "WhatsApp"="whatsapp.com,whatsapp.net,wa.me";
  "Microsoft 365"="outlook.office.com,outlook.office365.com,outlook.live.com,substrate.office.com,sharepoint.com,onedrive.com,onedrive.live.com,officeapps.live.com,teams.microsoft.com,teams.cloud.microsoft,teams.live.com,cloud.microsoft,www.office.com,m365.cloud.microsoft,microsoft365.com";
  "Zoho"="zoho.com,zohocdn.com,zohomail.com,zohostatic.com";
  "Gmail"="gmail.com,mail.google.com"
}
# Apps de trabajo: las únicas que se muestran "en uso". Las demás de $apps (YouTube, Spotify, WhatsApp…) solo
# aparecen si están bloqueadas: nunca como "en uso", aunque una regla se desactive.
:local workApps "Microsoft 365,Zoho,Gmail"
# Ruido de fondo que nunca cuenta como uso (se revisa antes que $apps): inicio de sesión, telemetría,
# configuración, actualizaciones
:local ignore "login.live.com,login.microsoftonline.com,ecs.office.com,messaging.engagement.office.com,officeclient.microsoft.com,events.data.microsoft.com,licensing.m365.svc.cloud.microsoft,roaming.svc.cloud.microsoft,data.microsoft.com,windowsupdate.com,msn.com,bing.com"
# ──────────────────────────────────────────────────────────────

:local scriptVersion "1.4.1"
:global cenasAppsLastId
:global cenasAppsDry
:if ([:typeof $cenasAppsLastId] != "num") do={ :set cenasAppsLastId 0 }

# ¿d termina en s? (d = "www.youtube.com", s = "youtube.com": exacto o con un punto antes)
:local endsWith do={
  :local ld [:len $d]
  :local ls [:len $s]
  :if ($ld < $ls) do={ :return false }
  :if ([:pick $d ($ld - $ls) $ld] != $s) do={ :return false }
  :if ($ld = $ls) do={ :return true }
  :return ([:pick $d ($ld - $ls - 1) ($ld - $ls)] = ".")
}

# Equipos filtrados: "d<IP>" → nombre (comentario de la entrada). Las claves llevan una letra adelante:
# RouterOS toma "192.168.1.150" como número y todas las IP caían en la misma clave (1.4.1).
:local devices [:toarray ""]
:foreach e in=[/ip/firewall/address-list/find where list=$deviceList dynamic=no disabled=no] do={
  :local a [:tostr [/ip/firewall/address-list/get $e address]]
  :local c ""
  :do { :set c [:tostr [/ip/firewall/address-list/get $e comment]] } on-error={}
  :if ([:typeof [:toip $a]] = "ip") do={ :set ($devices->("d" . $a)) $c }
}
:if ([:len $devices] = 0) do={ :set ($devices->("d" . $device)) $deviceName }

# El registro en memoria tiene que capturar a todos los equipos: regex "from (192\.168\.1\.176|…):"
:local rx ""
:foreach dk,nm in=$devices do={
  :local ip [:pick $dk 1 [:len $dk]]
  :local esc ""
  :for i from=0 to=([:len $ip] - 1) do={ :local ch [:pick $ip $i ($i + 1)]; :if ($ch = ".") do={ :set esc ($esc . "\\.") } else={ :set esc ($esc . $ch) } }
  :if ($rx != "") do={ :set rx ($rx . "|") }
  :set rx ($rx . $esc)
}
:set rx ("from (" . $rx . "):")
:do {
  :foreach lg in=[/system/logging/find where action=$logBuffer] do={
    :if ([:tostr [/system/logging/get $lg regex]] != $rx) do={ /system/logging/set $lg regex=$rx; :log info ("[mk-apps] registro DNS ajustado a " . [:len $devices] . " equipo(s)") }
  }
} on-error={ :log warning "[mk-apps] no se pudo ajustar el regex del registro DNS" }

# Dominios bloqueados: entradas fijas de la address list (con el nombre de app de su comentario, si tiene)
:local blocked [:toarray ""]
:foreach e in=[/ip/firewall/address-list/find where list=$blockList dynamic=no disabled=no] do={
  :local a [:tostr [/ip/firewall/address-list/get $e address]]
  :local c ""
  :do { :set c [:tostr [/ip/firewall/address-list/get $e comment]] } on-error={}
  :if ([:pick $a 0 2] = "*.") do={ :set a [:pick $a 2 [:len $a]] }
  :if ([:len [:toip $a]] = 0) do={ :set ($blocked->$a) $c }
}

# Apps bloqueadas por regla: una regla forward drop/reject activa cuyo comentario nombra la app
# ("Bloquear WhatsApp a .176", reglas por tls-host). Así no hace falta que cada dominio esté también en la
# address list. Alcance de la regla: "*" = todos los equipos (sin origen, o con src-address-list=$deviceList),
# o la IP de su src-address. Se guarda como "|alcance|app|".
:local blockedApps ""
# Sitios bloqueados por tls-host que no están en $apps (1.3.0): palabra del tls-host → nombre del comentario.
#   tls-host="*elobservador*" + comentario "Bloquear El Observador a .176" → dominios con "elobservador" = "El Observador"
:local tlsSites [:toarray ""]
:foreach r in=[/ip/firewall/filter/find where chain=forward disabled=no comment~"^[Bb]loque"] do={
  :local act [:tostr [/ip/firewall/filter/get $r action]]
  :local rSrc ""
  :local rSrcList ""
  :do { :set rSrc [:tostr [/ip/firewall/filter/get $r src-address]] } on-error={}
  :do { :set rSrcList [:tostr [/ip/firewall/filter/get $r src-address-list]] } on-error={}
  :local scope ""
  :if ($rSrc != "") do={ :set scope $rSrc } else={ :if ($rSrcList = "" || $rSrcList = $deviceList) do={ :set scope "*" } }
  :if (($act = "drop" || $act = "reject") && $scope != "") do={
    :local rc [:tostr [/ip/firewall/filter/get $r comment]]
    :local named false
    :foreach name,suffixes in=$apps do={
      :if ([:typeof [:find $rc $name]] = "num") do={
        :set named true
        :if ([:typeof [:find $blockedApps ("|" . $scope . "|" . $name . "|")]] != "num") do={ :set blockedApps ($blockedApps . "|" . $scope . "|" . $name . "|") }
      }
    }
    # Regla por tls-host de un sitio que no está en $apps: la palabra del tls-host y el nombre del comentario
    :local th ""
    :do { :set th [:tostr [/ip/firewall/filter/get $r tls-host]] } on-error={}
    :if (!$named && $th != "") do={
      :local kw ""
      :for i from=0 to=([:len $th] - 1) do={ :local ch [:pick $th $i ($i + 1)]; :if ($ch != "*") do={ :set kw ($kw . $ch) } }
      # "Bloquear El Observador TLS .176" / "Bloquear El Observador a .176" → "El Observador"
      :local nm $rc
      :if ([:pick $nm 0 9] = "Bloquear " || [:pick $nm 0 9] = "bloquear ") do={ :set nm [:pick $nm 9 [:len $nm]] }
      :foreach cut in={" TLS"; " a ."; " a 1"; " al "; " para "} do={
        :local ci [:find $nm $cut]
        :if ([:typeof $ci] = "num") do={ :set nm [:pick $nm 0 $ci] }
      }
      :if ([:len $kw] >= 4 && $nm != "") do={ :set ($tlsSites->("k" . $scope . "|" . $kw)) $nm }
    }
  }
}

# Nombre de app de un dominio ("" si no está en la lista)
:local appOf do={
  :foreach name,suffixes in=$apps do={
    :foreach s in=[:toarray $suffixes] do={
      :if ([$endsWith d=$d s=$s]) do={ :return $name }
    }
  }
  :return ""
}

# Recorre las consultas nuevas del registro en memoria:
#   "query from 192.168.1.176: #1234 www.youtube.com. A"
# seenBlocked / seenAllowed: "ip|app" → "11:40,11:41,"
:local seenBlocked [:toarray ""]
:local seenAllowed [:toarray ""]
:local lastId $cenasAppsLastId
:local lines 0
:foreach l in=[/log/find where buffer=$logBuffer] do={
  :local idn [:tonum ("0x" . [:pick $l 1 [:len $l]])]
  :if ($idn > $cenasAppsLastId) do={
    :set lastId $idn
    :local msg [/log/get $l message]
    :local p [:find $msg "query from "]
    :local h [:find $msg "#"]
    :local ip ""
    :if ([:typeof $p] = "num" && [:typeof $h] = "num") do={
      :local ipEnd [:find $msg ":" ($p + 11)]
      :if ([:typeof $ipEnd] = "num") do={ :set ip [:pick $msg ($p + 11) $ipEnd] }
    }
    :if ($ip != "" && [:typeof ($devices->("d" . $ip))] != "nothing") do={
      :set lines ($lines + 1)
      :local rest [:pick $msg ($h + 1) [:len $msg]]
      :local sp [:find $rest " "]
      :local dom ""
      :if ([:typeof $sp] = "num") do={
        :set dom [:pick $rest ($sp + 1) [:len $rest]]
        :local sp2 [:find $dom " "]
        :if ([:typeof $sp2] = "num") do={ :set dom [:pick $dom 0 $sp2] }
      }
      :if ([:pick $dom ([:len $dom] - 1) [:len $dom]] = ".") do={ :set dom [:pick $dom 0 ([:len $dom] - 1)] }
      :local t [:tostr [/log/get $l time]]
      :local hhmm [:pick $t ([:len $t] - 8) ([:len $t] - 3)]
      :if ($dom != "") do={
        # ¿Bloqueado? Nombre: el de la lista de apps, si no el comentario de la entrada
        :local bname ""
        :foreach bd,bc in=$blocked do={
          :if ($bname = "" && [$endsWith d=$dom s=$bd]) do={
            :set bname [$appOf d=$dom apps=$apps endsWith=$endsWith]
            :if ($bname = "") do={ :set bname $bc }
            :if ($bname = "") do={ :set bname "Otro sitio bloqueado" }
          }
        }
        # ¿O el dominio contiene la palabra de una regla por tls-host? ("www.elobservador.com.uy")
        :if ($bname = "") do={
          :foreach k,nm in=$tlsSites do={
            :local bar [:find $k "|"]
            :local sc [:pick $k 1 $bar]
            :local kw [:pick $k ($bar + 1) [:len $k]]
            :if ($bname = "" && ($sc = "*" || $sc = $ip) && [:typeof [:find $dom $kw]] = "num") do={ :set bname $nm }
          }
        }
        # ¿O la app tiene una regla de bloqueo por nombre (tls-host)?
        :if ($bname = "") do={
          :local an [$appOf d=$dom apps=$apps endsWith=$endsWith]
          :if ($an != "" && ([:typeof [:find $blockedApps ("|*|" . $an . "|")]] = "num" || [:typeof [:find $blockedApps ("|" . $ip . "|" . $an . "|")]] = "num")) do={ :set bname $an }
        }
        :if ($bname != "") do={
          :local k ("k" . $ip . "|" . $bname)
          :if ([:typeof ($seenBlocked->$k)] = "nothing") do={ :set ($seenBlocked->$k) "" }
          :if ([:typeof [:find ($seenBlocked->$k) $hhmm]] != "num") do={ :set ($seenBlocked->$k) (($seenBlocked->$k) . $hhmm . ",") }
        } else={
          :local aname ""
          :local noise false
          :foreach ig in=[:toarray $ignore] do={ :if ([$endsWith d=$dom s=$ig]) do={ :set noise true } }
          :if (!$noise) do={ :set aname [$appOf d=$dom apps=$apps endsWith=$endsWith] }
          # Solo las apps de trabajo se muestran "en uso"
          :if ($aname != "" && [:typeof [:find ("," . $workApps . ",") ("," . $aname . ",")]] != "num") do={ :set aname "" }
          :if ($aname != "") do={
            :local k ("k" . $ip . "|" . $aname)
            :if ([:typeof ($seenAllowed->$k)] = "nothing") do={ :set ($seenAllowed->$k) "" }
            :if ([:typeof [:find ($seenAllowed->$k) $hhmm]] != "num") do={ :set ($seenAllowed->$k) (($seenAllowed->$k) . $hhmm . ",") }
          }
        }
      }
    }
  }
}

# Minutos con actividad de cada app de un equipo ("ip|app" → "11:40,11:41," → ["11:40","11:41"])
:local toList do={
  :local out [:toarray ""]
  :foreach k,mins in=$m do={
    :local bar [:find $k "|"]
    :if ([:pick $k 1 $bar] = $ip) do={
      :set ($out->[:len $out]) {"app"=[:pick $k ($bar + 1) [:len $k]]; "minutes"=[:toarray [:pick $mins 0 ([:len $mins] - 1)]]}
    }
  }
  :return $out
}
:local devList [:toarray ""]
:foreach dk,nm in=$devices do={
  :local ip [:pick $dk 1 [:len $dk]]
  :set ($devList->[:len $devList]) {"device"=$ip; "device_name"=$nm; "blocked"=[$toList m=$seenBlocked ip=$ip]; "allowed"=[$toList m=$seenAllowed ip=$ip]}
}
:local payload {"script_version"=$scriptVersion; "date"=[/system/clock/get date]; "lines"=$lines; "devices"=$devList}
:local body {"service_id"=$serviceId; "source"="mk-apps"; "status"="ok"; "message"=("Apps de " . [:len $devices] . " equipo(s): " . [:len $seenBlocked] . " bloqueos, " . [:len $seenAllowed] . " en uso"); "payload"=$payload}

:if ($cenasAppsDry = true) do={
  # Prueba: muestra lo que mandaría y no avanza el puntero (la próxima corrida vuelve a leer lo mismo)
  :put ("Equipos: " . [:len $devices] . " / consultas leidas: " . $lines . " / filtro del registro: " . $rx)
  :put [:serialize to=json value=$payload]
} else={
  :do {
    /tool/fetch url=($supabaseUrl . "/functions/v1/ingest-heartbeat") http-method=post output=none \
      http-header-field=("Content-Type: application/json,X-Ingest-Secret: " . $ingestSecret) \
      http-data=[:serialize to=json value=$body]
    :set cenasAppsLastId $lastId
  } on-error={ :log warning "[mk-apps] no se pudo mandar el reporte (se reintenta en 5 min)" }
}
