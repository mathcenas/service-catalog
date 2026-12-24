# Etiquetas de Tailscale

Regla única para todos los clientes. La política con los clientes reales no va en este repositorio (es público): se guarda en la consola de Tailscale.

| Etiqueta | Para qué equipo |
|---|---|
| `tag:<cliente>-srv` | Servidores que están en lo del cliente |
| `tag:<cliente>-nube` | VPS del cliente donde se guardan los respaldos |
| sin etiqueta | Notebooks y celulares: entran con el usuario de la persona |

`<cliente>` va en minúscula, sin espacios ni tildes, y no se cambia más.

## Quién llega a quién

- Los administradores de la red (Cenas IT) llegan a todo.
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

// tests: si no se cumple, Tailscale no deja guardar
{ "src": "tag:cliente-srv", "accept": ["tag:cliente-nube:9000"], "deny": ["tag:cliente-nube:22", "tag:otro-nube:9000", "tag:otro-srv:3389"] },
```

Después, en Machines: etiquetar el equipo **y** desactivar el vencimiento de la clave. Etiquetar un equipo que ya estaba en la red no cambia su vencimiento.

## Cuidados

- Con la regla inicial "todos con todos" puesta, las etiquetas no limitan nada: hay que sacarla.
- Un acceso extra (otro puerto, una persona del cliente) se agrega como un `grant` aparte con un comentario que diga para qué es.
- Un equipo etiquetado deja de pertenecer al usuario que lo conectó: no etiquetar notebooks.
