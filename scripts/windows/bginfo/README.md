# BgInfo: fondo de pantalla con los datos del equipo

- **PCs:** `device-report.ps1` (2.2.0+) baja BgInfo de live.sysinternals.com y aplica `cenas.bgi` (esta carpeta)
  en cada corrida, con el usuario.
- **Servidores:** `system-health.ps1` (1.19.0+) corre como SYSTEM: deja BgInfo en `C:\ProgramData\CenasIT\bginfo` y
  un acceso directo en el Inicio de todos los usuarios, que lo aplica en cada inicio de sesión (consola o RDP).

Si `cenas.bgi` no existe todavía, ninguno de los dos hace nada.

## Armar `cenas.bgi` (una sola vez)

1. Bajar BgInfo de https://live.sysinternals.com/Bginfo64.exe y abrirlo (cortar la cuenta regresiva).
2. Borrar todo el texto y dejar solo esto (los campos entre `<>` se insertan con la lista de la derecha):

   ```
   Equipo:   <Nombre completo>
   Usuario:  <User Name>
   IP:       <IP Address>
   Soporte Cenas IT: (teléfono / mail de soporte)
   ```

   `<Nombre completo>` es un campo propio, porque `<Host Name>` corta en 15 caracteres:
   **Custom… → New… → nombre "Nombre completo" → WMI Query →**
   `SELECT DNSHostName FROM Win32_ComputerSystem`

3. **Position…** → abajo a la derecha. **Background…** → "Copy user's wallpaper settings" (respeta el fondo
   que tiene cada usuario). Letra chica (9–10 pt), color claro con sombra.
4. **File → Save As…** → `cenas.bgi`, subirlo a esta carpeta y hacer merge a main.

Un cliente puede tener su propio `.bgi`: subirlo con otro nombre y poner la URL en `$BGINFO_CONFIG_URL`
del `device-report.config.ps1` (PCs) o del `config.ps1` (servidores) de ese cliente. `$BGINFO = $false` lo apaga.
