# Migração do Olist para o Ninebike

## Retomada

### Conferência de 30/12/2026 (produção)

- **Lote por ID:** contatos, CPFs, celulares, ordens de serviço, pedidos históricos, preço e contas a pagar foram atualizados a partir de exportações do dia. A prévia com reversão e a gravação usaram o mesmo SQL. A leitura posterior conferiu cada ID e não encontrou mudança em estoque, caixa, vendas ou recebíveis. Os números ficam no registro da migração, fora do Git.
- **Contas a receber, caixa, comissões, notas, devoluções, propostas e CRM:** ficam em `integrations.olist_records`, para consulta em cada tela (Financeiro → Olist, Comissões, Notas fiscais, Vendas do Olist e Negociações). Os títulos a receber nunca foram baixados no Olist e correspondem quase todos a vendas em dinheiro e cartão: não os transforme em dívida no financeiro do Ninebike.
- **Estoque:** por decisão do Eduardo em 30/12/2026, o saldo do Ninebike é o do Olist, inclusive o negativo. `quantity_balances.allow_negative` marca esses produtos: a venda não é barrada pelo saldo, como no Olist. Entrada soma ao saldo e recontagem o corrige. Produto criado no Ninebike continua sem vender além do saldo. Bikes já registradas uma a uma mantêm as unidades.
- **Venda da Karen:** a venda é dela quando o celular do cliente cadastrado é o mesmo da conversa, na primeira compra em até 90 dias. Vale para pedidos do Ninebike e para os lançados no Olist, pelo cliente do pedido ou pelo celular da nota fiscal (`integrations.karen_olist_sales`).
- **Serviços:** o Olist exporta serviços como produto. O tipo **Serviço** (`20261231000100_services.sql`) vende sem saldo e sem movimento de estoque. Estado: **produção** (30/12/2026, `feb92ac`), com os serviços importados já ativados. Evidência: `tests/db/services.test.ts` e `tests/e2e/sales.spec.ts`. Um item novo é ativado em **Conferir estoque → Serviço (sem estoque)**. A nota fiscal de serviços não faz parte desta entrega.
- **Karen e vendas:** as intenções registradas pelo WhatsApp e pelo Instagram viram cartões em Negociações, inclusive as anteriores. Por decisão do Eduardo em 30/12/2026, o vendedor passa a ver o cartão e o resumo da conversa. Vendas IA, comissões e relatórios da Karen seguem com o proprietário. Estado: **produção** (30/12/2026, `feb92ac`), com as intenções anteriores conferidas em Negociações. Evidência: `tests/db/karen-leads.test.ts` e `tests/e2e/karen-and-contacts.spec.ts`.
- **Interface:** nova identidade, menu com largura ajustável, busca rápida (Ctrl K), painel com vendas por mês e animações com alternativa para movimento reduzido. Detalhes em [design](../../specs/001-sistema/design.md).
- **Corte:** o histórico precisa de uma carga final quando as vendas no Olist pararem.

Em 30/12/2026, a edição do preço unitário na venda rápida passou em teste local com PostgreSQL 16 e no Chromium com dados simulados. O pedido preservou o preço negociado e o catálogo manteve o valor original. A redução respeita a alçada de desconto. Publicação pendente.

A referência de produção é [app.ninebike.com.br](https://app.ninebike.com.br/health). A base 5e29ca6 já contém retirada e restauração de produtos e exclusão de ordens elegíveis. Leia o [repasse](repasse-ninebike.md) e a [operação fiscal](../fiscal/operacao.md) antes de continuar.

Em 15/12, o PostgreSQL local e o navegador com dados sintéticos comprovaram o rascunho da venda, a aprovação manual da equipe e a invalidação por edição. A API do Corvo foi simulada. A homologação com certificado da loja continua em aberto. A pipeline passou com 101 negociações, rolagem interna e paginação a 390 e 1280 px. Visitas passaram a integrar Vendas IA. Não houve envio ao WhatsApp.

Atualizado em 15 de dezembro de 2026. O objetivo é cobrir os processos usados pela Nine Bike e migrar seus dados com rastreabilidade. A interface segue a identidade do Ninebike e pode reaproveitar a sequência das tarefas que a equipe conhece no Olist.

A base `6a1d5c1` de `main` e da branch publicada `claude/beautiful-darwin-caedbp` já continha o trabalho de `claude/ux-balcao` (`5cd02f8`) e `claude/ux-telas` (`3df63cd`). Ambos são ancestrais de `main`. Confira o destino da Vercel antes de publicar.

Em produção, o commit `88cc011` confirmou 54 migrações no domínio oficial. A sessão do proprietário abriu a busca de notas e o cadastro de emitente vazio com envio desativado. O endereço geral menciona Campos dos Goytacazes. Confirme a UF no cadastro fiscal e em XML autorizado. O [Corvo](https://www.corvo.tech/pt/docs/nfce) documenta NFC-e começando por SP. Até confirmar cobertura para a loja, mantenha o emissor atual. A correção de notas rejeitadas usa o ID do emissor e uma nova aprovação interna.

## Inventário inicial da conta

| Área | Evidência na conta Nine Bike | Ninebike e lacunas |
| --- | --- | --- |
| Clientes e fornecedores | Exportação atualizada sem filtro declarou 2.216 registros, divididos em cinco lotes. O cadastro tem dados gerais, documento, endereço principal e cobrança, canais de contato e pessoas vinculadas. A exportação separada declarou duas pessoas vinculadas. | Ficha permite editar endereços principal e de cobrança, inscrição estadual, isenção, contribuinte de ICMS, regime e e-mail de nota. A carga administrativa preserva papéis, aceita ausência de celular e copia os campos fiscais exportados quando reconhecidos. Pessoas vinculadas foram carregadas separadamente. Falta a fonte do endereço de cobrança. |
| Produtos | Exportação de ativos declarou 1.743 produtos além de variações, com quatro lotes e depósito geral. Os quatro arquivos somam 1.795 linhas. Há exportações próprias de composições de kits e fabricados no menu. | Catálogo e estoque estão em uso no Ninebike e já contêm uma carga anterior. Reconciliar registros por ID externo e SKU. Levantar inativos, kits, fornecedores de produto e arquivos de imagem antes de fechar a cobertura. |
| Estoque e compras | Estoques oferece seletor de depósito e inventário. Ordens de Compra e Notas de Entrada abrem pelo menu Suprimentos. A lista de Ordens de Compra estava vazia na conferência de 08/12. | Ninebike tem catálogo, inventário e controle de unidades. Reconciliar saldos e conferir o uso real de entrada fiscal, compras e transferências antes de reproduzir esses fluxos. |
| CRM, balcão e pedidos | Vendas oferece CRM, PDV, propostas, pedidos, devoluções, separação e expedição. | CRM, propostas, reservas, pedidos e Venda rápida existem. Confirmar quais jornadas a loja usa, seus estados e formas de exportar. |
| Financeiro | Caixa e Bancos oferece lançamento e transferência. Em 08/12, Contas a Receber mostrou 50 linhas na primeira página, com cliente, vencimento, saldo, valores recebidos, conta e documento de origem. Contas a Pagar estava sem resultados nos filtros aplicados. | Ninebike tem caixa, recebimento externo e contas a pagar com baixa parcial e estorno. Falta a lista de contas a receber com parcelas por cliente e saldo, além da conciliação bancária. Conferir cobranças e baixas do Olist antes de migrar o histórico. |
| Fiscal | Menu de Notas Fiscais e Notas Fiscais Consumidor. | Rascunho e aprovação humana existem. Na lista de NFC-e do Olist, quatro documentos constavam como emitidos no filtro dos últimos 30 dias em 08/12. Conferir XML, chave e cancelamentos para o histórico. Validar o emissor em homologação. |
| Oficina | Em 08/12, a lista de Ordens de Serviço mostrou 50 linhas na primeira página, com datas de abertura, previsão e conclusão. O formulário separa cliente, equipamento e série, problema, observações, peças, mão de obra, orçamento e previsão. [Formulário e fluxos do Olist](https://ajuda.olist.com/ordens-servico/ordens-de-servico). | Ninebike tem lista, ficha e cadastro em Atendimento → Ordens de serviço. Recepção, orçamento, cálculo, conclusão e cancelamento foram validados em ambiente de teste. Ainda faltam os vínculos com o catálogo, anexos, impressão, estoque, recebimento, fiscal e carga do histórico. |
| WhatsApp | A Karen roda no n8n. Uma visita fictícia gravada em homologação apareceu no relatório do Ninebike. | **Em produção (08/12, `15955f8`):** o fluxo comercial exclui reparo, revisão e outras demandas de oficina. O Ninebike protege a agenda, a atribuição de venda e os indicadores da comissão. Visita comercial com horário aparece na agenda e na ficha quando o celular identifica um cliente único. O evento sem hora fica no histórico. |

## Onde os dados ficam no Supabase

No Table Editor, troque o seletor de schema de `public` para `crm`, `inventory`, `sales`, `finance`, `fiscal`, `identity`, `integrations` ou `audit`. Cada schema organiza tabelas do mesmo assunto. A tabela `public.ninebike_migrations` guarda o nome e a data de execução de cada migração.

- Clientes e fornecedores compartilham `crm.contacts`. Os tipos de contato ficam em `crm.contact_roles` e a origem Olist fica em `integrations.olist_contact_import`.
- A tela **Authentication → Users** mostra os logins do Supabase. O perfil operacional fica em `identity.profiles` e o cargo em `identity.user_roles`. Em 08/12, produção tinha 2.216 contatos, três logins e um perfil com cargo registrado. A existência de um login por si só não concede acesso operacional.
- A aplicação usa a role PostgreSQL `ninebike_api` para chamar as funções de `api`, que aplicam permissões e executam as operações nas tabelas. No schema `api` ficam as funções, sem tabelas de negócio.

## Frentes assumidas em 9 de dezembro

Este chat passou a assumir também catálogo e fiscal. O roteiro com as entregas e verificações fica no [plano de implementação](../superpowers/plans/2026-12-09-visual-perfil-fiscal.md). A revisão fiscal do Corvo está em [Fiscal](../fiscal/corvo-avaliacao.md).

Para as fotos, os CSVs ativos têm 150 candidatos pelo nome (bicicleta, bike, scooter ou patinete). As 36 fotos principais foram convertidas para WebP, carregadas e verificadas pelo catálogo e pelo Storage de produção em 09/12. As 114 outras linhas candidatas vieram sem foto principal. A carga valida conjuntamente SKU e descrição, e preserva capas que já existam. Para repetir a prévia, execute `python scripts/import-olist-vehicle-photos.py --out <pasta-fora-do-Git> <quatro CSVs ativos>`. O relatório identifica as linhas sem foto e o resultado da carga.

## Repasse do trabalho

O [prompt para o Codex do sócio](repasse-ninebike.md) reúne fiscal, oficina, estoque, conciliação e critérios para a troca do Olist. Eduardo mantém as alterações do n8n e da Karen.

## Acesso da equipe

Em **Configurações → Equipe e acesso**, um proprietário pode convidar por e-mail ou criar a conta diretamente. O cadastro direto com nome de usuário, senha, cargo e e-mail opcional está no [PR #45](https://github.com/vexysoftware/ninebike/pull/45). Em 10/12, o banco de produção confirmou a migração do cadastro direto. O domínio ainda servia o commit `8912cd0` por limite de deploy da Vercel. Contatos, pedidos e produtos existentes ficam disponíveis conforme as permissões da loja, sem duplicar cadastros no primeiro login.

Vendedor e gerente operam a loja inteira, incluindo cadastros, estoque, vendas, caixa, financeiro e oficina. O menu Vendas IA, os relatórios, resumos e integrações da Karen ficam com proprietários. Em Vendas IA → Intenções, os proprietários consultam visitas com ou sem horário e acompanham o comparecimento quando há agendamento. Toda a equipe pode aprovar revisões fiscais. Configurar o emitente, solicitar cancelamento fiscal e gerenciar perfis ficam com o proprietário. O cadastro de vendedor importado do Olist continua sendo um contato. Cada pessoa da equipe precisa da própria conta de acesso.

## Campos exportados e mapeamento

**Contatos (39 colunas).** Identidade: ID, código, nome/razão social, fantasia, tipo de pessoa, situação e tipos de contato. Documentos: CPF/CNPJ, IE/RG, isenção, contribuinte e regime tributário. Endereço: logradouro, número, complemento, bairro, CEP, cidade e UF. Comunicação: fone, fax, celular, e-mails, site e e-mail de NF. Informações complementares: nascimento, naturalidade, sexo, estado civil, profissão, dados de filiação, duas colunas de observações, lista de preço, vendedor e limite de crédito. Conferir endereço de cobrança e anexos por outra fonte. Campos de filiação e documentos permanecem restritos, inclusive no histórico bruto.

**Produtos (64 colunas).** Identidade: ID, SKU, descrição, situação, marca, categoria, tipo, unidade, código do pai, variações, GTIN de venda e tributário. Comercial: preço, preço de custo, promoção, markup, fornecedor e código, garantia, prazo, encomenda e permissão de venda. Estoque: saldo por exportação, mínimo, máximo, localização, lotes e unidade por caixa. Fiscal: classificação, origem, IPI, enquadramento, CEST e EX TIPI. Logística e vitrine: peso, embalagem e dimensões, imagens internas e externas, vídeo, descrição complementar e campos de publicação. Conferir variações pelo ID e pela referência ao pai.

Não grave linhas incompletas no importador atual para atingir a contagem. Contatos sem celular, inativos, empresas, contatos com papéis múltiplos e colisões exigem tratamento próprio. Um estoque negativo, fracionado ou reservado precisa de reconciliação. Ausência de valor não equivale a zero.

## Sequência de entrega

1. Conferir os arquivos baixados pelo total de IDs distintos e recuperar os lotes ausentes. Levantar os campos e exportações complementares, incluindo inativos e históricos.
2. Criar uma prévia repetível com mídia, vínculos, duplicidades e diferenças. Preservar IDs, estados, datas e documentos. Manter os exportados e os relatórios com dados de pessoas fora do Git.
3. Validar clientes/fornecedores e produtos/variações no banco de homologação. Comparar campos nas telas. Depois reconciliar estoque, pedidos e financeiro e verificar que o reenvio não duplica nem movimenta histórico.
4. Aplicar a carga conferida no Supabase de produção, com backup, identificação do lote, recuperação definida e conferência de contagens, totais e vínculos. O corte entre sistemas depende da validação da loja.
5. Homologar a rotina completa do balcão e do fiscal. Validar em paralelo a visita da Karen na ficha e agenda, sem enviar WhatsApp durante os testes.

Referências: [Olist Clientes e Fornecedores](https://ajuda.olist.com/clientes-e-fornecedores), [Ações em lote de produtos](https://ajuda.olist.com/produtos/acoes-em-lote-e-gerenciamento-de-produtos), [Exportação de pedidos](https://ajuda.olist.com/pedidos/pedidos-de-venda-como-utilizar), [Integração n8n](n8n-ia.md).

## Conferência da carga

- **Tela de clientes e fornecedores:** a comparação na conta da loja em 08/12 mostrou categorias por tipo, busca por nome, código, fantasia e documento, filtros por situação e município, e colunas de documento, cidade e contato. A lista do Ninebike cobre essas operações, incluindo ordenação por nome e navegação entre páginas.

- **Catálogo em produção:** 1.795 produtos vinculados a 1.795 IDs de origem. O único ID a mais em relação à exportação anterior foi incluído com estoque a conferir. O saldo de origem era negativo e foi preservado no registro da importação. Atualizações dos produtos existentes e os saldos ainda precisam de reconciliação.
- **Contatos em produção (08/12/2026):** 2.216 IDs distintos, com 1.736 clientes, 449 outros, 21 sem tipo, 6 vendedores, 3 transportadoras e 1 fornecedor. A transação em prévia confirmou que todos eram novos. A verificação após gravar retornou os 2.216 na API da lista, zero divergências com os dados de origem e 338 clientes na fila **Celular a revisar**. O catálogo de contatos, os papéis e os vínculos de importação estavam vazios antes da carga. Pedidos e visitas permaneceram em zero. Em teste local, reaplicar o lote manteve uma única gravação na auditoria.
- **Produtos inativos:** 33 IDs, incluindo 16 variações. Nenhum duplica os 1.795 IDs da exportação ativa. Dos 33, 19 têm saldo de origem negativo e 10 não têm SKU. Uma variação compartilha o SKU indicado como referência do produto pai. O comando `python scripts/preview-olist-products.py <CSV inativo> --ativos <quatro CSVs ativos> --total-inativos 33 --total-ativos 1795` confere integridade e aponta vínculos que exigem revisão. O script `scripts/import-olist-archived-products.py` usa os mesmos arquivos e totais. Em homologação, a prévia foi revertida e a carga arquivou os 33 IDs com zero movimentos. O reenvio não criou duplicatas. Código de origem e referência ao agrupador ficam preservados no registro bruto, e a referência ambígua não é atribuída automaticamente. Aplicado em produção em 09/12 após prévia revertida. O banco confirmou 1.828 vínculos de catálogo, incluindo os 33 arquivados, uma entrada de auditoria e a contagem de movimentos inalterada em 33.
- **Pedidos em produção (10/12/2026):** o lote `olist-pedidos-2026-12-09` ficou registrado na auditoria após a importação. O Supabase confirmou 16.854 IDs distintos, 21.950 linhas e 16.853 pedidos vinculados a contatos, de julho de 2020 a dezembro de 2026. São 16.650 em aberto, 146 faturados, 54 em preparação e 4 cancelados. Após a carga, havia zero vendas operacionais, zero lançamentos de caixa e os mesmos 33 movimentos de estoque da última conferência. O arquivo preserva os descontos e as linhas de origem. Os 5.101 pedidos sem total final verificável ficam como **Total a conferir** na tela do PR #45. A consulta fica em **Vendas → Histórico de pedidos**. A prévia usa `python scripts/import-olist-order-history.py <ZIP> --expected 16854`. A repetição em banco isolado manteve as contagens.

### Estoque, oficina e aniversários

- **Estoque:** em 09/12, os 1.795 cadastros estavam pendentes e não havia movimentos. A posição do depósito geral exportada em 07/12 tinha 26 saldos positivos, 459 zeros e 1.310 negativos. Um saldo positivo pertence ao agrupador de variações. Foram abertos em produção os 25 produtos simples com preço e quantidade positiva, 196 unidades disponíveis, sem reaproveitar o saldo do agrupador. Zeros e divergências aguardam uma posição atualizada. `scripts/import-olist-opening-stock.py` gera prévia com reversão e protege movimentos existentes.
- **Oficina:** a exportação mensal de outubro a dezembro de 2026 tem 231 linhas de 140 ordens. O arquivo informa cliente, situação, datas, peças, serviços e valores. Foram gravadas 137 ordens em produção, com 137 IDs distintos e valor histórico de R$ 25.436,67 conferido após a carga. São 80 abertas, 54 concluídas e 3 orçamentos. Três ordens têm ID de cliente ausente no lote de contatos. Equipamento, série, problema e data de conclusão precisam de conferência na ficha. `scripts/import-olist-workshop.py` prepara a carga por ID e número de origem. Reexecutar o lote não duplica ordens. A carga não movimenta estoque, caixa ou fiscal.
- **Aniversários:** no lote de 2.216 contatos, o campo de nascimento está preenchido em três cadastros de pessoa jurídica. A recontagem dos arquivos em 10/12 confirmou zero datas preenchidas de pessoas físicas. O importador preenche o calendário com datas válidas de pessoa física e respeita datas já cadastradas no Ninebike.

## Percurso no navegador

Visita de operação e inspeção sem salvar transações na conta real.

| Ponto de entrada | Caminho observado | Continuidade |
| --- | --- | --- |
| Início e Cadastros | Painel, Clientes e Fornecedores, Produtos, Serviços, Categorias, Vendedores e Embalagens | Conferir campos e vínculos de categoria, embalagem e vendedor nas fichas e exportações. |
| Suprimentos | Controle de Estoques, Ordens de Compra e Notas de Entrada | Percorrer recebimento e ajuste. Conferir depósitos, saldo disponível, lançamentos e efeito de uma entrada cancelada. |
| Vendas | Busca no PDV por descrição, SKU e GTIN, quantidade, vendedor e cliente. Também foram abertas as listas de propostas, pedidos, notas e devoluções | Reproduzir o fluxo de balcão com busca, inclusão por Enter, carrinho e pagamento. Validar demais formulários e estados. |
| Finanças | Caixa, Contas a Pagar, Contas a Receber, parcelamentos e relatórios | Verificar baixa, estorno, conciliação e período a partir dos dados da loja. |
| Serviços | Contratos, Ordens de Serviço, Cobranças e relatórios | A conta tem ordens de oficina. Conferir emissão, anexos, impressão, contratos, cobranças e relatórios usados pela loja. |

## Aceite dos processos

A troca de sistema depende de validar cada processo da loja com os campos preenchidos, etapas, permissões, resultado e dados históricos conferidos. Um cadastro só fica validado depois de salvar, reabrir e conferir os vínculos. Em processos com saldo, baixa ou documento, o teste inclui repetição, cancelamento ou estorno e comparação do resultado.

| Processo | Evidência de aceite disponível | O que ainda impede o aceite |
| --- | --- | --- |
| Contatos | 2.216 registros e seus papéis conciliados em produção. As duas pessoas da exportação complementar foram vinculadas por documento e nome em produção após prévia. O painel permite cadastrar, editar e remover vínculos. | Obter endereços de cobrança e revisar 338 celulares. Conferir os campos complementares usados pela loja. |
| Produtos e estoque | 1.828 IDs de origem vinculados em produção, incluindo os 33 arquivados. | Validação das variações e imagens, reconciliação do custo, preço, saldo, depósito e itens sem SKU. |
| Balcão, pedidos e devoluções | Venda rápida e recebimento externo com testes de pedido e caixa. | Olist tem devoluções registradas por pedido e por nota fiscal. Conferência física e reembolso pela ficha passaram nos testes do PR #39. O deploy do commit 62daa27 foi bloqueado pelo limite de builds da Vercel. Faltam vale-troca, vínculo fiscal e migração do histórico. Separação e expedição estavam vazias nos filtros consultados. |
| Financeiro | Contas a Receber publicado em `6861335`. A lista e o formulário abriram no domínio oficial. Em teste, foram verificados cadastro avulso, agenda de parcelas do pedido, filtros, vencimento, baixa externa parcial e total, estorno, cancelamento avulso e permissões. | Conciliação bancária, taxas e antecipações, anexos, marcadores e histórico do Olist. Conferir também os tipos de lançamento parcelado usados na loja. |
| Suprimentos | Catálogo, inventário e controle de unidades. | Conferir entrada fiscal, transferências e compras com registros da loja. A lista de ordens de compra estava vazia no filtro consultado. |
| Oficina | Produção, commit `5fbb51e`. A lista e o formulário abriram com sessão de proprietário e a migração foi confirmada em `/api/health`. No banco de testes foram verificados cálculo, visibilidade, transições, idempotência, auditoria e isolamento da venda e comissão. O teste de navegador abre o cadastro pela ficha, aprova, conclui e reabre a ordem em 375 px. | Conferir baixa de peças, recebimento, emissão, impressão, anexos e histórico com a operação da loja. A conclusão atualmente registra a etapa operacional. |
| Fiscal | Rascunho vinculado à venda com aprovação manual. | Emissor validado em homologação para os documentos da loja, cancelamento, XML e histórico. |
| Karen | Vendas IA reúne as intenções de compra e visita. Em produção, o resumo permanece somente para leitura. Os fluxos do n8n foram publicados com orientação de 3 a 5 frases e limite de 2.400 caracteres. Reparo e revisão ficam fora dos indicadores comerciais. | Revalidar atendimento fictício → visita ou intenção → contato único → venda presencial com recebimento → rascunho fiscal, incluindo a geração do novo resumo. |

### Balcão e devoluções

- Em produção no commit `71e9e4b`, o domínio confirmou 39 migrações e banco disponível. A Venda rápida e as propostas abrem sem configuração prévia. Em teste, as jornadas passaram por proposta, pedido, recebimento externo e revisão fiscal.
- A aba **Compradores** no diretório usa o pedido confirmado ou encerrado visível para a pessoa autenticada. O papel cadastral de cliente e o histórico de negociação permanecem independentes. Pedidos cancelados ficam fora do filtro. Compras antigas no Olist entram na contagem após conciliação do histórico.
- A ficha da venda registra solicitação parcial ou total e a conferência separa itens aptos para venda de itens em inspeção, com rastreio por série. Para pedidos integralmente pagos no Ninebike, o reembolso usa o preço e o desconto históricos dos itens. A equipe pode registrar uma saída em dinheiro ou a referência do reembolso externo. Pagamentos parciais, vale-troca, resolução de itens retidos em inspeção e nota de devolução continuam pendentes.
- No Olist, a lista já tinha devoluções com referência tanto ao pedido quanto à nota. O fluxo oficial permite devolução parcial por quantidade, retorno ao depósito e vale-troca. Os testes da conferência cobrem devolução repetida, item com série e produto avariado. O vínculo com o documento fiscal de origem ainda precisa ser implementado. [Devoluções de vendas no Olist](https://ajuda.olist.com/pedidos/devolucoes-de-vendas?from_search=214134769&swifty_search_highlight=Devolu%C3%A7%C3%B5es+de+vendas)

### Contas a receber

Na conferência de 08/12 em [Finanças → Contas a Receber](https://erp.olist.com/contas_receber), a lista com o filtro de vencimento dos últimos 30 dias indicava 731 em aberto. A primeira página incluía cobranças únicas e parcelas identificadas pelo número da parcela e pelo pedido de venda de origem. O formulário de lançamento avulso foi aberto e fechado sem gravar.

- **Lista e filtros:** cliente, histórico, vencimento, valor, saldo, valor líquido, valor recebido, data do recebimento, conta, antecipação, data de emissão, documento de origem, marcadores, meio e integrações. Há filtros por situação, meio e vencimento.
- **Cadastro:** cliente, vencimento, valor, emissão, número do documento, histórico, categoria, forma de recebimento e ocorrência. O formulário oferece lançamento único, parcelado e recorrências semanal, quinzenal, mensal, trimestral, semestral e anual. Há abas de anexos e marcadores.
- **Implementação no Ninebike:** Financeiro → Contas a receber cadastra cobranças avulsas e, pela ficha da venda, agenda parcelas para pedidos confirmados ainda sem recebimentos. Cada parcela tem valor, vencimento e baixas próprias. A baixa registra um recebimento externo já realizado e, para venda vinculada, atualiza o saldo pelo mesmo lançamento usado pelo pedido. As parcelas usam o primeiro vencimento e avançam no intervalo escolhido. O proprietário estorna baixas com motivo e pode cancelar contas avulsas sem baixas vigentes.
- **Aceite:** conferir um pedido parcelado e uma conta avulsa, busca e filtros, baixa parcial e total, estorno, soma das parcelas e reflexo no saldo. Na carga do Olist, comparar identificador, pedido, conta, vencimento, saldo e recebimentos. Repetir a carga sem criar novos lançamentos de caixa.
- **Primeira exportação conferida:** os dois CSVs por vencimento, de 08/11 a 08/12/2026, somaram 500 + 232 linhas, com 732 IDs distintos e todos em aberto. Todos os históricos incluem o número de pedido. Em 725 linhas, o nome exportado é somente “Consumidor Final”. O ID do CSV identifica o recebível. O arquivo não traz o ID do contato. A conciliação depende do pedido de origem e da exportação dos demais períodos e situações. Os CSVs permanecem fora do repositório e o lote ainda não foi gravado.
- **Conciliação com pedidos:** a prévia com a exportação completa vinculou 731 de 732 recebíveis a 701 pedidos por número único. Um recebível ficou sem pedido correspondente. O lote tem títulos em aberto sem recebimentos registrados. Antes de importar o saldo operacional, faltam conferir a situação dos títulos, identificar o registro sem vínculo e verificar os demais períodos. A prévia não grava dados e rejeita IDs de recebíveis duplicados e cabeçalhos conflitantes. Execute `python scripts/preview-olist-order-receivables.py --pedidos <ZIP ou CSV de pedidos> --recebiveis <CSV de contas a receber> <outros CSVs>`.

## Prévia reproduzível de contatos

Use `python scripts/preview-olist-contacts.py --expected 2216 <arquivos CSV ou XLSX>` com os cinco lotes de clientes e fornecedores de 08/12. Para uma nova exportação, informe a quantidade exibida no Olist. O comando imprime apenas contagens, verifica IDs de origem e interrompe lotes incompletos ou com IDs repetidos. A opção `--private-output <arquivo fora do checkout>` guarda os campos originais e os indicadores de revisão por ID para a próxima etapa da carga. O arquivo de pessoas vinculadas é um insumo separado. O comando não acessa banco algum.

Um número brasileiro com formato de celular em **Fone** vira sugestão quando falta um celular válido em **Celular**. Dois números móveis divergentes ficam sem sugestão. Telefones compartilhados e documentos repetidos aparecem para revisão, com os registros de origem preservados separadamente. O documento na prévia serve para comparar duplicidades. A validação do dígito e a reconciliação com o cadastro atual são verificações da etapa de gravação.

### Gravação administrativa

1. Aplique as migrações no banco isolado. Gere a prévia privada e execute `node scripts/import-olist-contacts.mjs <prévia privada.json> 2216` com `DATABASE_URL` apontando para esse banco. A transação é revertida ao final. Use a quantidade conferida do lote.
2. Compare os totais por papel e os pendentes. Use `OLIST_IMPORT_OWNER_EMAIL` para indicar o responsável quando houver mais de um proprietário ativo. Os cadastros marcados como vendedor no Olist não ganham conta nem permissão no Ninebike.
3. Rode com `--apply`, repita e verifique zero inclusões na repetição. Divergências com dados carregados antes ou contatos do Ninebike interrompem toda a transação. Use produção somente após a conferência e o backup indicados acima.

O script grava os campos canônicos suportados e guarda os demais no registro privado vinculado pelo ID de origem. A planilha principal não inclui o endereço de cobrança, que pode ser preenchido na ficha. A exportação de pessoas vinculadas ainda precisa ser reconciliada. Um número compartilhado ou divergente fica no registro de origem. O contato só ganha celular operacional depois de conferência humana, mantendo a atribuição da Karen independente dessas sugestões.

O lote `olist-2026-12-08-2216` está registrado em `audit.audit_events`. A cópia da preparação fica restrita ao esquema administrativo `integrations`, assim como os vínculos e os dados originais. Para investigar erro ou duplicidade depois da carga, localize o cadastro pelo ID do Olist e confira vínculos com pedidos, visitas e alterações feitas pela loja antes de qualquer correção.

### Pessoas vinculadas

Use `node scripts/import-olist-contact-associates.mjs <CSV de pessoas vinculadas> 2` com uma conexão administrativa no banco de teste. O script exige um único contato de origem com documento e nome correspondentes. A prévia reverte a transação. Em PostgreSQL isolado, com o lote principal de 2.216 contatos, a carga criou dois vínculos, a repetição criou zero e a auditoria preservou a origem. A opção `--apply` grava após a conferência. Nenhum CSV precisa entrar no Git.

## Entregas de 10/12/2026 — ordens de serviço e catálogo

Estado: **teste** (local). Evidência: `tests/db/workshop-delete.test.ts`, `tests/db/product-archive.test.ts` e conferência no navegador com dados fictícios.

- **Apagar ordem de serviço.** Exclusão lógica com auditoria (autor, data e hora, antes e depois, motivo).
  - Elegível: orçamento, aberta ou cancelada, criada no Ninebike.
  - Preservadas: em andamento, finalizadas e importadas do Olist. Nesses casos, a ficha explica o motivo e oferece Cancelar ordem quando cabe.
  - O vendedor apaga só a ordem que ele criou; a gerência e o proprietário apagam qualquer uma elegível.
  - O servidor confere versão e permissão. A ordem apagada some da lista e da ficha e não aceita mais edição.
- **Retirar do catálogo e restaurar.** Botão visível na página do produto, com as consequências explicadas e aviso de estoque físico restante.
  - Movimentos, itens de pedido e SKU ficam preservados. O SKU continua reservado.
  - O produto some da busca, da venda rápida e de propostas, e restaurar devolve tudo.
  - As duas ações ficam auditadas com antes e depois.
- **Pendente:** merge, publicação e conferência no domínio oficial.
