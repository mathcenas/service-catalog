// Planes por pasos (sin React). Se guardan como nota interna (critical_notes, kind = 'plan') en texto:
//
//   Texto de introducción
//   ## Etapa
//   - [ ] Paso pendiente          - [x] Paso hecho
//     Detalle del paso
//   ```MK3011
//   /comando para pegar en ese equipo
//   ```

export type Block = { type: 'text'; text: string } | { type: 'code'; where: string; text: string };
export type Step = { line: number; done: boolean; title: string; blocks: Block[] };
export type Stage = { title: string; intro: Block[]; steps: Step[] };

const STEP = /^\s*- \[([ xX])\]\s+(.*)$/;

export function parsePlan(body: string): Stage[] {
  const stages: Stage[] = [{ title: '', intro: [], steps: [] }];
  let code: { where: string; lines: string[] } | null = null;
  const target = () => { const s = stages[stages.length - 1]; return s.steps.length ? s.steps[s.steps.length - 1].blocks : s.intro; };
  const closeCode = () => { if (code) target().push({ type: 'code', where: code.where, text: code.lines.join('\n') }); code = null; };
  body.split(/\r?\n/).forEach((raw, line) => {
    const fence = raw.trim().match(/^```(.*)$/);
    if (fence) { if (code) closeCode(); else code = { where: fence[1].trim(), lines: [] }; return; }
    if (code) { code.lines.push(raw); return; }
    const step = raw.match(STEP);
    if (step) { stages[stages.length - 1].steps.push({ line, done: step[1] !== ' ', title: step[2].trim(), blocks: [] }); return; }
    if (/^##\s+/.test(raw)) { stages.push({ title: raw.replace(/^##\s+/, '').trim(), intro: [], steps: [] }); return; }
    const text = raw.trim();
    if (!text) return;
    const blocks = target(), last = blocks[blocks.length - 1];
    if (last?.type === 'text') last.text += `\n${text}`; else blocks.push({ type: 'text', text });
  });
  closeCode();
  return stages.filter(s => s.title || s.intro.length || s.steps.length);
}

export function planProgress(body: string): { done: number; total: number; next: string | null } {
  const steps = parsePlan(body).flatMap(s => s.steps);
  return { done: steps.filter(s => s.done).length, total: steps.length, next: steps.find(s => !s.done)?.title ?? null };
}

/** El texto con ese paso tildado o destildado. No toca nada más. */
export function toggleStep(body: string, line: number): string {
  const lines = body.split('\n');
  if (!STEP.test(lines[line] ?? '')) return body;
  lines[line] = lines[line].replace(/\[([ xX])\]/, (_, c) => (c === ' ' ? '[x]' : '[ ]'));
  return lines.join('\n');
}

export const PLAN_TEMPLATE = `Qué se hace y por qué.

## Antes
- [ ] Primer paso
  Detalle.
\`\`\`Equipo
comando para pegar
\`\`\`

## El día
- [ ] Segundo paso

## Volver atrás
- [ ] Cómo se deshace
`;
