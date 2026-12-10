// Conexão com o WhatsApp (Baileys): login por QR code, reconexão, envio e leitura de mensagens.
import makeWASocket, {
  useMultiFileAuthState,
  DisconnectReason,
  downloadMediaMessage,
  Browsers,
  fetchLatestWaWebVersion,
  fetchLatestBaileysVersion,
} from 'baileys';
import qrcode from 'qrcode-terminal';
import pino from 'pino';
import fs from 'node:fs';
import path from 'node:path';

const logger = pino({ level: 'silent' });

// A biblioteca de criptografia (libsignal) imprime no console cada renovação de sessão, com as chaves junto.
// É rotina do WhatsApp, não erro: esconde só essas mensagens para o log ficar legível e sem chaves.
const NOISE = /^(Closing session|Closing open session|Opening session|Removing old closed session|Session already closed|Migrating session)/;
for (const level of ['info', 'warn', 'log']) {
  const original = console[level].bind(console);
  console[level] = (...args) => {
    if (typeof args[0] === 'string' && NOISE.test(args[0])) return;
    original(...args);
  };
}

const withTimeout = (p, ms) => Promise.race([p, new Promise((_, rej) => setTimeout(() => rej(new Error('timeout')), ms))]);

/**
 * Versão do WhatsApp Web que o bot anuncia. O WhatsApp recusa versões velhas com o erro 405,
 * então busca a atual a cada conexão. WA_VERSION no .env (ex.: 2.3000.1234567890) força uma versão.
 */
export async function resolveWaVersion({ env = process.env, fetchWeb = fetchLatestWaWebVersion, fetchLib = fetchLatestBaileysVersion } = {}) {
  const forced = String(env.WA_VERSION || '').trim();
  if (/^\d+\.\d+\.\d+$/.test(forced)) return { version: forced.split('.').map(Number), source: 'WA_VERSION' };
  for (const [source, fn] of [['WhatsApp Web', fetchWeb], ['Baileys', fetchLib]]) {
    try {
      const r = await withTimeout(fn({}), 10_000);
      if (r?.isLatest && Array.isArray(r.version)) return { version: r.version, source };
    } catch {
      /* tenta a próxima */
    }
  }
  return { version: undefined, source: 'padrão da biblioteca' };
}

export function messageText(msg) {
  const m = msg.message || {};
  const inner = m.ephemeralMessage?.message || m.viewOnceMessage?.message || m;
  return (
    inner.conversation ||
    inner.extendedTextMessage?.text ||
    inner.imageMessage?.caption ||
    inner.videoMessage?.caption ||
    ''
  );
}

/**
 * Decide se uma mensagem recebida deve ser tratada.
 * "notify" = chegou agora. "append" = chegou enquanto o bot estava desconectado/reiniciando:
 * trata só as recentes (até `maxAgeMs`), para não responder histórico antigo.
 */
export function shouldHandle(type, msg, now = Date.now(), maxAgeMs = 10 * 60_000) {
  if (type === 'notify') return true;
  if (type !== 'append') return false;
  const ts = Number(msg?.messageTimestamp || 0) * 1000;
  return ts > 0 && now - ts < maxAgeMs;
}

export function messageKind(msg) {
  const m = msg.message || {};
  const inner = m.ephemeralMessage?.message || m.viewOnceMessage?.message || m;
  if (inner.audioMessage) return 'audio';
  if (inner.imageMessage) return 'image';
  if (inner.videoMessage) return 'video';
  if (inner.documentMessage || inner.documentWithCaptionMessage) return 'document';
  if (inner.stickerMessage) return 'sticker';
  if (inner.contactMessage || inner.contactsArrayMessage) return 'contact';
  if (inner.locationMessage) return 'location';
  return 'text';
}

export async function connectWhatsApp({ authDir, onMessage, onOwnMessage, onReady, onClose, pairingNumber, log = console.log }) {
  const { state, saveCreds } = await useMultiFileAuthState(authDir);
  const api = { sock: null, ready: false };
  // IDs das mensagens que o próprio bot enviou, para separar do que a dona escreve pelo celular.
  const sentIds = new Set();
  // IDs já tratados: o WhatsApp às vezes entrega a mesma mensagem como "append" e depois como "notify".
  const handledIds = new Set();
  const waitReady = async (ms = 20_000) => {
    for (let t = 0; !api.ready && t < ms; t += 250) await new Promise((r) => setTimeout(r, 250));
  };
  const remember = (sent) => {
    if (sent?.key?.id) sentIds.add(sent.key.id);
    if (sentIds.size > 2000) sentIds.delete(sentIds.values().next().value);
    return sent;
  };

  let lastVersion = '';
  async function start() {
    const { version, source } = await resolveWaVersion();
    const label = version ? version.join('.') : source;
    if (label !== lastVersion) log(`versão do WhatsApp Web: ${label} (${source})`);
    lastVersion = label;
    const sock = makeWASocket({
      ...(version ? { version } : {}),
      auth: state,
      logger,
      browser: Browsers.ubuntu('Chrome'),
      markOnlineOnConnect: false,
      syncFullHistory: false,
    });
    api.sock = sock;
    sock.ev.on('creds.update', saveCreds);

    let askedCode = false;
    sock.ev.on('connection.update', async ({ connection, lastDisconnect, qr }) => {
      if (qr && pairingNumber && !askedCode) {
        // Código de pareamento: conecta sem precisar ver o QR (ex.: bot rodando num servidor).
        askedCode = true;
        try {
          const code = await sock.requestPairingCode(String(pairingNumber).replace(/\D/g, ''));
          const pretty = code.match(/.{1,4}/g).join('-');
          log(`🔑 CÓDIGO DE PAREAMENTO: ${pretty} (no celular do bot: Aparelhos conectados > Conectar aparelho > Conectar com número de telefone)`);
          fs.writeFileSync(path.join(path.dirname(authDir), 'pairing-code.txt'), `${pretty}\n${new Date().toISOString()}\n`);
        } catch (e) {
          log(`não consegui gerar o código de pareamento (${e.message})`);
        }
      }
      if (qr && !pairingNumber) {
        log('\nEscaneie o QR code: WhatsApp > Aparelhos conectados > Conectar um aparelho\n');
        qrcode.generate(qr, { small: true });
      }
      if (connection === 'open') {
        api.ready = true;
        log('✅ WhatsApp conectado');
        onReady?.(api);
      }
      if (connection === 'close') {
        api.ready = false;
        onClose?.();
        const code = lastDisconnect?.error?.output?.statusCode;
        if (code === DisconnectReason.loggedOut) {
          // A sessão velha não volta mais: guarda ela de lado e reinicia já pedindo um pareamento novo,
          // em vez de ficar reiniciando com a mesma sessão encerrada.
          log('❌ Sessão encerrada pelo WhatsApp. Guardando a sessão antiga e pedindo um novo pareamento.');
          try {
            fs.renameSync(authDir, `${authDir}-encerrada-${Date.now()}`);
          } catch {
            /* já não existia */
          }
          setTimeout(() => process.exit(1), 2000);
          return;
        }
        log(`conexão caiu (${code ?? '?'}), reconectando em 5s...`);
        setTimeout(() => start().catch((e) => log('erro ao reconectar: ' + e.message)), 5000);
      }
    });

    sock.ev.on('messages.upsert', async ({ messages, type }) => {
      for (const msg of messages) {
        if (!msg.message || msg.key.remoteJid === 'status@broadcast') continue;
        const text = messageText(msg);
        if (text.startsWith('!') && !msg.key.remoteJid?.endsWith('@g.us'))
          log(`comando recebido (${type}, ${msg.key.fromMe ? 'enviado por você' : msg.key.remoteJid}): ${text.slice(0, 40)}`);
        const jid = msg.key.remoteJid || '';
        if (msg.key.fromMe && !jid.endsWith('@g.us') && !text.startsWith('!') && !sentIds.has(msg.key.id)) {
          const ts = Number(msg.messageTimestamp || 0) * 1000;
          if (!ts || Date.now() - ts < 5 * 60_000) {
            try {
              await onOwnMessage?.(msg, api);
            } catch (e) {
              log('erro ao tratar mensagem sua: ' + e.message);
            }
          }
          continue;
        }
        if (!shouldHandle(type, msg)) continue;
        if (handledIds.has(msg.key.id)) continue;
        handledIds.add(msg.key.id);
        if (handledIds.size > 5000) handledIds.delete(handledIds.values().next().value);
        try {
          await waitReady();
          await onMessage?.(msg, api);
        } catch (e) {
          log('erro ao tratar mensagem: ' + e.message);
        }
      }
    });
  }

  api.sendPromo = async (jid, item) => {
    if (!api.ready) throw new Error('WhatsApp desconectado');
    if (item.image) {
      const image = Buffer.isBuffer(item.image) ? item.image : { url: item.image };
      try {
        return remember(await api.sock.sendMessage(jid, { image, caption: item.text }));
      } catch {
        /* imagem indisponível: manda só o texto */
      }
    }
    return remember(await api.sock.sendMessage(jid, { text: item.text }));
  };

  api.sendText = async (jid, text) => remember(await api.sock.sendMessage(jid, { text }));

  api.typing = async (jid) => {
    await api.sock.presenceSubscribe(jid).catch(() => {});
    await api.sock.sendPresenceUpdate('composing', jid);
  };

  api.markRead = (msg) => api.sock.readMessages([msg.key]).catch(() => {});

  /** Número de telefone por trás de um id @lid (contas novas do WhatsApp escondem o número). */
  api.phoneForLid = async (lid) => {
    try {
      return (await api.sock.signalRepository?.lidMapping?.getPNForLID(lid)) || null;
    } catch {
      return null;
    }
  };

  api.groupInfo = async (jid) => {
    const g = await api.sock.groupMetadata(jid);
    return { id: jid, name: g.subject, size: g.participants?.length || 0 };
  };

  api.listGroups = async () => {
    const groups = await api.sock.groupFetchAllParticipating();
    return Object.values(groups).map((g) => ({ id: g.id, name: g.subject, size: g.participants?.length || 0 }));
  };

  api.downloadImage = async (msg) => {
    const m = msg.message?.ephemeralMessage?.message || msg.message;
    if (!m?.imageMessage) return null;
    try {
      return await downloadMediaMessage(msg, 'buffer', {}, { logger, reuploadRequest: api.sock.updateMediaMessage });
    } catch {
      return null;
    }
  };

  await start();
  return api;
}
