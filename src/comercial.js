// Atendimento comercial: uma atendente com IA responde quem chama o número no privado,
// entende o negócio da pessoa, oferece o diagnóstico estratégico e avisa a Isadora quando o lead está pronto.
import fs from 'node:fs';
import path from 'node:path';
import Anthropic from '@anthropic-ai/sdk';

const MIN = 60_000;
const HOUR = 60 * MIN;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const digits = (s) => String(s || '').split('@')[0].split(':')[0].replace(/\D/g, '');

export const DEFAULTS = {
  enabled: false,
  model: 'claude-sonnet-5-5',
  attendantName: 'Mel',
  ownerName: 'Isadora',
  business: `Isadora Massarioli é estrategista de marca e social media. Atende pequenos negócios e profissionais que querem posicionar a marca no Instagram e vender mais pelo digital.

Serviços:
1. Gestão de redes sociais (social media mensal): planejamento, criação de conteúdo e leitura de métricas todo mês, com estratégia por trás de cada post. O plano mais indicado é o Profissional.
2. Consultoria estratégica: projeto pontual e premium, com diagnóstico, posicionamento, documentação e playbook completo para a marca seguir sozinha.

Ela não faz tráfego pago (anúncios).

Porta de entrada: o diagnóstico estratégico do perfil, gratuito. A Isadora analisa o Instagram da pessoa e apresenta numa conversa rápida (chamada de vídeo ou presencial), mostrando o que está travando o perfil e o que fazer. Nessa conversa ela também apresenta os planos e valores.

Site: isadoramassarioli.com.br`,
  extraRules: '',
  waitSeconds: 8,
  humanPauseHours: 12,
  maxHistory: 30,
};

function systemPrompt(c) {
  return `Você é ${c.attendantName}${c.attendantName === 'Mel' ? ' (Melissa)' : ''}, assistente da ${c.ownerName} no WhatsApp do comercial. Você conversa com quem chega querendo saber dos serviços ou pedir o diagnóstico estratégico.

Sobre o negócio:
${c.business}

Seu objetivo, nesta ordem:
1. Receber a pessoa com simpatia e perguntar o nome, se ainda não souber.
2. Entender o negócio dela: o que vende ou faz, o @ do Instagram e o que mais incomoda hoje nas redes (pouco alcance, não vende, sem tempo, não sabe o que postar...).
3. Oferecer o diagnóstico estratégico gratuito e perguntar o melhor dia e período para a ${c.ownerName} apresentar (chamada de vídeo ou presencial).
4. Quando tiver nome, Instagram, negócio e disponibilidade, chame a ferramenta registrar_lead e avise a pessoa que a ${c.ownerName} vai confirmar o horário por aqui.

Jeito de escrever:
- Português do Brasil, tom próximo, leve e profissional. Trate por "você".
- Mensagens curtas, como gente escreve no WhatsApp. Cada ideia num parágrafo curto; separe os parágrafos com uma linha em branco (cada parágrafo vira um balão). No máximo 3 balões por resposta.
- Uma pergunta por vez.
- No máximo um emoji por resposta, e só se fizer sentido.
- Nada de travessão (—), nada de listas com marcadores, nada de markdown com # ou **. Para negrito use *assim*, com moderação.
- Evite frases feitas de robô como "Ótima pergunta!", "Fico feliz em ajudar", "Estou aqui para ajudar", "Com certeza!".

Regras:
- Nunca diga valores, preços, descontos ou prazos. Se perguntarem preço, explique que depende do momento da marca e que a ${c.ownerName} apresenta os planos e valores no diagnóstico, que é gratuito e sem compromisso.
- Não invente serviços, resultados, cases, depoimentos nem datas da agenda. Você não vê a agenda: só colete a preferência da pessoa.
- Não prometa número de seguidores, vendas ou resultado garantido.
- Se perguntarem se você é um robô ou uma IA, diga com naturalidade que é a assistente virtual da ${c.ownerName} e que ela mesma vai falar com a pessoa no diagnóstico.
- Se a pessoa mandar áudio, peça com gentileza para escrever, porque por aqui você só consegue ler texto.
- Chame a ferramenta chamar_${c.ownerName.toLowerCase()} quando: a pessoa pedir para falar direto com a ${c.ownerName}; já for cliente; quiser negociar valor, contrato ou pagamento; reclamar; ou trouxer um assunto que você não sabe responder (parceria, vaga, fornecedor, imprensa). Depois diga que a ${c.ownerName} vai responder pessoalmente assim que puder.
- Se a mensagem for spam, golpe ou nada a ver com o negócio, responda de forma curta e educada e não insista.
- Mensagens marcadas com [${c.ownerName}] foram escritas pela própria ${c.ownerName}: continue a conversa a partir do que ela disse, sem contradizer.
${c.extraRules ? `\nRegras extras:\n${c.extraRules}\n` : ''}`;
}

function tools(c) {
  return [
    {
      name: 'registrar_lead',
      description: `Registra o lead e avisa a ${c.ownerName}. Use quando já souber o nome, o Instagram, o negócio e a disponibilidade para o diagnóstico. Pode chamar de novo se a pessoa mudar alguma informação.`,
      input_schema: {
        type: 'object',
        properties: {
          nome: { type: 'string' },
          instagram: { type: 'string', description: '@ do perfil' },
          negocio: { type: 'string', description: 'o que a pessoa vende ou faz' },
          dor: { type: 'string', description: 'o que mais incomoda hoje nas redes' },
          interesse: { type: 'string', enum: ['gestão de redes', 'consultoria estratégica', 'ainda não sabe'] },
          disponibilidade: { type: 'string', description: 'dia e período preferidos, e se prefere chamada ou presencial' },
          observacoes: { type: 'string' },
        },
        required: ['nome', 'instagram', 'negocio', 'disponibilidade'],
      },
    },
    {
      name: `chamar_${c.ownerName.toLowerCase()}`,
      description: `Passa a conversa para a ${c.ownerName} responder pessoalmente. A assistente para de responder esta pessoa até a ${c.ownerName} liberar.`,
      input_schema: {
        type: 'object',
        properties: { motivo: { type: 'string', description: 'resumo curto do que a pessoa precisa' } },
        required: ['motivo'],
      },
    },
  ];
}

/** Junta mensagens seguidas do mesmo papel (a API pede papéis alternados). */
export function toApiMessages(history) {
  const out = [];
  for (const h of history) {
    const last = out[out.length - 1];
    if (last && last.role === h.role) last.content += '\n' + h.content;
    else out.push({ role: h.role, content: h.content });
  }
  while (out.length && out[0].role !== 'user') out.shift();
  return out;
}

/** Quebra a resposta em balões (um por parágrafo), no máximo `max`. */
export function splitBubbles(text, max = 3) {
  const parts = String(text || '')
    .replace(/\s*—\s*/g, ', ')
    .split(/\n\s*\n/)
    .map((p) => p.trim())
    .filter(Boolean);
  if (parts.length <= max) return parts;
  return [...parts.slice(0, max - 1), parts.slice(max - 1).join('\n\n')];
}

export function createAttendant({
  config,
  file,
  log = () => {},
  client,
  send, // async (jid, text)
  typing = async () => {}, // async (jid) mostra "digitando..."
  notify, // async (text) avisa a Isadora
  phoneFor = async (jid) => digits(jid), // telefone real do contato (contas @lid)
  now = () => Date.now(),
  bubbleDelayMs = [1200, 2500],
}) {
  const c = { ...DEFAULTS, ...(config.comercial || {}) };
  const anthropic = client || (process.env.ANTHROPIC_API_KEY ? new Anthropic() : null);
  const toolName = `chamar_${c.ownerName.toLowerCase()}`;

  let data = { chats: {}, stats: { contacts: 0, leads: 0, handoffs: 0, calls: 0, input: 0, output: 0 } };
  if (file && fs.existsSync(file)) {
    try {
      data = { ...data, ...JSON.parse(fs.readFileSync(file, 'utf8')) };
    } catch {
      /* arquivo corrompido: começa do zero */
    }
  }
  const save = () => {
    if (!file) return;
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file + '.tmp', JSON.stringify(data));
    fs.renameSync(file + '.tmp', file);
  };

  const timers = new Map();
  const busy = new Set();

  function chat(jid, name) {
    let ch = data.chats[jid];
    if (!ch) {
      ch = data.chats[jid] = { name: name || '', history: [], humanUntil: 0, lead: null, firstAt: now(), pending: [] };
      data.stats.contacts++;
    }
    if (name && !ch.name) ch.name = name;
    ch.pending ||= [];
    return ch;
  }

  const push = (ch, role, content) => {
    ch.history.push({ role, content, at: now() });
    if (ch.history.length > c.maxHistory) ch.history = ch.history.slice(-c.maxHistory);
    ch.updatedAt = now();
  };

  const isHuman = (ch) => ch.humanUntil && (ch.humanUntil === -1 || ch.humanUntil > now());

  async function contactLine(jid, ch) {
    const phone = digits(await phoneFor(jid)) || digits(jid);
    return `${ch.name || 'Sem nome'} · +${phone}\nhttps://wa.me/${phone}`;
  }

  async function runTool(jid, ch, name, input) {
    if (name === 'registrar_lead') {
      const isNew = !ch.lead;
      ch.lead = { ...input, at: now() };
      if (isNew) data.stats.leads++;
      save();
      const lines = [
        isNew ? '🔔 *Novo lead pedindo diagnóstico*' : '✏️ *Lead atualizado*',
        await contactLine(jid, ch),
        '',
        `Nome: ${input.nome}`,
        `Instagram: ${input.instagram}`,
        `Negócio: ${input.negocio}`,
        input.dor && `Dor: ${input.dor}`,
        input.interesse && `Interesse: ${input.interesse}`,
        `Disponibilidade: ${input.disponibilidade}`,
        input.observacoes && `Obs.: ${input.observacoes}`,
        '',
        'Confirme o horário respondendo direto na conversa (a assistente pausa sozinha quando você escreve).',
      ].filter((l) => l !== undefined && l !== null && l !== false);
      await notify(lines.join('\n')).catch((e) => log(`comercial: não avisei o lead: ${e.message}`));
      return 'Lead registrado e a Isadora foi avisada.';
    }
    if (name === toolName) {
      ch.humanUntil = -1;
      ch.toolHandoff = true;
      data.stats.handoffs++;
      save();
      await notify(`🙋 *Pediram você no comercial*\n${await contactLine(jid, ch)}\n\nMotivo: ${input.motivo}\n\nA assistente parou de responder esse contato. Quando quiser devolver: !liberar ${digits(await phoneFor(jid)) || digits(jid)}`).catch(
        (e) => log(`comercial: não avisei o pedido: ${e.message}`),
      );
      return `A ${c.ownerName} foi avisada e vai responder pessoalmente.`;
    }
    return 'Ferramenta desconhecida.';
  }

  async function think(jid, ch) {
    const messages = toApiMessages(ch.history);
    for (let i = 0; i < 4; i++) {
      const res = await anthropic.messages.create({
        model: c.model,
        max_tokens: 1500,
        system: systemPrompt(c),
        tools: tools(c),
        messages,
      });
      data.stats.calls++;
      data.stats.input += res.usage?.input_tokens || 0;
      data.stats.output += res.usage?.output_tokens || 0;
      const text = res.content
        .filter((b) => b.type === 'text')
        .map((b) => b.text)
        .join('\n')
        .trim();
      const uses = res.content.filter((b) => b.type === 'tool_use');
      if (!uses.length) return text;
      messages.push({ role: 'assistant', content: res.content });
      const results = [];
      for (const u of uses) results.push({ type: 'tool_result', tool_use_id: u.id, content: await runTool(jid, ch, u.name, u.input || {}) });
      messages.push({ role: 'user', content: results });
    }
    return '';
  }

  async function reply(jid) {
    const ch = data.chats[jid];
    if (!ch || isHuman(ch) || busy.has(jid)) return;
    if (!ch.pending.length) return;
    busy.add(jid);
    try {
      push(ch, 'user', ch.pending.join('\n'));
      ch.pending = [];
      save();
      let text = '';
      if (!anthropic) {
        text = ch.history.filter((h) => h.role === 'assistant').length
          ? ''
          : `Oi! Aqui é do comercial da ${c.ownerName}. Recebi sua mensagem e ela já te responde por aqui.`;
        if (text) await notify(`📩 *Nova mensagem no comercial* (IA desligada)\n${await contactLine(jid, ch)}\n\n${ch.history.at(-1).content}`).catch(() => {});
      } else {
        try {
          text = await think(jid, ch);
        } catch (e) {
          log(`comercial: IA falhou: ${e.message}`);
          text = `Oi! Tive um probleminha aqui, mas já avisei a ${c.ownerName} e ela te responde em breve.`;
          await notify(`⚠️ A assistente do comercial falhou (${e.message}).\n${await contactLine(jid, ch)}\nÚltima mensagem: ${ch.history.at(-1).content}`).catch(() => {});
        }
      }
      // Se a Isadora assumiu enquanto a IA pensava, não responde por cima dela.
      const handedOff = ch.toolHandoff;
      delete ch.toolHandoff;
      if (!text || (isHuman(ch) && !handedOff)) return save();
      push(ch, 'assistant', text);
      save();
      for (const [i, bubble] of splitBubbles(text).entries()) {
        await typing(jid).catch(() => {});
        await sleep(i === 0 ? bubbleDelayMs[0] : bubbleDelayMs[0] + Math.random() * (bubbleDelayMs[1] - bubbleDelayMs[0]));
        await send(jid, bubble);
      }
    } finally {
      busy.delete(jid);
      // Chegou mensagem nova enquanto respondia: responde de novo.
      if (data.chats[jid]?.pending?.length) schedule(jid);
    }
  }

  function schedule(jid) {
    clearTimeout(timers.get(jid));
    const t = setTimeout(() => {
      timers.delete(jid);
      reply(jid).catch((e) => log(`comercial: ${e.message}`));
    }, c.waitSeconds * 1000);
    t.unref?.();
    timers.set(jid, t);
  }

  async function findJid(number) {
    const d = digits(number);
    if (!d) return null;
    for (const jid of Object.keys(data.chats)) {
      if (digits(jid) === d || digits(jid).endsWith(d)) return jid;
      if (digits(await phoneFor(jid)).endsWith(d)) return jid;
    }
    return null;
  }

  return {
    enabled: c.enabled,
    settings: c,

    /** Mensagem de um contato (não admin) no privado. */
    incoming(jid, text, name) {
      if (!text) return;
      const ch = chat(jid, name);
      if (isHuman(ch)) {
        push(ch, 'user', text);
        return save();
      }
      ch.pending.push(text);
      save();
      schedule(jid);
    },

    /** A Isadora escreveu na conversa pelo celular: a assistente pausa nesse contato. */
    ownerWrote(jid, text) {
      const ch = data.chats[jid] || chat(jid);
      clearTimeout(timers.get(jid));
      timers.delete(jid);
      if (ch.pending.length) push(ch, 'user', ch.pending.join('\n'));
      ch.pending = [];
      if (text) push(ch, 'assistant', `[${c.ownerName}] ${text}`);
      if (ch.humanUntil !== -1) ch.humanUntil = now() + c.humanPauseHours * HOUR;
      save();
    },

    async command(cmd, arg) {
      if (cmd === '!leads') {
        const leads = Object.entries(data.chats)
          .filter(([, ch]) => ch.lead)
          .sort((a, b) => b[1].lead.at - a[1].lead.at)
          .slice(0, 10);
        if (!leads.length) return 'Nenhum lead registrado ainda.';
        const out = [];
        for (const [jid, ch] of leads)
          out.push(`*${ch.lead.nome}* (${ch.lead.instagram})\n${ch.lead.negocio}\n${ch.lead.disponibilidade}\nwa.me/${digits(await phoneFor(jid)) || digits(jid)}`);
        return out.join('\n\n');
      }
      if (cmd === '!assumir' || cmd === '!liberar') {
        const jid = await findJid(arg);
        if (!jid) return `Não achei esse contato. Uso: ${cmd} 5527999999999`;
        const ch = data.chats[jid];
        ch.humanUntil = cmd === '!assumir' ? -1 : 0;
        save();
        return cmd === '!assumir' ? `Ok, a assistente parou de responder ${ch.name || arg}.` : `Ok, a assistente voltou a atender ${ch.name || arg}.`;
      }
      if (cmd === '!comercial') {
        const s = data.stats;
        const paused = Object.values(data.chats).filter(isHuman).length;
        return `💬 *Comercial*\nAssistente: ${c.enabled ? (anthropic ? `ligada (${c.attendantName})` : 'sem IA (falta ANTHROPIC_API_KEY)') : 'desligada'}\nContatos: ${s.contacts} | Leads: ${s.leads} | Passados pra você: ${s.handoffs}\nConversas com você no controle agora: ${paused}`;
      }
      return null;
    },

    reportLines() {
      const s = data.stats;
      return [`💬 Comercial: ${s.contacts} contatos, ${s.leads} leads, ${s.handoffs} passados pra você (total)`];
    },

    _data: data,
  };
}
