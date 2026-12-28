# arreglar-config.ps1 - Saca saltos de linea y espacios que quedaron dentro de las claves de config.ps1
# (error "El valor especificado tiene caracteres CRLF no validos" al reportar). No muestra las claves.
# Deja el archivo anterior como config.ps1.antes y al final corre system-health.
# Uso, como administrador:
#   [Net.ServicePointManager]::SecurityProtocol=3072; irm <url de este archivo> | iex
& {
$cfg = 'C:\Scripts\config.ps1'
$t = [IO.File]::ReadAllText($cfg)
function Estado($n) { $v = & { . $cfg; Get-Variable $n -ValueOnly }; "{0}: {1} caracteres, con salto de linea o espacio: {2}" -f $n, "$v".Length, ("$v" -match '\s') }
"--- Antes"; Estado ANON_KEY; Estado INGEST_SECRET; Estado SERVICE_ID
$nuevo = [regex]::Replace($t, '(?m)^(\s*\$(?:ANON_KEY|INGEST_SECRET|SERVICE_ID)\s*=\s*)(["''])([^"'']*)\2', { param($m) $m.Groups[1].Value + '"' + ($m.Groups[3].Value -replace '\s','') + '"' })
if ($nuevo -ne $t) {
  Copy-Item $cfg "$cfg.antes" -Force
  [IO.File]::WriteAllText($cfg, $nuevo, (New-Object Text.UTF8Encoding $true))
  "--- Despues"; Estado ANON_KEY; Estado INGEST_SECRET; Estado SERVICE_ID
} else { "Nada para corregir en esas lineas" }
}
powershell -NoProfile -ExecutionPolicy Bypass -File C:\Scripts\system-health.ps1
