# Refinamento do Ninebike, catálogo, perfil e fiscal

## Objetivo
Melhorar as telas operacionais dos prints, permitir fotos e nome próprios e avançar a migração com evidência.

## Arquitetura
O calendário e o recorte usam os componentes do Ninebike. A galeria usa o bucket privado existente. A imagem pequena do perfil faz parte da sessão individual. O fiscal passa pela aprovação humana existente e só avança com requisitos oficiais confirmados.

- [x] Ajustar Venda rápida, Caixa e Integrações e verificar desktop, celular, teclado e os dois temas.
- [x] Converter PNG, JPEG e WebP no recorte, publicar a nova capa após validação e verificar recarga.
- [x] Persistir nome e avatar na sessão individual. Verificar a troca com dois perfis fictícios.
- [x] Conferir imagens dos CSVs do Olist pelo ID externo. Gravar apenas fotos identificadas e verificadas.
- [x] Atualizar o mapa de migração e registrar o contrato do Corvo, a cobertura da UF e o que impede a emissão homologada.
- [ ] Rodar typecheck, build, testes de banco e navegador. Confirmar commit e migração em produção após o merge.
