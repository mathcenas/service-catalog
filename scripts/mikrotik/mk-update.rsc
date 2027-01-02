# ==============================================================
# mk-update.rsc  v1.0.0
# Mantiene al día mk-network-report: baja la versión del repo, la revisa, la instala y comprueba
# que informe al portal. Si no informa, vuelve a la anterior y no insiste con esa versión.
#
# Lo instala mk-update-install.rsc. Corre una vez por semana (scheduler "mk-update").
# A mano: /system/script/run mk-update      Ver qué hizo: /log print where message~"mk-update"
#
# Seguridad:
#   - mk-network-report corre desde un scheduler con permisos "read,test": puede informar, pero no
#     cambiar la configuración, aunque alguien modificara el archivo en el repo. (El permiso del
#     script no alcanza: RouterOS aplica el de quien lo ejecuta. Probado en 7.24.5 y 7.25.2.)
#   - Por eso la versión nueva se prueba con un scheduler de un solo uso y nunca se corre desde acá.
#   - La descarga valida el certificado de GitHub.
#   - Este script puede escribir, así que NO se actualiza solo: para cambiarlo se corre de nuevo
#     el instalador.
# No actualiza RouterOS.
# ==============================================================
:local updateVersion "1.0.0"
# (no llamarla "name": RouterOS la confunde con el campo name y trae todos los scripts)
:local mainName "mk-network-report"
:local prevName "mk-network-report-prev"
:local repo "https://raw.githubusercontent.com/mathcenas/service-catalog/main/scripts/mikrotik/"

# Versión escrita en un script ("" si no la tiene)
:local verOf do={
  :local p [:find $1 ":local scriptVersion \""]
  :if ([:typeof $p] != "num") do={ :return "" }
  :local a [:find $1 "\"" $p]
  :return [:pick $1 ($a + 1) [:find $1 "\"" $a]]
}

# Corre el reporte una vez, sin permiso para escribir, y espera su línea en el log.
# Devuelve "ok", "envio" (corrió pero el portal no lo recibió) o "nada" (se cortó antes)
:local tryRun do={
  :local lastId do={
    :local l [/log/find where message~"^.mk-network. .*(reporte enviado|error al enviar)"]
    :if ([:len $l] = 0) do={ :return "" }
    :return [:tostr ($l->([:len $l] - 1))]
  }
  :local before [$lastId]
  :do { /system/scheduler/remove [find where name="mk-update-test"] } on-error={}
  :local t ([/system/clock/get time] + 3s)
  :if ($t >= 1d) do={ :delay 5s ; :set t ([/system/clock/get time] + 3s) }
  /system/scheduler/add name=mk-update-test interval=1d start-time=$t policy=read,test on-event="/system/script/run mk-network-report"
  :local res "nada"
  :local n 0
  :while ($n < 60 && $res = "nada") do={
    :delay 2s
    :set n ($n + 1)
    :local now [$lastId]
    :if ($now != "" && $now != $before) do={
      :local l [/log/find where message~"^.mk-network. .*(reporte enviado|error al enviar)"]
      :if ([/log/get ($l->([:len $l] - 1)) message]~"reporte enviado") do={ :set res "ok" } else={ :set res "envio" }
    }
  }
  :do { /system/scheduler/remove [find where name="mk-update-test"] } on-error={}
  :return $res
}

:local cur [/system/script/find where name=$mainName]
:if ([:len $cur] = 0) do={
  :log error "[mk-update] falta el script mk-network-report: correr mk-update-install"
  :error "falta mk-network-report"
}

# ── Bajar ────────────────────────────────────────────────────
:do {
  :local cf [:parse [/system/script/get [find where name="cenas-config"] source]]
  :local c [$cf]
  :if ([:len ($c->"repoUrl")] > 0) do={ :set repo ($c->"repoUrl") }
} on-error={}
:local new ""
:do {
  :local f [/tool/fetch url=($repo . $mainName . ".rsc") check-certificate=yes output=user as-value]
  :set new ($f->"data")
} on-error={
  :log warning "[mk-update] no se pudo bajar la version nueva: se reintenta en la proxima corrida"
  :error "no se pudo bajar"
}

# ── Revisar: entero, con versión y sin errores de sintaxis ───
:local newVer [$verOf $new]
:if ($newVer = "" || [:typeof [:find $new "# FIN mk-network-report"]] != "num") do={
  :log error "[mk-update] el archivo bajado esta incompleto: no se toca nada"
  :error "archivo incompleto"
}
:local old [/system/script/get $cur source]
:local oldVer [$verOf $old]
:local note [:tostr [/system/script/get $cur comment]]
# (sin ":return" en el cuerpo: cortaría también al instalador que lo llama)
:local go true
:if ($new = $old) do={
  :set go false
  :log info ("[mk-update] al dia: " . $oldVer)
}
:if ($go && $note = ("fallo " . $newVer . ", sigue " . $oldVer)) do={
  :set go false
  :log info ("[mk-update] la " . $newVer . " ya fallo en este router: sigue la " . $oldVer)
}
:if ($go) do={
  :do { :local p [:parse $new] } on-error={
    :set go false
    /system/script/set $cur comment=("fallo " . $newVer . ", sigue " . $oldVer)
    :log error ("[mk-update] la " . $newVer . " tiene un error de sintaxis en este RouterOS: sigue la " . $oldVer)
  }
}

# ── Instalar y comprobar ─────────────────────────────────────
:if ($go) do={
  :if ([:len [/system/script/find where name=$prevName]] = 0) do={ /system/script/add name=$prevName policy=read,test source="" }
  /system/script/set [find where name=$prevName] source=$old comment=("version anterior: " . $oldVer)
  /system/script/set $cur source=$new comment=("instalada " . $newVer . " el " . [/system/clock/get date])
  :local r [$tryRun]
  :if ($r = "ok") do={
    :log info ("[mk-update] " . $oldVer . " -> " . $newVer . ": instalada e informando")
  } else={
    /system/script/set $cur source=$old comment=$note
    :local back [$tryRun]
    :if ($r = "nada" || $back = "ok") do={
      /system/script/set $cur comment=("fallo " . $newVer . ", sigue " . $oldVer)
      :log error ("[mk-update] la " . $newVer . " no informo: volvio la " . $oldVer)
    } else={
      :log warning ("[mk-update] el portal no responde: sigue la " . $oldVer . " y se reintenta en la proxima corrida")
    }
  }
}
# FIN mk-update
