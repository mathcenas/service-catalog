# Etiquetas de Tailscale

Regla única para todos los clientes. La política con los clientes reales no va en este repositorio (es público): se guarda en la consola de Tailscale.

| Etiqueta | Para qué equipo |
|---|---|
| `tag:<cliente>-srv` | Servidores que están en lo del cliente |
| `tag:<cliente>-nube` | VPS del cliente donde se guardan los respaldos |
| sin etiqueta | Notebooks y celulares: entran con el usuario de la persona |

`<cliente>` va en minúscula, sin espacios ni tildes, y no se cambia más.

## Quién llega a quién

- Cenas IT (`group:cenas`, los usuarios de sus técnicos) llega a todos los equipos etiquetados, solo por estos puertos TCP más ping:
  - A todos: 22, 80, 81, 443, 8080, 8081, 8443, 9000, 9001 y 9443.
  - A los `-srv` (Windows), además: 389, 445, 3389 (también UDP) y 5900.
- `-srv` llega solo a la `-nube` de su mismo cliente, por el puerto del respaldo (RustFS: 9000) y ping (lo usa `kopia-report`).
- `-nube` no inicia conexiones hacia nadie.
- Nadie llega a equipos de otro cliente.

## Cliente nuevo

Agregar en la política (Access controls):

```jsonc
// tagOwners
"tag:cliente-srv":  ["autogroup:owner", "autogroup:admin"],
"tag:cliente-nube": ["autogroup:owner", "autogroup:admin"],

// grants
{ "src": ["tag:cliente-srv"], "dst": ["tag:cliente-nube"], "ip": ["tcp:9000", "icmp:*"] },

// Sumar las dos etiquetas al "dst" de las reglas de group:cenas (la de Windows, solo -srv)

// tests: si no se cumple, Tailscale no deja guardar
{ "src": "tag:cliente-srv", "accept": ["tag:cliente-nube:9000"], "deny": ["tag:cliente-nube:22", "tag:otro-nube:9000", "tag:otro-srv:3389"] },
```

Después, en Machines: etiquetar el equipo **y** desactivar el vencimiento de la clave. Etiquetar un equipo que ya estaba en la red no cambia su vencimiento.

## Una persona del cliente que entra por Escritorio remoto

Su notebook y su celular van sin etiqueta. Se la agrega a un grupo y el grupo llega solo a RDP:

```jsonc
// groups
"group:cliente-remoto": ["persona@ejemplo.com"],

// grants
{ "src": ["group:cliente-remoto"], "dst": ["tag:cliente-srv"], "ip": ["tcp:3389", "udp:3389"] },
```

Conviene que la persona sea *Member* de la red: un Admin u Owner puede cambiar la política.

## Cuidados

- Con la regla inicial "todos con todos" puesta, las etiquetas no limitan nada: hay que sacarla.
- Un acceso extra (otro puerto, una persona del cliente) se agrega como un `grant` aparte con un comentario que diga para qué es.
- Un equipo etiquetado deja de pertenecer al usuario que lo conectó: no etiquetar notebooks.
