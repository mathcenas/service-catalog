// Quién llama a una función que manda mails o devuelve datos de clientes:
//   - el cron: manda X-Cron-Secret (en Vault; se valida en la base con check_cron_secret, el valor nunca sale de ahí)
//   - un usuario del portal: su JWT de sesión (la función lo limita a sus clientes)
// La anon key sola ya no alcanza (con ella cualquiera podía pedir el informe de un cliente o mandárselo).

// deno-lint-ignore no-explicit-any
export async function callerAuth(supabase: any, req: Request): Promise<{ ok: boolean; cron: boolean; userId: string | null }> {
  const cronSecret = req.headers.get("X-Cron-Secret");
  if (cronSecret) {
    const { data } = await supabase.rpc("check_cron_secret", { s: cronSecret });
    if (data === true) return { ok: true, cron: true, userId: null };
  }
  const auth = req.headers.get("Authorization");
  if (auth?.startsWith("Bearer ")) {
    const { data } = await supabase.auth.getUser(auth.slice(7));
    if (data?.user) return { ok: true, cron: false, userId: data.user.id };
  }
  return { ok: false, cron: false, userId: null };
}
