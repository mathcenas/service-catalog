#!/bin/bash
# =============================================================
# rsnapshot-report.sh — Reporta al portal cada trabajo de rsnapshot del plugin de OpenMediaVault
#
# INSTALAR / ACTUALIZAR (en el NAS, como root):
#   curl -fsSL https://raw.githubusercontent.com/mathcenas/service-catalog/main/scripts/linux/rsnapshot-report.sh \
#     -o /usr/local/bin/rsnapshot-report.sh && chmod +x /usr/local/bin/rsnapshot-report.sh
#   (necesita también /usr/local/bin/report-backup.sh 1.1.0+ y /etc/backup-ingest.env)
#
# CRON (crontab -e de root): una vez por día, después de que terminen las copias de las 03:30
#   0 7 * * * /usr/local/bin/rsnapshot-report.sh >> /var/log/rsnapshot-report.log 2>&1
#
# Qué hace: recorre /var/lib/openmediavault/rsnapshot.d/*.conf (un archivo por trabajo del plugin),
# busca en el log de rsnapshot cómo terminó la última corrida "daily" de ese trabajo y la reporta con
# report-backup.sh como "Daily · <origen> → <recurso de destino>" (ej. "Daily · NASFiles/clientes →
# Respaldo-B"). Así cada copia es un trabajo distinto en el portal, con su propio estado y alerta.
#
# Antes se reportaba con un código 0 fijo a una hora fija: el portal mostraba OK aunque la copia
# fallara o no corriera (Cristar, 12/2026).
#
# Uso: rsnapshot-report.sh [intervalo]     (por defecto daily; también weekly, monthly…)
#      RSNAP_DRY_RUN=1 rsnapshot-report.sh  → muestra lo que reportaría, sin mandar nada
# =============================================================
SCRIPT_VERSION="1.0.0"

INTERVAL="${1:-daily}"
CONF_DIR="${RSNAP_CONF_DIR:-/var/lib/openmediavault/rsnapshot.d}"
REPORTER="${RSNAP_REPORTER:-/usr/local/bin/report-backup.sh}"
DEFAULT_LOG="/var/log/rsnapshot.log"

case "$INTERVAL" in
  hourly) EVERY_H=1 ;; daily) EVERY_H=24 ;; weekly) EVERY_H=168 ;; monthly) EVERY_H=720 ;; yearly) EVERY_H=8760 ;;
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
  code=1; note="sin registro de la corrida en $log"
  if [[ -r "$log" ]]; then
    last_start="$(grep -n -F -- "$conf $INTERVAL: started" "$log" | tail -1 | cut -d: -f1)"
    last_end="$(grep -n -F -- "$conf $INTERVAL: " "$log" | grep -v ': started' | tail -1)"
    end_line="${last_end%%:*}"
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

  if [[ -n "$RSNAP_DRY_RUN" ]]; then
    echo "[dry-run] $job | código=$code ${note:+($note)} | snapshot=$snap"
    continue
  fi
  [[ -n "$note" ]] && echo "[rsnapshot-report] $job: $note"
  "$REPORTER" "$job" "$code" "$snap" "$EVERY_H"
done
