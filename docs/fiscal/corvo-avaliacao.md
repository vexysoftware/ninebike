> Atualização de 15/12/2026. Consulte a [operação fiscal](operacao.md) para o estado do adaptador e os limites atuais. A análise abaixo é histórica.

# Corvo para o fiscal do Ninebike

Revisão de 9 de dezembro de 2026. Esta avaliação substitui a conclusão preliminar de 7 de dezembro. Foi conferido o repositório Corvo no commit `11d3782543d04597c68258e8f34e3e6423b20418`, com README, self-hosting, contratos da API, limitações fiscais e roteiros de homologação.

## O que está disponível

- A documentação atual anuncia NF-e de produtos (55) em produção para empresas do Simples Nacional em todos os estados e NFC-e de balcão (65) começando por São Paulo. A instalação própria inicia com produção desabilitada. A documentação pública e o roteiro versionado de NFC-e têm descrições diferentes sobre a liberação em produção. A conta e a UF da Nine Bike precisam ser verificadas antes de depender do Corvo no balcão. [NF-e](https://www.corvo.tech/pt/docs/nfe) · [NFC-e](https://www.corvo.tech/pt/docs/nfce) · [Instalação própria](https://github.com/corvo-technology/corvo-nfse/blob/11d3782543d04597c68258e8f34e3e6423b20418/SELF_HOSTING.md)
- A autorização de nota real passa pela SEFAZ mesmo com o Corvo. O roteiro pede empresa cadastrada, inscrição estadual credenciada e certificado A1. A NFC-e usa QR Code v3, que a documentação informa dispensar CSC. A licença do repositório é AGPL-3.0. Instalação própria requer infraestrutura, banco e armazenamento. [Roteiro do Corvo](https://github.com/corvo-technology/corvo-nfse/blob/11d3782543d04597c68258e8f34e3e6423b20418/docs/fiscal/runbooks/nfce-homologacao.md)
- Para a oficina, NFS-e se refere a serviços e depende do cadastro e do município. A venda de uma bicicleta usa o fluxo de mercadoria. [NFS-e no Corvo](https://www.corvo.tech/pt/docs)

## Integração a validar

1. Confirmar UF, IE, regime, ambiente, emissor e série com o responsável fiscal. Obter a empresa de teste e certificado em ambiente protegido. As chaves ficam no servidor.
2. Reaproveitar o rascunho da venda e o hash da revisão existente. A validação a seco usa `POST /v1/invoices/validate`. O contrato de balcão inclui `type: "nfce"`, `companyId`, presença, itens, forma de pagamento e destinatário quando exigido. O rascunho atual tem NCM, CFOP, unidade, quantidade, preço e desconto. Conferir CSOSN, origem da mercadoria e enquadramento por item com o responsável fiscal. [Contrato de NFC-e](https://www.corvo.tech/pt/docs/nfce)
3. Após aprovação humana da revisão exata, emitir apenas sob ação manual, usar a mesma chave de idempotência para reenvios e persistir o identificador retornado. Consulta e conciliação distinguem fila, rejeição e autorização. Anexar XML e DANFE da mesma nota autorizada. [Arquivos e webhooks](https://www.corvo.tech/pt/docs/nfe-files)
4. Em homologação, testar dados fictícios, autorização, rejeição, repetição, retorno assíncrono e cancelamento. No Ninebike, a transmissão continua desabilitada até a homologação. O vínculo de nota autorizada externamente permanece disponível.

## Responsabilidade

A execução passa para o trabalho coordenado nesta sessão. O histórico da avaliação anterior fica no Git. Em 09/12, as configurações fiscais em produção retornaram emitente, UF e regime sem preenchimento. A conta de homologação do Corvo e o certificado são dependências para executar a validação real.
