# ==============================================================
# mk-switch-watch.rsc  v1.0.0
# Vigila los switches capa 2 (no administrables) y puertos del router, y le avisa a Uptime Kuma por "push".
#
#   - Switch: no se le puede hacer ping. Se eligen 2 o 3 equipos "testigo" conectados a ese switch que estén
#     siempre prendidos (teléfonos IP, el access point, la central). Si responde al menos uno, el switch anda;
#     si no responde ninguno, se cayó el switch, su fuente o el cable que lo une (Cristar 11/12: 80 min sin
#     teléfonos, AP y PCs detrás de ether2, con el router sin ningún corte de enlace).
#   - Puerto del router: avisa si pierde el enlace (ej. ether4, que se cae al mediodía).
#   - Equipos sueltos (opcional): la central o un NAS, por ping desde adentro. Reemplaza los monitores de Kuma
#     que necesitan un NAT abierto a Internet (los puertos 10801/10803 se pueden cerrar).
#
# Kuma recibe cada minuto "up" o "down" con el detalle. Si deja de recibir avisos (router caído o sin Internet)
# también alerta. El router no abre nada hacia afuera: es él el que llama a Kuma.
#
# INSTALACIÓN:
#   1. En Kuma, por cada switch/puerto/equipo: Add New Monitor → tipo "Push", intervalo 120 s, 1 reintento.
#      Copiá el token del Push URL (lo que va después de /api/push/). Sumalo a la página de estado del
#      cliente si querés que el portal lo lea (sync-kuma).
#   2. Completá las listas de abajo con los tokens y los testigos.
#   3. System → Scripts → Add: nombre "mk-switch-watch", pegar este contenido.
#   4. System → Scheduler → Add: intervalo 1m, On Event: /system/script/run mk-switch-watch
#   5. Probá: /system/script/run mk-switch-watch  y mirá el monitor en Kuma.
#
# Los tokens de push van solo en el router (cualquiera con el token puede marcar el monitor).
# Requiere RouterOS 7.
# ==============================================================

# ── Configuración (editá estos valores) ──────────────────────
:local kumaUrl "https://status.cenas-support.com/api/push/"

# Switches: nombre = token de push de Kuma y testigos (IPs siempre prendidas conectadas a ese switch)
:local switches {
  "SW-telefonos"={"token"="TOKEN_AQUI"; "hosts"={"192.168.1.81"; "192.168.1.85"; "192.168.1.124"}}
}

# Puertos del router que tienen que estar con enlace: puerto = token
:local ports {
  "ether4"="TOKEN_AQUI"
}

# Equipos sueltos (opcional): nombre = token e IP. Ejemplo:
#   :local hosts { "Telefonia"={"token"="TOKEN"; "ip"="192.168.1.80"}; "Backup-NAS"={"token"="TOKEN"; "ip"="192.168.1.248"} }
:local hosts [:toarray ""]
# ─────────────────────────────────────────────────────────────

:local pingOk do={
  :local n 0
  :do { :set n [/ping address=$ip count=2 interval=300ms] } on-error={ :set n 0 }
  :return ($n > 0)
}
:local push do={
  :if ([:len $token] = 0 || $token = "TOKEN_AQUI") do={ :return 0 }
  :do {
    /tool/fetch url=($base . $token . "?status=" . $st . "&msg=" . $msg) output=none
  } on-error={ :log warning ("[switch-watch] no se pudo avisar a Kuma: " . $name) }
}
# Recuerda el último estado para dejar en el log solo los cambios
:global cenasSwitchWatch
:if ([:typeof $cenasSwitchWatch] != "array") do={ :set cenasSwitchWatch [:toarray ""] }

:foreach name,sw in=$switches do={
  :local ok 0
  :local total 0
  :foreach h in=($sw->"hosts") do={
    :set total ($total + 1)
    :if ([$pingOk ip=$h]) do={ :set ok ($ok + 1) }
  }
  :local st "up"
  :local msg ($ok . "%2F" . $total . "%20testigos%20responden")
  :if ($ok = 0) do={ :set st "down"; :set msg ("ningun%20testigo%20responde%20(" . $total . ")%3A%20switch%2C%20fuente%20o%20cable") }
  :if (($cenasSwitchWatch->$name) != $st) do={ :log warning ("[switch-watch] " . $name . ": " . $st . " (" . $ok . "/" . $total . ")") }
  :set ($cenasSwitchWatch->$name) $st
  $push base=$kumaUrl token=($sw->"token") st=$st msg=$msg name=$name
}

:foreach p,token in=$ports do={
  :local run false
  :do { :set run [/interface/ethernet/get [find name=$p] running] } on-error={}
  :local st "up"
  :local msg "con%20enlace"
  :if (!$run) do={ :set st "down"; :set msg "sin%20enlace" }
  :if (($cenasSwitchWatch->$p) != $st) do={ :log warning ("[switch-watch] " . $p . ": " . $st) }
  :set ($cenasSwitchWatch->$p) $st
  $push base=$kumaUrl token=$token st=$st msg=$msg name=$p
}

:foreach name,h in=$hosts do={
  :local st "down"
  :local msg "no%20responde"
  :if ([$pingOk ip=($h->"ip")]) do={ :set st "up"; :set msg "responde" }
  :if (($cenasSwitchWatch->$name) != $st) do={ :log warning ("[switch-watch] " . $name . ": " . $st) }
  :set ($cenasSwitchWatch->$name) $st
  $push base=$kumaUrl token=($h->"token") st=$st msg=$msg name=$name
}
