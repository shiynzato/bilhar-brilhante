-- =====================================================================
-- BILHAR BRILHANTE - esquema do banco (Supabase / PostgreSQL)  v0.2.0
--
-- Como usar: SQL Editor do Supabase > New query > cole TUDO e clique em Run.
-- Rode em um banco vazio (projeto novo). Pode ser rodado de novo sem apagar dados.
--
-- Regra geral: nenhuma tabela de movimento aceita INSERT/UPDATE/DELETE direto.
-- Toda escrita passa pelas funções "public.*" abaixo, que checam login,
-- perfil e senha do administrador no próprio banco.
-- =====================================================================

create extension if not exists pgcrypto with schema extensions;

-- ---------------------------------------------------------------------
-- 1. FUNCIONÁRIOS (perfil ligado ao login do Supabase Auth)
-- ---------------------------------------------------------------------
create table if not exists public.profiles (
  id         uuid primary key references auth.users(id) on delete cascade,
  nome       text not null,
  role       text not null default 'operador' check (role in ('admin', 'operador')),
  ativo      boolean not null default true,
  pin_hash   text,                            -- senha de autorização do admin (hash bcrypt)
  criado_em  timestamptz not null default now()
);

-- Cria o perfil sozinho quando um usuário é criado no Auth
create or replace function public.handle_new_user()
returns trigger language plpgsql security definer set search_path = public, extensions as $$
begin
  insert into public.profiles (id, nome)
  values (new.id, coalesce(new.raw_user_meta_data->>'nome', split_part(new.email, '@', 1)))
  on conflict (id) do nothing;
  return new;
end $$;

drop trigger if exists on_auth_user_created on auth.users;
create trigger on_auth_user_created
  after insert on auth.users
  for each row execute function public.handle_new_user();

create or replace function public.is_admin()
returns boolean language sql stable security definer set search_path = public as $$
  select exists (
    select 1 from public.profiles p
    where p.id = auth.uid() and p.role = 'admin' and p.ativo
  );
$$;

-- ---------------------------------------------------------------------
-- 2. MESAS
-- tipo: 'sinuca' = mesa de jogo (abre com fichas)
--       'consumo' = mesa só para comer e beber
-- ---------------------------------------------------------------------
create table if not exists public.mesas (
  id      bigint generated always as identity primary key,
  numero  int not null unique,
  nome    text not null,
  tipo    text not null default 'sinuca' check (tipo in ('sinuca', 'consumo')),
  ativa   boolean not null default true
);

insert into public.mesas (numero, nome, tipo)
select g, 'Mesa ' || g, 'sinuca' from generate_series(1, 8) g
on conflict (numero) do nothing;

-- ---------------------------------------------------------------------
-- 3. PRODUTOS (bebidas, pratos, fichas)
-- destino: 'bar' imprime no bar | 'cozinha' imprime na cozinha | 'nenhum' não imprime (fichas)
-- controla_estoque: se true, cada lançamento dá baixa no saldo
-- ---------------------------------------------------------------------
create table if not exists public.produtos (
  id                uuid primary key default gen_random_uuid(),
  nome              text not null,
  categoria         text not null check (categoria in ('bebida', 'prato', 'ficha', 'outros')),
  destino           text not null default 'bar' check (destino in ('bar', 'cozinha', 'nenhum')),
  preco             numeric(10,2) not null check (preco >= 0),
  custo             numeric(10,2) not null default 0 check (custo >= 0),
  ativo             boolean not null default true,
  controla_estoque  boolean not null default false,
  estoque_atual     numeric(12,3) not null default 0,
  estoque_minimo    numeric(12,3) not null default 0,
  criado_em         timestamptz not null default now()
);

-- ---------------------------------------------------------------------
-- 4. CONTAS (comanda de mesa, de cliente ou do balcão)
-- identificacao = nome do cliente OU número da ficha
-- taxa_servico  = 0 (sem taxa, padrão) ou 10 (só quando o cliente quer dar)
-- ---------------------------------------------------------------------
create table if not exists public.contas (
  id             uuid primary key default gen_random_uuid(),
  mesa_id        bigint references public.mesas(id),        -- null = balcão
  identificacao  text not null,
  status         text not null default 'aberta' check (status in ('aberta', 'fechada')),
  taxa_servico   numeric(5,2) not null default 0 check (taxa_servico in (0, 10)),
  aberta_em      timestamptz not null default now(),
  aberta_por     uuid references public.profiles(id),
  fechada_em     timestamptz,
  fechada_por    uuid references public.profiles(id)
);
create index if not exists contas_status_idx on public.contas(status);
create index if not exists contas_fechada_em_idx on public.contas(fechada_em);

-- ---------------------------------------------------------------------
-- 5. PEDIDOS (cada envio para cozinha/bar; é o que vira ticket impresso)
-- ---------------------------------------------------------------------
create table if not exists public.pedidos (
  id             uuid primary key default gen_random_uuid(),
  conta_id       uuid not null references public.contas(id),
  destino        text not null check (destino in ('bar', 'cozinha')),
  status         text not null default 'novo' check (status in ('novo', 'preparando', 'pronto', 'entregue')),
  criado_em      timestamptz not null default now(),
  criado_por     uuid references public.profiles(id),
  impresso_em    timestamptz,
  atualizado_em  timestamptz not null default now()
);
create index if not exists pedidos_status_idx on public.pedidos(status);
-- permite ao tempo real enviar o status antigo (usado no aviso "pronto para servir")
alter table public.pedidos replica identity full;

-- ---------------------------------------------------------------------
-- 6. ITENS DA CONTA
-- Guarda nome, preço e custo do momento do lançamento (histórico não muda).
-- Nunca é apagado: cancelamento = status 'cancelado', com motivo e autorização.
-- ---------------------------------------------------------------------
create table if not exists public.itens_conta (
  id                   uuid primary key default gen_random_uuid(),
  conta_id             uuid not null references public.contas(id),
  pedido_id            uuid references public.pedidos(id),
  produto_id           uuid references public.produtos(id),
  nome                 text not null,
  categoria            text not null,
  destino              text not null,
  preco_unit           numeric(10,2) not null,
  custo_unit           numeric(10,2) not null default 0,
  qtd                  int not null check (qtd > 0),
  obs                  text,
  status               text not null default 'ativo' check (status in ('ativo', 'cancelado')),
  lancado_por          uuid references public.profiles(id),
  lancado_em           timestamptz not null default now(),
  cancelado_por        uuid references public.profiles(id),
  cancelado_em         timestamptz,
  autorizado_por       uuid references public.profiles(id),
  motivo_cancelamento  text
);
create index if not exists itens_conta_conta_idx on public.itens_conta(conta_id);
create index if not exists itens_conta_pedido_idx on public.itens_conta(pedido_id);

-- ---------------------------------------------------------------------
-- 7. PAGAMENTOS (baixa no caixa)
-- ---------------------------------------------------------------------
create table if not exists public.pagamentos (
  id            uuid primary key default gen_random_uuid(),
  conta_id      uuid not null references public.contas(id),
  forma         text not null check (forma in ('dinheiro', 'pix', 'debito', 'credito')),
  valor         numeric(10,2) not null check (valor > 0),
  recebido_por  uuid references public.profiles(id),
  recebido_em   timestamptz not null default now()
);
create index if not exists pagamentos_conta_idx on public.pagamentos(conta_id);

-- ---------------------------------------------------------------------
-- 8. DEVOLUÇÃO DE FICHAS (fichas não usadas voltam ao total)
-- ---------------------------------------------------------------------
create table if not exists public.devolucoes (
  id              uuid primary key default gen_random_uuid(),
  conta_id        uuid not null references public.contas(id),
  item_id         uuid not null references public.itens_conta(id),
  nome            text not null,
  qtd             int not null check (qtd > 0),
  preco_unit      numeric(10,2) not null,
  custo_unit      numeric(10,2) not null default 0,
  motivo          text not null,
  autorizado_por  uuid references public.profiles(id),
  criado_por      uuid references public.profiles(id),
  criado_em       timestamptz not null default now()
);
create index if not exists devolucoes_conta_idx on public.devolucoes(conta_id);
create index if not exists devolucoes_item_idx on public.devolucoes(item_id);

-- ---------------------------------------------------------------------
-- 9. ESTOQUE: cada entrada, venda, estorno e ajuste fica registrado
-- ---------------------------------------------------------------------
create table if not exists public.estoque_movimentos (
  id              uuid primary key default gen_random_uuid(),
  produto_id      uuid not null references public.produtos(id),
  tipo            text not null check (tipo in ('entrada', 'venda', 'estorno', 'ajuste')),
  qtd             numeric(12,3) not null,            -- positivo entra, negativo sai
  custo_unit      numeric(10,2) not null default 0,
  ref_item_id     uuid references public.itens_conta(id),
  observacao      text,
  autorizado_por  uuid references public.profiles(id),
  criado_por      uuid references public.profiles(id),
  criado_em       timestamptz not null default now()
);
create index if not exists estoque_mov_produto_idx on public.estoque_movimentos(produto_id);

-- ---------------------------------------------------------------------
-- 9b. INSUMOS (matéria-prima: carne, farinha, sal...) e FICHA TÉCNICA
-- Insumo não é vendido direto: é gasto pelas porções (receitas).
-- A unidade do insumo é a mesma usada na receita (ex.: carne em kg; a receita usa 0,150 kg).
-- Bebida pronta (revenda) continua em produtos.controla_estoque.
-- ---------------------------------------------------------------------
create table if not exists public.insumos (
  id              uuid primary key default gen_random_uuid(),
  nome            text not null,
  unidade         text not null default 'kg' check (unidade in ('kg', 'g', 'l', 'ml', 'un')),
  custo           numeric(12,4) not null default 0 check (custo >= 0),   -- custo por unidade (última compra)
  estoque_atual   numeric(12,3) not null default 0,
  estoque_minimo  numeric(12,3) not null default 0,
  ativo           boolean not null default true,
  criado_em       timestamptz not null default now()
);

create table if not exists public.receitas (
  produto_id  uuid not null references public.produtos(id) on delete cascade,
  insumo_id   uuid not null references public.insumos(id),
  qtd         numeric(12,4) not null check (qtd > 0),   -- quanto do insumo gasta em 1 porção
  primary key (produto_id, insumo_id)
);

create table if not exists public.insumo_movimentos (
  id              uuid primary key default gen_random_uuid(),
  insumo_id       uuid not null references public.insumos(id),
  tipo            text not null check (tipo in ('entrada', 'venda', 'estorno', 'ajuste')),
  qtd             numeric(12,3) not null,                 -- positivo entra, negativo sai
  custo_unit      numeric(12,4) not null default 0,
  ref_item_id     uuid references public.itens_conta(id),
  observacao      text,
  autorizado_por  uuid references public.profiles(id),
  criado_por      uuid references public.profiles(id),
  criado_em       timestamptz not null default now()
);
create index if not exists insumo_mov_insumo_idx on public.insumo_movimentos(insumo_id);
create index if not exists insumo_mov_ref_idx on public.insumo_movimentos(ref_item_id);

-- ---------------------------------------------------------------------
-- 10. LOG DE AUDITORIA
-- ---------------------------------------------------------------------
create table if not exists public.audit_log (
  id         bigint generated always as identity primary key,
  acao       text not null,
  detalhe    jsonb,
  usuario    uuid,
  criado_em  timestamptz not null default now()
);

-- ---------------------------------------------------------------------
-- 11. TENTATIVAS DE SENHA DE ADMIN (limite contra adivinhação)
-- ---------------------------------------------------------------------
create table if not exists public.pin_tentativas (
  usuario  uuid primary key,
  falhas   int not null default 0,
  ultima   timestamptz not null default now()
);

-- ---------------------------------------------------------------------
-- 12. VIEW de resumo da conta (total líquido com taxa, e valor pago)
-- ---------------------------------------------------------------------
-- Total = itens ativos - devoluções, + taxa de serviço (se houver)
create or replace function public.total_conta(p_conta uuid)
returns numeric language sql stable as $$
  with base as (
    select
      coalesce((select sum(i.qtd * i.preco_unit) from public.itens_conta i
                 where i.conta_id = p_conta and i.status = 'ativo'), 0)
      - coalesce((select sum(d.qtd * d.preco_unit) from public.devolucoes d
                   where d.conta_id = p_conta), 0) as valor
  ),
  taxa as (
    select coalesce((select c.taxa_servico from public.contas c where c.id = p_conta), 0) as pct
  )
  select round(base.valor * (1 + taxa.pct / 100), 2) from base, taxa;
$$;

create or replace view public.v_contas_resumo with (security_invoker = true) as
select
  c.id,
  c.mesa_id,
  c.identificacao,
  c.status,
  c.aberta_em,
  c.fechada_em,
  public.total_conta(c.id) as total,
  coalesce((select sum(p.valor) from public.pagamentos p where p.conta_id = c.id), 0) as pago,
  c.taxa_servico
from public.contas c;

-- ---------------------------------------------------------------------
-- 13. SEGURANÇA (RLS + permissões)
-- ---------------------------------------------------------------------
alter table public.profiles          enable row level security;
alter table public.mesas             enable row level security;
alter table public.produtos          enable row level security;
alter table public.contas            enable row level security;
alter table public.pedidos           enable row level security;
alter table public.itens_conta       enable row level security;
alter table public.pagamentos        enable row level security;
alter table public.devolucoes        enable row level security;
alter table public.estoque_movimentos enable row level security;
alter table public.audit_log         enable row level security;
alter table public.insumos           enable row level security;
alter table public.receitas          enable row level security;
alter table public.insumo_movimentos enable row level security;
alter table public.pin_tentativas    enable row level security;  -- sem política: ninguém lê direto

drop policy if exists "ler perfis" on public.profiles;
create policy "ler perfis" on public.profiles for select to authenticated using (true);

drop policy if exists "ler mesas" on public.mesas;
create policy "ler mesas" on public.mesas for select to authenticated using (true);
drop policy if exists "admin gerencia mesas" on public.mesas;
create policy "admin gerencia mesas" on public.mesas for all to authenticated
  using (public.is_admin()) with check (public.is_admin());

drop policy if exists "ler produtos" on public.produtos;
create policy "ler produtos" on public.produtos for select to authenticated using (true);
drop policy if exists "admin gerencia produtos" on public.produtos;
create policy "admin gerencia produtos" on public.produtos for all to authenticated
  using (public.is_admin()) with check (public.is_admin());

drop policy if exists "ler contas" on public.contas;
create policy "ler contas" on public.contas for select to authenticated using (true);
drop policy if exists "ler pedidos" on public.pedidos;
create policy "ler pedidos" on public.pedidos for select to authenticated using (true);
drop policy if exists "ler itens" on public.itens_conta;
create policy "ler itens" on public.itens_conta for select to authenticated using (true);
drop policy if exists "ler pagamentos" on public.pagamentos;
create policy "ler pagamentos" on public.pagamentos for select to authenticated using (true);
drop policy if exists "ler devolucoes" on public.devolucoes;
create policy "ler devolucoes" on public.devolucoes for select to authenticated using (true);
drop policy if exists "ler estoque" on public.estoque_movimentos;
create policy "ler estoque" on public.estoque_movimentos for select to authenticated using (true);

drop policy if exists "ler insumos" on public.insumos;
create policy "ler insumos" on public.insumos for select to authenticated using (true);
drop policy if exists "admin gerencia insumos" on public.insumos;
create policy "admin gerencia insumos" on public.insumos for all to authenticated
  using (public.is_admin()) with check (public.is_admin());
drop policy if exists "ler receitas" on public.receitas;
create policy "ler receitas" on public.receitas for select to authenticated using (true);
drop policy if exists "ler movimentos de insumos" on public.insumo_movimentos;
create policy "ler movimentos de insumos" on public.insumo_movimentos for select to authenticated using (true);
drop policy if exists "admin le auditoria" on public.audit_log;
create policy "admin le auditoria" on public.audit_log for select to authenticated using (public.is_admin());

-- Permissões de tabela: o padrão do Supabase dá acesso amplo; aqui fechamos tudo e liberamos só o necessário.
revoke all on all tables in schema public from anon, authenticated;
grant select on public.mesas, public.produtos, public.contas, public.pedidos, public.itens_conta,
                public.pagamentos, public.devolucoes, public.estoque_movimentos,
                public.v_contas_resumo to authenticated;
-- profiles: o app NÃO enxerga pin_hash (a senha do admin nunca sai do banco)
grant select (id, nome, role, ativo, criado_em) on public.profiles to authenticated;
grant select on public.audit_log to authenticated;      -- filtrado pela RLS (só admin)
grant insert, update on public.mesas, public.produtos to authenticated;  -- filtrado pela RLS (só admin); sem DELETE
grant select on public.insumos, public.receitas, public.insumo_movimentos to authenticated;
grant insert, update on public.insumos to authenticated;  -- filtrado pela RLS (só admin)

-- ---------------------------------------------------------------------
-- 14. FUNÇÕES DE NEGÓCIO
-- Convenção: erro de regra = raise exception (o app mostra a mensagem).
-- Senha de admin errada = retorna { ok: false } (assim a tentativa fica gravada).
-- ---------------------------------------------------------------------

-- 14.1 Confere a senha do admin. Quem está logado e é admin não precisa de senha.
create or replace function public.validar_autorizacao(p_admin_pin text)
returns uuid language plpgsql security definer set search_path = public, extensions as $$
declare
  v_uid     uuid := auth.uid();
  v_id      uuid;
  v_falhas  int;
  v_ultima  timestamptz;
begin
  if v_uid is null then raise exception 'Faça login.'; end if;
  if public.is_admin() then return v_uid; end if;
  if p_admin_pin is null or length(p_admin_pin) = 0 then
    raise exception 'Senha do administrador obrigatória.';
  end if;

  select t.falhas, t.ultima into v_falhas, v_ultima
    from public.pin_tentativas t where t.usuario = v_uid;
  if found and v_falhas >= 5 and v_ultima > now() - interval '15 minutes' then
    raise exception 'Muitas senhas erradas. Aguarde 15 minutos ou peça ao administrador.';
  end if;

  select p.id into v_id from public.profiles p
   where p.role = 'admin' and p.ativo and p.pin_hash is not null
     and p.pin_hash = crypt(p_admin_pin, p.pin_hash)
   limit 1;

  if v_id is null then
    insert into public.pin_tentativas as pt (usuario, falhas, ultima) values (v_uid, 1, now())
    on conflict (usuario) do update set
      falhas = case when pt.ultima > now() - interval '15 minutes' then pt.falhas + 1 else 1 end,
      ultima = now();
    return null;
  end if;

  delete from public.pin_tentativas where usuario = v_uid;
  return v_id;
end $$;

-- 14.2 Abrir conta (mesa ou balcão; identificação = nome ou nº da ficha)
create or replace function public.abrir_conta(p_mesa_id bigint, p_identificacao text)
returns uuid language plpgsql security definer set search_path = public, extensions as $$
declare v_id uuid;
begin
  if auth.uid() is null then raise exception 'Faça login.'; end if;
  if p_identificacao is null or length(trim(p_identificacao)) = 0 then
    raise exception 'Informe o nome ou o número da ficha.';
  end if;
  if p_mesa_id is not null and not exists (select 1 from public.mesas where id = p_mesa_id and ativa) then
    raise exception 'Mesa inválida ou inativa.';
  end if;
  insert into public.contas (mesa_id, identificacao, aberta_por)
  values (p_mesa_id, trim(p_identificacao), auth.uid())
  returning id into v_id;
  insert into public.audit_log (acao, detalhe, usuario)
  values ('abrir_conta', jsonb_build_object('conta', v_id, 'mesa', p_mesa_id, 'ident', trim(p_identificacao)), auth.uid());
  return v_id;
end $$;

-- 14.3 Lançar pedido. Recebe [{produto_id, qtd, obs}]. Usa o PREÇO DO BANCO.
--      Cria um pedido por destino (bar / cozinha) e devolve { "bar": uuid, "cozinha": uuid }.
create or replace function public.enviar_pedido(p_conta uuid, p_itens jsonb)
returns jsonb language plpgsql security definer set search_path = public, extensions as $$
declare
  v_uid      uuid := auth.uid();
  v_status   text;
  r          jsonb;
  v_prod     public.produtos;
  v_qtd      int;
  v_obs      text;
  v_pedidos  jsonb := '{}'::jsonb;
  v_pedido   uuid;
  v_item_id  uuid;
begin
  if v_uid is null then raise exception 'Faça login.'; end if;
  select status into v_status from public.contas where id = p_conta;
  if v_status is null then raise exception 'Conta não encontrada.'; end if;
  if v_status <> 'aberta' then raise exception 'Esta conta já está fechada.'; end if;
  if p_itens is null or jsonb_typeof(p_itens) <> 'array' or jsonb_array_length(p_itens) = 0 then
    raise exception 'Nenhum item no pedido.';
  end if;

  for r in select value from jsonb_array_elements(p_itens) loop
    select * into v_prod from public.produtos where id = (r->>'produto_id')::uuid and ativo;
    if not found then raise exception 'Produto indisponível.'; end if;
    v_qtd := coalesce((r->>'qtd')::int, 1);
    if v_qtd < 1 or v_qtd > 99 then raise exception 'Quantidade inválida.'; end if;
    v_obs := nullif(trim(coalesce(r->>'obs', '')), '');

    v_pedido := null;
    if v_prod.destino <> 'nenhum' then
      if not (v_pedidos ? v_prod.destino) then
        insert into public.pedidos (conta_id, destino, criado_por)
        values (p_conta, v_prod.destino, v_uid)
        returning id into v_pedido;
        v_pedidos := v_pedidos || jsonb_build_object(v_prod.destino, v_pedido);
      else
        v_pedido := (v_pedidos ->> v_prod.destino)::uuid;
      end if;
    end if;

    insert into public.itens_conta
      (conta_id, pedido_id, produto_id, nome, categoria, destino, preco_unit, custo_unit, qtd, obs, lancado_por)
    values
      (p_conta, v_pedido, v_prod.id, v_prod.nome, v_prod.categoria, v_prod.destino,
       v_prod.preco, v_prod.custo, v_qtd, v_obs, v_uid)
    returning id into v_item_id;

    -- baixa no estoque (saldo pode ficar negativo; a venda nunca é bloqueada)
    if v_prod.controla_estoque then
      update public.produtos set estoque_atual = estoque_atual - v_qtd where id = v_prod.id;
      insert into public.estoque_movimentos (produto_id, tipo, qtd, custo_unit, ref_item_id, criado_por)
      values (v_prod.id, 'venda', -v_qtd, v_prod.custo, v_item_id, v_uid);
    elsif exists (select 1 from public.receitas where produto_id = v_prod.id) then
      -- porção: dá baixa nos insumos da ficha técnica
      insert into public.insumo_movimentos (insumo_id, tipo, qtd, custo_unit, ref_item_id, criado_por)
      select r2.insumo_id, 'venda', -(r2.qtd * v_qtd), i.custo, v_item_id, v_uid
        from public.receitas r2 join public.insumos i on i.id = r2.insumo_id
       where r2.produto_id = v_prod.id;
      update public.insumos i set estoque_atual = i.estoque_atual - r2.qtd * v_qtd
        from public.receitas r2
       where r2.produto_id = v_prod.id and r2.insumo_id = i.id;
    end if;
  end loop;

  insert into public.audit_log (acao, detalhe, usuario)
  values ('enviar_pedido', jsonb_build_object('conta', p_conta, 'pedidos', v_pedidos), v_uid);
  return v_pedidos;
end $$;

-- 14.4 Cancelar item (só conta aberta; exige senha do admin; devolve ao estoque)
create or replace function public.cancelar_item(p_item uuid, p_motivo text, p_admin_pin text default null)
returns jsonb language plpgsql security definer set search_path = public, extensions as $$
declare
  v_uid     uuid := auth.uid();
  v_item    public.itens_conta;
  v_status  text;
  v_autor   uuid;
  v_mov     public.insumo_movimentos;
begin
  if v_uid is null then raise exception 'Faça login.'; end if;
  if p_motivo is null or length(trim(p_motivo)) < 3 then raise exception 'Informe o motivo do cancelamento.'; end if;

  select * into v_item from public.itens_conta where id = p_item for update;
  if not found then raise exception 'Item não encontrado.'; end if;
  if v_item.status = 'cancelado' then raise exception 'Item já cancelado.'; end if;

  select status into v_status from public.contas where id = v_item.conta_id;
  if v_status <> 'aberta' then raise exception 'Conta fechada: não é possível cancelar.'; end if;
  if exists (select 1 from public.devolucoes where item_id = p_item) then
    raise exception 'Este item tem devolução de fichas e não pode ser cancelado.';
  end if;

  v_autor := public.validar_autorizacao(p_admin_pin);
  if v_autor is null then
    return jsonb_build_object('ok', false, 'erro', 'Senha do administrador inválida.');
  end if;

  update public.itens_conta
     set status = 'cancelado', cancelado_por = v_uid, cancelado_em = now(),
         autorizado_por = v_autor, motivo_cancelamento = trim(p_motivo)
   where id = p_item;

  if v_item.produto_id is not null and exists (
       select 1 from public.produtos where id = v_item.produto_id and controla_estoque) then
    update public.produtos set estoque_atual = estoque_atual + v_item.qtd where id = v_item.produto_id;
    insert into public.estoque_movimentos (produto_id, tipo, qtd, custo_unit, ref_item_id, criado_por)
    values (v_item.produto_id, 'estorno', v_item.qtd, v_item.custo_unit, p_item, v_uid);
  end if;

  -- porção: devolve aos insumos exatamente o que foi baixado nesta venda
  for v_mov in select * from public.insumo_movimentos where ref_item_id = p_item and tipo = 'venda' loop
    update public.insumos set estoque_atual = estoque_atual - v_mov.qtd where id = v_mov.insumo_id;
    insert into public.insumo_movimentos (insumo_id, tipo, qtd, custo_unit, ref_item_id, criado_por)
    values (v_mov.insumo_id, 'estorno', -v_mov.qtd, v_mov.custo_unit, p_item, v_uid);
  end loop;

  insert into public.audit_log (acao, detalhe, usuario)
  values ('cancelar_item',
          jsonb_build_object('item', p_item, 'nome', v_item.nome, 'qtd', v_item.qtd,
                             'valor', v_item.qtd * v_item.preco_unit, 'motivo', trim(p_motivo),
                             'autorizado_por', v_autor),
          v_uid);
  return jsonb_build_object('ok', true);
end $$;

-- 14.5 Devolver fichas não usadas (só conta aberta; exige senha do admin)
create or replace function public.devolver_fichas(p_item uuid, p_qtd int, p_motivo text, p_admin_pin text)
returns jsonb language plpgsql security definer set search_path = public, extensions as $$
declare
  v_uid     uuid := auth.uid();
  v_item    public.itens_conta;
  v_status  text;
  v_ja      int;
  v_autor   uuid;
begin
  if v_uid is null then raise exception 'Faça login.'; end if;
  if p_qtd is null or p_qtd < 1 then raise exception 'Quantidade inválida.'; end if;
  if p_motivo is null or length(trim(p_motivo)) < 3 then raise exception 'Informe o motivo da devolução.'; end if;

  select * into v_item from public.itens_conta where id = p_item for update;
  if not found then raise exception 'Item não encontrado.'; end if;
  if v_item.status <> 'ativo' then raise exception 'Item cancelado.'; end if;
  if v_item.categoria <> 'ficha' then raise exception 'Só fichas podem ser devolvidas.'; end if;

  select status into v_status from public.contas where id = v_item.conta_id;
  if v_status <> 'aberta' then raise exception 'Conta fechada: não é possível devolver.'; end if;

  select coalesce(sum(qtd), 0) into v_ja from public.devolucoes where item_id = p_item;
  if p_qtd > v_item.qtd - v_ja then
    raise exception 'Só há % ficha(s) disponíveis para devolver.', v_item.qtd - v_ja;
  end if;

  v_autor := public.validar_autorizacao(p_admin_pin);
  if v_autor is null then
    return jsonb_build_object('ok', false, 'erro', 'Senha do administrador inválida.');
  end if;

  insert into public.devolucoes (conta_id, item_id, nome, qtd, preco_unit, custo_unit, motivo, autorizado_por, criado_por)
  values (v_item.conta_id, p_item, v_item.nome, p_qtd, v_item.preco_unit, v_item.custo_unit,
          trim(p_motivo), v_autor, v_uid);

  insert into public.audit_log (acao, detalhe, usuario)
  values ('devolver_fichas', jsonb_build_object('item', p_item, 'qtd', p_qtd, 'valor', p_qtd * v_item.preco_unit,
          'motivo', trim(p_motivo), 'autorizado_por', v_autor), v_uid);
  return jsonb_build_object('ok', true);
end $$;

-- 14.6 Receber pagamento (baixa). Fecha a conta quando o saldo zera.
create or replace function public.receber_pagamento(p_conta uuid, p_forma text, p_valor numeric)
returns jsonb language plpgsql security definer set search_path = public, extensions as $$
declare
  v_uid      uuid := auth.uid();
  v_status   text;
  v_total    numeric;
  v_pago     numeric;
  v_saldo    numeric;
  v_aplicado numeric;
  v_fechou   boolean := false;
begin
  if v_uid is null then raise exception 'Faça login.'; end if;
  if p_forma not in ('dinheiro', 'pix', 'debito', 'credito') then raise exception 'Forma de pagamento inválida.'; end if;
  if p_valor is null or p_valor <= 0 then raise exception 'Valor inválido.'; end if;

  select status into v_status from public.contas where id = p_conta for update;
  if v_status is null then raise exception 'Conta não encontrada.'; end if;
  if v_status <> 'aberta' then raise exception 'Conta já fechada.'; end if;

  v_total := public.total_conta(p_conta);
  select coalesce(sum(valor), 0) into v_pago from public.pagamentos where conta_id = p_conta;

  v_saldo := greatest(v_total - v_pago, 0);
  if v_saldo = 0 then raise exception 'Esta conta não tem saldo a receber.'; end if;

  v_aplicado := least(p_valor, v_saldo);
  insert into public.pagamentos (conta_id, forma, valor, recebido_por)
  values (p_conta, p_forma, v_aplicado, v_uid);
  v_pago := v_pago + v_aplicado;

  if v_pago >= v_total then
    v_fechou := true;
    update public.contas set status = 'fechada', fechada_em = now(), fechada_por = v_uid where id = p_conta;
  end if;

  insert into public.audit_log (acao, detalhe, usuario)
  values ('receber_pagamento', jsonb_build_object('conta', p_conta, 'forma', p_forma,
          'valor', v_aplicado, 'fechou', v_fechou), v_uid);

  return jsonb_build_object(
    'total',   v_total,
    'pago',    v_pago,
    'saldo',   greatest(v_total - v_pago, 0),
    'troco',   case when p_forma = 'dinheiro' then greatest(p_valor - v_saldo, 0) else 0 end,
    'fechada', v_fechou
  );
end $$;

-- 14.7 Taxa de serviço: só o operador marca, quando o cliente aceita (0 ou 10)
create or replace function public.definir_taxa_servico(p_conta uuid, p_percent numeric)
returns numeric language plpgsql security definer set search_path = public, extensions as $$
declare
  v_uid    uuid := auth.uid();
  v_status text;
begin
  if v_uid is null then raise exception 'Faça login.'; end if;
  if p_percent is null or p_percent not in (0, 10) then raise exception 'Taxa inválida (use 0 ou 10).'; end if;
  select status into v_status from public.contas where id = p_conta for update;
  if v_status is null then raise exception 'Conta não encontrada.'; end if;
  if v_status <> 'aberta' then raise exception 'Conta já fechada.'; end if;
  update public.contas set taxa_servico = p_percent where id = p_conta;
  insert into public.audit_log (acao, detalhe, usuario)
  values ('taxa_servico', jsonb_build_object('conta', p_conta, 'percent', p_percent), v_uid);
  return public.total_conta(p_conta);
end $$;

-- 14.8 Andamento do pedido (cozinha / bar)
create or replace function public.atualizar_pedido(p_pedido uuid, p_status text default null, p_impresso boolean default false)
returns void language plpgsql security definer set search_path = public, extensions as $$
begin
  if auth.uid() is null then raise exception 'Faça login.'; end if;
  if p_status is not null and p_status not in ('novo', 'preparando', 'pronto', 'entregue') then
    raise exception 'Status inválido.';
  end if;
  update public.pedidos
     set status        = coalesce(p_status, status),
         impresso_em   = case when p_impresso then now() else impresso_em end,
         atualizado_em = now()
   where id = p_pedido;
  if not found then raise exception 'Pedido não encontrado.'; end if;
end $$;

-- 14.9 Entrada de estoque (compra/recebimento). Informado o custo, vira o custo do produto;
-- informado o preço de venda, vira o preço do produto. Assim compra e venda ficam sempre atualizadas.
drop function if exists public.registrar_entrada_estoque(uuid, numeric, numeric, text);
create or replace function public.registrar_entrada_estoque(p_produto uuid, p_qtd numeric, p_custo_unit numeric, p_obs text, p_preco numeric default null)
returns void language plpgsql security definer set search_path = public, extensions as $$
declare
  v_uid   uuid := auth.uid();
  v_custo numeric;
begin
  if v_uid is null then raise exception 'Faça login.'; end if;
  if p_qtd is null or p_qtd <= 0 then raise exception 'Quantidade inválida.'; end if;
  if p_preco is not null and p_preco < 0 then raise exception 'Preço de venda inválido.'; end if;
  update public.produtos
     set estoque_atual = estoque_atual + p_qtd,
         custo = coalesce(nullif(p_custo_unit, 0), custo),
         preco = coalesce(nullif(p_preco, 0), preco)
   where id = p_produto and controla_estoque
  returning custo into v_custo;
  if not found then raise exception 'Produto não controla estoque.'; end if;
  insert into public.estoque_movimentos (produto_id, tipo, qtd, custo_unit, observacao, criado_por)
  values (p_produto, 'entrada', p_qtd, v_custo, nullif(trim(coalesce(p_obs, '')), ''), v_uid);
end $$;

-- 14.10 Contagem / quebra: ajusta o saldo para o valor contado (exige senha do admin)
create or replace function public.ajustar_estoque(p_produto uuid, p_contado numeric, p_motivo text, p_admin_pin text)
returns jsonb language plpgsql security definer set search_path = public, extensions as $$
declare
  v_uid   uuid := auth.uid();
  v_atual numeric;
  v_custo numeric;
  v_autor uuid;
begin
  if v_uid is null then raise exception 'Faça login.'; end if;
  if p_contado is null or p_contado < 0 then raise exception 'Saldo contado inválido.'; end if;
  if p_motivo is null or length(trim(p_motivo)) < 3 then raise exception 'Informe o motivo do ajuste.'; end if;

  select estoque_atual, custo into v_atual, v_custo
    from public.produtos where id = p_produto and controla_estoque for update;
  if not found then raise exception 'Produto não controla estoque.'; end if;
  if p_contado = v_atual then raise exception 'O saldo já confere: nada a ajustar.'; end if;

  v_autor := public.validar_autorizacao(p_admin_pin);
  if v_autor is null then
    return jsonb_build_object('ok', false, 'erro', 'Senha do administrador inválida.');
  end if;

  update public.produtos set estoque_atual = p_contado where id = p_produto;
  insert into public.estoque_movimentos (produto_id, tipo, qtd, custo_unit, observacao, autorizado_por, criado_por)
  values (p_produto, 'ajuste', p_contado - v_atual, v_custo, trim(p_motivo), v_autor, v_uid);
  insert into public.audit_log (acao, detalhe, usuario)
  values ('ajuste_estoque', jsonb_build_object('produto', p_produto, 'de', v_atual, 'para', p_contado,
          'motivo', trim(p_motivo), 'autorizado_por', v_autor), v_uid);
  return jsonb_build_object('ok', true);
end $$;

-- 14.10b Recalcula o custo de uma porção pela soma (quantidade x custo) dos insumos da ficha técnica
create or replace function public.recalcular_custo_produto(p_produto uuid)
returns void language plpgsql security definer set search_path = public as $$
begin
  update public.produtos p
     set custo = (select coalesce(sum(r.qtd * i.custo), 0)
                    from public.receitas r join public.insumos i on i.id = r.insumo_id
                   where r.produto_id = p.id)
   where p.id = p_produto and exists (select 1 from public.receitas where produto_id = p_produto);
end $$;

-- 14.10c Entrada de insumo (compra). O custo informado vira o custo por unidade e atualiza as porções que usam o insumo.
create or replace function public.registrar_entrada_insumo(p_insumo uuid, p_qtd numeric, p_custo_unit numeric, p_obs text)
returns void language plpgsql security definer set search_path = public, extensions as $$
declare
  v_uid   uuid := auth.uid();
  v_custo numeric;
  v_prod  uuid;
begin
  if v_uid is null then raise exception 'Faça login.'; end if;
  if p_qtd is null or p_qtd <= 0 then raise exception 'Quantidade inválida.'; end if;
  if p_custo_unit is not null and p_custo_unit < 0 then raise exception 'Custo inválido.'; end if;
  update public.insumos
     set estoque_atual = estoque_atual + p_qtd,
         custo = coalesce(nullif(p_custo_unit, 0), custo)
   where id = p_insumo and ativo
  returning custo into v_custo;
  if not found then raise exception 'Insumo não encontrado ou inativo.'; end if;
  insert into public.insumo_movimentos (insumo_id, tipo, qtd, custo_unit, observacao, criado_por)
  values (p_insumo, 'entrada', p_qtd, v_custo, nullif(trim(coalesce(p_obs, '')), ''), v_uid);
  for v_prod in select produto_id from public.receitas where insumo_id = p_insumo loop
    perform public.recalcular_custo_produto(v_prod);
  end loop;
end $$;

-- 14.10d Contagem / quebra de insumo (exige senha do admin)
create or replace function public.ajustar_insumo(p_insumo uuid, p_contado numeric, p_motivo text, p_admin_pin text)
returns jsonb language plpgsql security definer set search_path = public, extensions as $$
declare
  v_uid   uuid := auth.uid();
  v_atual numeric;
  v_custo numeric;
  v_autor uuid;
begin
  if v_uid is null then raise exception 'Faça login.'; end if;
  if p_contado is null or p_contado < 0 then raise exception 'Saldo contado inválido.'; end if;
  if p_motivo is null or length(trim(p_motivo)) < 3 then raise exception 'Informe o motivo do ajuste.'; end if;

  select estoque_atual, custo into v_atual, v_custo from public.insumos where id = p_insumo for update;
  if not found then raise exception 'Insumo não encontrado.'; end if;
  if p_contado = v_atual then raise exception 'O saldo já confere: nada a ajustar.'; end if;

  v_autor := public.validar_autorizacao(p_admin_pin);
  if v_autor is null then
    return jsonb_build_object('ok', false, 'erro', 'Senha do administrador inválida.');
  end if;

  update public.insumos set estoque_atual = p_contado where id = p_insumo;
  insert into public.insumo_movimentos (insumo_id, tipo, qtd, custo_unit, observacao, autorizado_por, criado_por)
  values (p_insumo, 'ajuste', p_contado - v_atual, v_custo, trim(p_motivo), v_autor, v_uid);
  insert into public.audit_log (acao, detalhe, usuario)
  values ('ajuste_insumo', jsonb_build_object('insumo', p_insumo, 'de', v_atual, 'para', p_contado,
          'motivo', trim(p_motivo), 'autorizado_por', v_autor), v_uid);
  return jsonb_build_object('ok', true);
end $$;

-- 14.10e Ficha técnica: diz quanto de cada insumo a porção consome. Só administrador.
-- p_itens = [{ "insumo_id": "...", "qtd": 0.15 }, ...]  (qtd zero ou vazia é ignorada)
create or replace function public.salvar_ficha_tecnica(p_produto uuid, p_itens jsonb)
returns void language plpgsql security definer set search_path = public, extensions as $$
declare
  r     jsonb;
  v_qtd numeric;
begin
  if not public.is_admin() then raise exception 'Apenas administradores.'; end if;
  if not exists (select 1 from public.produtos where id = p_produto and not controla_estoque) then
    raise exception 'Produto não encontrado, ou é bebida pronta (controla o próprio estoque).';
  end if;
  if p_itens is null or jsonb_typeof(p_itens) <> 'array' then raise exception 'Ficha inválida.'; end if;

  delete from public.receitas where produto_id = p_produto;
  for r in select value from jsonb_array_elements(p_itens) loop
    v_qtd := nullif(r->>'qtd', '')::numeric;
    if v_qtd is null or v_qtd <= 0 then continue; end if;
    insert into public.receitas (produto_id, insumo_id, qtd)
    values (p_produto, (r->>'insumo_id')::uuid, v_qtd);
  end loop;
  perform public.recalcular_custo_produto(p_produto);

  insert into public.audit_log (acao, detalhe, usuario)
  values ('ficha_tecnica', jsonb_build_object('produto', p_produto, 'itens', p_itens), auth.uid());
end $$;

-- 14.11 Cada administrador define a própria senha de autorização (4 a 8 dígitos)
create or replace function public.definir_meu_pin(p_pin text)
returns void language plpgsql security definer set search_path = public, extensions as $$
begin
  if not public.is_admin() then raise exception 'Apenas administradores.'; end if;
  if p_pin is null or p_pin !~ '^[0-9]{4,8}$' then raise exception 'A senha deve ter de 4 a 8 dígitos.'; end if;
  update public.profiles set pin_hash = crypt(p_pin, gen_salt('bf')) where id = auth.uid();
  insert into public.audit_log (acao, usuario) values ('definir_pin', auth.uid());
end $$;

-- 14.12 Administrador altera nome, papel e acesso de um funcionário
create or replace function public.admin_atualizar_funcionario(p_id uuid, p_nome text, p_role text, p_ativo boolean)
returns void language plpgsql security definer set search_path = public, extensions as $$
begin
  if not public.is_admin() then raise exception 'Apenas administradores.'; end if;
  if p_role not in ('admin', 'operador') then raise exception 'Papel inválido.'; end if;
  if p_id = auth.uid() and (p_ativo = false or p_role <> 'admin') then
    raise exception 'Você não pode remover o próprio acesso de administrador.';
  end if;
  update public.profiles
     set nome = coalesce(nullif(trim(p_nome), ''), nome), role = p_role, ativo = p_ativo
   where id = p_id;
  insert into public.audit_log (acao, detalhe, usuario)
  values ('admin_funcionario', jsonb_build_object('alvo', p_id, 'role', p_role, 'ativo', p_ativo), auth.uid());
end $$;

-- Permissões de execução: ninguém de fora do login chama função; só o necessário para usuários logados.
revoke execute on all functions in schema public from public, anon;
grant execute on function public.is_admin() to authenticated;
grant execute on function public.total_conta(uuid) to authenticated;
grant execute on function public.validar_autorizacao(text) to authenticated;
grant execute on function public.abrir_conta(bigint, text) to authenticated;
grant execute on function public.enviar_pedido(uuid, jsonb) to authenticated;
grant execute on function public.cancelar_item(uuid, text, text) to authenticated;
grant execute on function public.devolver_fichas(uuid, int, text, text) to authenticated;
grant execute on function public.receber_pagamento(uuid, text, numeric) to authenticated;
grant execute on function public.definir_taxa_servico(uuid, numeric) to authenticated;
grant execute on function public.atualizar_pedido(uuid, text, boolean) to authenticated;
grant execute on function public.registrar_entrada_estoque(uuid, numeric, numeric, text, numeric) to authenticated;
grant execute on function public.ajustar_estoque(uuid, numeric, text, text) to authenticated;
grant execute on function public.definir_meu_pin(text) to authenticated;
grant execute on function public.admin_atualizar_funcionario(uuid, text, text, boolean) to authenticated;
grant execute on function public.registrar_entrada_insumo(uuid, numeric, numeric, text) to authenticated;
grant execute on function public.ajustar_insumo(uuid, numeric, text, text) to authenticated;
grant execute on function public.salvar_ficha_tecnica(uuid, jsonb) to authenticated;

-- ---------------------------------------------------------------------
-- 15. TEMPO REAL (avisos de pedido novo e pronto)
-- ---------------------------------------------------------------------
do $$
declare t text;
begin
  foreach t in array array['contas', 'pedidos', 'itens_conta', 'pagamentos', 'mesas'] loop
    begin
      execute format('alter publication supabase_realtime add table public.%I', t);
    exception when duplicate_object then null;
    end;
  end loop;
end $$;

-- ---------------------------------------------------------------------
-- 16. CARDÁPIO INICIAL DE EXEMPLO (só é inserido se a tabela estiver vazia)
-- Ajuste preços e ative o estoque em Cadastros.
-- ---------------------------------------------------------------------
insert into public.produtos (nome, categoria, destino, preco, custo)
select * from (values
  ('Ficha de mesa',           'ficha',  'nenhum',  3.50, 0.00),
  ('Cerveja Heineken 600ml',  'bebida', 'bar',    16.00, 8.50),
  ('Cerveja Brahma 600ml',    'bebida', 'bar',    10.00, 5.00),
  ('Refrigerante lata',       'bebida', 'bar',     6.00, 2.80),
  ('Água 500ml',              'bebida', 'bar',     4.00, 1.20),
  ('Batata frita',            'prato',  'cozinha', 25.00, 8.00),
  ('Porção de calabresa',     'prato',  'cozinha', 32.00, 11.00)
) as v(nome, categoria, destino, preco, custo)
where not exists (select 1 from public.produtos);

-- ---------------------------------------------------------------------
-- PRIMEIRO ADMINISTRADOR (depois de criar o usuário em Authentication > Users):
--   update public.profiles set role = 'admin', nome = 'Seu Nome'
--   where id = (select id from auth.users where email = 'seu@email.com');
-- ---------------------------------------------------------------------
