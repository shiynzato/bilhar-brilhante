-- Atualização v0.4.0: entrada de estoque também atualiza o preço de venda.
-- Rode uma vez no SQL Editor do projeto (banco já existente). Não apaga dados.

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

grant execute on function public.registrar_entrada_estoque(uuid, numeric, numeric, text, numeric) to authenticated;
