# Changelog

Versões seguem o formato `MAIOR.MENOR.PATCH`. Cada versão é uma tag no git (`git tag`).

## v0.5.0 (não publicado): insumos e ficha técnica
- Insumos (carne, farinha, sal...) separados das bebidas prontas. Cadastro em Cadastros → Insumos.
- Ficha técnica por porção: quanto de cada insumo sai de 1 porção (Cadastros → Produtos → Ficha técnica).
- Venda de porção dá baixa nos insumos; cancelamento devolve exatamente o que foi baixado.
- Custo da porção calculado pela ficha e pelo último custo de compra de cada insumo.
- Compra de insumo informa o valor total pago; o custo por unidade é calculado.
- Estoque com abas Bebidas (revenda) e Insumos (cozinha).
- Banco já existente: rodar `supabase/atualizacao_insumos.sql` uma vez (depois de `atualizacao_estoque.sql`).

## v0.4.0 (não publicado): estoque com compra e venda, login por usuário
- Entrada de estoque pede preço de compra e preço de venda juntos; a venda atualiza o preço do produto.
- Tela de Estoque mostra compra, venda e margem de cada produto, quantos itens precisam de reposição e o valor parado em estoque.
- Login com nome de usuário (e-mail interno `usuario@bilhar.app`); contas antigas continuam entrando com e-mail.
- Botões maiores e com resposta ao toque.
- Banco já existente: rodar `supabase/atualizacao_estoque.sql` uma vez.

## v0.3.0: criar funcionários pelo app e instalar no celular
- Novo funcionário criado pelo admin em **Cadastros**, via Edge Function `criar-funcionario` (a chave secreta fica no servidor).
- Instalação como app no Android (botão Instalar) e no iPhone (passo a passo).
- Ícones e manifesto do app; service worker sem cache, para o app sempre usar a versão nova.
- Tela de login mostra o motivo exato do erro.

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
