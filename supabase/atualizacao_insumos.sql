-- Atualização v0.5.0: insumos (matéria-prima), ficha técnica das porções e baixa automática.
-- Rode uma vez no SQL Editor do projeto (banco já existente). Não apaga dados.

-- 1. Tabelas novas
create table if not exists public.insumos (
  id              uuid primary key default gen_random_uuid(),
  nome            text not null,
  unidade         text not null default 'kg' check (unidade in ('kg', 'g', 'l', 'ml', 'un')),
  custo           numeric(12,4) not null default 0 check (custo >= 0),
  estoque_atual   numeric(12,3) not null default 0,
  estoque_minimo  numeric(12,3) not null default 0,
  ativo           boolean not null default true,
  criado_em       timestamptz not null default now()
);

create table if not exists public.receitas (
  produto_id  uuid not null references public.produtos(id) on delete cascade,
  insumo_id   uuid not null references public.insumos(id),
  qtd         numeric(12,4) not null check (qtd > 0),
  primary key (produto_id, insumo_id)
);

create table if not exists public.insumo_movimentos (
  id              uuid primary key default gen_random_uuid(),
  insumo_id       uuid not null references public.insumos(id),
  tipo            text not null check (tipo in ('entrada', 'venda', 'estorno', 'ajuste')),
  qtd             numeric(12,3) not null,
  custo_unit      numeric(12,4) not null default 0,
  ref_item_id     uuid references public.itens_conta(id),
  observacao      text,
  autorizado_por  uuid references public.profiles(id),
  criado_por      uuid references public.profiles(id),
  criado_em       timestamptz not null default now()
);
create index if not exists insumo_mov_insumo_idx on public.insumo_movimentos(insumo_id);
create index if not exists insumo_mov_ref_idx on public.insumo_movimentos(ref_item_id);

-- 2. Segurança (RLS) e permissões
alter table public.insumos           enable row level security;
alter table public.receitas          enable row level security;
alter table public.insumo_movimentos enable row level security;

drop policy if exists "ler insumos" on public.insumos;
create policy "ler insumos" on public.insumos for select to authenticated using (true);
drop policy if exists "admin gerencia insumos" on public.insumos;
create policy "admin gerencia insumos" on public.insumos for all to authenticated
  using (public.is_admin()) with check (public.is_admin());
drop policy if exists "ler receitas" on public.receitas;
create policy "ler receitas" on public.receitas for select to authenticated using (true);
drop policy if exists "ler movimentos de insumos" on public.insumo_movimentos;
create policy "ler movimentos de insumos" on public.insumo_movimentos for select to authenticated using (true);

revoke all on public.insumos, public.receitas, public.insumo_movimentos from anon, authenticated;
grant select on public.insumos, public.receitas, public.insumo_movimentos to authenticated;
grant insert, update on public.insumos to authenticated;

-- 3. Funções
create or replace function public.recalcular_custo_produto(p_produto uuid)
returns void language plpgsql security definer set search_path = public as $$
begin
  update public.produtos p
     set custo = (select coalesce(sum(r.qtd * i.custo), 0)
                    from public.receitas r join public.insumos i on i.id = r.insumo_id
                   where r.produto_id = p.id)
   where p.id = p_produto and exists (select 1 from public.receitas where produto_id = p_produto);
end $$;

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

-- enviar_pedido: agora também dá baixa nos insumos da ficha técnica das porções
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

-- cancelar_item: além da bebida, devolve aos insumos o que a porção consumiu nesta venda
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

-- 4. Permissões de execução
grant execute on function public.registrar_entrada_insumo(uuid, numeric, numeric, text) to authenticated;
grant execute on function public.ajustar_insumo(uuid, numeric, text, text) to authenticated;
grant execute on function public.salvar_ficha_tecnica(uuid, jsonb) to authenticated;
