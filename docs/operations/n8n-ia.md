# IA do WhatsApp (n8n) ↔ Ninebike OS

A IA que atende no WhatsApp usa estas rotas para consultar o sistema **na hora de responder**. São rotas de uso interno da loja e não formam uma API pública.

## 1. Gerar a chave

1. Em **Configurações → Integrações**, o proprietário gera a chave e confirma a ação com a senha do Ninebike.
2. Copie a chave `nbk_…`, porque ela aparece uma única vez. O banco guarda apenas o hash.
3. No n8n, crie uma credencial **Header Auth** com:
   - Nome do cabeçalho: `Authorization`
   - Valor: `Bearer nbk_…`
4. Para cortar o acesso na hora, use **Revogar**. Uma chave vazada deve ser revogada e substituída por uma nova.

URL base: `https://<domínio-do-sistema>/agent/v1`

Limite: 120 requisições por minuto por chave. Acima disso a resposta é `429`.

## 2. O que a IA pode fazer

Estas são as rotas básicas para atender e registrar interesse.

| Permissão | Rota | Para quê |
| --- | --- | --- |
| `catalog.read` | `GET /products?q=&type=BIKE\|ACCESSORY&only_available=true&limit=10` | Buscar modelos, preço e disponibilidade |
| `catalog.read` | `GET /products/{id}` | Detalhe de um modelo |
| `customers.read` | `GET /customers/by-phone?phone=<número ou JID>` | Saber se o contato já é cliente, quem é o vendedor e o que já comprou |
| `leads.write` | `POST /leads` | Registrar lead ou anotação da conversa no CRM |
| `leads.write` | `POST /lead-signals` | Registrar intenção de compra ou visita para o fluxo de venda presencial |

A IA **não** acessa:
- custo, margem ou fornecedor;
- CPF, e-mail ou endereço;
- financeiro, notas fiscais ou usuários;
- alterações de estoque, preço, proposta ou pedido.

Vender, dar desconto ou reservar continua sendo trabalho do vendedor, dentro do sistema.

Em `phone` e `mobile_phone`, a IA pode mandar o JID do WhatsApp direto, por exemplo `5511999998888@s.whatsapp.net`. O formato antigo, sem o nono dígito, também é aceito.

## 3. Exemplos (nó HTTP Request do n8n)

### Buscar estoque

```
GET /agent/v1/products?q=bike elétrica aro 26&only_available=true
```

Resposta:

```json
{ "data": [ { "id": "…", "name": "Bike elétrica Urban 350W", "type": "BIKE", "brand": "…", "color": "Preta",
  "price_cents": "1249990", "price_display": "R$ 12.499,90",
  "stock": { "known": true, "available": 2, "in_stock": true } } ] }
```

Quando `stock.known` vem `false`, o estoque daquele item ainda não foi conferido. Nesse caso, a IA não deve afirmar que o produto está disponível. Deve dizer que vai confirmar com o vendedor.

### Reconhecer o cliente

```
GET /agent/v1/customers/by-phone?phone={{ $json.from }}
```

Resposta:
- `{ "found": false }` quando o contato não é cliente;
- quando é, os campos `name`, `first_name`, `seller_name`, `birthday_today`, `open_opportunities[]` (etapa e produto de interesse) e `recent_orders[]` (número, data, situação, entrega, total e itens).

### Registrar lead ou anotação

```
POST /agent/v1/leads
Content-Type: application/json

{ "event_id": "{{ $json.messageId convertido em UUID }}", "name": "{{ $json.pushName }}",
  "mobile_phone": "{{ $json.from }}", "note": "Quer bike elétrica até R$ 10 mil, usa para trabalho",
  "interest_product_id": "<id opcional vindo da busca>" }
```

Comportamento:
- Celular novo: cria o contato e uma oportunidade na primeira etapa do pipeline, atribuída ao **responsável pelos novos leads** definido em Configurações. Sem responsável configurado, a resposta é `503`.
- Celular já cadastrado: reaproveita o contato e a oportunidade aberta e só acrescenta a anotação `[IA WhatsApp] …`, que o vendedor vê no histórico.
- `event_id` precisa ser um UUID estável por evento. Reenviar o mesmo `event_id` devolve o mesmo resultado sem duplicar. Mudar o conteúdo com o mesmo `event_id` gera `409`.
- Para gerar um UUID estável no n8n a partir do id da mensagem, use um nó Code:

  ```js
  const h = require('crypto').createHash('sha1').update($json.messageId).digest('hex');
  return { event_id: `${h.slice(0,8)}-${h.slice(8,12)}-5${h.slice(13,16)}-a${h.slice(17,20)}-${h.slice(20,32)}` };
  ```

## 4. Uso sugerido no agente (AI Agent do n8n)

Exponha as três rotas como ferramentas (HTTP Request Tool), com instruções como estas:

- **consultar_estoque(q)**: "Use sempre antes de citar preço ou disponibilidade. Nunca invente preço. Se `stock.known=false` ou `available=0`, diga que vai verificar com o vendedor."
- **identificar_cliente(phone)**: "Chame no início da conversa. Se o contato for cliente, cumprimente pelo primeiro nome e, se fizer sentido, cite o vendedor que o atende."
- **registrar_lead(name, phone, note)**: "Chame quando o cliente demonstrar interesse (modelo, faixa de preço, test ride, parcelamento). Escreva na nota um resumo curto e objetivo para o vendedor."

Mantenha fora do prompt promessas de desconto, prazo de entrega ou condição de pagamento que não venham do vendedor.

## 5. Erros

| HTTP | `code` | Ação no fluxo |
| --- | --- | --- |
| 401 | `AUTH_REQUIRED` | Chave ausente, errada ou revogada. Gerar nova. |
| 403 | `PERMISSION_DENIED` | A chave não tem a permissão. Gerar outra com a permissão marcada. |
| 422 | `VALIDATION_FAILED` | Celular inválido ou campo faltando (`details.field`). |
| 429 | `RATE_LIMITED` | Aguardar e tentar de novo. |
| 503 | `CAPABILITY_UNAVAILABLE` | Falta configurar o responsável pelos leads. |

## 6. Segurança extra da chave

Ao gerar a chave:
- **IPs permitidos**: informe o IP fixo do servidor do n8n. Uma requisição de qualquer outro IP recebe `403`.
- **Validade**: escolha 90 dias, 6 meses ou 1 ano. Depois do vencimento a chave passa a receber `401`; gere uma nova antes de vencer.

## 7. Automações: o sistema avisando o n8n (webhooks)

Para receber os avisos, cadastre a URL de um nó **Webhook** do n8n em **Configurações → Automações (webhooks)**. A URL precisa ser `https` e pública.

### Eventos

| Evento | Quando dispara |
| --- | --- |
| `lead.created` | Lead novo vindo do site ou da IA |
| `order.confirmed` | Venda confirmada |
| `order.cancelled` | Venda cancelada |
| `fiscal.ready_for_review` | Nota pronta para revisão |

### Formato

```json
{ "delivery_id": "uuid", "event": "order.confirmed", "occurred_at": "…",
  "data": { "order_id": "…", "number": 42, "total_cents": "1249990", "customer_name": "…",
            "mobile_phone": "+5511…", "seller_name": "…", "items": ["Bike elétrica Urban 350W"] } }
```

O payload nunca leva CPF, e-mail, endereço ou custo.

### Entrega

- O n8n deve responder `2xx`.
- Sem `2xx`, o sistema tenta de novo em 1, 2, 4, 8… minutos (até 6 h entre tentativas) e desiste depois de 12 tentativas.
- Use `delivery_id` para ignorar repetições.

### Conferir a assinatura (nó Code do n8n)

```js
const crypto = require('crypto');
const ts = $json.headers['x-ninebike-timestamp'];
const sig = $json.headers['x-ninebike-signature'];
const body = JSON.stringify($json.body); // use o corpo bruto se o nó permitir ("Raw Body")
const expected = 'sha256=' + crypto.createHmac('sha256', $env.NINEBIKE_WEBHOOK_SECRET).update(`${ts}.${body}`).digest('hex');
if (sig !== expected || Math.abs(Date.now() / 1000 - Number(ts)) > 300) throw new Error('assinatura inválida');
return $input.all();
```

### Ideias de fluxo

- **`order.confirmed`**: mensagem de boas-vindas e manual de uso da bike elétrica pelo WhatsApp.
- **`lead.created`**: alerta no grupo dos vendedores com nome e produto de interesse.
- **`fiscal.ready_for_review`**: aviso ao dono para revisar e aprovar a nota.

## 8. Automações internas (já ligadas)

- **Lead novo** (site ou IA): cria a tarefa "Responder lead" para o responsável, com prazo de 1 hora.
- **Venda confirmada**: cria tarefas de pós-venda em 7 dias (avaliação e indicação) e em 30 dias (revisão e acessórios).
- **A cada 5 minutos**:
  - expira reservas vencidas, devolvendo a bike ao estoque;
  - entrega os webhooks pendentes;
  - limpa registros técnicos antigos.

## 9. Autonomia da IA: visitas e cobranças

Essas rotas exigem permissões que precisam ser marcadas na chave:
- `visits.write`: agendar visitas;
- `payments.write`: registrar Pix e links de pagamento.

Tudo o que a IA faz fica auditado.

### Agendar visita

```
POST /agent/v1/visits
{ "event_id": "<uuid estável>", "mobile_phone": "{{ $json.from }}", "name": "{{ $json.pushName }}",
  "scheduled_at": "2026-11-26T14:00:00-03:00", "note": "Quer testar aro 29", "interest_product_id": "<opcional>" }
```

- Cria o cliente se ele ainda não existir.
- Cria uma tarefa para o vendedor no horário da visita.
- Dispara o webhook `visit.scheduled`.

Para remarcar ou cancelar, use `PATCH /agent/v1/visits/{id}` com `{ "scheduled_at": "…" }` ou `{ "state": "CANCELLED" }`. A IA só pode fazer isso enquanto a visita estiver agendada. O comparecimento é marcado pela loja, na tela **Visitas**.

### Pix e link gerados pela IA

Registre logo depois de gerar a cobrança no provedor:

```
POST /agent/v1/charges
{ "event_id": "<uuid>", "mobile_phone": "{{ $json.from }}", "name": "…", "kind": "PIX" | "LINK",
  "provider": "asaas", "external_id": "pay_123", "amount_cents": "50000", "description": "Sinal bike X",
  "url": "https://…" }
```

Quando o provedor avisar o pagamento (webhook do provedor → n8n), informe:

```
POST /agent/v1/charges/status
{ "provider": "asaas", "external_id": "pay_123", "state": "PAID_REPORTED" }
```

O `state` também aceita `EXPIRED` e `CANCELLED`.

Antes de gerar uma nova cobrança, consulte `GET /agent/v1/charges?phone=…` para não duplicar.

O pagamento informado pela IA fica **"a confirmar"**. O dono confere no banco e clica **Caiu na conta** (ou **Não caiu**) em **Resultados da IA**. Só o valor confirmado entra na comissão confirmada.

### Atribuição e comissão da IA

Um cliente passa a ser "trazido pela IA" quando a IA cria o lead, agenda a visita ou gera a cobrança. Isso não vale para cliente que já tinha comprado antes na loja.

Base da comissão:
- vendas (sem frete) desses clientes confirmadas dentro da janela configurada (padrão de 90 dias desde o primeiro contato);
- mais as cobranças da IA pagas e confirmadas que não viraram pedido.

O percentual e a janela são definidos pelo proprietário em **Vendas → Vendas IA → Comissões e cobranças**. Conversas, atribuições e vendas reconhecidas não podem ser alteradas nem apagadas por ninguém da loja.

## 10. Atendimento no WhatsApp, venda presencial

Para a operação em que a loja registra os clientes e confirma as vendas presencialmente, use `POST /agent/v1/lead-signals` com uma chave de escopo `leads.write`. O evento não abre pedido nem registra recebimento. A loja lança a venda no fluxo normal.

Desde 31/12/2026 (`20261231000200_karen_leads.sql`), cada `PURCHASE_INTENT` ou `VISIT_INTENT` também vira negociação, sem mudança no n8n:

- Pessoa nova: cria o cliente e um cartão para o **responsável pelos novos leads**. Um cartão por cliente.
- **Quadro (`20261231000600_karen_moves_cards.sql`):** `PURCHASE_INTENT` deixa o cartão em **Quer comprar** e `VISIT_INTENT` leva para **Vai à loja**. Venda registrada leva para **Comprou**; venda cancelada devolve. Sem conversa há 30 dias vai para **Não comprou** e volta se a pessoa falar de novo. Ninguém da loja move esses cartões.
- **Venda da Karen (`20261231000500_karen_records_locked.sql`):** conta toda compra em até 90 dias em que o celular **ou** o e-mail do comprador é o da conversa. Valem o que foi gravado no pedido, o cadastro, as pessoas vinculadas e outros cadastros com o mesmo celular, e-mail ou CPF. A venda é reconhecida na hora e fica gravada em `integrations.karen_sales`.
- **Proteção:** conversa, atribuição e venda reconhecida não podem ser alteradas nem apagadas, nem pelo proprietário. Venda a partir de R$ 500 exige celular ou e-mail do comprador. **Vendas IA → Vendas para conferir** mostra ao proprietário vendas com número parecido, mesmo nome, pedido da Karen cancelado e refeito, e celular repetido em vários cadastros.
- Uma falha ao criar o cartão não impede o registro da intenção.

### O que registrar

| Campo | Origem e regra |
| --- | --- |
| `event_id` | UUID determinístico por instância, ID da mensagem e tipo de evento |
| `mobile_phone` | Celular verificado da mensagem recebida, em E.164 ou JID de telefone. Obrigatório quando não houver `email` |
| `email` | E-mail que o próprio cliente informou na conversa. Opcional: o celular é o dado principal. Completa o cadastro que está sem e-mail e nunca troca um já preenchido. Não envie JID de WhatsApp, e-mail de terceiros nem repasse o e-mail ao grupo da equipe |
| `kind` | `PURCHASE_INTENT` para compromisso de compra de bicicleta ou produto de balcão. `VISIT_INTENT` para ida à loja com objetivo comercial, como ver, testar ou comprar. |
| `occurred_at` | Horário original da mensagem, em ISO 8601 UTC (`Z`) |
| `note` | Até 2.400 caracteres. Registre em 3 a 5 frases o objetivo, o produto, o que ficou combinado, as condições mencionadas e o próximo passo. Inclua apenas fatos da conversa. |
| `name`, `product_interest`, `budget_cents`, `expected_purchase_date` | Envie só os dados informados na conversa. Preço em centavos como texto e data no formato `AAAA-MM-DD` |
| `scheduled_at` | Só para `VISIT_INTENT` com data e hora combinadas, em ISO 8601 UTC |

Perguntas genéricas de preço, horário ou endereço não disparam o evento. Oficina, revisão, conserto, diagnóstico, garantia, instalação e troca de peças pela equipe de mecânica seguem como atendimento, inclusive com orçamento ou horário confirmado. Quando uma conversa também confirmar uma compra independente, resuma somente os fatos dessa compra. Guarde o contexto comercial sem a transcrição e sem solicitar CPF. O e-mail é um convite, feito uma vez, sem insistir.

A classificação feita pela Karen não pode ser corrigida na loja. Registros de oficina ficam fora de **Vendas e clientes**.

### Onde conectar

1. Em **NINE BIKE - ENTRADA E SAIDA**, use os dados originais de `webhookEvo` para acrescentar o ID e o horário da mensagem aos campos do nó `acionaMultiagentes`. Prefira o `remoteJidAlt` quando for um JID de telefone (`@s.whatsapp.net` ou `@c.us`). Caso contrário, use o `remoteJid` quando for JID de telefone. Restrinja esta integração a conversas individuais. Não converta um `@lid` em número removendo o sufixo.
2. Em **NINE BIKE - CONSOLE VENDAS**, declare os novos campos no nó `recebeDadosExternos`. Use uma ferramenta de workflow na qual o agente informa apenas o tipo do evento e os fatos comerciais. Fixe o telefone, o ID e o horário a partir do webhook, fora dos parâmetros preenchidos pelo modelo.
3. No subfluxo de registro, calcule SHA-256 de `ninebike|<id_da_mensagem>|<tipo>` com um nó Crypto e formate os primeiros 32 caracteres como UUID. Para um resultado hexadecimal `h`, a expressão JS é `` `${h.slice(0,8)}-${h.slice(8,12)}-5${h.slice(13,16)}-a${h.slice(17,20)}-${h.slice(20,32)}` ``. O HTTP Request envia o JSON para `POST /agent/v1/lead-signals` com Header Auth. Omita campos opcionais desconhecidos no JSON.
4. Use os mesmos campos e o mesmo UUID em cada reenvio. `201` registra, `200` confirma uma repetição já registrada, `409` indica que o mesmo ID chegou com conteúdo diferente. Reenvie falhas temporárias da rede, `429` e `5xx` sem recalcular os dados. Em `401`, `403` ou `422`, registre o erro para correção do fluxo.

### Conferência

Em **Vendas → Vendas IA**, os contatos aparecem na seção **Clientes atendidos pelo WhatsApp** quando houver um único cadastro de cliente para o telefone. O nome do cadastro da loja é o exibido. Um celular em dois contatos ativos fica fora da associação até a duplicidade ser resolvida. Na aba **Atendimentos**, proprietários podem corrigir os dados comerciais e consultar o histórico com autor, horário, motivo e valores antes e depois da correção.

**Vendas após atendimento no WhatsApp** mostra o primeiro pedido presencial confirmado depois de cada sinal, dentro de 90 dias. O telefone usado no pedido precisa continuar associado a um único cliente. Pedidos cancelados ou anteriores à intenção ficam fora. As regras de comissão, recebimentos e cobrança existentes continuam independentes.

Antes de publicar o n8n, valide com um número autorizado estes quatro casos: WhatsApp antes do cadastro, cadastro antes do WhatsApp, celular compartilhado e reenvio do evento. Só o pedido confirmado no Ninebike deve aparecer como venda.

## Visitas com horário confirmado (Karen → agenda)

Quando a Karen **confirmar dia e hora** com o cliente, envie o sinal com `kind: "VISIT_INTENT"` e `scheduled_at` no formato ISO **com fuso horário**:

```json
{ "event_id": "<uuid estável do evento>", "mobile_phone": "{{ $json.from }}", "occurred_at": "2026-12-07T15:20:00-03:00",
  "kind": "VISIT_INTENT", "scheduled_at": "2026-12-08T10:00:00-03:00", "name": "{{ $json.pushName }}",
  "product_interest": "E-bike aro 29", "note": "Vem testar com o marido" }
```

- **Com `scheduled_at`:** vira compromisso em **Visitas** e na ficha do cliente, mostrado no horário de Brasília. Isso só acontece quando o celular pertence a um único cliente.
- **Sem `scheduled_at`** (cliente só disse que quer passar na loja): fica apenas no histórico de atendimento da ficha. Não cria compromisso.
- **Reenvio:** reenviar o mesmo `event_id` não duplica. Um evento novo com o mesmo cliente e o mesmo horário também não duplica.
- **Número compartilhado** (mais de um cadastro com o mesmo celular): o compromisso não é vinculado sozinho. O sinal fica registrado e a venda continua sendo reconhecida pelo celular ou pelo e-mail.
- **Remarcação:** envie um novo evento com o novo horário. O compromisso antigo continua na agenda até a equipe marcar o resultado. O registro da conversa não é editado.
- **Testes:** use apenas conversas e números fictícios. Não use números de clientes reais nem o grupo de avisos.
