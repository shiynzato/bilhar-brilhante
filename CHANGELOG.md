# Changelog

Versões seguem o formato `MAIOR.MENOR.PATCH`. Cada versão é uma tag no git (`git tag`).

## v0.2.0: revisão antes do primeiro teste
- Banco reescrito de forma consolidada (`supabase/schema.sql`), rodável em banco vazio.
- Senha de admin: 5 erros em 15 minutos bloqueiam novas tentativas do operador. Senha errada agora retorna `{ ok: false }` em vez de erro, para a tentativa ficar registrada.
- `profiles`: o app não lê mais `pin_hash`.
- Tabelas de movimento sem permissão de escrita direta; todas as escritas passam por funções.
- Estoque: venda dá baixa, cancelamento devolve, entrada e ajuste registrados.
- Taxa de serviço (0% ou 10%) aplicada só por escolha do operador.
- Devolução de fichas (3,50 cada) com senha do admin.
- Alertas de novo pedido e pedido pronto no app, sem depender de impressora.
- App: verifica se `web/config.js` foi preenchido antes de iniciar.

## v0.1.0: primeiro rascunho (não publicado)
- Mesas, contas, pedidos, caixa, relatórios e cadastros.
- Backup e restauração com `pg_dump` / `pg_restore`.
