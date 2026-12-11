// Avisos do painel da agência (ex.: briefing novo) repassados no WhatsApp para os números de config.notify.
// O bot pergunta ao painel de tempos em tempos (GET /api/notices), então o servidor dele não precisa abrir porta.
import fs from 'node:fs';

export function watchPanelNotices({ url, token, cursorFile, notify, isReady, log, everyMs = 60_000, fetchImpl = fetch }) {
  let after = null;
  try {
    const saved = Number(fs.readFileSync(cursorFile, 'utf8').trim());
    if (Number.isInteger(saved) && saved >= 0) after = saved;
  } catch {
    /* primeira vez: começa do aviso mais recente, sem reenviar o histórico */
  }
  const save = () => fs.writeFileSync(cursorFile, String(after));
  let busy = false;

  async function tick() {
    if (busy || !isReady()) return;
    busy = true;
    try {
      const u = new URL('/api/notices', url);
      if (after !== null) u.searchParams.set('after', String(after));
      const r = await fetchImpl(u, { headers: { authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(20_000) });
      if (!r.ok) throw new Error(`painel respondeu HTTP ${r.status}`);
      const j = await r.json();
      if (after === null) {
        after = Number(j.latest) || 0;
        save();
        return;
      }
      for (const n of j.notices || []) {
        await notify(String(n.text));
        after = Number(n.id);
        save();
      }
    } catch (e) {
      log(`avisos do painel: ${e.message}`);
    } finally {
      busy = false;
    }
  }

  const timer = setInterval(tick, everyMs);
  timer.unref?.();
  tick();
  return { tick, stop: () => clearInterval(timer) };
}
