# Bilhar Brilhante — sistema de comandas

App para celular/computador dos operadores, com banco de dados no Supabase.

## O que tem

| Tela | Quem usa | O que faz |
|---|---|---|
| **Mesas** | todos | Mostra mesas livres/ocupadas (8 hoje, quantas quiser). Abre conta por **nome ou número de ficha**. Balcão para consumo sem mesa. |
| **Conta** | todos | Lança bebidas, pratos e fichas. "Enviar" gera o pedido para **cozinha** ou **bar**. |
| **Cozinha/Bar** | cozinha, bar | Lista os pedidos com alerta sonoro, imprime o ticket se houver impressora (ex.: `Mesa 5 — 1x Cerveja Heineken 600ml`) e marca Preparando / Pronto / Entregue. |
| **Caixa** | operadores | Recebe (dinheiro, Pix, débito, crédito), aceita pagamento parcial, devolve fichas não usadas (com senha do admin), fecha a conta quando o saldo zera, mostra o troco. |
| **Relatórios** | admin | Por dia, por produto (qtd, faturamento, custo, margem, % da receita e % do lucro), formas de pagamento, contas fechadas e cancelamentos. Exporta CSV para o Excel. |
| **Cadastros** | admin | Produtos (bebidas, pratos, fichas), mesas, funcionários e a senha de autorização do admin. |

Regras já implementadas no banco (não dependem do app):
- **Ninguém apaga lançamento.** Cancelar = marcar como cancelado, com motivo e quem autorizou, e o registro fica no log.
- **Cancelar item exige senha do administrador** (ou ser admin logado). Conta fechada não aceita cancelamento.
- **Preço vem do banco**, não do celular. Mudar o preço depois não altera contas antigas (o preço do lançamento fica gravado).
- **Trocar de cliente na mesa** = abrir uma nova conta na mesa. A conta anterior segue no caixa até ser paga.
- **Log de auditoria** (`audit_log`) registra abertura de conta, pedidos, cancelamentos, recebimentos e alterações de funcionários.

## Estrutura

```
bilhar-brilhante/
├── supabase/schema.sql      ← banco: tabelas, regras de acesso, funções, cardápio de exemplo
├── web/                     ← o app (index.html, app.js, styles.css, config.js)
├── scripts/backup.ps1       ← backup do banco
├── scripts/registrar-backup.ps1  ← agenda o backup todo dia
├── scripts/restaurar.ps1    ← restauração (com confirmação)
└── backups/                 ← os arquivos de backup ficam aqui (criada no 1º backup)
```

---

## 1. Criar o projeto no Supabase

1. Crie uma conta em supabase.com e um projeto novo. Escolha a região **South America (São Paulo)**.
2. Guarde a senha do banco em um gerenciador de senhas.
3. Em **Project Settings → API**, copie:
   - **Project URL**
   - **anon public key** (não use a `service_role`)
4. Abra `web/config.js` e cole esses dois valores.

## 2. Criar as tabelas

1. No Supabase, abra **SQL Editor → New query**.
2. Cole o conteúdo inteiro de `supabase/schema.sql` e clique em **Run**.
3. Confira em **Table Editor**: tabelas `mesas` (com 8 linhas) e `produtos` (cardápio de exemplo).

O arquivo pode ser rodado de novo sem problema.

## 3. Criar o primeiro administrador

1. **Authentication → Users → Add user → Create new user**. Informe seu e-mail e uma senha e marque **Auto Confirm User**.
2. No SQL Editor, troque o nome e rode:
   ```sql
   update public.profiles set role = 'admin', nome = 'Seu Nome' where id = (select id from auth.users where email = 'seu@email.com');
   ```
3. Abra o app, entre, vá em **Cadastros → Minha senha de admin** e defina a senha de 4 a 8 números (é ela que autoriza cancelamentos).

Para cada funcionário: **Authentication → Users → Add user** (com "Auto Confirm User"). O perfil é criado sozinho como *operador*. Depois, o admin ajusta nome e papel em **Cadastros → Funcionários**.

> Operador não vê Cadastros nem Relatórios e não cancela sem a senha do admin.

## 4. Instalar no celular como app

Depois de abrir o endereço do app no celular (HTTPS, como o do Cloudflare):
- **Android (Chrome):** toque no botão **📲 Instalar** no topo, ou no menu ⋮ → **Instalar app**. Fica um ícone na tela inicial, que abre sem a barra do navegador.
- **iPhone (Safari):** toque em **Compartilhar** (quadrado com seta) → **Adicionar à Tela de Início**. O botão **📲 Instalar** mostra esse passo a passo.

## 4b. Colocar o app no ar (para usar pelo celular)

O app é um site. Ele precisa de endereço `https://` para funcionar no celular. Opções:
- **Netlify Drop** (arrastar a pasta `web/` em app.netlify.com/drop), ou **GitHub Pages**.
- Teste local: abra `web/index.html` no navegador do computador (funciona para testar, mas não no celular).

No celular: abra o endereço no Chrome e escolha **Adicionar à tela inicial**. Fica com ícone, como um app.

Cada operador entra com o próprio e-mail e senha.

### Criar funcionários pelo próprio app (uma vez só)

O botão **+ Novo funcionário** (em **Cadastros → Funcionários**) chama uma função do servidor, porque criar login exige a chave secreta do Supabase. Para ativá-la:

1. No Supabase, abra **Edge Functions → Deploy a new function** (ou **Create a new function**).
2. Nome: `criar-funcionario`.
3. Cole o conteúdo de [supabase/functions/criar-funcionario/index.ts](bilhar-brilhante/supabase/functions/criar-funcionario/index.ts) e clique em **Deploy**.

Depois disso, o administrador preenche nome, e-mail, senha inicial e papel, e a pessoa já entra. Ela pode trocar a senha depois, se o Supabase permitir (ou você redefine pelo painel).

## 5. Impressora da cozinha e do bar

- Use uma impressora térmica de **80 mm** (ou 58 mm, ajustando a largura).
- Para imprimir **sem janela de confirmação**, no computador da cozinha crie um atalho do Chrome com a opção `--kiosk-printing` e deixe a tela **Cozinha/Bar** aberta. Em **Imprimir sozinho neste aparelho** escolha *Só cozinha*, *Só bar* ou *Cozinha e bar*.
  Exemplo de atalho (destino): `"C:\Program Files\Google\Chrome\Application\chrome.exe" --kiosk-printing "https://SEU-ENDERECO"`
- Sem essa opção, o botão **Imprimir** abre a caixa de impressão normal.

## 6. Backup (não perder o banco)

Dois níveis de proteção:

**a) Backup automático do Supabase**: planos pagos (Pro) fazem backup diário com restauração. No plano gratuito **não há backup automático** e o projeto pode ser pausado após uma semana sem uso. Por isso o item (b) é importante, e considere o plano Pro quando o movimento crescer.

**b) Backup por script, no seu computador (Windows)**

1. Instale o **PostgreSQL** com a opção *Command Line Tools* (só para ter o `pg_dump`): postgresql.org/download/windows.
2. No Supabase, clique em **Connect** (botão no topo) e copie a string **Session pooler**. Ela tem este formato:
   `postgresql://postgres.SEUID:SUA_SENHA@aws-0-sa-east-1.pooler.supabase.com:5432/postgres`
   Se a senha tiver caracteres especiais (`@ # % / :`), troque-os pelo código URL (ex.: `@` vira `%40`).
3. Grave a string como variável do usuário (rode **uma vez**, no PowerShell, substituindo pelo seu valor; **não cole a senha no chat**):
   ```powershell
   [Environment]::SetEnvironmentVariable('BILHAR_DB_URL', 'postgresql://postgres.SEUID:SUA_SENHA@aws-0-sa-east-1.pooler.supabase.com:5432/postgres', 'User')
   ```
   Feche e abra o PowerShell depois disso.
4. Teste um backup manual, dentro da pasta `bilhar-brilhante`:
   ```powershell
   powershell -ExecutionPolicy Bypass -File scripts\backup.ps1
   ```
5. Agende o backup diário (04:00):
   ```powershell
   powershell -ExecutionPolicy Bypass -File scripts\registrar-backup.ps1
   ```

Os arquivos `bilhar_AAAA-MM-DD_HH-mm.dump` ficam em `backups\` e são mantidos por 30 dias. A pasta do projeto está dentro do OneDrive, então cada backup também é copiado para a nuvem.

> **Atenção:** o backup contém a tabela de logins (`auth`), com senhas em forma de hash. Não envie esses arquivos para ninguém.

**Teste a restauração pelo menos uma vez** (em um projeto de teste, não no de produção):
```powershell
powershell -ExecutionPolicy Bypass -File scripts\restaurar.ps1 -Arquivo backups\NOME_DO_ARQUIVO.dump -Confirmar
```
Um backup que nunca foi restaurado não é garantia de nada.

---

## Decisões de modelagem (confira)

- **Ficha** é a ficha física que abre a mesa de bolas. Cadastrada como produto da categoria *Ficha*, a R$ 3,50 (ajuste em Cadastros). O operador lança a quantidade pedida (ex.: 10 fichas = R$ 35,00).
- **Devolução de fichas**: se o cliente sobrar fichas, no caixa (ou na conta) toque em **Devolver fichas**, informe a quantidade e a senha do administrador. O valor sai do total. A devolução fica registrada em *Relatórios → Devoluções de fichas*. Um item com devolução não pode ser cancelado, e a devolução não pode ser apagada.
- **Alertas sem impressora**: todo pedido novo gera um aviso em destaque com som e vibração em todos os aparelhos logados, e o botão **Cozinha/Bar** mostra a quantidade de pedidos novos. Quando a cozinha marca **Pronto**, o garçom recebe o aviso "PRONTO para servir". Para o aviso sonoro funcionar, toque uma vez na tela depois de entrar (o navegador exige um toque antes de tocar som).
- **Mesa de sinuca x mesa de consumo**: campo *Tipo* em Cadastros → Mesas. Hoje as 8 entram como *Sinuca*; ajuste as que forem de consumo.
- **Impressão**: bebidas saem no **Bar**, pratos na **Cozinha**, fichas não imprimem. Ajuste em cada produto (*Imprime em*).
- **Cancelamento**: só antes de a conta ser fechada. Sempre pede motivo e senha do admin.
- **Estoque**: em Cadastros → Produtos, marque *Controla estoque* nas bebidas (e no que for contado em unidade). Cada lançamento dá baixa; cada cancelamento devolve ao saldo. Use **Entrada** para registrar compras (o custo informado vira o custo atual do produto). Use **Ajustar** para contagem ou quebra: pede a senha do admin e grava o motivo. Saldo negativo aparece em vermelho, para você ver que algo foi lançado sem a entrada correspondente. A venda nunca é bloqueada por falta de estoque.
- **Taxa de serviço (10%)**: fica sempre **sem taxa**. Só quando o cliente quiser dar, o operador toca em **Aplicar 10%** na conta (ou no caixa). O valor entra no total a receber. Em Relatórios, a taxa aparece separada e não entra no faturamento nem na margem.
- **Banco**: as novas colunas e tabelas estão no próprio `schema.sql`. Se o banco já existe, rode o arquivo inteiro de novo: ele não apaga dados.
- **Sem estoque no cardápio inicial**: o cardápio de exemplo não marca estoque. Ative em Cadastros → Produtos e registre a primeira entrada de cada bebida.

## Próximas etapas (não incluídas nesta versão)

- **Cardápio por QR Code** para o cliente pedir pelo celular. O banco já está pronto (`itens_conta.origem` e a função `enviar_pedido`). Falta uma tela pública, com um login de mesa e um limite de pedidos para evitar abuso.
- **Impressão silenciosa com agente local** (quando a impressora precisar de um serviço no computador da cozinha).
- **Controle de estoque** (baixa automática de cerveja e refrigerante a cada venda).
- **Nota fiscal (NFC-e)**: depende de emissor fiscal e de certificado; não está incluída.
- **Limite de tentativas** na senha do admin. Hoje ela é validada no servidor, mas ainda não bloqueia tentativas repetidas.
- **Relatórios com mais de 1.000 contas por período**: o Supabase limita as consultas a 1.000 linhas. Para meses muito movimentados, o relatório precisará de paginação ou de uma função de agregação no banco.

## Versão e testes

- Código versionado com git. Versão atual: **v0.2.0** (veja [CHANGELOG.md](CHANGELOG.md)). Cada versão vira uma tag, por exemplo `git tag` para listar.
- O que já foi verificado: sintaxe do JavaScript (Node) e dos scripts PowerShell.
- **Ainda não testado contra um Supabase real.** Faça o roteiro abaixo em um **projeto de teste** antes de usar com dinheiro de verdade.

### Roteiro de teste (uma vez, no projeto de teste)

1. Rode `schema.sql` inteiro no SQL Editor. Deve terminar sem erro.
2. Crie seu usuário admin e rode o `update` de primeiro administrador (README, passo 3).
3. Entre no app. Em **Cadastros → Minha senha de admin**, defina uma senha de 4 dígitos.
4. Crie um operador de teste. Entre com ele:
   - Abra conta na Mesa 1 com o nome "Teste". Deve aparecer em Mesas.
   - Lance 10 fichas, 1 Heineken e 1 batata frita. Envie para o pedido. Deve chegar o aviso "NOVO PEDIDO" no outro aparelho e aparecer na Cozinha/Bar.
   - Marque "Pronto" na cozinha. O garçom deve receber o aviso de pronto.
   - Cancele a Heineken com a senha **errada** duas vezes: deve aparecer "senha inválida". Com a senha certa, deve cancelar e o estoque (se ativado) deve voltar.
   - Devolva 3 fichas com a senha do admin. O total deve cair 3 × 3,50 = 10,50.
   - Aplique a taxa de 10% e veja o total subir 10%. Remova a taxa.
   - No caixa, receba um valor parcial e depois o saldo. A conta deve fechar e aparecer em Relatórios.
5. Em **Relatórios**, confira faturamento, devoluções e taxa. Exporte o CSV e abra no Excel.
6. Em **Estoque**, registre uma entrada e faça um ajuste com motivo.
7. Rode o backup (`scripts\backup.ps1`) e depois a restauração em outro projeto de teste (`scripts\restaurar.ps1`).

Se algo falhar, anote a mensagem exata que apareceu e o passo. Isso basta para corrigir.
