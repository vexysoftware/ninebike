# Corvo como emissor — avaliação preliminar (07/12/2026)

Fonte: `github.com/corvo-technology/corvo-nfse`, commit `ae885fa` (07/12/2026), licença AGPL-3.0-only. Li o README, `docs/fiscal/limitations.md`, os runbooks `nfe-homologacao.md` e `nfce-homologacao.md` e `api/src/infra/external/nfe/sefaz/endpoints.ts`. Ainda não executei nada.

## O que o próprio projeto declara

- **NFS-e (serviços):** é o produto em produção. Serve para a oficina, se a loja emitir nota de serviço.
- **NF-e (modelo 55) e NFC-e (modelo 65):** só funcionam em homologação. A produção fica bloqueada por `NFE_PRODUCTION_ENABLED=false` (`422 NFE_PRODUCTION_DISABLED`).
- **NFC-e só existe para SP.** Outras UFs respondem `422 UF_NOT_ENABLED`. As UFs atendidas pela SVRS no modelo 65 ainda estão sem endereço.
- **Regime:** foco em MEI e Simples Nacional, com CSOSN 101, 102, 400 e 500 por item.
- **Implantação:** Docker Compose com API, worker, PostgreSQL, Redis, S3 (LocalStack) e a calculadora RTC; Node 24. **Não roda no Cloudflare nem na Vercel.** Precisa de um servidor próprio, sempre ligado.

## Leitura para a Ninebike (venda de bikes e acessórios)

- **Bloqueio principal:** a venda de balcão precisa de NFC-e em produção, que o Corvo ainda não oferece. Fora de SP, ele não atende nem em homologação.
- **Custo real:** o software é grátis, mas o servidor não. Para Postgres, Redis e S3 sempre ligados, a estimativa é de US$ 10 a 25 por mês numa VPS, mais manutenção e atualizações de schema da Sefaz por conta de vocês.
- **AGPL-3.0:** usar o Corvo sem modificar, como serviço separado, não obriga a abrir o código do Ninebike. Se modificarem o Corvo e oferecerem pela rede, precisam publicar as modificações.
- **Oficina:** a NFS-e nacional do Corvo está em produção. Pode ser avaliada separadamente se a loja emitir nota de serviço; depende do município aderir ao padrão nacional.

## Próximos passos

1. **UF, regime, município e CSC** da loja, informados pelo proprietário ou pelo contador. Sem a UF não dá para concluir nada.
2. Se a loja for de **SP**: prova em homologação com pedido fictício, cobrindo autorização, rejeição, reenvio, consulta, cancelamento, XML e protocolo. Precisa de VPS de teste e certificado A1.
3. Comparar com o emissor atual da loja (Olist/Tiny) e com alternativas pagas de baixo custo (Focus NFe, Nuvem Fiscal), em custo total por mês.

**Recomendação provisória:** não trocar o emissor agora. A NFC-e de produção, necessária no balcão, ainda não está pronta no Corvo.
