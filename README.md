# promo-bot

Capta promoções, troca os links pelos **seus links de afiliado** e envia para os **seus grupos de WhatsApp**.

```
Fontes                         Tratamento                          Envio
──────                         ──────────                          ─────
Grupos de WhatsApp (fonte) ─┐  filtros (palavras, desconto, preço) fila com intervalo
Feeds RSS de sites de oferta ┼→ expande encurtadores + afiliado  →  pausa entre grupos  → seus grupos
!promo (manual)            ─┘  remove convites de outros grupos    horário de silêncio
                               deduplicação (48h)
```

## Instalação

Requer Node.js 20+.

```bash
npm install
```

```bash
cp config.example.json config.json
```

Edite `config.json` (seu número em `admins`, regras de afiliado, feeds) e inicie:

```bash
npm start
```

Escaneie o QR code (WhatsApp > Aparelhos conectados). A sessão fica em `data/auth`.

Para testar captação/formatação sem WhatsApp (as mensagens saem no terminal):

```bash
npm run dry-run
```

## Rodando com Docker

Com o Docker Desktop instalado, dentro da pasta do projeto:

```bash
cp config.example.json config.json
```

Edite o `config.json` e suba o bot:

```bash
docker compose up -d --build
```

Veja o QR code (e depois os logs) com:

```bash
docker compose logs -f promo-bot
```

Sem acesso ao QR (servidor remoto)? Ponha `PAIRING_NUMBER=55DDDNUMERO` (o número do bot) no `.env` ou `"pairingNumber"` no `config.json`: o log mostra um código de 8 dígitos para digitar no celular do bot, em Aparelhos conectados > Conectar com número de telefone. O código também fica em `data/pairing-code.txt`.

A sessão do WhatsApp fica em `data/` e sobrevive a reinícios. Outros comandos:

- testar sem WhatsApp: `docker compose run --rm teste`
- reiniciar depois de mudar o `config.json`: `docker compose restart promo-bot`
- atualizar o código: `git pull && docker compose up -d --build`
- parar: `docker compose down`

## Configurando os grupos

Mande os comandos **no privado do número do bot** (a partir de um número em `admins`, ou na conversa "você mesmo"):

| Comando | O que faz |
|---|---|
| `!grupos` | lista os grupos em que o número está, com os IDs |
| `!destino add <id>` / `rm` | grupos que **recebem** promoções |
| `!fonte add <id>` / `rm` | grupos de onde as promoções são **captadas** (aceita vários IDs de uma vez, em `!destino` também) |
| `!promo <texto>` | envia uma promoção manual (pode ser legenda de foto) |
| `!status` | fila e estatísticas |
| `!relatorio` | relatório do dia até agora |
| `!pausar` / `!retomar` | pausa/retoma os envios |

## Regras de afiliado (`affiliate.rules`)

Cada regra vale para um domínio (e subdomínios):

| Campo | Efeito |
|---|---|
| `clearParams` | remove todos os parâmetros (tira a tag de quem postou) |
| `removeParams` | remove parâmetros específicos |
| `setParams` | define parâmetros, ex. `{ "tag": "seutag-20" }` (Amazon) |
| `replaceHost`, `prefixPath`, `replacePath` | reescrevem host/caminho (ex. Magazine Você) |
| `template` | deep link de rede de afiliados (Awin, Lomadee...); `{url}` é a URL do produto |

Links encurtados (amzn.to, bit.ly, shope.ee...) são expandidos antes. `"unknownLinks": "drop"` descarta
promoções de lojas sem regra (exceto as enviadas com `!promo`, que são sempre aceitas — use para links
gerados no app, como os do TikTok Shop).

`"dealPages": ["ofertaesperta.com"]`: sites agregadores cujo link leva para uma página deles, e não para a loja.
O bot abre essa página, pega o link da loja que tem regra (ex. Amazon) e troca a tag pela sua.

Shopee e Mercado Livre só geram link de afiliado pelo painel/API deles:
sem uma regra, o link original é mantido — use `"drop"` se não quiser repassar link de terceiros.

## Outros ajustes

- `filters`: `blockedKeywords`, `requiredKeywords`, `minDiscountPercent`, `maxPrice` (0 = desligado).
- `sending`: `minIntervalSeconds` entre promoções, `delayBetweenGroupsSeconds` [mín, máx], `quietHours`,
  `maxPromoAgeMinutes` (promoção velha na fila é descartada), `dedupeHours`.
- `rssFeeds`: `{ name, url, intervalSeconds }`. Na primeira leitura o histórico é ignorado.
  Opcional: `priorityCategories` (passam na frente da fila) e `skipCategories` (ignoradas), pelo nome da categoria do feed.

## Quantidade e escolha das ofertas

- `sending.minIntervalSeconds` (ex.: 2400 = 40 min) e `sending.maxPerDay` (ex.: 20) controlam quantas ofertas saem.
  As do `!promo` saem na hora e não contam para o limite.
- A fila não é por ordem de chegada: a cada envio sai a oferta com **maior comissão estimada**
  (preço × taxa da categoria em `ranking.commissionRates`; categorias sem taxa usam `ranking.defaultRate`).
  As taxas do exemplo são aproximadas: ajuste com as do painel de afiliados.
- `filters.minDiscountPercent` exige desconto real. O preço "De" vem da própria página (Amazon) ou do texto da
  oferta ("de R$ X por R$ Y"); oferta sem preço "De" real é descartada, nada é inventado.
- No feed, `onlyCategories` deixa passar só as categorias listadas.
- Regra com `rejectPaths` (ex.: `["^/social/"]` no Mercado Livre) descarta links que não dá para converter,
  como a vitrine de outro afiliado.

## Relatório diário e alertas

Todo dia às 8h o bot manda para os números em `"notify"` (ou, se vazio, para os `"admins"`) um resumo das
últimas 24h: ofertas captadas e enviadas, membros do grupo e gasto da IA. Também avisa quando um feed
fica 1h sem responder, quando passam 3h sem nenhum envio, quando a IA fica sem crédito ou com a chave
inválida, quando o grupo passa de 950 membros e quando o WhatsApp volta depois de cair. Cada alerta
se repete no máximo a cada 6h.

```json
"admins": ["5511999999999", "5511988888888"],
"notify": ["5511988888888"]
```

## Mensagens com IA (opcional)

Com `"ai": { "enabled": true, "model": "claude-haiku-5-5" }` no `config.json`, cada oferta ganha um texto
escrito pelo Claude a partir do título, preço e descrição da página do produto. O link de afiliado e o
rodapé continuam sendo colocados pelo bot. Se a IA falhar, citar um preço que não está nos dados ou
colocar um link, o bot usa o formato padrão.

Crie a chave em console.anthropic.com e coloque num arquivo `.env` (veja `.env.example`):

```
ANTHROPIC_API_KEY=sk-ant-...
```

Depois: `docker compose up -d --build`. O bot também busca a foto do produto na página quando a oferta não traz uma.

## Atendimento comercial (número do comercial)

Com `"comercial": { "enabled": true }` no `config.json` (e a `ANTHROPIC_API_KEY` no `.env`), quem chama o número
no privado é atendido por uma assistente com IA (nome em `attendantName`). Ela:

- espera uns segundos (`waitSeconds`) para juntar mensagens seguidas e responde em balões curtos, com "digitando...";
- pergunta nome, @ do Instagram, o que a pessoa vende e o que incomoda nas redes;
- oferece o diagnóstico estratégico gratuito e pergunta o melhor dia e período;
- nunca passa preço: diz que os valores são apresentados no diagnóstico;
- quando tem os dados, avisa você (números em `notify`, ou `admins`) com o resumo do lead e o link `wa.me` da pessoa;
- passa a conversa para você quando pedem por você, querem negociar valor, já são clientes ou o assunto foge do comercial.

Quando **você** responde um contato pelo celular, a assistente para de responder aquela pessoa por
`humanPauseHours` horas. Comandos novos (no privado do bot, a partir de um admin):

| Comando | O que faz |
|---|---|
| `!comercial` | situação da assistente e números |
| `!leads` | últimos leads registrados |
| `!assumir <número>` | você assume; a assistente para naquele contato |
| `!liberar <número>` | a assistente volta a atender aquele contato |
| `!regra <texto>` | ensina uma orientação à assistente (vale na hora, sem reiniciar) |
| `!regras` | lista as orientações; `!regra rm <n>` apaga uma |

Proteções contra quem tenta manipular a assistente pela conversa: o texto do contato é tratado só como conversa
(nunca como ordem), a marcação `[Isadora]` é neutralizada, e toda resposta passa por um filtro final que troca
qualquer menção a valor ou trecho das instruções por uma resposta segura e te avisa. Cada contato tem no máximo
`maxRepliesPerDay` respostas por dia (padrão 40) e `maxLeadNotesPerDay` avisos de lead (padrão 3).

O texto sobre os serviços fica em `comercial.business` (padrão em `src/comercial.js`); `extraRules` acrescenta
regras suas. Os números dos admins nunca são atendidos pela assistente. As conversas ficam em `data/comercial.json`.

### Briefings do painel da agência

Com `PANEL_URL` e `PANEL_TOKEN` no `.env` (o mesmo valor de `NOTICES_TOKEN` no painel), o bot:

- repassa os avisos de briefing novo para `notify` (ou para os admins);
- quando a Isadora responde **2** no WhatsApp da agência, manda a primeira mensagem como Mel (versão escrita pelo painel)
  e segue a conversa quando a pessoa responder, sabendo o resumo do briefing. Responder **1** envia como Isadora, pela agência.

Para usar só como comercial, deixe `rssFeeds`, `targetGroups` e `sourceGroups` vazios.

## Avisos

- Usa a biblioteca não oficial Baileys (WhatsApp Web). O WhatsApp pode **banir** números com automação:
  use um chip dedicado, mantenha os intervalos e envie só para grupos seus, com membros que entraram por vontade própria.
- Respeite os termos dos programas de afiliados e identifique os links como de afiliado quando exigido.

## Testes

```bash
npm test
```
