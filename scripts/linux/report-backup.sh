#!/bin/bash
# =============================================================
# report-backup.sh — Reporta un snapshot de rsnapshot/rsync al portal
#
# ACTUALIZAR (Linux/NAS):
#   curl -fsSL https://raw.githubusercontent.com/mathcenas/service-catalog/main/scripts/linux/report-backup.sh \
#     -o /usr/local/bin/report-backup.sh && chmod +x /usr/local/bin/report-backup.sh
#
# Uso: report-backup.sh <job_name> <exit_code> <snapshot_dir> [cada_cuantas_horas]
# Ejemplo: report-backup.sh "Daily" 0 /srv/9549fd0f-.../daily.0
#   → se reporta como "Daily → Respaldo-C" (el destino sale del recurso SMB montado)
# Requiere: /etc/backup-ingest.env
#
# CRON — llamar después de rsnapshot, con su código de salida. Ejemplo en /etc/cron.d/rsnapshot:
#   0 3 * * * root rsnapshot -c /etc/rsnapshot/respaldo-c.conf daily; /usr/local/bin/report-backup.sh "Daily" $? /srv/9549fd0f-.../daily.0
#
# Estado que se reporta:
#   failed  → rsnapshot terminó con error, el snapshot no existe o no se actualizó, o el destino está lleno (≥ 99%)
#   warning → rsnapshot terminó con advertencias (código 2) o el destino está casi lleno (≥ 95%)
#   success → lo demás
# Con "OMV Daily" siempre en verde no se veía que Respaldo-C estaba al 100% (Cristar, 12/2026).
# =============================================================
SCRIPT_VERSION="1.3.0"
# "manual" si lo corre una persona en una terminal, "scheduled" desde cron: el portal solo carga la hora de
# trabajo de un ticket cuando la copia buena se corrió a mano
if [[ -t 0 || -t 1 || -t 2 ]]; then RUN_MODE="${RUN_MODE:-manual}"; else RUN_MODE="${RUN_MODE:-scheduled}"; fi

# Sin los tres datos no se manda nada: corrido a mano sin argumentos reportaba "unknown → fallido"
# y abría un ticket de backup (Cristar, 04/12).
if [[ $# -lt 3 || -z "$1" || -z "$3" ]]; then
  echo "Uso: $0 <nombre del trabajo> <código de salida> <carpeta del snapshot> [cada cuántas horas]"
  echo "Ejemplo: $0 \"Daily\" 0 /srv/9549fd0f-.../daily.0"
  echo "Para los trabajos del plugin rsnapshot/rsync de OMV usá rsnapshot-report.sh (con RSNAP_DRY_RUN=1 para probar)."
  exit 2
fi

source "${BACKUP_INGEST_ENV:-/etc/backup-ingest.env}"

# Derivar INGEST_URL de SUPABASE_URL si no está definida
if [[ -z "$INGEST_URL" && -n "$SUPABASE_URL" ]]; then
  INGEST_URL="${SUPABASE_URL}/functions/v1/ingest-backup"
fi

KUMA_PUSH_URL="${KUMA_PUSH_URL:-}"
notify_kuma() {
  [[ -z "$KUMA_PUSH_URL" ]] && return 0
  local base_url="${KUMA_PUSH_URL%%\?*}"
  curl -fsS --max-time 10 -G "$base_url" \
    --data-urlencode "status=${1}" \
    --data-urlencode "msg=${2}" \
    --data-urlencode "ping=0" \
    >/dev/null 2>&1 || true
}

# Texto seguro para meter entre comillas en el JSON
json_str() { printf '%s' "$1" | sed -e 's/\\/\\\\/g' -e 's/"/\\"/g' | tr -d '\n\r\t'; }

JOB_NAME="${1:-unknown}"
EXIT_CODE="${2:-1}"
SNAPSHOT_DIR="$3"
EVERY_H="$4"

# Frecuencia: la que se pasa, o la que dice el nombre (daily, weekly, monthly, yearly)
if [[ -z "$EVERY_H" ]]; then
  case "${JOB_NAME,,}" in
    *hour*)  EVERY_H=1 ;;
    *daily*|*diari*) EVERY_H=24 ;;
    *week*|*seman*)  EVERY_H=168 ;;
    *month*|*mensu*) EVERY_H=720 ;;
    *year*|*anual*)  EVERY_H=8760 ;;
  esac
fi

# Destino: el recurso SMB/NFS montado donde está el snapshot (//192.168.1.185/Respaldo-C → Respaldo-C)
DEST_SRC=""; DEST_NAME=""; DEST_PCT=""; DEST_FREE=""
if [[ -n "$SNAPSHOT_DIR" ]]; then
  PROBE="$SNAPSHOT_DIR"; [[ -e "$PROBE" ]] || PROBE="$(dirname "$SNAPSHOT_DIR")"
  DEST_SRC="$(findmnt -n -o SOURCE -T "$PROBE" 2>/dev/null)"
  DEST_NAME="${DEST_SRC##*/}"
  read -r DEST_PCT DEST_FREE < <(df -P -B1 "$PROBE" 2>/dev/null | awk 'NR==2 {gsub("%","",$5); print $5, $4}')
fi
# El nombre lleva el destino, para que cada copia sea un trabajo distinto en el portal
# (solo recursos de red: //host/recurso o host:/ruta; un disco local no suma nada al nombre)
[[ "$DEST_SRC" == //* || "$DEST_SRC" == *:/* ]] || DEST_NAME=""
if [[ -n "$DEST_NAME" && "$JOB_NAME" != *"→"* ]]; then
  JOB_NAME="$JOB_NAME → $DEST_NAME"
fi

STATUS="success"
PROBLEMS=()
case "$EXIT_CODE" in
  0) ;;
  2) STATUS="warning"; PROBLEMS+=("la copia terminó con advertencias (código 2)") ;;
  *) STATUS="failed";  PROBLEMS+=("la copia terminó con error (código $EXIT_CODE)") ;;
esac

# El snapshot tiene que existir y haberse actualizado en esta corrida (rsnapshot le cambia la fecha).
# RB_LAST_RUN (epoch): hora real de la corrida sacada del log; se usa en lugar de la fecha de la carpeta
# (rsync no la cambia) y como backed_up_at, para que reportar dos veces la misma corrida no la duplique.
if [[ -z "$SNAPSHOT_DIR" || ! -d "$SNAPSHOT_DIR" ]]; then
  # RB_MISSING_OK=1: el que llama ya sabe por qué no hay snapshot (ej. el disco de origen no está conectado)
  # y lo reporta como advertencia, no como copia fallida
  [[ "$RB_MISSING_OK" == "1" ]] || STATUS="failed"
  PROBLEMS+=("no existe el snapshot ${SNAPSHOT_DIR:-(sin ruta)}")
elif [[ -z "$RB_LAST_RUN" ]]; then
  AGE_MIN=$(( ( $(date +%s) - $(stat -c %Y "$SNAPSHOT_DIR" 2>/dev/null || echo 0) ) / 60 ))
  if (( AGE_MIN > 360 )); then
    STATUS="failed"; PROBLEMS+=("el snapshot no se actualizó (última modificación hace $(( AGE_MIN / 60 )) h)")
  fi
fi

# Destino lleno: rsnapshot puede no poder rotar ni copiar aunque el código de salida no lo muestre
if [[ -n "$DEST_PCT" ]]; then
  if (( DEST_PCT >= 99 )); then
    STATUS="failed"; PROBLEMS+=("destino ${DEST_NAME:-} lleno (${DEST_PCT}%)")
  elif (( DEST_PCT >= 95 )); then
    [[ "$STATUS" == "success" ]] && STATUS="warning"
    PROBLEMS+=("destino ${DEST_NAME:-} casi lleno (${DEST_PCT}%)")
  fi
fi

SIZE_BYTES=0
# El tamaño se calcula recorriendo el snapshot: sobre un recurso de red (SMB) tarda minutos por copia.
# En destinos de red solo se calcula con RB_SIZE=1.
if [[ ("$DEST_SRC" == //* || "$DEST_SRC" == *:/*) && "$RB_SIZE" != "1" ]]; then
  :
elif [ -n "$SNAPSHOT_DIR" ] && [ -d "$SNAPSHOT_DIR" ]; then
  RAW=$(timeout 60 du -sbl "$SNAPSHOT_DIR" 2>/dev/null | awk '{print $1}')
  SIZE_BYTES=${RAW:-0}
fi

FREE_TXT=""
[[ -n "$DEST_FREE" ]] && FREE_TXT=" libre=$(numfmt --to=iec "$DEST_FREE" 2>/dev/null || echo "${DEST_FREE}B")"
DETAILS="exit_code=$EXIT_CODE snapshot=$SNAPSHOT_DIR destino=${DEST_SRC:-?} uso=${DEST_PCT:-?}%${FREE_TXT}"
if (( ${#PROBLEMS[@]} )); then
  P="${PROBLEMS[0]}"; for x in "${PROBLEMS[@]:1}"; do P="$P; $x"; done
  DETAILS="$P | $DETAILS"
fi

RESPONSE=$(curl -s --max-time 30 --retry 3 --retry-delay 5 -X POST "$INGEST_URL" \
  -H "Content-Type: application/json" \
  -H "apikey: $SUPABASE_ANON_KEY" \
  -H "Authorization: Bearer $SUPABASE_ANON_KEY" \
  -H "X-Ingest-Secret: $INGEST_SECRET" \
  -d "{
    \"service_id\": \"$SERVICE_ID\",
    \"job_name\": \"$(json_str "$JOB_NAME")\",
    \"status\": \"$STATUS\",
    \"size_bytes\": $SIZE_BYTES,
    \"backed_up_at\": \"$(date -u -d "@${RB_LAST_RUN:-$(date +%s)}" +%Y-%m-%dT%H:%M:%SZ)\",
    ${EVERY_H:+\"expected_interval_hours\": $EVERY_H,}
    \"details\": \"$(json_str "$DETAILS")\",
    \"run_mode\": \"$RUN_MODE\",
    \"script_version\": \"$SCRIPT_VERSION\"
  }")

echo "[backup-report] $JOB_NAME → $STATUS size=$(numfmt --to=iec $SIZE_BYTES 2>/dev/null || echo ${SIZE_BYTES}B) | $DETAILS | $RESPONSE"
notify_kuma "$( [[ "$STATUS" == "failed" ]] && echo "down" || echo "up" )" "backup $JOB_NAME → $STATUS"
