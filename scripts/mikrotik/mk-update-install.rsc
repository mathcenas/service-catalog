# ==============================================================
# mk-update-install.rsc  v1.0.0
# Deja al router actualizando solo mk-network-report. Se corre una vez; se puede repetir.
#
#   /tool fetch url="https://raw.githubusercontent.com/mathcenas/service-catalog/main/scripts/mikrotik/mk-update-install.rsc" check-certificate=yes
#   /import mk-update-install.rsc
#
# Qué hace:
#   1. Saca los datos de este router (servicio y clave) del mk-network-report que ya tiene y los
#      guarda en el script "cenas-config", que las actualizaciones no tocan. No los muestra.
#   2. Instala mk-update con su scheduler semanal.
#   3. Limita el scheduler de mk-network-report a "read,test": informa, pero no puede cambiar nada.
#   4. Corre mk-update: instala la versión nueva y comprueba que informe.
# Router sin mk-network-report: instalarlo primero a mano, con sus datos (README, sección 3).
# ==============================================================
{
  :local repo "https://raw.githubusercontent.com/mathcenas/service-catalog/main/scripts/mikrotik/"
  :local cur [/system/script/find where name="mk-network-report"]
  :if ([:len $cur] = 0) do={ :error "No hay un script llamado mk-network-report: instalalo primero a mano (README, seccion 3)" }
  :local src [/system/script/get $cur source]

  # 1. Datos de este router
  :if ([:len [/system/script/find where name="cenas-config"]] = 0) do={
    :local cfg ":return {"
    :foreach k in={"serviceId";"ingestSecret";"supabaseUrl";"supabaseAnon"} do={
      :local p [:find $src (":local " . $k . " ")]
      :if ([:typeof $p] != "num") do={ :error ("No encontre " . $k . " en mk-network-report: no se cambio nada") }
      :local a [:find $src "\"" $p]
      :local v [:pick $src ($a + 1) [:find $src "\"" $a]]
      :if ([:len $v] < 8 || $v~"AQUI|TU_PROJECT") do={ :error ($k . " esta sin completar en mk-network-report: no se cambio nada") }
      :set cfg ($cfg . "\"" . $k . "\"=\"" . $v . "\";")
    }
    :local wg [:find $src ":local wgDownMinutes "]
    :if ([:typeof $wg] = "num") do={
      :local n [:tonum [:pick $src ($wg + 21) [:find $src "\n" $wg]]]
      :if ([:typeof $n] = "num") do={ :set cfg ($cfg . "\"wgDownMinutes\"=\"" . $n . "\";") }
    }
    /system/script/add name=cenas-config policy=read,test comment="Datos de este router para el portal. No borrar." source=([:pick $cfg 0 ([:len $cfg] - 1)] . "}")
    :put "+ cenas-config: datos de este router guardados"
  }

  # 2. Actualizador
  :do {
    :local cf [:parse [/system/script/get [find where name="cenas-config"] source]]
    :local c [$cf]
    :if ([:len ($c->"repoUrl")] > 0) do={ :set repo ($c->"repoUrl") }
  } on-error={}
  :local up ""
  :do { :set up ([/tool/fetch url=($repo . "mk-update.rsc") check-certificate=yes output=user as-value]->"data") } on-error={}
  :if ([:typeof [:find $up "# FIN mk-update"]] != "num") do={ :error "No se pudo bajar mk-update.rsc completo: volve a intentar" }
  :if ([:len [/system/script/find where name="mk-update"]] = 0) do={ /system/script/add name=mk-update source="" }
  /system/script/set [find where name="mk-update"] policy=read,write,policy,test source=$up
  :if ([:len [/system/scheduler/find where name="mk-update"]] = 0) do={
    /system/scheduler/add name=mk-update interval=7d start-time=04:40:00 on-event="/system/script/run mk-update"
  }
  /system/scheduler/set [find where name="mk-update"] policy=read,write,policy,test
  :put "+ mk-update: una vez por semana, 04:40"

  # 3. El reporte, solo con permiso para leer
  :if ([:len [/system/scheduler/find where on-event~"mk-network-report"]] = 0) do={
    /system/scheduler/add name=mk-network-report interval=1h on-event="/system/script/run mk-network-report"
  }
  /system/scheduler/set [find where on-event~"mk-network-report"] policy=read,test
  /system/script/set $cur policy=read,test
  :put "+ mk-network-report: corre sin permiso para cambiar la configuracion"

  # 4. Primera actualización
  :put "Actualizando y probando (hasta 4 minutos)..."
  :do { /system/script/run mk-update } on-error={}
  :local ver ""
  :set src [/system/script/get $cur source]
  :local p [:find $src ":local scriptVersion \""]
  :if ([:typeof $p] = "num") do={ :set ver [:pick $src ($p + 22) [:find $src "\"" ($p + 22)]] }
  :local note [:tostr [/system/script/get $cur comment]]
  :if ($note~"^instalada") do={
    :put ("Listo: mk-network-report " . $ver . " informa al portal (" . $note . ")")
  } else={
    :put ("! Sigue la " . $ver . ". Motivo: /log print where message~\"mk-update\"")
  }
}
