# Revisão inicial e pendências — 07/12/2026

## Situação para a troca — 09/12/2026

O [mapa do Olist](migracao-olist.md) reúne as evidências por módulo. O quadro de 07/12 abaixo fica como registro da revisão inicial.

| Frente | Situação para o corte |
| --- | --- |
| Publicação | O Git contém os merges e a branch conectada recebe os envios. O domínio ainda apresenta `bf2312c`. O status do projeto da Vercel informa limite de builds. A publicação precisa ser confirmada em `/api/health` após a liberação. |
| Catálogo e estoque | Produção tem 1.828 IDs de catálogo, 33 arquivados e 196 unidades de abertura conciliadas no lote de saldo positivo. Conferir posição atual, divergências, preços, custos e variações antes de confiar no saldo integral. |
| Pedidos e financeiro | O histórico de pedidos e a repetição da carga do primeiro lote foram validados em QA. A exportação cobre 266 pedidos e permite conciliar 191 de 732 recebíveis. Faltam demais períodos e situações, saldos operacionais e conciliação bancária. |
| Oficina e suprimentos | Produção tem 137 ordens importadas. Faltam três vínculos com contatos, conferir peças e o recebimento da oficina e verificar quais rotinas de compra, entrada e transferência têm uso na loja. |
| Balcão e Karen | Venda rápida, recebimento e devolução têm testes em banco e navegador. A publicação da devolução e a confirmação ponta a ponta da Karen com a configuração vigente em homologação ainda precisam de evidência. |
| Fiscal | O rascunho com aprovação manual está disponível. Falta homologar a transmissão com os dados e o ambiente do emitente e importar os documentos históricos. [Avaliação do Corvo](../fiscal/corvo-avaliacao.md) |

## Estado verificado

| Item | Situação | Como foi verificado |
| --- | --- | --- |
| Supabase de produção | Projeto `jsmafmdypncntufapjrn`, mesmo projeto no login e no banco | `GET https://ninebike-two.vercel.app/health` |
| Migrations | **27 aplicadas**, a última é `20261206000300_external_order_receipts.sql`. Todas as do `main` estão aplicadas | `/health` comparado com `supabase/migrations/` no `main` (`6a1d5c1`) |
| Conexão do backend | Papel restrito `ninebike_api`, `db: ok` | `/health` |
| Receptor da Karen | `POST /agent/v1/lead-signals` publicado; corpo vazio → 422 | `curl` em produção |
| Commit publicado | **Não confirmado**: o `/health` perdeu o campo `commit` na refatoração para o Cloudflare. Este PR devolve `commit` e `branch` | — |
| Branch de produção na Vercel | **Não confirmado daqui** (não tenho acesso ao painel). Pelo histórico de deploys, produção saía de `claude/beautiful-darwin-caedbp` e o `main` virava Preview. Depois deste PR, o `/health` responde qual branch está publicado | — |

## Pendências

Prioridade: os bloqueios de operação primeiro.

| # | Pendência | Responsável | Depende de | Critério de aceite |
| --- | --- | --- | --- | --- |
| P1 | Produção da Vercel publicar o `main` | Proprietário (painel Vercel) | — | `/health` mostra `branch: "main"` e o `commit` do último merge |
| P2 | Liberar o push deste ambiente para PRs | Proprietário | — | O PR "Karen + /health" aberto e mergeado |
| P3 | Nome Karen em Resultados do WhatsApp, Configurações e contrato da API | Ninebike (eu) | P2 | Nenhuma ocorrência de "Caio" no código ou na documentação |
| P4 | Jornada de homologação ponta a ponta: atendimento fictício → CRM → comprador → pedido → pagamento → rascunho fiscal | Eduardo (n8n) + Ninebike | P1; ambiente de homologação separado da produção | Uma única jornada fictícia com IDs anotados em cada etapa; nenhuma mensagem real enviada |
| P5 | Ambiente de homologação próprio (Supabase de teste + deploy de Preview com as variáveis dele) | Proprietário + Ninebike | Acesso ao painel Supabase/Vercel | Preview usa outro projeto Supabase, conferido nas variáveis da Vercel e no painel Supabase. |
| P6 | Completar a ficha de contatos com pessoas vinculadas e demais campos usados no Olist | Ninebike | Exportação complementar das pessoas de contato e fonte do endereço de cobrança | Lote principal com 2.216 registros já verificado em produção. Conferir vínculos e campos faltantes na ficha. |
| P7 | Fluxo único do balcão: venda rápida, pagamento dividido, recebimento externo, caixa e contas a receber | Ninebike | P5 | Teste automatizado: valor do pedido confere; recebimento externo não duplica a entrada de caixa |
| P8 | Permissões: gerência opera o financeiro; proprietário administra equipe, integrações e registros da IA; auditoria por campo | Ninebike | — | Testes de permissão por perfil; alteração de registro da IA grava autor, data, hora e campos alterados |
| P9 | UX: menu lateral com rolagem própria, teclado, celular; remover opções sem função | Ninebike | — | Revisão em 375 px e 1280 px; navegação só por teclado; nenhuma rota órfã |
| P10 | Emissor fiscal: decisão sobre o Corvo | Proprietário + contador | UF, regime, CSC e certificado A1 da loja | Recomendação com evidências (ver `docs/fiscal/corvo-avaliacao.md`) antes de trocar o emissor atual |

## Revisão de acessos e trilha da IA — 08/12/2026

Estado: **teste** (local). Evidência: `tests/db/ai-records-audit.test.ts`.

**Acessos.**
- Gerência: consulta e opera o financeiro (`finance.read`, `finance.operate`).
- Proprietário, exclusivamente:
  - equipe, chaves da IA, webhooks e correção de sinais (`users.manage`);
  - conferência de cobranças da IA, contestação de atribuição e regra de comissão da IA (`finance.manage`);
  - leitura da trilha (`audit.read`).
- Vendedor: não acessa o financeiro.

**Trilha.** Toda alteração de registro da IA grava autor e data/hora em `audit.audit_events`, mais `before`, `after` e `changed[]`. Antes desta revisão, quatro ações gravavam só o valor novo ou nada, e foram corrigidas:
- conferência de cobrança;
- contestação de atribuição;
- desligamento de webhook;
- revogação de chave (repetir a revogação não gera novo registro).

**Falta:** tela de histórico para cobranças, atribuições, chaves e webhooks. Hoje só os sinais da Karen mostram o histórico na interface.

## Perguntas para a loja e a contabilidade

Responsável: proprietário. Elas destravam as próximas entregas.

**Rotinas do Olist** (confirmar se a loja usa e com que frequência):
1. **Compras:** ordem de compra, recebimento com nota de entrada, mais de um depósito ou transferência?
2. **Devoluções e trocas:** com estorno de dinheiro, vale-troca ou troca por outro produto? Volta para o estoque?
3. **Contas a pagar:** parcelas, boletos de fornecedor, baixa parcial, conciliação com o banco?
4. **Contas a receber:** crediário próprio, cartão parcelado pela loja?
5. **Oficina:** ordem de serviço com peças e mão de obra? Emite nota de serviço (NFS-e) da oficina?

**Fiscal (contabilidade):**
1. UF, município e regime tributário da loja (Simples, CRT).
2. NFC-e no balcão e NF-e para empresa ou entrega? Qual emissor usam hoje e quanto custa?
3. CSC da NFC-e e certificado A1 (validade).
4. NCM, CFOP e CSOSN/CST padrão de bikes, e-bikes, peças e acessórios.
5. Aprovação manual de cada nota antes da transmissão: confirmar quem aprova.
