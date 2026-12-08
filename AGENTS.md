# Ninebike OS — instruções do projeto

Leia [a retomada e o mapa do Olist](docs/operations/migracao-olist.md) antes de alterar qualquer módulo. Use também as especificações e o histórico de testes referenciados no [README](README.md). Atualize o mapa quando uma entrega mudar de estado, com o ambiente e a evidência.

- O trabalho continua no repositório compartilhado. Confira `origin/main` e a branch publicada antes de começar. Preserve entregas anteriores e revise o histórico antes de reaplicar qualquer trabalho de outra branch.
- A meta é cobrir as operações que a Nine Bike usa no Olist com fluxos e interface próprios. Confira a conta ativa, os campos e os dados exportados. Separe, no mapa, o que aparece no menu, o que tem uso observado e o que falta verificar.
- A assistente do WhatsApp é **Karen**. Eduardo conduz o n8n. Testes de integração usam dados fictícios e não disparam para clientes nem para o grupo de equipe. Visita sem horário fica no histórico. Intenção só entra como venda atribuída depois da confirmação da venda presencial.
- Migrações de dados usam os identificadores externos quando disponíveis e reconciliação antes da gravação. Preserve o histórico e investigue colisões de CPF/CNPJ, celular ou SKU sem fundir automaticamente. Valide a repetição do mesmo lote, contagens e totais em teste. Use o Supabase de produção da Nine Bike somente com lotes conferidos e recuperação definida. Mantenha arquivos reais, chaves e credenciais fora do Git.
- Recebimentos externos ficam vinculados ao pedido e não duplicam o caixa. Documentos históricos são importados como histórico. A transmissão de nota nova exige aprovação humana e emissor homologado.
- Reaproveite componentes e contratos existentes. Use Ponytail para manter mudanças pequenas e Emil para revisar teclado, foco, estados da interface e animações. Confira a jornada normal no navegador quando mudar uma tela.
- Antes de concluir uma entrega, rode as verificações aplicáveis e registre o resultado em teste, homologação ou produção conforme a evidência.
