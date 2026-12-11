// Primeiras mensagens de briefing que a Isadora aprovou como "Mel" (resposta "2" no WhatsApp da agência).
// O bot pergunta ao painel (GET /api/mel), envia pelo número comercial e conta o resultado (POST /api/mel).
// Cada envio é entregue uma vez só pelo painel: se a confirmação falhar, ele fica como incerto, sem repetir.
export function watchMelJobs({ url, token, send, isReady, log, everyMs = 60_000, fetchImpl = fetch }) {
  const endpoint = new URL('/api/mel', url);
  const headers = { authorization: `Bearer ${token}` };
  let busy = false;

  const report = async (code, ok, providerId, error) => {
    try {
      const r = await fetchImpl(endpoint, {
        method: 'POST',
        headers: { ...headers, 'content-type': 'application/json' },
        body: JSON.stringify({ code, ok, providerId, error }),
        signal: AbortSignal.timeout(20_000),
      });
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
    } catch (e) {
      log(`envios da Mel: não consegui registrar o #${code} no painel (${e.message})`);
    }
  };

  async function tick() {
    if (busy || !isReady()) return;
    busy = true;
    try {
      const r = await fetchImpl(endpoint, { headers, signal: AbortSignal.timeout(20_000) });
      if (!r.ok) throw new Error(`painel respondeu HTTP ${r.status}`);
      const { jobs = [] } = await r.json();
      for (const job of jobs) {
        try {
          const providerId = await send(job);
          await report(job.code, true, providerId || '', '');
        } catch (e) {
          log(`envios da Mel: #${job.code} falhou (${e.message})`);
          await report(job.code, false, '', e.message);
        }
      }
    } catch (e) {
      log(`envios da Mel: ${e.message}`);
    } finally {
      busy = false;
    }
  }

  const timer = setInterval(tick, everyMs);
  timer.unref?.();
  tick();
  return { tick, stop: () => clearInterval(timer) };
}
