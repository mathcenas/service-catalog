#!/bin/bash
# =============================================================
# rsnapshot-report.sh — Reporta al portal cada trabajo de rsnapshot del plugin de OpenMediaVault
#
# INSTALAR / ACTUALIZAR (en el NAS, como root):
#   curl -fsSL https://raw.githubusercontent.com/mathcenas/service-catalog/main/scripts/linux/rsnapshot-report.sh \
#     -o /usr/local/bin/rsnapshot-report.sh && chmod +x /usr/local/bin/rsnapshot-report.sh
#   (necesita también /usr/local/bin/report-backup.sh 1.1.0+ y /etc/backup-ingest.env)
#
# CRON (crontab -e de root): cada 6 h (cada corrida se reporta una sola vez: va con su hora del log)
#   15 */6 * * * /usr/local/bin/rsnapshot-report.sh >> /var/log/rsnapshot-report.log 2>&1
#   30 9 * * 1   /usr/local/bin/rsnapshot-report.sh weekly >> /var/log/rsnapshot-report.log 2>&1
#   (el semanal de OMV corre los lunes a las 03:00; el portal del cliente muestra diario y semanal)
#
# Qué hace: recorre /var/lib/openmediavault/rsnapshot.d/*.conf (un archivo por trabajo del plugin),
# busca en el log de rsnapshot cómo terminó la última corrida "daily" de ese trabajo y la reporta con
# report-backup.sh como "Daily · <origen> → <recurso de destino>" (ej. "Daily · NASFiles/clientes →
# Respaldo-B"). Así cada copia es un trabajo distinto en el portal, con su propio estado y alerta.
#
# También reporta los trabajos de Rsync de OMV (Servicios → Rsync, /var/lib/openmediavault/cron.d/rsync-*):
# el script de OMV termina siempre con exit 0, así que el resultado sale de su --log-file
# (rsync deja "sent … bytes" al terminar bien y "rsync error: … (code N)" si falla). Se reportan como
# "Clon · <origen> → <recurso>" con frecuencia RSYNC_EVERY_H (12 h por defecto). Es un clonado (deja el
# destino igual al origen, sin versiones anteriores), no un respaldo: el nombre lo distingue en el portal.
#
# Antes se reportaba con un código 0 fijo a una hora fija: el portal mostraba OK aunque la copia
# fallara o no corriera (Cristar, 12/2026).
#
# Uso: rsnapshot-report.sh [intervalo]     (por defecto daily; también weekly, monthly…)
#      RSNAP_DRY_RUN=1 rsnapshot-report.sh  → muestra lo que reportaría, sin mandar nada
# =============================================================
SCRIPT_VERSION="1.3.3"

INTERVAL="${1:-daily}"
CONF_DIR="${RSNAP_CONF_DIR:-/var/lib/openmediavault/rsnapshot.d}"
REPORTER="${RSNAP_REPORTER:-/usr/local/bin/report-backup.sh}"
DEFAULT_LOG="/var/log/rsnapshot.log"

case "$INTERVAL" in
  hourly) EVERY_H=1; NEXT=daily ;; daily) EVERY_H=24; NEXT=weekly ;; weekly) EVERY_H=168; NEXT=monthly ;;
  monthly) EVERY_H=720; NEXT=yearly ;; yearly) EVERY_H=8760; NEXT="" ;;
  *) echo "Intervalo desconocido: $INTERVAL"; exit 1 ;;
esac
LABEL="${INTERVAL^}"

shopt -s nullglob
CONFS=("$CONF_DIR"/*.conf)
if (( ${#CONFS[@]} == 0 )); then
  echo "[rsnapshot-report] no hay trabajos en $CONF_DIR"; exit 1
fi

# Valor de una opción del .conf de rsnapshot (separado por tabs)
conf_get() { awk -v k="$2" -F'\t+' '$1 == k { print $2; exit }' "$1"; }
# "[2026-12-04T03:31:01] …", "[04/Dec/2026:03:31:01] …" o "2026/12/04 03:31:01 [123] …" → epoch
line_epoch() {
  local t="$1"
  if [[ "$t" =~ ^\[([^]]+)\] ]]; then t="${BASH_REMATCH[1]}"
    [[ "$t" =~ ^([0-9]{2})/([A-Za-z]{3})/([0-9]{4}):(.*)$ ]] && t="${BASH_REMATCH[1]} ${BASH_REMATCH[2]} ${BASH_REMATCH[3]} ${BASH_REMATCH[4]}"
  elif [[ "$t" =~ ^([0-9]{4}/[0-9]{2}/[0-9]{2}\ [0-9:]{8}) ]]; then t="${BASH_REMATCH[1]}"
  else return 1; fi
  date -d "$t" +%s 2>/dev/null
}
conf_retains() { awk -F'\t+' '($1 == "retain" || $1 == "interval") { print $2 }' "$1"; }

# "/srv/dev-disk-by-label-NASFiles/clientes/" → "NASFiles/clientes"; otro disco → su etiqueta o uuid corto
short_source() {
  local p="${1%/}"; p="${p//\/\//\/}"; p="${p%/}"
  if [[ "$p" =~ ^/srv/dev-disk-by-label-([^/]+)(/.*)?$ ]]; then
    echo "${BASH_REMATCH[1]}${BASH_REMATCH[2]}"
    return
  fi
  local dev label
  dev="$(findmnt -n -o SOURCE -T "$p" 2>/dev/null)"
  label="$(lsblk -no LABEL "$dev" 2>/dev/null | head -1)"
  if [[ -n "$label" ]]; then echo "$label${p#$(findmnt -n -o TARGET -T "$p" 2>/dev/null)}"
  else echo "${p#/srv/}" | cut -c1-24; fi
}

for conf in "${CONFS[@]}"; do
  root="$(conf_get "$conf" snapshot_root)"
  src="$(conf_get "$conf" backup)"
  log="$(conf_get "$conf" logfile)"; log="${log:-$DEFAULT_LOG}"
  [[ -z "$root" || -z "$src" ]] && { echo "[rsnapshot-report] $conf: sin snapshot_root/backup, se saltea"; continue; }
  conf_retains "$conf" | grep -qx "$INTERVAL" || continue   # este trabajo no guarda ese intervalo

  root="$(echo "$root" | sed 's#//*#/#g; s#/$##')"
  snap="$root/$INTERVAL.0"
  job="$LABEL · $(short_source "$src")"

  # Cómo terminó la última corrida de este trabajo en el log:
  #   "... rsnapshot -c <conf> daily: completed successfully" / "completed, but with some warnings" / "ERROR: …"
  code=1; note="sin registro de la corrida en $log"; run_at=""
  if [[ -r "$log" ]]; then
    last_start="$(grep -n -F -- "$conf $INTERVAL: started" "$log" | tail -1 | cut -d: -f1)"
    last_end="$(grep -n -F -- "$conf $INTERVAL: " "$log" | grep -v ': started' | tail -1)"
    end_line="${last_end%%:*}"
    run_at="$(line_epoch "${last_end#*:}")"
    if [[ -n "$last_start" && ( -z "$end_line" || "$last_start" -gt "$end_line" ) ]]; then
      code=2; note="la última corrida empezó y todavía no terminó (o se cortó)"
    elif [[ "$last_end" == *"completed successfully"* ]]; then
      code=0; note=""
    elif [[ "$last_end" == *"with some warnings"* ]]; then
      code=2; note="terminó con advertencias"
    elif [[ -n "$last_end" ]]; then
      code=1; note="terminó con error (ver $log)"
    fi
  fi

  # Si se guarda una sola semanal, el día 1 rsnapshot la mueve a monthly.0 (no copia de nuevo) y weekly.0
  # falta hasta el lunes: no es una falla y esa copia ya se informó. Si la siguiente tampoco es reciente,
  # o el log dice que la última corrida dio error o no terminó, sigue de largo y se informa como falla.
  if [[ -n "$NEXT" && ! -d "$snap" && -d "$root/$NEXT.0" &&
        ( -z "$note" || "$note" == "terminó con advertencias" || "$note" == "sin registro"* ) ]]; then
    next_age=$(( ( $(date +%s) - $(stat -c %Y "$root/$NEXT.0") ) / 3600 ))
    if (( next_age <= EVERY_H * 2 + 48 )); then
      echo "[rsnapshot-report] $job: pasó a ser $NEXT.0 (copia de hace $next_age h), no se informa hasta la próxima"
      continue
    fi
  fi

  # Sin dato en el log (OMV lo genera con loglevel 2: rsnapshot no escribe "completed successfully", y el
  # log se puede vaciar al reiniciar): el estado sale de la fecha del snapshot, que rsnapshot actualiza en
  # cada copia. Al día (menos de 1,5 veces la frecuencia) = se copió; más viejo = no se está copiando.
  # La semanal, la mensual y la anual no copian: toman la más vieja del nivel anterior, así que ya nacen con
  # varios días (una semanal llega a 13 antes de la próxima). Para esas el límite es el doble más 2 días.
  if [[ -z "$run_at" && "$note" == "sin registro"* ]]; then
    if [[ -d "$snap" ]]; then
      mt="$(stat -c %Y "$snap" 2>/dev/null)"; run_at="$mt"
      age_h=$(( ( $(date +%s) - ${mt:-0} ) / 3600 ))
      max_h=$(( EVERY_H * 3 / 2 )); (( EVERY_H > 24 )) && max_h=$(( EVERY_H * 2 + 48 ))
      if (( age_h <= max_h )); then code=0; note=""
      else code=1; note="el snapshot no se actualiza desde el $(date -d "@$mt" '+%d/%m %H:%M') (hace $age_h h)"; fi
    else
      code=1; note="no existe el snapshot $snap"
    fi
  fi

  # Origen que no es un disco montado: en /srv cae en el disco del sistema y copia una carpeta vacía
  src_dir="$(echo "$src" | sed 's#//*#/#g; s#/$##')"
  missing_ok=""
  if [[ "$src_dir" == /srv/* && "$(findmnt -n -o TARGET -T "$src_dir" 2>/dev/null)" == "/" ]]; then
    missing_ok="1"
    (( code < 2 )) && code=2
    note="${note:+$note; }el origen $src_dir no es un disco montado (el disco no está conectado: copia una carpeta vacía del sistema)"
  fi

  if [[ -n "$RSNAP_DRY_RUN" ]]; then
    echo "[dry-run] $job | código=$code ${note:+($note)} | snapshot=$snap | corrida=${run_at:+$(date -d "@$run_at" '+%F %R')}"
    continue
  fi
  [[ -n "$note" ]] && echo "[rsnapshot-report] $job: $note"
  RB_LAST_RUN="$run_at" RB_MISSING_OK="$missing_ok" "$REPORTER" "$job" "$code" "$snap" "$EVERY_H"
done

# ---------- Trabajos de Rsync de OMV ----------
[[ "$INTERVAL" == "daily" ]] || exit 0
RSYNC_DIR="${RSYNC_JOB_DIR:-/var/lib/openmediavault/cron.d}"
RSYNC_EVERY_H="${RSYNC_EVERY_H:-12}"
for job_file in "$RSYNC_DIR"/rsync-*; do
  # rsync --verbose --log-file="/var/log/rsync.log" --archive "/srv/origen/" "/srv/destino/Sync/" & wait $!
  line="$(grep -E '^[[:space:]]*rsync ' "$job_file" | head -1)"
  [[ -z "$line" ]] && continue
  # Si hay más de un --log-file (el de OMV y uno en "Opciones extra"), rsync usa el último
  rlog="$(echo "$line" | grep -o -- '--log-file=[^ ]*' | tail -1 | sed 's/^--log-file=//; s/"//g')"
  mapfile -t paths < <(echo "$line" | grep -o '"[^"]*"' | tr -d '"' | grep '^/')
  (( ${#paths[@]} >= 2 )) || continue
  rsrc="${paths[-2]}"; rdst="${paths[-1]}"
  job="Clon · $(short_source "$rsrc")"
  code=1; note="sin log de rsync (--log-file) para este trabajo"; run_at=""
  if [[ -n "$rlog" && ! -e "$rlog" ]]; then
    code=2; note="el log $rlog todavía no existe (se crea en la próxima corrida; si su carpeta no existe, crearla)"
  fi
  if [[ -n "$rlog" && -r "$rlog" ]]; then
    # Si varios trabajos comparten el log, se toma la última corrida que terminó (con su pid)
    last="$(grep -E 'sent [0-9,.]+ bytes|rsync error:' "$rlog" | tail -1)"
    run_at="$(line_epoch "$last")"
    # Log vacío (se borra al reiniciar el NAS): sin resultado se avisa, no se inventa un OK. Para que no
    # pase, en el trabajo de Rsync de OMV agregar en "Opciones extra": --log-file=/var/lib/cenas/rsync-clon.log
    if [[ -z "$last" ]]; then code=2; note="sin resultado: el log $rlog está vacío (¿se reinició el NAS?)"
    elif [[ "$last" == *"rsync error:"* ]]; then
      rc="$(echo "$last" | grep -o '(code [0-9]*)' | tr -dc 0-9)"
      # 23/24: algunos archivos no se copiaron (en uso, permisos o borrados durante la copia)
      if [[ "$rc" == "23" || "$rc" == "24" ]]; then code=2; note="rsync no copió algunos archivos (código $rc)"
      else code=1; note="rsync terminó con error (código ${rc:-?})"; fi
    else code=0; note=""; fi
  fi
  if [[ -n "$RSNAP_DRY_RUN" ]]; then
    echo "[dry-run] $job | código=$code ${note:+($note)} | destino=$rdst | corrida=${run_at:+$(date -d "@$run_at" '+%F %R')}"
    continue
  fi
  [[ -n "$note" ]] && echo "[rsnapshot-report] $job: $note"
  RB_LAST_RUN="$run_at" "$REPORTER" "$job" "$code" "${rdst%/}" "$RSYNC_EVERY_H"
done
