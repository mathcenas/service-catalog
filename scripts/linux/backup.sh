#!/usr/bin/env bash
# Version: 1.6.0
#
# backup.sh - Backup genérico para VPS con Docker + notificación a Uptime Kuma (push monitor)
#             + reporte a Supabase ingest
#
# ACTUALIZAR (Linux/VPS):
#   curl -fsSL https://raw.githubusercontent.com/mathcenas/service-catalog/main/scripts/linux/backup.sh \
#     -o /srv/scripts/backup.sh && chmod +x /srv/scripts/backup.sh
#
# CRON (crontab -e):
#   0 2 * * * /srv/scripts/backup.sh /srv/scripts/.env >> /var/log/backup.log 2>&1
#
# Uso:
#   ./backup.sh [ruta-al-.env]
#   Si no se pasa ruta, busca ".env" en el mismo directorio que el script.
#
# Requiere: bash, tar, gzip, find, curl, docker (si se usa PG_CONTAINERS),
#           rsync (si DEST_TYPE=rsync), rclone (si DEST_TYPE=rclone)

set -euo pipefail

# ---------- Localizar y cargar el .env ----------
SCRIPT_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" &>/dev/null && pwd)"
ENV_FILE="${1:-$SCRIPT_DIR/.env}"

if [[ ! -f "$ENV_FILE" ]]; then
  echo "ERROR: no se encontró el archivo de configuración: $ENV_FILE" >&2
  exit 1
fi
# shellcheck disable=SC1090
source "$ENV_FILE"

# ---------- Defaults ----------
HOST_TAG="${HOST_TAG:-$(hostname -s)}"
SRC_DIRS="${SRC_DIRS:-/srv}"
EXCLUDE_PATTERNS="${EXCLUDE_PATTERNS:-}"
BACKUP_ROOT="${BACKUP_ROOT:-/var/backups/vps-kuma}"
RETENTION_DAYS="${RETENTION_DAYS:-7}"
DEST_TYPE="${DEST_TYPE:-local}"        # local | rsync | rclone
RSYNC_DEST="${RSYNC_DEST:-}"
RSYNC_SSH_KEY="${RSYNC_SSH_KEY:-}"
SCRIPT_VERSION="1.6.0"
# "manual" si lo corre una persona en una terminal, "scheduled" desde cron (ver ingest-backup)
if [[ -t 0 || -t 1 || -t 2 ]]; then RUN_MODE="${RUN_MODE:-manual}"; else RUN_MODE="${RUN_MODE:-scheduled}"; fi
RCLONE_REMOTE="${RCLONE_REMOTE:-}"
PG_CONTAINERS="${PG_CONTAINERS:-}"
KUMA_PUSH_URL="${KUMA_PUSH_URL_BACKUP:-${KUMA_PUSH_URL:-}}"
LOCK_FILE="${LOCK_FILE:-/run/lock/vps-backup-kuma-${HOST_TAG}.lock}"

RESEND_API_KEY="${RESEND_API_KEY:-}"
RESEND_FROM="${RESEND_FROM:-}"
RESEND_TO="${RESEND_TO:-}"
EMAIL_ON_SUCCESS="${EMAIL_ON_SUCCESS:-false}"
EMAIL_ON_FAILURE="${EMAIL_ON_FAILURE:-true}"

# Supabase ingest (opcional — si no se configura, el backup funciona igual)
# INGEST_URL se puede dejar vacío: se deriva de SUPABASE_URL automáticamente
SUPABASE_URL="${SUPABASE_URL:-}"
SUPABASE_ANON_KEY="${SUPABASE_ANON_KEY:-}"
INGEST_URL="${INGEST_URL:-}"
INGEST_SECRET="${INGEST_SECRET:-}"
SERVICE_ID="${SERVICE_ID:-}"
if [[ -z "$INGEST_URL" && -n "$SUPABASE_URL" ]]; then
  INGEST_URL="${SUPABASE_URL}/functions/v1/ingest-backup"
fi

# ---------- Logging ----------
LOG_DIR="${LOG_DIR:-$SCRIPT_DIR/logs}"
mkdir -p "$LOG_DIR"
LOG_FILE="${LOG_FILE:-$LOG_DIR/backup-$(date '+%Y-%m').log}"
# Borrar logs de más de 90 días
find "$LOG_DIR" -name "backup-*.log" -mtime +90 -delete 2>/dev/null || true

# Redirigir stdout+stderr al log con timestamp, manteniendo salida en consola
_log() { while IFS= read -r line; do printf '%s %s\n' "$(date '+%Y-%m-%d %H:%M:%S')" "$line"; done; }
exec > >(tee >(_log >> "$LOG_FILE")) 2>&1
sleep 0.1  # dar tiempo al subshell de tee para arrancar

echo "===== Iniciando backup de ${HOST_TAG:-$(hostname -s)} ====="

TIMESTAMP="$(date +%Y%m%d-%H%M%S)"
STAGING_DIR="$BACKUP_ROOT/staging-$TIMESTAMP"
ARCHIVE_NAME="${HOST_TAG}_${TIMESTAMP}.tar.gz"
ARCHIVE_PATH="$BACKUP_ROOT/$ARCHIVE_NAME"
ARCHIVE_TMP="${ARCHIVE_PATH}.tmp"
START_TS=$(date +%s)

# ---------- Lock para evitar corridas superpuestas ----------
exec 200>"$LOCK_FILE"
if ! flock -n 200; then
  echo "Ya hay un backup corriendo para $HOST_TAG (lock: $LOCK_FILE). Salgo." >&2
  exit 1
fi

# ---------- Notificación a Kuma ----------
notify_kuma() {
  local status="$1"   # up | down
  local msg="$2"
  if [[ -z "$KUMA_PUSH_URL" ]]; then
    return 0
  fi
  local base_url="${KUMA_PUSH_URL%%\?*}"
  local elapsed=$(( $(date +%s) - START_TS ))
  curl -fsS --max-time 15 -G "$base_url" \
    --data-urlencode "status=${status}" \
    --data-urlencode "msg=${msg}" \
    --data-urlencode "ping=${elapsed}000" \
    >/dev/null || echo "WARN: no se pudo notificar a Kuma" >&2
}

# ---------- Reporte a Supabase ingest ----------
report_ingest() {
  local status="$1"     # success | failed | warning
  local size_bytes="$2"
  local duration="$3"
  local dest_type="$4"

  if [[ -z "$INGEST_URL" || -z "$SERVICE_ID" || -z "$INGEST_SECRET" ]]; then
    return 0
  fi

  local backed_up_at
  backed_up_at="$(date -u +%Y-%m-%dT%H:%M:%SZ)"

  # Tamaño en GB con 2 decimales para la tabla del mail
  local size_gb="0"
  if [[ "$size_bytes" -gt 0 ]]; then
    size_gb="$(awk "BEGIN{printf \"%.2f\", $size_bytes/1073741824}")"
  fi
  local dur_min
  dur_min="$(awk "BEGIN{printf \"%.1f\", $duration/60}")"

  # details como JSON array (mismo formato que Veeam) → el email renderiza tabla
  local job_label="${HOST_TAG} → ${dest_type}"
  local details_json="[{\"job\":\"${job_label}\",\"status\":\"${status}\",\"size\":${size_gb},\"dur\":${dur_min}}]"

  curl -fsS --max-time 15 --retry 3 --retry-delay 5 --retry-all-errors -X POST "$INGEST_URL" \
    -H "Content-Type: application/json" \
    -H "apikey: ${SUPABASE_ANON_KEY}" \
    -H "Authorization: Bearer ${SUPABASE_ANON_KEY}" \
    -H "X-Ingest-Secret: ${INGEST_SECRET}" \
    -d "{
      \"service_id\": \"${SERVICE_ID}\",
      \"job_name\": \"Resumen diario (1 job)\",
      \"status\": \"${status}\",
      \"size_bytes\": ${size_bytes},
      \"duration_seconds\": ${duration},
      \"backed_up_at\": \"${backed_up_at}\",
      \"details\": $(printf '%s' "$details_json" | jq -Rs . 2>/dev/null || printf '"%s"' "$(printf '%s' "$details_json" | sed 's/"/\\"/g')"),
      \"run_mode\": \"${RUN_MODE}\",
      \"script_version\": \"${SCRIPT_VERSION}\"
    }" >/dev/null \
    || echo "WARN: no se pudo reportar al ingest de Supabase" >&2
}

# ---------- Notificación por mail (Resend) ----------
send_email() {
  local status="$1"   # up | down
  local subject="$2"
  local body="$3"

  if [[ -z "$RESEND_API_KEY" || -z "$RESEND_FROM" || -z "$RESEND_TO" ]]; then
    return 0
  fi
  if [[ "$status" == "up" && "$EMAIL_ON_SUCCESS" != "true" ]]; then
    return 0
  fi
  if [[ "$status" == "down" && "$EMAIL_ON_FAILURE" != "true" ]]; then
    return 0
  fi
  if ! command -v jq >/dev/null 2>&1; then
    echo "WARN: 'jq' no está instalado, no se puede enviar mail via Resend" >&2
    return 0
  fi

  local to_json variables payload response http_code body_resp
  to_json="$(printf '%s' "$RESEND_TO" | tr ',' '\n' | sed '/^[[:space:]]*$/d' | jq -R . | jq -s .)"

  local template_alias
  if [[ "$status" == "up" ]]; then
    template_alias="backup-warning"
  else
    template_alias="backup-failed-alert"
  fi

  # Parsear líneas "Clave: Valor" del body en variables para el template
  variables="$(
    jq -n --arg host "$HOST_TAG" '{"host": $host}' \
    | while IFS= read -r line; do
        [[ -z "$line" || "$line" != *": "* ]] && continue
        key="${line%%: *}"
        val="${line#*: }"
        jq --arg k "$key" --arg v "$val" '. + {($k): $v}'
      done <<< "$body"
  )"
  # Fallback si el parseo produjo vacío
  [[ -z "$variables" ]] && variables="{\"host\": \"$HOST_TAG\"}"

  payload="$(jq -n \
    --arg from "$RESEND_FROM" \
    --argjson to "$to_json" \
    --arg subject "$subject" \
    --arg alias "$template_alias" \
    --argjson vars "$variables" \
    '{from: $from, to: $to, subject: $subject, template_alias: $alias, variables: $vars}')"

  response="$(curl -sS --max-time 15 -w '\n%{http_code}' -X POST "https://api.resend.com/emails" \
    -H "Authorization: Bearer ${RESEND_API_KEY}" \
    -H "Content-Type: application/json" \
    -d "$payload")"
  http_code="$(printf '%s' "$response" | tail -n1)"
  body_resp="$(printf '%s' "$response" | sed '$d')"

  if [[ "$http_code" -lt 200 || "$http_code" -ge 300 ]]; then
    echo "WARN: Resend devolvió HTTP ${http_code}: ${body_resp}" >&2
  else
    echo "Mail enviado via Resend a: ${RESEND_TO}"
  fi
}

# ---------- Manejo de errores ----------
on_error() {
  local exit_code=$?
  local line=$1
  fail "Fallo en línea ${line} (exit ${exit_code}) en ${HOST_TAG}" "$exit_code"
}
# Avisa la falla y limpia lo que quedó a medias. Un "exit" directo no pasa por el trap de ERR: hasta la 1.5.0
# un tar fallido (disco lleno) no se informaba y dejaba el .tmp ocupando el disco (1.6.0).
fail() {
  trap - ERR
  set +e
  local msg="$1" exit_code="${2:-1}"
  local elapsed=$(( $(date +%s) - START_TS ))
  echo "ERROR: $msg" >&2
  notify_kuma "down" "$msg"
  report_ingest "failed" "0" "$elapsed" "${DEST_TYPE:-local}"
  send_email "down" "❌ Backup FALLÓ - ${HOST_TAG}" \
    "El backup de ${HOST_TAG} falló.
Motivo: ${msg}
Código de salida: ${exit_code}
Fecha: $(date '+%Y-%m-%d %H:%M:%S')
Revisar logs en el servidor para más detalle."
  rm -rf "$STAGING_DIR" "$ARCHIVE_TMP" ${PGDUMP_DIR:+"$PGDUMP_DIR"}
  exit "$exit_code"
}
trap 'on_error $LINENO' ERR
trap 'sleep 0.2' EXIT  # dar tiempo al subshell de tee para vaciar el buffer

# ---------- Preparación ----------
mkdir -p "$BACKUP_ROOT"
# Archivos a medias de corridas que fallaron (el lock asegura que no hay otra en curso)
find "$BACKUP_ROOT" -maxdepth 1 -name "${HOST_TAG}_*.tar.gz.tmp" -print -delete | sed 's/^/Borrado archivo a medias: /'

# ---------- Dump de Postgres (si hay contenedores configurados) ----------
# Los dumps se escriben en un directorio temporal pequeño; se incluyen en el
# archive final sin necesidad de comprimir dos veces /srv.
PGDUMP_DIR=""
if [[ -n "$PG_CONTAINERS" ]]; then
  PGDUMP_DIR="$(mktemp -d)"
  for container in $PG_CONTAINERS; do
    echo "Dumpeando Postgres del contenedor: $container"
    dump_file="$PGDUMP_DIR/${container}.sql.gz"
    pg_user="$(docker exec "$container" printenv POSTGRES_USER 2>/dev/null || echo postgres)"
    docker exec "$container" pg_dumpall -U "$pg_user" | gzip > "$dump_file"
  done
fi

# ---------- Validar que existan los directorios fuente ----------
for dir in $SRC_DIRS; do
  if [[ ! -e "$dir" ]]; then
    fail "El path '$dir' (definido en SRC_DIRS) no existe en este servidor"
  fi
done

# ---------- Prune ANTES de construir (evita el deadlock de disco lleno) (1.4.0) ----------
# La rotación de más abajo corre al FINAL y solo si el backup tuvo éxito. Si el disco está
# lleno, el tar falla antes y los viejos nunca se borran → el disco se llena cada vez más y
# todos los backups siguientes fallan. Acá, antes de armar el nuevo archive, dejamos los
# RETENTION_DAYS más nuevos (por fecha de archivo) y borramos el resto, liberando espacio
# primero. Siempre queda al menos el último backup bueno hasta que el nuevo termine.
KEEP_N=$(( RETENTION_DAYS < 1 ? 1 : RETENTION_DAYS ))
mapfile -t _existing < <(ls -1t "$BACKUP_ROOT"/"${HOST_TAG}"_*.tar.gz 2>/dev/null || true)
if (( ${#_existing[@]} > KEEP_N )); then
  for _old in "${_existing[@]:KEEP_N}"; do
    echo "Prune pre-build: borrando backup viejo $_old"
    rm -f -- "$_old"
  done
fi

# ---------- ¿Entra? ----------
# Se compara con el último backup (+5 %): mejor avisar que llenar el disco y tirar abajo las apps (1.6.0)
_last="$(ls -1t "$BACKUP_ROOT"/"${HOST_TAG}"_*.tar.gz 2>/dev/null | head -1 || true)"
if [[ -n "$_last" ]]; then
  _need=$(( $(stat -c%s "$_last") * 105 / 100 ))
  _free="$(df -PB1 "$BACKUP_ROOT" | awk 'NR==2 {print $4}')"
  if (( _free < _need )); then
    fail "Sin espacio en ${BACKUP_ROOT}: quedan $(( _free / 1073741824 )) GB y el último backup ocupa $(( _need / 1073741824 )) GB"
  fi
fi

# ---------- Armado del archive en un solo paso ----------
# Se escribe a un .tmp y se renombra al finalizar para evitar archives parciales.
TAR_EXCLUDES=()
if [[ -n "$EXCLUDE_PATTERNS" ]]; then
  for pattern in $EXCLUDE_PATTERNS; do
    TAR_EXCLUDES+=(--exclude="$pattern")
  done
fi

TAR_SOURCES=()
# shellcheck disable=SC2086
for dir in $SRC_DIRS; do TAR_SOURCES+=("$dir"); done
if [[ -n "$PGDUMP_DIR" ]]; then
  TAR_SOURCES+=("$PGDUMP_DIR")
fi

echo "Comprimiendo: $SRC_DIRS${PGDUMP_DIR:+ + pgdumps}"
# shellcheck disable=SC2086
tar czf "$ARCHIVE_TMP" "${TAR_EXCLUDES[@]}" "${TAR_SOURCES[@]}" || {
  TAR_EC=$?
  if [[ $TAR_EC -ge 2 ]]; then
    fail "tar falló (exit ${TAR_EC}), puede ser disco lleno" "$TAR_EC"
  fi
  # exit_code=1 = archivos modificados durante el backup (warning, no error)
  echo "ADVERTENCIA: tar exit_code=1 (archivos modificados durante compresión)" >&2
  TAR_WARNING=1
}
mv "$ARCHIVE_TMP" "$ARCHIVE_PATH"
[[ -n "$PGDUMP_DIR" ]] && rm -rf "$PGDUMP_DIR"

ARCHIVE_SIZE="$(du -h "$ARCHIVE_PATH" | cut -f1)"
ARCHIVE_SIZE_BYTES="$(du -sb "$ARCHIVE_PATH" | cut -f1)"
echo "Backup local generado: $ARCHIVE_PATH ($ARCHIVE_SIZE)"

# ---------- Envío al destino ----------
case "$DEST_TYPE" in
  local)
    : # ya está en BACKUP_ROOT
    ;;
  rsync)
    if [[ -z "$RSYNC_DEST" ]]; then
      fail "DEST_TYPE=rsync pero RSYNC_DEST no está seteado"
    fi
    rsync_opts=(-avz)
    if [[ -n "$RSYNC_SSH_KEY" ]]; then
      rsync_opts+=(-e "ssh -i $RSYNC_SSH_KEY -o StrictHostKeyChecking=accept-new")
    fi
    rsync "${rsync_opts[@]}" "$ARCHIVE_PATH" "$RSYNC_DEST/"
    ;;
  rclone)
    if [[ -z "$RCLONE_REMOTE" ]]; then
      fail "DEST_TYPE=rclone pero RCLONE_REMOTE no está seteado"
    fi
    rclone copy "$ARCHIVE_PATH" "$RCLONE_REMOTE/"
    ;;
  *)
    fail "DEST_TYPE desconocido: $DEST_TYPE (usar local|rsync|rclone)"
    ;;
esac

# ---------- Rotación de backups locales viejos ----------
find "$BACKUP_ROOT" -maxdepth 1 -name "${HOST_TAG}_*.tar.gz" -mtime "+${RETENTION_DAYS}" -delete

# ---------- Notificación de éxito ----------
ELAPSED=$(( $(date +%s) - START_TS ))
FINAL_STATUS="success"
if [[ "${TAR_WARNING:-0}" == "1" ]]; then
  FINAL_STATUS="warning"
fi
notify_kuma "up" "${FINAL_STATUS^^} ${HOST_TAG}: ${ARCHIVE_SIZE} en ${ELAPSED}s (dest=${DEST_TYPE})"
report_ingest "$FINAL_STATUS" "$ARCHIVE_SIZE_BYTES" "$ELAPSED" "$DEST_TYPE"
send_email "up" "✅ Backup OK - ${HOST_TAG}" \
  "Backup de ${HOST_TAG} completado correctamente.
Archivo: ${ARCHIVE_NAME}
Tamaño: ${ARCHIVE_SIZE}
Duración: ${ELAPSED}s
Destino: ${DEST_TYPE}
Fecha: $(date '+%Y-%m-%d %H:%M:%S')"
echo "Backup completado OK en ${ELAPSED}s"

# ---------- Re-intento automático si hubo archivos abiertos ----------
# Si tar detectó archivos modificados durante la compresión (exit 1),
# lanzamos un proceso en background que:
#   1. Espera 15 min y lee el log para confirmar la advertencia
#   2. Si se confirma, espera otros 45 min (1 hora en total desde ahora) y re-corre el script
RETRY_DELAY_CHECK=900      # 15 minutos
RETRY_DELAY_REMAINING=2700 # 45 minutos adicionales (total ~1 hora)
if [[ "${TAR_WARNING:-0}" == "1" ]]; then
  SCRIPT_SELF="$(realpath -- "${BASH_SOURCE[0]}")"
  ENV_FILE_ABS="$(realpath -- "$ENV_FILE")"
  RETRY_LOG="$LOG_DIR/backup-retry-$(date '+%Y%m%d-%H%M%S').log"
  echo "Re-intento programado: leyendo log en ${RETRY_DELAY_CHECK}s, re-corriendo en $((RETRY_DELAY_CHECK + RETRY_DELAY_REMAINING))s si la advertencia se confirma"
  (
    sleep "$RETRY_DELAY_CHECK"
    _ts() { date '+%Y-%m-%d %H:%M:%S'; }
    if grep -q "archivos modificados durante compresión" "$LOG_FILE" 2>/dev/null; then
      echo "$(_ts) [retry] Advertencia confirmada en $LOG_FILE. Esperando ${RETRY_DELAY_REMAINING}s más antes de re-correr..." >> "$RETRY_LOG"
      sleep "$RETRY_DELAY_REMAINING"
      echo "$(_ts) [retry] Lanzando $SCRIPT_SELF $ENV_FILE_ABS" >> "$RETRY_LOG"
      bash "$SCRIPT_SELF" "$ENV_FILE_ABS" >> "$RETRY_LOG" 2>&1
    else
      echo "$(_ts) [retry] No se encontró advertencia en el log ($LOG_FILE). No se re-corre." >> "$RETRY_LOG"
    fi
  ) &
  disown
fi
