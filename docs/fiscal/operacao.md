# Operação fiscal do balcão

## Uso na loja

1. Confirme a venda. Abra o rascunho no pedido ou localize-o em Notas fiscais pelo nome do cliente, pedido, número ou chave. A confirmação da venda não transmite dados ao emissor.
2. Confira o destinatário, o modelo, os valores da venda, os códigos fiscais, o tipo de cartão quando necessário e os pagamentos. O cadastro da loja fica com o proprietário. A aprovação da revisão é permitida a qualquer pessoa ativa da equipe. Corrija o rascunho, salve e valide. Qualquer edição salva exige nova aprovação.
3. Use **Aprovar esta revisão** e confira o pedido, nome e total. O sistema guarda a pessoa, hora, versão e hash. A aprovação é interna. Se houver emissão por fora, o proprietário registra a chave uma única vez e evita novo envio.
4. Quando o emissor estiver configurado e homologado, use **Enviar para emissão** e confirme. Aguarde e use **Atualizar situação**. O protocolo e a chave são preenchidos após autorização em produção. O XML e o DANFE ficam disponíveis quando o emissor entrega os arquivos. O envio de e-mail está desativado.
5. O proprietário pode solicitar cancelamento de uma nota autorizada via Corvo, com justificativa. Consulte até confirmar o resultado. A movimentação de caixa e estoque é tratada separadamente. Uma venda com emissão em andamento ou autorizada fica protegida contra cancelamento direto.
6. Se faltar resposta, consulte a situação. A recuperação usa a referência da nota e não repete o envio. Se o emissor não localizar uma nota única, mantenha o documento bloqueado e confira no painel fiscal. Não refaça a venda para contornar o bloqueio.
7. Em caso de rejeição confirmada, selecione **Corrigir nota rejeitada**, ajuste os campos, salve, valide e aprove a nova revisão. Só então clique em **Reenviar correção**. O Corvo mantém o documento, o modelo e a numeração. Denegação, descarte e inutilização exigem conferência com o responsável fiscal.

## Ativação pelo responsável técnico

O adaptador usa a API hospedada em https://api.corvo.tech/v1. Confira com o contador UF, regime, inscrição estadual, certificado A1, credenciamento, séries e próximo número, cadastro fiscal dos itens e parâmetros padrão da empresa. Confira custos e permissões no provedor. A integração atual atende mercadoria no Simples, com NFC-e restrita ao balcão de SP e NF-e com código IBGE e indicador de IE. Frete em vários itens, pagamentos sem equivalência direta e serviços precisam de conferência externa. O suporte a NFS-e de oficina continua fora desta integração.

Configure apenas no backend isolado de homologação `CORVO_MODE=test`, `CORVO_COMPANY_ID` (UUID) e `CORVO_API_KEY` de teste. Use empresa e certificado aptos e permissões de consulta à empresa, consulta e emissão de documentos e cancelamento. Não use banco de produção para o ensaio. Previews da Vercel são desabilitados porque podem compartilhar a base real. A chave fica no cofre do ambiente. Não a inclua em mensagens, commits ou variáveis do navegador.

Homologue com a loja a venda, rejeição, aprovação manual, autorização, consulta, arquivos e cancelamento. Só depois configure as variáveis de produção com `CORVO_MODE=live` e as credenciais correspondentes e publique. Em caso de incidente, desabilite o modo e publique, preserve as reservas e confira as emissões em processamento antes de reativar. Nenhum teste automatizado do repositório transmite para a SEFAZ. A simulação de provedor não comprova autorização fiscal.

Referências do contrato [NF-e](https://www.corvo.tech/pt/docs/nfe-issue), [NFC-e](https://www.corvo.tech/pt/docs/nfce), [acesso](https://www.corvo.tech/pt/docs/authentication) e [implementação Corvo](https://github.com/corvo-technology/corvo-nfse).
