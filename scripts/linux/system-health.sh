#!/bin/bash
# =============================================================
# system-health.sh — Métricas de hardware de VPS Linux
#
# ACTUALIZAR (Linux/NAS):
#   curl -fsSL https://raw.githubusercontent.com/mathcenas/service-catalog/main/scripts/linux/system-health.sh \
#     -o /srv/scripts/system-health.sh && chmod +x /srv/scripts/system-health.sh
#
# CRON (crontab -e):
#   0 * * * * /srv/scripts/system-health.sh >> /var/log/system-health.log 2>&1
#
# Version: 1.6.0
# =============================================================

SCRIPT_VERSION="1.17.0"

# ---------- Verificación de dependencias ----------
if ! command -v jq >/dev/null 2>&1; then
  echo "jq no encontrado — instalando..." >&2
  if command -v apt-get >/dev/null 2>&1; then
    apt-get install -y -qq jq >/dev/null 2>&1
  elif command -v dnf >/dev/null 2>&1; then
    dnf install -y -q jq >/dev/null 2>&1
  elif command -v yum >/dev/null 2>&1; then
    yum install -y -q jq >/dev/null 2>&1
  elif command -v apk >/dev/null 2>&1; then
    apk add --quiet jq >/dev/null 2>&1
  fi
  if ! command -v jq >/dev/null 2>&1; then
    echo "ERROR: no se pudo instalar jq automáticamente. Ejecuta 'apt install jq' manualmente." >&2
    exit 1
  fi
  echo "jq instalado correctamente." >&2
fi

# ---------- Cargar .env ----------
SCRIPT_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" &>/dev/null && pwd)"
if [[ -n "${1:-}" && -f "$1" ]]; then
  ENV_FILE="$1"
elif [[ -f /etc/backup-ingest.env ]]; then
  ENV_FILE=/etc/backup-ingest.env
elif [[ -f "$SCRIPT_DIR/.env" ]]; then
  ENV_FILE="$SCRIPT_DIR/.env"
else
  echo "ERROR: no se encontró archivo de configuración (intentado: /etc/backup-ingest.env, $SCRIPT_DIR/.env)" >&2
  exit 1
fi
# shellcheck disable=SC1090
source "$ENV_FILE"

# Compatibilidad: acepta ANON_KEY como alias de SUPABASE_ANON_KEY
SUPABASE_ANON_KEY="${SUPABASE_ANON_KEY:-$ANON_KEY}"

if [[ -z "$SUPABASE_URL" || -z "$SUPABASE_ANON_KEY" || -z "$INGEST_SECRET" || -z "$SERVICE_ID" ]]; then
  echo "ERROR: faltan variables en $ENV_FILE (SUPABASE_URL, SUPABASE_ANON_KEY, INGEST_SECRET, SERVICE_ID)" >&2
  exit 1
fi

# ---------- Internos ----------
HEARTBEAT_URL="${SUPABASE_URL}/functions/v1/ingest-heartbeat"
KUMA_PUSH_URL="${KUMA_PUSH_URL_HEALTH:-${KUMA_PUSH_URL:-}}"
LOG_FILE="${LOG_FILE:-${SCRIPT_DIR}/system-health.log}"
LOG_RETAIN_DAYS=90
DOCKER_IGNORE="${DOCKER_IGNORE:-}"

# ---------- Logger ----------
log() { echo "$(date '+%Y-%m-%d %H:%M:%S') $*" | tee -a "$LOG_FILE"; }

notify_kuma() {
  [[ -z "$KUMA_PUSH_URL" ]] && return 0
  local base_url="${KUMA_PUSH_URL%%\?*}"
  curl -fsS --max-time 10 -G "$base_url" \
    --data-urlencode "status=${1}" \
    --data-urlencode "msg=${2}" \
    --data-urlencode "ping=0" \
    >/dev/null 2>&1 || true
}

# Crear carpeta de logs si no existe
LOG_DIR="$(dirname "$LOG_FILE")"
mkdir -p "$LOG_DIR" 2>/dev/null || true

# Rotar diariamente: renombrar system-health.log → system-health-YYYY-MM-DD.log al primer run del día
LOG_DATE_FILE="${LOG_FILE%.log}-$(date '+%Y-%m-%d').log"
if [ -f "$LOG_FILE" ] && [ ! -f "$LOG_DATE_FILE" ] && [ -s "$LOG_FILE" ]; then
  mv "$LOG_FILE" "$LOG_DATE_FILE"
fi

# Borrar logs con más de 90 días
find "$LOG_DIR" -maxdepth 1 -name "system-health-????-??-??.log" -mtime +"$LOG_RETAIN_DAYS" -delete 2>/dev/null || true

# Forzar locale C para que los decimales usen punto
export LC_ALL=C LANG=C

# ---------- Hardware info (static) ----------
CPU_MODEL=$(grep -m1 "model name" /proc/cpuinfo 2>/dev/null | awk -F': ' '{print $2}' | xargs)
# "nproc --all" cuenta los que el hipervisor podría agregar (UpCloud: 128 en un VPS de 2)
CPU_CORES=$(nproc)
RAM_TOTAL_B=$(awk '/^MemTotal:/ {print $2 * 1024}' /proc/meminfo 2>/dev/null)
RAM_TOTAL_GB=$(awk -v r="${RAM_TOTAL_B:-0}" 'BEGIN { printf "%.1f", r / 1073741824 }')
OS_NAME=$(. /etc/os-release 2>/dev/null && echo "${PRETTY_NAME:-}" || lsb_release -d 2>/dev/null | awk -F': ' '{print $2}' | xargs || echo "")

# ---------- Memoria instalada y placa ----------
# Para saber si se puede ampliar (Roadmap → Mejoras). El máximo es el que declara el BIOS: puede no ser exacto.
hardware_info() {
  local virt model mem
  model=$(cat /sys/class/dmi/id/sys_vendor /sys/class/dmi/id/product_name 2>/dev/null | xargs)
  virt=$(systemd-detect-virt 2>/dev/null)
  if [[ -n "$virt" && "$virt" != "none" ]] || grep -qiE 'vmware|virtual|qemu|kvm|xen|innotek|bochs' <<<"$model"; then
    jq -nc --arg m "$model" '{virtual: true, model: $m}'; return
  fi
  mem=""; command -v dmidecode >/dev/null 2>&1 && mem=$(timeout 10 dmidecode -t 16,17 2>/dev/null | awk -F': *' '
    function gb(v,  a) { split(v, a, " "); return a[2] == "TB" ? a[1] * 1024 : a[2] == "MB" ? a[1] / 1024 : a[1] + 0 }
    function flush() { if (dev && size > 0) print "M\t" loc "\t" size "\t" type "\t" mhz "\t" part "\t" form; dev = 0 }
    /^Handle/ { flush(); arr = 0 }
    /^Physical Memory Array/ { arr = 1; use = 0 }
    /^Memory Device$/ { dev = 1; loc = type = part = form = ""; size = mhz = 0 }
    { k = $1; sub(/^[ \t]+/, "", k) }
    arr && k == "Use" { use = ($2 == "System Memory") }
    arr && use && k == "Maximum Capacity" { max += gb($2) }
    arr && use && k == "Number Of Devices" { n += $2 }
    dev && k == "Size" { size = ($2 ~ /^[0-9]/) ? gb($2) : 0 }
    dev && k == "Locator" { loc = $2 }
    dev && k == "Type" { type = $2 }
    dev && k == "Form Factor" { form = ($2 == "SODIMM") ? "SO-DIMM" : $2 }
    dev && k == "Speed" { mhz = $2 + 0 }
    dev && k == "Part Number" { part = $2; sub(/[ \t]+$/, "", part) }
    END { flush(); print "A\t" n + 0 "\t" max + 0 }')
  jq -Rnc --arg m "$model" '[inputs | split("\t")] as $r | ([$r[] | select(.[0] == "A")] | first) as $a
    | {virtual: false, model: $m} + (if ($a[1] // "0") == "0" then {} else {ram_slots: ($a[1] | tonumber), ram_max_gb: ($a[2] | tonumber),
        ram_modules: [$r[] | select(.[0] == "M") | {slot: .[1], gb: (.[2] | tonumber), type: .[3], mhz: (.[4] | tonumber), part: .[5], form: .[6]}]} end)' <<<"$mem"
}
HARDWARE_JSON=$(hardware_info 2>/dev/null)
jq -e . >/dev/null 2>&1 <<<"$HARDWARE_JSON" || HARDWARE_JSON="null"

# ---------- CPU ----------
CORES=$(nproc)
LOAD1=$(awk '{print $1}' /proc/loadavg)
CPU_PCT=$(awk -v l="$LOAD1" -v cores="$CORES" 'BEGIN { pct = (l / cores) * 100; if (pct > 100) pct = 100; printf "%.1f", pct }')

# ---------- RAM ----------
RAM_INFO=$(free -b | awk '/^Mem:/ {print $2, $3}')
RAM_TOTAL=$(echo "$RAM_INFO" | awk '{print $1}')
RAM_USED=$(echo "$RAM_INFO" | awk '{print $2}')
RAM_PCT=$(awk -v used="$RAM_USED" -v total="$RAM_TOTAL" 'BEGIN { printf "%.1f", (used / total) * 100 }')

# ---------- Disco / ----------
DISK_INFO=$(df -B1 / | awk 'NR==2 {print $2, $4, $5}')
DISK_TOTAL=$(echo "$DISK_INFO" | awk '{print $1}')
DISK_FREE_B=$(echo "$DISK_INFO" | awk '{print $2}')
DISK_PCT=$(echo "$DISK_INFO" | awk '{print $3}' | tr -d '%')
DISK_FREE_GB=$(awk -v free="$DISK_FREE_B" 'BEGIN { printf "%.1f", free / 1073741824 }')

# ---------- Status ----------
STATUS="success"
ISSUES=""

# ---------- Discos adicionales ----------
DISK_MOUNTS_JSON="[]"
if [[ -n "${DISK_MOUNTS:-}" ]]; then
  mounts_arr=()
  for mnt in $DISK_MOUNTS; do
    [[ ! -d "$mnt" ]] && continue
    mnt_info=$(df -B1 "$mnt" 2>/dev/null | awk 'NR==2 {print $2, $4, $5}')
    [[ -z "$mnt_info" ]] && continue
    mnt_total=$(echo "$mnt_info" | awk '{print $1}')
    mnt_free=$(echo "$mnt_info" | awk '{print $2}')
    mnt_pct=$(echo "$mnt_info" | awk '{print $3}' | tr -d '%')
    mnt_free_gb=$(awk -v f="$mnt_free" 'BEGIN { printf "%.1f", f / 1073741824 }')
    mnt_total_gb=$(awk -v t="$mnt_total" 'BEGIN { printf "%.1f", t / 1073741824 }')

    item=$(jq -n --arg mnt "$mnt" \
                 --argjson pct "${mnt_pct:-0}" \
                 --argjson free "$mnt_free_gb" \
                 --argjson total "$mnt_total_gb" \
                 '{mount: $mnt, pct: $pct, free_gb: $free, total_gb: $total}')
    mounts_arr+=("$item")

    if [ "${mnt_pct:-0}" -ge 90 ]; then
      STATUS="failed"; ISSUES="${ISSUES}Disco ${mnt} lleno (${mnt_pct}%)|"
    elif [ "${mnt_pct:-0}" -ge 75 ]; then
      [ "$STATUS" = "success" ] && STATUS="warning"
      ISSUES="${ISSUES}Disco ${mnt} alto (${mnt_pct}%)|"
    fi
  done
  if [ ${#mounts_arr[@]} -gt 0 ]; then
    DISK_MOUNTS_JSON=$(printf '%s\n' "${mounts_arr[@]}" | jq -s '.')
  fi
fi

# ---------- Uptime ----------
UPTIME_SECS=$(awk -F. '{print $1}' /proc/uptime)
# Hora exacta de arranque (UTC): el portal la cruza entre equipos del mismo sitio para detectar cortes de energía
BOOT_TIME=$(date -u -d "@$(( $(date +%s) - UPTIME_SECS ))" +%Y-%m-%dT%H:%M:%SZ 2>/dev/null || echo "")
UPTIME_DAYS=$(( UPTIME_SECS / 86400 ))
UPTIME_HRS=$(( (UPTIME_SECS % 86400) / 3600 ))
if [ "$UPTIME_DAYS" -gt 0 ]; then
  UPTIME_STR="${UPTIME_DAYS}d ${UPTIME_HRS}h"
else
  UPTIME_STR="${UPTIME_HRS}h"
fi

CPU_INT=${CPU_PCT%.*}
RAM_INT=${RAM_PCT%.*}
DISK_INT=${DISK_PCT%.*}

if [ "${CPU_INT:-0}" -ge 95 ]; then
  STATUS="failed"; ISSUES="${ISSUES}CPU alta (${CPU_PCT}%)|"
elif [ "${CPU_INT:-0}" -ge 80 ]; then
  [ "$STATUS" = "success" ] && STATUS="warning"
  ISSUES="${ISSUES}CPU alta (${CPU_PCT}%)|"
fi

if [ "${RAM_INT:-0}" -ge 92 ]; then
  STATUS="failed"; ISSUES="${ISSUES}RAM alta (${RAM_PCT}%)|"
elif [ "${RAM_INT:-0}" -ge 80 ]; then
  [ "$STATUS" = "success" ] && STATUS="warning"
  ISSUES="${ISSUES}RAM alta (${RAM_PCT}%)|"
fi

if [ "${DISK_INT:-0}" -ge 90 ]; then
  STATUS="failed"; ISSUES="${ISSUES}Disco lleno (${DISK_PCT}%)|"
elif [ "${DISK_INT:-0}" -ge 75 ]; then
  [ "$STATUS" = "success" ] && STATUS="warning"
  ISSUES="${ISSUES}Disco alto (${DISK_PCT}%)|"
fi

MESSAGE="CPU: ${CPU_PCT}% | RAM: ${RAM_PCT}% | Disk: ${DISK_PCT}% (${DISK_FREE_GB} GB free) | Up: ${UPTIME_STR}"

# ---------- IPs (pública WAN + local) ----------
PUBLIC_IP=""
PUBLIC_IP=$(curl -fsS --max-time 5 https://api.ipify.org 2>/dev/null || \
            curl -fsS --max-time 5 https://checkip.amazonaws.com 2>/dev/null || true)
PUBLIC_IP=$(echo "$PUBLIC_IP" | tr -d '[:space:]')

LOCAL_IP=""
LOCAL_IP=$(ip route get 1.1.1.1 2>/dev/null | awk '/src/{for(i=1;i<=NF;i++) if ($i=="src") {print $(i+1); exit}}' || \
           hostname -I 2>/dev/null | awk '{print $1}' || true)
LOCAL_IP=$(echo "$LOCAL_IP" | tr -d '[:space:]')
# Todas las IPv4 del equipo (sin loopback, Docker ni Tailscale): el portal corrige la "Server IP" vieja
LOCAL_IPS_JSON=$(ip -4 -o addr show 2>/dev/null | awk '{split($4,a,"/"); print $2" "a[1]}' \
  | grep -vE '^(lo|docker[0-9]*|br-[0-9a-f]+|veth[^ ]*|tailscale[0-9]*) ' | awk '{print $2}' \
  | grep -vE '^(127\.|169\.254\.|100\.(6[4-9]|[7-9][0-9]|1[01][0-9]|12[0-7])\.)' \
  | jq -R . | jq -sc 'unique' 2>/dev/null)
[ -z "$LOCAL_IPS_JSON" ] && LOCAL_IPS_JSON="[]"

# ---------- Samba sessions ----------
SMB_SESSIONS_JSON="[]"
SMB_SESSION_COUNT=0
if command -v smbstatus >/dev/null 2>&1; then
  SMB_RAW=$(smbstatus -b 2>/dev/null | awk 'NR>2 && /[0-9]/ {print $2, $4}' || true)
  if [[ -n "$SMB_RAW" ]]; then
    smb_arr=()
    while IFS= read -r line; do
      user=$(echo "$line" | awk '{print $1}')
      machine=$(echo "$line" | awk '{print $2}')
      item=$(jq -n --arg user "$user" --arg machine "$machine" '{user: $user, machine: $machine}')
      smb_arr+=("$item")
    done <<< "$SMB_RAW"
    SMB_SESSION_COUNT=${#smb_arr[@]}
    SMB_SESSIONS_JSON=$(printf '%s\n' "${smb_arr[@]}" | jq -s '.')
  fi
fi

# ---------- Docker containers ----------
DOCKER_JSON="[]"
DOCKER_DOWN=""
if command -v docker >/dev/null 2>&1; then
  doc_arr=()
  while IFS= read -r line; do
    [[ -z "$line" ]] && continue
    cname=$(echo "$line" | awk -F'|' '{print $1}')
    cstate=$(echo "$line" | awk -F'|' '{print $2}')
    cstatus=$(echo "$line" | awk -F'|' '{print $3}')

    # Ignorar containers en DOCKER_IGNORE (lista separada por comas)
    if [[ -n "$DOCKER_IGNORE" && ",$DOCKER_IGNORE," =~ ,"$cname", ]]; then
      continue
    fi

    item=$(jq -n --arg name "$cname" --arg state "$cstate" --arg status "$cstatus" \
           '{name: $name, state: $state, status: $status}')
    doc_arr+=("$item")
    if [[ "$cstate" != "running" ]]; then
      DOCKER_DOWN="${DOCKER_DOWN}${cname}(${cstate}) "
    fi
  done < <(docker ps -a --format '{{.Names}}|{{.State}}|{{.Status}}' 2>/dev/null || true)
  if [ ${#doc_arr[@]} -gt 0 ]; then
    DOCKER_JSON=$(printf '%s\n' "${doc_arr[@]}" | jq -s '.')
  fi
  if [[ -n "$DOCKER_DOWN" ]]; then
    [ "$STATUS" = "success" ] && STATUS="warning"
    ISSUES="${ISSUES}Containers caídos: ${DOCKER_DOWN}|"
  fi
fi

# ---------- Tailscale ----------
# Estado de la VPN y de los equipos que se ven por ella (para el mapa: qué servidor habla con cuál).
# Funciona con tailscale instalado en el servidor o corriendo en un contenedor (nombre con "tailscale").
TAILSCALE_JSON="null"
ts_raw=""
if command -v tailscale >/dev/null 2>&1; then
  ts_raw=$(timeout 10 tailscale status --json 2>/dev/null || true)
fi
if [[ -z "$ts_raw" ]] && command -v docker >/dev/null 2>&1; then
  ts_ctr=$(docker ps --format '{{.Names}}' 2>/dev/null | grep -i -m1 'tailscale' || true)
  [[ -n "$ts_ctr" ]] && ts_raw=$(timeout 10 docker exec "$ts_ctr" tailscale status --json 2>/dev/null || true)
fi
if [[ -n "$ts_raw" ]]; then
  # key_days_left: días hasta que vence la clave (null = sin vencimiento, negativo = vencida)
  TAILSCALE_JSON=$(jq -c --arg ctr "${ts_ctr:-}" '
    def days: if (. // "") == "" then null
              else ((sub("\\.[0-9]+"; "") | fromdateiso8601) - now) / 86400 | floor end;
    {
      container: (if $ctr == "" then null else $ctr end),
      backend: .BackendState,
      self: { name: .Self.HostName, ip: (.Self.TailscaleIPs[0] // null), online: .Self.Online,
              key_expiry: .Self.KeyExpiry, key_days_left: (.Self.KeyExpiry | days) },
      peers: [ (.Peer // {}) | to_entries[] | .value | {
        name: .HostName, ip: (.TailscaleIPs[0] // null), os: .OS,
        online: .Online, last_seen: .LastSeen,
        key_expiry: .KeyExpiry, key_days_left: (.KeyExpiry | days)
      } ] | sort_by(.name)
    }' <<<"$ts_raw" 2>/dev/null || echo "null")
  [[ -z "$TAILSCALE_JSON" ]] && TAILSCALE_JSON="null"

  # Avisos: sesión vencida o clave (propia o de otro equipo) que vence en 7 días o menos.
  # TAILSCALE_IGNORE en el .env: nombres a ignorar, separados por coma (notebooks, etc.).
  if [[ "$TAILSCALE_JSON" != "null" ]]; then
    ts_issues=$(jq -r --arg ignore "${TAILSCALE_IGNORE:-}" '
      ($ignore | ascii_downcase | split(",") | map(gsub("^\\s+|\\s+$"; "")) | map(select(length > 0))) as $ign
      | [ (if .backend == "NeedsLogin" then "Tailscale: la sesión de este servidor venció, hay que volver a iniciar sesión" else empty end),
          (.self | select(.key_days_left != null and .key_days_left <= 7)
            | if .key_days_left < 0 then "Tailscale: la clave de este servidor venció" else "Tailscale: la clave de este servidor vence en \(.key_days_left) días" end),
          (.peers[] | select(.key_days_left != null and .key_days_left <= 7 and ((.name | ascii_downcase) as $n | $ign | index($n) | not))
            | if .key_days_left < 0 then "Tailscale: la clave de \(.name) venció" else "Tailscale: la clave de \(.name) vence en \(.key_days_left) días" end)
        ] | .[]' <<<"$TAILSCALE_JSON" 2>/dev/null || true)
    if [[ -n "$ts_issues" ]]; then
      [ "$STATUS" = "success" ] && STATUS="warning"
      while IFS= read -r line; do [[ -n "$line" ]] && ISSUES="${ISSUES}${line}|"; done <<<"$ts_issues"
    fi
  fi
fi

# ---------- Port checks ----------
PORT_CHECKS_JSON="[]"
port_arr=()
for i in $(seq 1 20); do
  pname_var="PORT_${i}_NAME";  pname="${!pname_var:-}"
  [[ -z "$pname" ]] && break
  phost_var="PORT_${i}_HOST";  phost="${!phost_var:-localhost}"
  pport_var="PORT_${i}_PORT";  pport="${!pport_var:-}"
  [[ -z "$pport" ]] && continue
  pt0=$(date +%s%3N)
  nc -z -w3 "$phost" "$pport" >/dev/null 2>&1; prc=$?
  pt1=$(date +%s%3N)
  platency=$((pt1 - pt0))
  pok=$([[ "$prc" == "0" ]] && echo true || echo false)

  item=$(jq -n --arg name "$pname" \
               --arg host "$phost" \
               --argjson port "$pport" \
               --argjson ok "$pok" \
               --argjson latency "$platency" \
               '{name: $name, host: $host, port: $port, ok: $ok, latency_ms: $latency}')
  port_arr+=("$item")

  if [[ "$prc" != "0" ]]; then
    [ "$STATUS" = "success" ] && STATUS="warning"
    ISSUES="${ISSUES}Puerto ${pname}:${pport} cerrado|"
  fi
done
if [ ${#port_arr[@]} -gt 0 ]; then
  PORT_CHECKS_JSON=$(printf '%s\n' "${port_arr[@]}" | jq -s '.')
fi

# ---------- Disk SMART health ----------
DISK_SMART_JSON="[]"
CHECK_SMART="${CHECK_SMART:-true}"
if [[ "$CHECK_SMART" == "false" ]]; then
  log "⏭ SMART — omitido (CHECK_SMART=false en .env)"
elif command -v smartctl >/dev/null 2>&1; then
  SMART_DISKS=()
  for d in /dev/sd{a..z} /dev/nvme{0..9}; do
    [[ -b "$d" ]] && SMART_DISKS+=("$d")
  done

  smart_arr=()
  for dev in "${SMART_DISKS[@]}"; do
    smart_health=$(smartctl -H "$dev" 2>/dev/null | grep -i "overall-health\|SMART overall\|result:" | awk -F': ' '{print $2}' | tr -d '[:space:]')
    [[ -z "$smart_health" ]] && smart_health="UNKNOWN"

    smart_info=$(smartctl -i "$dev" 2>/dev/null)
    dev_model=$(echo "$smart_info" | grep -i "Device Model\|Model Number\|Model Family" | head -1 | awk -F': ' '{gsub(/^[ \t]+/,"",$2); print $2}')
    dev_serial=$(echo "$smart_info" | grep -i "Serial Number\|Serial number" | head -1 | awk -F': ' '{gsub(/^[ \t]+/,"",$2); print $2}')
    dev_capacity=$(echo "$smart_info" | grep -i "User Capacity\|Namespace 1 Size" | head -1 | awk -F':' '{gsub(/^[ \t]+/,"",$2); gsub(/\[.*\]/,""); print $2}' | xargs)
    dev_rpm=$(echo "$smart_info" | grep -i "Rotation Rate" | head -1 | awk -F': ' '{gsub(/^[ \t]+/,"",$2); print $2}')
    [[ "$dev_rpm" =~ [Ss]olid[[:space:]][Ss]tate|[Ss][Ss][Dd]|"Solid State Drive" ]] && dev_type="SSD" || { [[ "$dev" == /dev/nvme* ]] && dev_type="NVMe" || dev_type="HDD"; }
    [[ "$dev" == /dev/nvme* ]] && dev_type="NVMe"

    smart_attrs=$(smartctl -A "$dev" 2>/dev/null)

    temp_c=$(echo "$smart_attrs" | awk '/Temperature_Celsius|Airflow_Temperature|Temperature/ {for(i=1;i<=NF;i++) if($i~/^[0-9]+$/ && $i<100 && $i>0) {print $i; exit}}')
    if [[ -z "$temp_c" ]]; then
      temp_c=$(smartctl -A "$dev" 2>/dev/null | grep -i "Temperature:" | awk '{print $2}')
    fi
    [[ -z "$temp_c" ]] && temp_c="null" || temp_c=$(echo "$temp_c" | tr -d '[:space:]')

    poh=$(echo "$smart_attrs" | awk '/Power_On_Hours/ {print $10}')
    if [[ -z "$poh" ]]; then
      poh=$(smartctl -A "$dev" 2>/dev/null | grep -i "Power On Hours" | awk '{print $NF}' | tr -d ',')
    fi
    [[ -z "$poh" || ! "$poh" =~ ^[0-9]+$ ]] && poh="null"

    pct_used=$(echo "$smart_attrs" | awk '/Wear_Leveling_Count|Media_Wearout_Indicator|SSD_Life_Left/ {print $4}')
    if [[ -z "$pct_used" ]]; then
      pct_used=$(smartctl -A "$dev" 2>/dev/null | grep -i "Percentage Used:" | awk '{print $3}' | tr -d '%')
    fi
    [[ -z "$pct_used" || ! "$pct_used" =~ ^[0-9]+$ ]] && pct_used="null"

    tbw=$(echo "$smart_attrs" | awk '/Total_LBAs_Written/ {lba=$10} END {if(lba) printf "%.1f", lba*512/1e12}')
    [[ -z "$tbw" ]] && tbw=$(smartctl -A "$dev" 2>/dev/null | grep -i "Data Units Written" | awk '{print $NF}' | tr -d ',')
    [[ -z "$tbw" ]] && tbw="null"

    reallocated=$(echo "$smart_attrs" | awk '/Reallocated_Sector_Ct/ {print $10}')
    [[ -z "$reallocated" || ! "$reallocated" =~ ^[0-9]+$ ]] && reallocated="null"

    case "${smart_health^^}" in
      PASSED|OK) disk_status="ok" ;;
      FAILED*)   disk_status="error" ;;
      *)         disk_status="warning" ;;
    esac
    # NVMe trabaja normalmente a 60-70 °C; SATA/HDD más frescos
    if [[ "$dev_type" == "NVMe" ]]; then t_warn=70; t_err=80; else t_warn=55; t_err=65; fi
    if [[ "$temp_c" != "null" && "$temp_c" -gt $t_err ]] 2>/dev/null; then disk_status="error"; fi
    if [[ "$temp_c" != "null" && "$temp_c" -gt $t_warn ]] 2>/dev/null && [[ "$disk_status" == "ok" ]]; then disk_status="warning"; fi
    if [[ "$reallocated" != "null" && "$reallocated" -gt 0 ]] 2>/dev/null && [[ "$disk_status" == "ok" ]]; then disk_status="warning"; fi
    if [[ "$pct_used" != "null" && "$pct_used" -gt 80 ]] 2>/dev/null; then
      [[ "$pct_used" -gt 90 ]] 2>/dev/null && disk_status="error" || disk_status="warning"
    fi
    [[ "$disk_status" == "error" || "$disk_status" == "warning" ]] && STATUS="warning"

    item=$(jq -n \
      --arg dev "$dev" \
      --arg type "$dev_type" \
      --arg model "$dev_model" \
      --arg serial "$dev_serial" \
      --arg capacity "$dev_capacity" \
      --arg smart_health "$smart_health" \
      --arg status "$disk_status" \
      --argjson temp "${temp_c:-null}" \
      --argjson poh "${poh:-null}" \
      --argjson pct_used "${pct_used:-null}" \
      --argjson tbw "${tbw:-null}" \
      --argjson reallocated "${reallocated:-null}" \
      '{
        dev: $dev,
        type: $type,
        model: $model,
        serial: $serial,
        capacity: $capacity,
        smart_health: $smart_health,
        status: $status,
        temp_c: $temp,
        power_on_hours: $poh,
        pct_used: $pct_used,
        tbw: $tbw,
        reallocated_sectors: $reallocated
      }')
    smart_arr+=("$item")
  done
  if [ ${#smart_arr[@]} -gt 0 ]; then
    DISK_SMART_JSON=$(printf '%s\n' "${smart_arr[@]}" | jq -s '.')
  fi
fi

# ---------- DB checks ----------
check_db() {
  local host="$1" port="$2" engine="$3"
  local t0 t1
  t0=$(date +%s%3N)
  case "${engine,,}" in
    postgresql|postgres)
      if command -v pg_isready >/dev/null 2>&1; then
        pg_isready -h "$host" -p "$port" -t 3 >/dev/null 2>&1; local rc=$?
      else
        nc -z -w3 "$host" "$port" >/dev/null 2>&1; local rc=$?
      fi ;;
    mysql|mariadb)
      if command -v mysqladmin >/dev/null 2>&1; then
        mysqladmin ping -h "$host" -P "$port" --connect-timeout=3 >/dev/null 2>&1; local rc=$?
      else
        nc -z -w3 "$host" "$port" >/dev/null 2>&1; local rc=$?
      fi ;;
    redis)
      if command -v redis-cli >/dev/null 2>&1; then
        redis-cli -h "$host" -p "$port" --no-auth-warning PING >/dev/null 2>&1; local rc=$?
      else
        nc -z -w3 "$host" "$port" >/dev/null 2>&1; local rc=$?
      fi ;;
    *)
      nc -z -w3 "$host" "$port" >/dev/null 2>&1; local rc=$? ;;
  esac
  t1=$(date +%s%3N)
  echo "$rc $((t1 - t0))"
}

for i in $(seq 1 10); do
  db_secret_var="DB_${i}_INGEST_SECRET"
  db_secret="${!db_secret_var:-}"
  [[ -z "$db_secret" ]] && break

  db_service_id_var="DB_${i}_SERVICE_ID"
  db_service_id="${!db_service_id_var:-}"
  [[ -z "$db_service_id" ]] && { log "✗ db-check [DB $i] → falta DB_${i}_SERVICE_ID"; continue; }

  db_name_var="DB_${i}_NAME";  db_name="${!db_name_var:-DB $i}"
  db_host_var="DB_${i}_HOST";  db_host="${!db_host_var:-localhost}"
  db_port_var="DB_${i}_PORT";  db_port="${!db_port_var:-5432}"
  db_type_var="DB_${i}_TYPE";  db_type="${!db_type_var:-PostgreSQL}"

  result=$(check_db "$db_host" "$db_port" "$db_type")
  db_rc=$(echo "$result" | awk '{print $1}')
  db_latency=$(echo "$result" | awk '{print $2}')

  if [[ "$db_rc" == "0" ]]; then
    db_status="ok"
    db_message="Conectividad OK | ${db_name} (${db_host}:${db_port}) | ${db_latency}ms"
  else
    db_status="error"
    db_message="Sin conexión | ${db_name} (${db_host}:${db_port})"
  fi

  DB_PAYLOAD=$(jq -n \
    --arg service_id "$db_service_id" \
    --arg source "db-check" \
    --arg status "$db_status" \
    --arg message "$db_message" \
    --arg db_name "$db_name" \
    --arg db_host "$db_host" \
    --argjson db_port "$db_port" \
    --arg db_type "$db_type" \
    --argjson latency "$db_latency" \
    --arg script_version "$SCRIPT_VERSION" \
    '{
      service_id: $service_id,
      source: $source,
      status: $status,
      message: $message,
      payload: {
        db_name: $db_name,
        db_host: $db_host,
        db_port: $db_port,
        db_type: $db_type,
        latency_ms: $latency,
        script_version: $script_version
      }
    }')

  DB_HTTP=$(curl -s -o /dev/null -w "%{http_code}" \
    -X POST "$HEARTBEAT_URL" \
    -H "Content-Type: application/json" \
    -H "apikey: $SUPABASE_ANON_KEY" \
    -H "Authorization: Bearer $SUPABASE_ANON_KEY" \
    -H "X-Ingest-Secret: $db_secret" \
    -d "$DB_PAYLOAD")

  if [[ "$DB_HTTP" == "200" || "$DB_HTTP" == "201" ]]; then
    log "✓ db-check [${db_name}] → $db_status | $db_message"
  else
    log "✗ db-check [${db_name}] → HTTP $DB_HTTP"
  fi
done

# ---------- Actualizaciones del SO (solo lectura, no instala nada) ----------
# Usa la lista de paquetes que el sistema ya refresca solo (apt-daily / dnf-makecache);
# no corre apt update. El cache local solo guarda desde cuándo hay pendientes.
OS_UPDATES_JSON="null"
if [[ "${CHECK_OS_UPDATES:-true}" != "false" ]]; then
  OSU_CACHE="${SCRIPT_DIR}/os-updates-cache.json"
  osu_pending=""; osu_security=0; osu_reboot=false; osu_reboot_since=""; osu_last=""
  if command -v apt >/dev/null 2>&1; then
    osu_list=$(apt list --upgradable 2>/dev/null | grep -v '^Listing' || true)
    osu_pending=$(grep -c . <<< "$osu_list" || true)
    osu_security=$(grep -c -- '-security' <<< "$osu_list" || true)
    if [[ -f /var/run/reboot-required ]]; then
      osu_reboot=true
      osu_reboot_since=$(date -u -r /var/run/reboot-required +%Y-%m-%dT%H:%M:%SZ)
    fi
    osu_last=$( { zgrep -h '^End-Date:' /var/log/apt/history.log* 2>/dev/null || true; } \
      | awk '{print $2}' | sort | tail -1)
  elif command -v dnf >/dev/null 2>&1; then
    osu_pending=$(dnf -q check-update 2>/dev/null | grep -cE '^[[:alnum:]]' || true)
    osu_security=$(dnf -q updateinfo list --security --available 2>/dev/null | grep -c . || true)
    if command -v needs-restarting >/dev/null 2>&1 && ! needs-restarting -r >/dev/null 2>&1; then
      osu_reboot=true
    fi
    osu_last=$(rpm -qa --last 2>/dev/null | head -1 | awk '{$1=""; print}' | xargs -I{} date -d "{}" +%Y-%m-%d 2>/dev/null || true)
  fi

  [[ -z "$osu_pending" ]] && log "⚠ os-updates: ni apt ni dnf disponibles"
  if [[ -n "$osu_pending" ]]; then
    now_iso=$(date -u +%Y-%m-%dT%H:%M:%SZ)
    prev_sec_since=$(jq -r '.security_since // empty' "$OSU_CACHE" 2>/dev/null || true)
    prev_rb_since=$(jq -r '.reboot_since // empty' "$OSU_CACHE" 2>/dev/null || true)
    osu_security_since=""
    (( osu_security > 0 )) && osu_security_since="${prev_sec_since:-$now_iso}"
    if [[ "$osu_reboot" == "true" && -z "$osu_reboot_since" ]]; then
      osu_reboot_since="${prev_rb_since:-$now_iso}"
    fi

    OS_UPDATES_JSON=$(jq -n \
      --argjson pending "$osu_pending" --argjson security "$osu_security" \
      --argjson reboot "$osu_reboot" --arg reboot_since "$osu_reboot_since" \
      --arg security_since "$osu_security_since" --arg last "$osu_last" --arg checked "$now_iso" \
      '{pending: $pending, security: $security, reboot_required: $reboot,
        reboot_since: (if $reboot_since == "" then null else $reboot_since end),
        security_since: (if $security_since == "" then null else $security_since end),
        last_installed_at: (if $last == "" then null else $last end),
        checked_at: $checked}')
    echo "$OS_UPDATES_JSON" > "$OSU_CACHE" 2>/dev/null || true
    log "✓ os-updates → ${osu_pending} pendientes (${osu_security} de seguridad) | reinicio: ${osu_reboot} | último: ${osu_last:-?}"

    days_since() { echo $(( ( $(date +%s) - $(date -d "$1" +%s) ) / 86400 )); }
    if [[ -n "$osu_security_since" ]] && (( $(days_since "$osu_security_since") >= 14 )); then
      [ "$STATUS" = "success" ] && STATUS="warning"
      ISSUES="${ISSUES}${osu_security} parches de seguridad pendientes|"
    fi
    if [[ "$osu_reboot" == "true" ]] && (( $(days_since "$osu_reboot_since") >= 7 )); then
      [ "$STATUS" = "success" ] && STATUS="warning"
      ISSUES="${ISSUES}Reinicio pendiente hace $(days_since "$osu_reboot_since") días|"
    fi
  fi
fi

ISSUES=$(printf '%s' "$ISSUES" | sed -E 's/[[:space:]]*\|[[:space:]]*$//; s/[[:space:]]*\|[[:space:]]*/ · /g; s/^[[:space:]]+//')
[ -z "$ISSUES" ] && ISSUES="Normal"

# ---------- Payload ----------
PAYLOAD=$(jq -n \
  --arg service_id "$SERVICE_ID" \
  --arg source "system-health" \
  --arg status "$STATUS" \
  --arg message "$MESSAGE" \
  --argjson cpu_pct "$CPU_PCT" \
  --argjson load_avg "$LOAD1" \
  --argjson ram_pct "$RAM_PCT" \
  --argjson disk_pct "$DISK_PCT" \
  --argjson disk_free_gb "$DISK_FREE_GB" \
  --arg uptime_str "$UPTIME_STR" \
  --arg boot_time "$BOOT_TIME" \
  --argjson uptime_secs "$UPTIME_SECS" \
  --arg issues "$ISSUES" \
  --argjson os_updates "$OS_UPDATES_JSON" \
  --argjson smb_count "$SMB_SESSION_COUNT" \
  --argjson smb_sessions "$SMB_SESSIONS_JSON" \
  --argjson disk_mounts "$DISK_MOUNTS_JSON" \
  --argjson docker "$DOCKER_JSON" \
  --argjson ports "$PORT_CHECKS_JSON" \
  --argjson smart "$DISK_SMART_JSON" \
  --argjson tailscale "$TAILSCALE_JSON" \
  --arg public_ip "$PUBLIC_IP" \
  --arg local_ip "$LOCAL_IP" \
  --argjson local_ips "$LOCAL_IPS_JSON" \
  --arg hostname "$(hostname 2>/dev/null || cat /etc/hostname 2>/dev/null)" \
  --arg cpu_model "$CPU_MODEL" \
  --argjson cpu_cores "$CPU_CORES" \
  --argjson ram_total_gb "$RAM_TOTAL_GB" \
  --argjson hardware "$HARDWARE_JSON" \
  --arg os_name "$OS_NAME" \
  --arg script_version "$SCRIPT_VERSION" \
  '{
    service_id: $service_id,
    source: $source,
    status: $status,
    message: $message,
    payload: {
      cpu_pct: $cpu_pct,
      load_avg: $load_avg,
      ram_pct: $ram_pct,
      disk_pct: $disk_pct,
      disk_free_gb: $disk_free_gb,
      uptime_str: $uptime_str,
      uptime_seconds: $uptime_secs,
      boot_time: (if $boot_time == "" then null else $boot_time end),
      issues: $issues,
      os_updates: $os_updates,
      smb_session_count: $smb_count,
      smb_sessions: $smb_sessions,
      disk_mounts: $disk_mounts,
      docker_containers: $docker,
      port_checks: $ports,
      disk_smart: $smart,
      tailscale: $tailscale,
      public_ip: (if $public_ip == "" then null else $public_ip end),
      local_ip: (if $local_ip == "" then null else $local_ip end),
      local_ips: $local_ips,
      hostname: (if $hostname == "" then null else $hostname end),
      script_name: "system-health.sh",
      cpu_model: (if $cpu_model == "" then null else $cpu_model end),
      cpu_cores: $cpu_cores,
      ram_total_gb: $ram_total_gb,
      hardware: $hardware,
      os_name: (if $os_name == "" then null else $os_name end),
      script_version: $script_version
    }
  }')

# ---------- Enviar ----------
HTTP_CODE=$(curl -s -o /dev/null -w "%{http_code}" \
  --retry 3 --retry-delay 5 --retry-connrefused \
  -X POST "$HEARTBEAT_URL" \
  -H "Content-Type: application/json" \
  -H "apikey: $SUPABASE_ANON_KEY" \
  -H "Authorization: Bearer $SUPABASE_ANON_KEY" \
  -H "X-Ingest-Secret: $INGEST_SECRET" \
  -d "$PAYLOAD")

if [[ "$HTTP_CODE" == "200" || "$HTTP_CODE" == "201" ]]; then
  log "✓ system-health → $STATUS | $MESSAGE"
  notify_kuma "up" "system-health OK | $MESSAGE"
else
  log "✗ system-health → HTTP $HTTP_CODE"
  notify_kuma "down" "system-health error HTTP $HTTP_CODE"
  exit 1
fi

# ---------- Qué publica este servidor ----------
# Dominios de Nginx Proxy Manager, Tailscale Serve/Funnel y túneles de Cloudflare, para el inventario del portal
# interno (Red → Publicado). Va aparte del reporte de salud. PUBLISHED_REPORT=0 en el .env lo desactiva.
# Contenedores por nombre o por la imagen con que se crearon: si la imagen se actualizó y el contenedor no,
# "docker ps" muestra un código en lugar del nombre de la imagen.
docker_find() {
  local ids; ids=$(timeout 20 docker ps -q 2>/dev/null); [[ -z "$ids" ]] && return 0
  # shellcheck disable=SC2086
  timeout 20 docker inspect -f '{{.Name}} {{.Config.Image}}' $ids 2>/dev/null | sed 's#^/##' | grep -iE "$1" | awk '{print $1}'
}
pub_npm() {   # dominio, esquema, destino, ¿restringido? (un archivo por host; el primer set de cada uno es el destino)
  local c
  while read -r c; do
    [[ -z "$c" ]] && continue
    timeout 20 docker exec "$c" sh -c 'cat /data/nginx/proxy_host/*.conf 2>/dev/null' </dev/null 2>/dev/null
  done < <(docker_find 'nginx-proxy-manager|npm|nginxpm') | tr -d '\r"' | awk '
    function flush(  n,d,i) { if (h != "") { n = split(names, d, " "); for (i = 1; i <= n; i++) print d[i] "\t" (ssl ? "https" : "http") "\t" e "://" h ":" p "\t" lim } h=e=p=names=""; ssl=lim=0 }
    /^[ \t]*server[ \t]*\{/ { flush() }
    { sub(/;.*/, "") }
    /^[ \t]*set[ \t]+\$forward_scheme/ { if (e == "") e = $3 }
    /^[ \t]*set[ \t]+\$server[ \t]/ { if (h == "") h = $3 }
    /^[ \t]*set[ \t]+\$port/ { if (p == "") p = $3 }
    /^[ \t]*listen[ \t].*ssl/ { ssl = 1 }
    /^[ \t]*(auth_basic[ \t]|deny[ \t]+all)/ { if ($2 != "off") lim = 1 }
    /^[ \t]*server_name[ \t]/ { sub(/^[ \t]*server_name[ \t]+/, ""); names = $0 }
    END { flush() }' | jq -Rnc '[inputs | split("\t") | select(length == 4)
      | {source: "npm", address: .[0], scheme: .[1], target: .[2], public: true, restricted: (.[3] == "1")}]'
}
pub_tailscale() {
  local raw=""
  if command -v tailscale >/dev/null 2>&1; then raw=$(timeout 10 tailscale serve status --json 2>/dev/null || true)
  elif [[ -n "${ts_ctr:-}" ]]; then raw=$(timeout 10 docker exec "$ts_ctr" tailscale serve status --json </dev/null 2>/dev/null || true); fi
  [[ -z "$raw" ]] && raw='{}'
  jq -c --arg self "${ts_ip_self:-}" '
    (.AllowFunnel // {}) as $f
    | [ (.Web // {} | to_entries[] | .key as $k | (.value.Handlers // {} | to_entries[])
          | {source: (if $f[$k] then "tailscale-funnel" else "tailscale-serve" end),
             address: (($k | sub(":443$"; "")) + (if .key == "/" then "" else .key end)), scheme: "https",
             target: (.value.Proxy // .value.Path // "texto"), public: ($f[$k] == true), restricted: false}),
        (.TCP // {} | to_entries[] | select(.value.TCPForward)
          | {source: "tailscale-serve", address: ($self + ":" + .key), scheme: "tcp", target: .value.TCPForward, public: false, restricted: false}) ]' <<<"$raw"
}
pub_cloudflared() {
  local ctr logs cfg f found=0
  command -v docker >/dev/null 2>&1 && ctr=$(docker_find 'cloudflared' | head -1)
  if [[ -n "${ctr:-}" ]]; then found=1; logs=$(timeout 20 docker logs "$ctr" 2>&1 | grep 'Updated to new configuration' | tail -1)
  elif pgrep -x cloudflared >/dev/null 2>&1; then found=1; logs=$(timeout 20 journalctl -u cloudflared --no-pager -o cat 2>/dev/null | grep 'Updated to new configuration' | tail -1); fi
  (( found )) || { echo '[]'; return; }
  # Túnel administrado desde el panel de Cloudflare: los dominios solo figuran en su log
  cfg=$(sed -nE 's/.*config="(.*)" version=.*/\1/p' <<<"${logs:-}" | sed 's/\\"/"/g' | jq -c '[.ingress[]? | select(.hostname) | [.hostname, .service]]' 2>/dev/null)
  if [[ -z "$cfg" || "$cfg" == "[]" ]]; then
    for f in /etc/cloudflared/config.yml /root/.cloudflared/config.yml; do
      [[ -r "$f" ]] || continue
      cfg=$(awk '{gsub(/["\047\r]/, "")} /^[ -]*hostname:/{h=$NF} /^[ -]*service:/{ if (h != "") print h "\t" $NF; h="" }' "$f" | jq -Rnc '[inputs | split("\t")]'); break
    done
  fi
  [[ -z "$cfg" || "$cfg" == "[]" ]] && cfg='[["túnel de cloudflare (dominio no visible)", null]]'
  jq -c 'map({source: "cloudflared", address: .[0], scheme: "https", target: .[1], public: true, restricted: false})' <<<"$cfg"
}
if [[ "${PUBLISHED_REPORT:-1}" != "0" ]]; then
  ts_ip_self=$(jq -r '.self.ip // empty' <<<"$TAILSCALE_JSON" 2>/dev/null)
  PUBLISHED_JSON=$( { command -v docker >/dev/null 2>&1 && pub_npm; pub_tailscale; pub_cloudflared; } 2>/dev/null | jq -sc 'map(select(type == "array")) | add // []' 2>/dev/null)
  if [[ -n "$PUBLISHED_JSON" && "$PUBLISHED_JSON" != "[]" ]]; then
    pub_code=$(jq -nc --arg id "$SERVICE_ID" --argjson items "$PUBLISHED_JSON" '{service_id: $id, items: $items}' | curl -s -o /dev/null -w "%{http_code}" --max-time 30 \
      -X POST "${SUPABASE_URL}/functions/v1/ingest-published" \
      -H "Content-Type: application/json" -H "apikey: $SUPABASE_ANON_KEY" -H "Authorization: Bearer $SUPABASE_ANON_KEY" \
      -H "X-Ingest-Secret: $INGEST_SECRET" -d @-)
    if [[ "$pub_code" == "201" ]]; then log "✓ publicado → $(jq length <<<"$PUBLISHED_JSON") direcciones"; else log "✗ publicado → HTTP $pub_code"; fi
  fi
fi

# ---------- Restos del agente de monitoreo viejo ----------
# Busca monitor-agent (portal anterior: bajaba comandos y los ejecutaba como root) en procesos, cron, systemd y
# carpetas. Solo avisa al portal interno dónde está: no detiene ni borra nada.
legacy_find() {
  local n f
  n=$(pgrep -fc 'monitor-agent[a-z-]*\.sh' 2>/dev/null)
  [[ "${n:-0}" -gt 0 ]] && echo "proceso: $n corriendo"
  # Solo el archivo, no la línea: puede traer claves
  grep -lsE '^[^#]*monitor-agent' /etc/crontab /etc/cron.d/* /etc/cron.hourly/* /etc/cron.daily/* /var/spool/cron/crontabs/* /var/spool/cron/root \
    /var/lib/openmediavault/cron.d/* /etc/rc.local 2>/dev/null | sed 's/^/cron: /'
  grep -lsE '^[^#]*monitor-agent' /etc/systemd/system/*.service 2>/dev/null | while read -r f; do
    echo "servicio: $(basename "$f") ($(systemctl is-active "$(basename "$f")" 2>/dev/null))"
  done
  timeout 20 find /opt /root /home /srv /usr/local -xdev -maxdepth 4 -type f -name 'monitor-agent*.sh' 2>/dev/null | head -10 | sed 's/^/archivo: /'
}
legacy_json=$(legacy_find | jq -Rnc '[inputs | select(length > 0)]' 2>/dev/null)
if [[ -n "$legacy_json" ]]; then
  leg_code=$(jq -nc --arg id "$SERVICE_ID" --argjson l "$legacy_json" '{service_id: $id, items: [], legacy: $l}' | curl -s -o /dev/null -w "%{http_code}" --max-time 30 \
    -X POST "${SUPABASE_URL}/functions/v1/ingest-published" \
    -H "Content-Type: application/json" -H "apikey: $SUPABASE_ANON_KEY" -H "Authorization: Bearer $SUPABASE_ANON_KEY" \
    -H "X-Ingest-Secret: $INGEST_SECRET" -d @-)
  log "agente viejo: $(jq -r 'if length == 0 then "no hay" else join(" | ") end' <<<"$legacy_json") (HTTP $leg_code)"
fi

# ---------- Servicios extra en este mismo host ----------
# Cada EXTRA_n del .env recibe una copia del heartbeat de hardware.
for i in $(seq 1 10); do
  extra_id_var="EXTRA_${i}_SERVICE_ID";        extra_id="${!extra_id_var:-}"
  extra_secret_var="EXTRA_${i}_INGEST_SECRET"; extra_secret="${!extra_secret_var:-}"
  [[ -z "$extra_id" || -z "$extra_secret" ]] && break
  extra_name_var="EXTRA_${i}_NAME";            extra_name="${!extra_name_var:-$extra_id}"

  extra_code=$(curl -s -o /dev/null -w "%{http_code}" \
    --retry 3 --retry-delay 5 --retry-connrefused \
    -X POST "$HEARTBEAT_URL" \
    -H "Content-Type: application/json" \
    -H "apikey: $SUPABASE_ANON_KEY" \
    -H "Authorization: Bearer $SUPABASE_ANON_KEY" \
    -H "X-Ingest-Secret: $extra_secret" \
    -d "$(jq --arg id "$extra_id" '.service_id = $id' <<< "$PAYLOAD")")
  if [[ "$extra_code" == "200" || "$extra_code" == "201" ]]; then
    log "✓ system-health [${extra_name}] → $STATUS"
  else
    log "✗ system-health [${extra_name}] → HTTP $extra_code"
  fi
done


# ---------- Red de seguridad del actualizador ----------
# Si update-scripts.sh no corrió en 3 días (cron borrado o que falla) o no está, lo baja y lo
# lanza en segundo plano en esta misma carpeta. Su log se actualiza al correr: no se repite.
UPD="$SCRIPT_DIR/update-scripts.sh"; UPD_LOG="$SCRIPT_DIR/update-scripts.log"
if [[ ! -f "$UPD_LOG" ]] || [[ -n "$(find "$UPD_LOG" -mtime +3 2>/dev/null)" ]]; then
  if [[ ! -f "$UPD" ]]; then
    if curl -fsSL --retry 2 -o "$UPD.tmp" "https://raw.githubusercontent.com/mathcenas/service-catalog/main/scripts/linux/update-scripts.sh" && [[ -s "$UPD.tmp" ]]; then
      mv "$UPD.tmp" "$UPD"; chmod +x "$UPD"; log "update-scripts.sh no estaba: descargado de GitHub"
    else
      rm -f "$UPD.tmp"
    fi
  fi
  if [[ -f "$UPD" ]]; then
    INSTALL_DIR="$SCRIPT_DIR" nohup bash "$UPD" >/dev/null 2>&1 &
    log "update-scripts no corre hace más de 3 días: lanzado en segundo plano"
  fi
fi
