/* =====================================================================
   BILHAR BRILHANTE - app dos operadores (vanilla JS + Supabase)
   Toda escrita no banco passa por funções RPC (ver supabase/schema.sql).
   ===================================================================== */

const CFG = window.BILHAR_CONFIG;
if (!CFG || CFG.SUPABASE_URL.includes('SEU-PROJETO') || CFG.SUPABASE_ANON_KEY.includes('COLE_AQUI')) {
  document.body.innerHTML = '<p style="padding:20px">Configure web/config.js com a URL e a chave anon do Supabase.</p>';
  throw new Error('Configuração do Supabase pendente (web/config.js).');
}
const sb = window.supabase.createClient(CFG.SUPABASE_URL, CFG.SUPABASE_ANON_KEY);

// Respostas de funções que retornam { ok: false, erro } (senha de admin errada)
function verificarResposta(res) {
  if (res && res.ok === false) throw new Error(res.erro || 'Operação não autorizada.');
}

const CATS = [['bebida', 'Bebidas'], ['prato', 'Pratos'], ['ficha', 'Fichas'], ['outros', 'Outros']];
const CAT_LABEL = { bebida: 'Bebida', prato: 'Prato', ficha: 'Ficha', outros: 'Outros' };
const DEST_LABEL = { bar: 'Bar', cozinha: 'Cozinha', nenhum: 'Não imprime' };
const FORMAS = [['dinheiro', 'Dinheiro'], ['pix', 'Pix'], ['debito', 'Débito'], ['credito', 'Crédito']];

const state = {
  user: null,
  profile: null,
  todasMesas: [],
  mesas: [],
  produtos: [],
  catAtiva: 'bebida',
  cart: { conta: null, itens: {} },
  ctx: null,              // { resumo, itens } da conta/caixa em tela
  filtroDestino: 'todos',
  ocupado: false,
  cad: [],                // última lista carregada em Cadastros (para editar)
  rel: null,              // último relatório gerado (para exportar)
  impressos: new Set(),   // pedidos já impressos neste aparelho
  canalTempoReal: null,
  timer: null,
};

/* ---------- utilidades ---------- */
const $ = (s, r = document) => r.querySelector(s);
const view = () => $('#view');
const h = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const money = v => Number(v || 0).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });
const pad = n => String(n).padStart(2, '0');
const hora = iso => { const d = new Date(iso); return `${pad(d.getHours())}:${pad(d.getMinutes())}`; };
const dataLocal = iso => { const d = new Date(iso); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`; };
const dataBR = iso => { const [y, m, d] = iso.split('-'); return `${d}/${m}/${y}`; };
const isAdmin = () => state.profile?.role === 'admin';

function parseMoeda(s) {
  s = String(s ?? '').trim();
  if (s.includes(',')) s = s.replace(/\./g, '').replace(',', '.');
  return Number(s);
}

function toast(msg, tipo = 'ok') {
  const t = $('#toast');
  t.textContent = msg;
  t.className = 'show ' + tipo;
  clearTimeout(toast.t);
  toast.t = setTimeout(() => { t.className = ''; }, 3500);
}

async function rpc(nome, args) {
  const { data, error } = await sb.rpc(nome, args);
  if (error) throw error;
  return data;
}

// Evita duplo toque (ex.: enviar pedido duas vezes) e mostra erros do banco na tela
function acao(fn) {
  return async ev => {
    if (state.ocupado) return;
    state.ocupado = true;
    try { await fn(ev); }
    catch (e) { toast(e.message || 'Erro inesperado', 'erro'); }
    finally { state.ocupado = false; }
  };
}

function lugar(mesaId) {
  if (!mesaId) return 'Balcão';
  const m = state.todasMesas.find(x => String(x.id) === String(mesaId));
  return m ? m.nome : 'Mesa';
}

/* ---------- modal genérico ---------- */
function campoHtml(c) {
  const id = 'f_' + c.name;
  if (c.type === 'select') {
    return `<label>${h(c.label)}<select id="${id}" name="${c.name}">${c.options.map(([v, l]) =>
      `<option value="${h(v)}" ${String(v) === String(c.value) ? 'selected' : ''}>${h(l)}</option>`).join('')}</select></label>`;
  }
  if (c.type === 'checkbox') {
    return `<label class="check"><input type="checkbox" id="${id}" name="${c.name}" ${c.value ? 'checked' : ''}> ${h(c.label)}</label>`;
  }
  return `<label>${h(c.label)}<input id="${id}" name="${c.name}" type="${c.type || 'text'}"
      value="${h(c.value ?? '')}" placeholder="${h(c.placeholder || '')}"
      ${c.required ? 'required' : ''} ${c.inputmode ? `inputmode="${c.inputmode}"` : ''} autocomplete="off"></label>`;
}

function abrirModal({ titulo, campos = [], textoOk = 'Salvar', onOk }) {
  return new Promise(resolve => {
    const dlg = $('#dlg');
    dlg.innerHTML = `<form class="modal" method="dialog">
      <h3>${h(titulo)}</h3>
      ${campos.map(campoHtml).join('')}
      <p class="erro" id="dlgErro"></p>
      <div class="acoes">
        <button type="button" class="btn sec" id="dlgNao">Cancelar</button>
        <button class="btn" id="dlgOk">${h(textoOk)}</button>
      </div></form>`;
    const form = dlg.querySelector('form');
    let feito = false;
    dlg.addEventListener('close', () => { if (!feito) resolve(null); }, { once: true });
    dlg.querySelector('#dlgNao').onclick = () => dlg.close();
    form.onsubmit = async ev => {
      ev.preventDefault();
      const v = {};
      for (const c of campos) {
        const el = form.elements[c.name];
        v[c.name] = c.type === 'checkbox' ? el.checked : el.value;
      }
      const erroEl = dlg.querySelector('#dlgErro');
      erroEl.textContent = '';
      try {
        if (onOk) await onOk(v);
        feito = true;
        resolve(v);
        dlg.close();
      } catch (e) {
        erroEl.textContent = e.message;
      }
    };
    dlg.showModal();
  });
}

/* ---------- impressão (ticket 80 mm) ---------- */
function paginaImpressao(corpo) {
  return `<!DOCTYPE html><html><head><meta charset="utf-8"><title>Impressão</title><style>
    @page { size: 80mm auto; margin: 3mm; }
    body { font-family: monospace; width: 72mm; color: #000; font-size: 14px; margin: 0; }
    h1 { font-size: 22px; text-align: center; margin: 2px 0; }
    .lug { font-size: 19px; font-weight: bold; text-align: center; margin: 6px 0; }
    .small { font-size: 12px; text-align: center; }
    .it { font-size: 17px; font-weight: bold; margin: 8px 0 2px; }
    .canc { text-decoration: line-through; }
    .obs { font-size: 14px; margin-left: 10px; font-style: italic; }
    .linha { display: flex; justify-content: space-between; }
    hr { border: 0; border-top: 1px dashed #000; margin: 6px 0; }
  </style></head><body>${corpo}</body></html>`;
}

function imprimirHtml(html) {
  const f = document.createElement('iframe');
  f.style.cssText = 'position:fixed;right:0;bottom:0;width:0;height:0;border:0;';
  document.body.appendChild(f);
  const doc = f.contentWindow.document;
  doc.open(); doc.write(html); doc.close();
  setTimeout(() => {
    f.contentWindow.focus();
    f.contentWindow.print();
    setTimeout(() => f.remove(), 2000);
  }, 300);
}

async function imprimirPedidoId(id) {
  const { data, error } = await sb.from('pedidos')
    .select('id, destino, criado_em, conta:contas(identificacao, mesa_id), itens:itens_conta(nome, qtd, obs, status)')
    .eq('id', id).single();
  if (error) throw error;
  const linhas = data.itens.map(i => `
    <div class="it ${i.status === 'cancelado' ? 'canc' : ''}">${i.qtd}x ${h(i.nome)}${i.status === 'cancelado' ? ' (CANCELADO)' : ''}</div>
    ${i.obs ? `<div class="obs">Obs: ${h(i.obs)}</div>` : ''}`).join('');
  imprimirHtml(paginaImpressao(`
    <h1>${data.destino === 'cozinha' ? 'COZINHA' : 'BAR'}</h1>
    <div class="lug">${h(lugar(data.conta.mesa_id))} - ${h(data.conta.identificacao)}</div>
    <div class="small">${dataBR(dataLocal(data.criado_em))} ${hora(data.criado_em)}</div>
    <hr>${linhas}<hr>`));
  state.impressos.add(id);
  await rpc('atualizar_pedido', { p_pedido: id, p_status: null, p_impresso: true });
}

function imprimirRecibo() {
  const { resumo, itens } = state.ctx;
  const ativos = itens.filter(i => i.status === 'ativo');
  const linhas = ativos.map(i => `<div class="linha"><span>${i.qtd}x ${h(i.nome)}</span><span>${money(i.qtd * i.preco_unit)}</span></div>`).join('');
  const saldo = Math.max(resumo.total - resumo.pago, 0);
  imprimirHtml(paginaImpressao(`
    <h1>BILHAR BRILHANTE</h1>
    <div class="lug">${h(lugar(resumo.mesa_id))} - ${h(resumo.identificacao)}</div>
    <div class="small">${dataBR(dataLocal(new Date()))} ${hora(new Date())}</div><hr>
    ${linhas}<hr>
    <div class="linha"><b>Total</b><b>${money(resumo.total)}</b></div>
    <div class="linha"><span>Pago</span><span>${money(resumo.pago)}</span></div>
    <div class="linha"><b>Saldo</b><b>${money(saldo)}</b></div>`));
}

/* ---------- acesso ao banco ---------- */
async function carregarBase() {
  const [m, p] = await Promise.all([
    sb.from('mesas').select('*').order('numero'),
    sb.from('produtos').select('*').eq('ativo', true).order('nome'),
  ]);
  if (m.error) throw m.error;
  if (p.error) throw p.error;
  state.todasMesas = m.data;
  state.mesas = m.data.filter(x => x.ativa);
  state.produtos = p.data;
}

async function contasAbertas() {
  const { data, error } = await sb.from('v_contas_resumo').select('*').eq('status', 'aberta').order('aberta_em');
  if (error) throw error;
  return data.map(c => ({ ...c, total: Number(c.total), pago: Number(c.pago) }));
}

async function carregarContaCompleta(id) {
  const [r, i, d] = await Promise.all([
    sb.from('v_contas_resumo').select('*').eq('id', id).single(),
    sb.from('itens_conta').select('*').eq('conta_id', id).order('lancado_em'),
    sb.from('devolucoes').select('item_id, qtd, preco_unit').eq('conta_id', id),
  ]);
  if (r.error) throw new Error('Conta não encontrada.');
  if (i.error) throw i.error;
  if (d.error) throw d.error;
  const devolvidas = {};
  let valorDev = 0;
  for (const x of d.data) {
    devolvidas[x.item_id] = (devolvidas[x.item_id] || 0) + x.qtd;
    valorDev += x.qtd * Number(x.preco_unit);
  }
  const subtotal = i.data.filter(x => x.status === 'ativo').reduce((s, x) => s + x.qtd * Number(x.preco_unit), 0);
  const base = subtotal - valorDev;
  const total = Number(r.data.total);
  return {
    resumo: {
      ...r.data,
      total,
      pago: Number(r.data.pago),
      taxaPct: Number(r.data.taxa_servico || 0),
      taxaValor: Math.round((total - base) * 100) / 100,
    },
    itens: i.data,
    devolvidas,
  };
}

/* ---------- entrada / sessão ---------- */
function mostrarLogin() {
  state.user = null; state.profile = null;
  $('#topbar').hidden = true;
  $('#login').hidden = false;
  $('#view').innerHTML = '';
  if (state.canalTempoReal) { sb.removeChannel(state.canalTempoReal); state.canalTempoReal = null; }
}

async function entrar(user) {
  const { data, error } = await sb.from('profiles').select('id, nome, role, ativo').eq('id', user.id).single();
  if (error || !data) {
    toast('Seu usuário ainda não tem perfil. Peça ao administrador.', 'erro');
    await sb.auth.signOut();
    return;
  }
  if (!data.ativo) {
    toast('Seu acesso está desativado.', 'erro');
    await sb.auth.signOut();
    return;
  }
  state.user = user;
  state.profile = data;
  $('#login').hidden = true;
  $('#topbar').hidden = false;
  $('#who').textContent = data.nome + (data.role === 'admin' ? ' (admin)' : '');
  document.querySelectorAll('.admin-only').forEach(el => { el.hidden = data.role !== 'admin'; });
  await carregarBase();
  iniciarTempoReal();
  if (!location.hash) location.hash = '#mesas'; else route();
}

function iniciarTempoReal() {
  if (state.canalTempoReal) sb.removeChannel(state.canalTempoReal);
  state.canalTempoReal = sb.channel('bilhar-live')
    .on('postgres_changes', { event: '*', schema: 'public' }, payload => {
      if (payload.table === 'pedidos') {
        if (payload.eventType === 'INSERT') {
          // alerta para todos os operadores (funciona mesmo sem impressora)
          if (payload.new.criado_por !== state.user?.id) avisarNovoPedido(payload.new);
          const modo = localStorage.getItem('bilhar.autoPrint') || 'nenhum';
          if ((modo === 'todos' || modo === payload.new.destino) && !state.impressos.has(payload.new.id)) {
            imprimirPedidoId(payload.new.id).catch(e => toast('Falha ao imprimir: ' + e.message, 'erro'));
          }
        } else if (payload.eventType === 'UPDATE' && payload.new.status === 'pronto' && payload.old?.status !== 'pronto') {
          avisarPronto(payload.new);
        }
        atualizarBadge();
      }
      agendarAtualizacao();
    })
    .subscribe();
}

/* ---------- alertas para a equipe (sem depender de impressora) ---------- */
function tocarAlerta() {
  try {
    const ctx = tocarAlerta.ctx || (tocarAlerta.ctx = new (window.AudioContext || window.webkitAudioContext)());
    [0, 0.25, 0.5].forEach(t => {
      const o = ctx.createOscillator(), g = ctx.createGain();
      o.frequency.value = 880; g.gain.value = 0.2;
      o.connect(g); g.connect(ctx.destination);
      o.start(ctx.currentTime + t); o.stop(ctx.currentTime + t + 0.15);
    });
  } catch (_) { /* navegador sem áudio liberado: só o aviso visual */ }
  if (navigator.vibrate) navigator.vibrate([200, 100, 200]);
}

function mostrarAviso(texto, hash) {
  const box = document.createElement('a');
  box.className = 'aviso';
  box.href = hash;
  box.textContent = texto;
  box.onclick = () => box.remove();
  $('#avisos').prepend(box);
  setTimeout(() => box.remove(), 30000);
}

async function nomeDaConta(contaId) {
  const { data } = await sb.from('contas').select('identificacao, mesa_id').eq('id', contaId).single();
  return data ? `${lugar(data.mesa_id)} · ${data.identificacao}` : 'Pedido';
}

async function avisarNovoPedido(p) {
  tocarAlerta();
  const quem = await nomeDaConta(p.conta_id);
  mostrarAviso(`🔔 NOVO PEDIDO (${p.destino === 'cozinha' ? 'cozinha' : 'bar'}): ${quem}`, '#cozinha');
}

async function avisarPronto(p) {
  tocarAlerta();
  const quem = await nomeDaConta(p.conta_id);
  mostrarAviso(`✅ PRONTO para servir (${p.destino === 'cozinha' ? 'cozinha' : 'bar'}): ${quem}`, '#cozinha');
}

async function atualizarBadge() {
  const { count } = await sb.from('pedidos').select('id', { count: 'exact', head: true }).eq('status', 'novo');
  const b = document.querySelector('[data-badge="cozinha"]');
  if (b) { b.textContent = count || ''; b.hidden = !count; }
}

function agendarAtualizacao() {
  clearTimeout(state.timer);
  state.timer = setTimeout(() => {
    const ativo = document.activeElement;
    const digitando = ativo && ['INPUT', 'TEXTAREA', 'SELECT'].includes(ativo.tagName);
    if (digitando || $('#dlg').open) return;
    route();
  }, 400);
}

/* ---------- roteamento ---------- */
async function route() {
  if (!state.user) return;
  const partes = (location.hash.slice(1) || 'mesas').split('/');
  const rota = partes[0];
  const arg = partes.slice(1).join('/');
  document.querySelectorAll('[data-nav]').forEach(a => {
    const alvo = rota === 'mesa' || rota === 'conta' ? 'mesas' : rota === 'ficha' ? 'cadastros' : rota;
    a.classList.toggle('on', a.dataset.nav === alvo);
  });
  atualizarBadge().catch(() => {});
  try {
    switch (rota) {
      case 'mesas': return await vMesas();
      case 'mesa': return await vMesa(arg);
      case 'conta': return await vConta(arg);
      case 'cozinha': return await vCozinha();
      case 'caixa': return arg ? await vCaixaConta(arg) : await vCaixa();
      case 'relatorios': return await vRelatorios();
      case 'estoque': return await vEstoque(arg);
      case 'ficha':
        if (!isAdmin()) { location.hash = '#mesas'; return; }
        return await vFicha(arg);
      case 'cadastros':
        if (!isAdmin()) { location.hash = '#mesas'; return; }
        return await vCadastros(arg);
      default: location.hash = '#mesas';
    }
  } catch (e) {
    view().innerHTML = `<p class="erro">Erro: ${h(e.message)}</p>`;
  }
}

/* ---------- MESAS ---------- */
async function vMesas() {
  await carregarBase();
  const contas = await contasAbertas();
  const ocup = {};
  for (const c of contas) {
    const k = c.mesa_id ?? 'balcao';
    ocup[k] = ocup[k] || { n: 0, total: 0 };
    ocup[k].n++; ocup[k].total += c.total;
  }
  const card = (href, nome, sub, o) => `
    <a class="card ${o ? 'ocupada' : 'livre'}" href="${href}">
      <b>${h(nome)}</b><small>${sub}</small>
      <span class="estado">${o ? `${o.n} conta(s) · ${money(o.total)}` : 'Livre'}</span>
    </a>`;
  view().innerHTML = `
    <h2>Mesas</h2>
    <div class="grid">
      ${state.mesas.map(m => card(`#mesa/${m.id}`, m.nome, m.tipo === 'sinuca' ? 'Sinuca' : 'Consumo', ocup[m.id])).join('')}
      ${card('#mesa/balcao', 'Balcão', 'Sem mesa', ocup.balcao)}
    </div>
    <h3>Todas as contas abertas</h3>
    <div class="lista">${contas.map(c => `
      <a class="item" href="#conta/${c.id}">
        <div class="grow"><b>${h(c.identificacao)}</b><small>${h(lugar(c.mesa_id))} · aberta ${hora(c.aberta_em)}</small></div>
        <div class="dir"><span>${money(c.total)}</span></div>
      </a>`).join('') || '<p class="hint">Nenhuma conta aberta.</p>'}</div>`;
}

async function vMesa(arg) {
  const balcao = arg === 'balcao';
  const mesa = balcao ? null : state.mesas.find(m => String(m.id) === arg);
  if (!balcao && !mesa) throw new Error('Mesa não encontrada.');
  const contas = (await contasAbertas()).filter(c => balcao ? !c.mesa_id : String(c.mesa_id) === arg);
  view().innerHTML = `
    <a href="#mesas">← Mesas</a>
    <h2>${balcao ? 'Balcão' : h(mesa.nome)}</h2>
    <form id="fNovaConta" class="linha">
      <label style="flex:1">Cliente ou nº da ficha
        <input name="ident" placeholder="ex.: João  ou  12" required style="width:100%"></label>
      <button class="btn">Abrir conta</button>
    </form>
    <div class="lista">${contas.map(c => `
      <a class="item" href="#conta/${c.id}">
        <div class="grow"><b>${h(c.identificacao)}</b><small>aberta ${hora(c.aberta_em)}</small></div>
        <div class="dir"><span>${money(c.total)}</span><small>pago ${money(c.pago)}</small></div>
      </a>`).join('') || '<p class="hint">Nenhuma conta aberta aqui.</p>'}</div>
    <p class="hint">Para trocar de cliente na mesa, abra uma nova conta. A conta anterior segue no caixa até ser paga.</p>`;
  $('#fNovaConta').onsubmit = acao(async ev => {
    ev.preventDefault();
    const ident = ev.target.ident.value.trim();
    const id = await rpc('abrir_conta', { p_mesa_id: mesa ? mesa.id : null, p_identificacao: ident });
    location.hash = '#conta/' + id;
  });
}

/* ---------- CONTA (comanda + lançamento) ---------- */
function resumoHtml(r) {
  const taxa = r.taxaPct
    ? `<p class="hint">Inclui taxa de serviço de ${r.taxaPct}% (${money(r.taxaValor)}).</p>`
    : '';
  // taxa de serviço é opcional: só o operador marca, quando o cliente quiser
  const bloco = r.status === 'aberta'
    ? `<div class="box taxa">
        ${r.taxaPct
          ? `<span>Taxa de serviço de ${r.taxaPct}% aplicada.</span>
             <button class="btn mini sec" data-act="taxa" data-v="0">Remover taxa</button>`
          : `<span>Taxa de serviço (opcional): aplique só se o cliente quiser dar.</span>
             <button class="btn mini" data-act="taxa" data-v="10">Aplicar 10%</button>`}
      </div>`
    : '';
  return `<div class="resumo">
    <div><small>Total</small><b>${money(r.total)}</b></div>
    <div><small>Pago</small><b>${money(r.pago)}</b></div>
    <div><small>Saldo</small><b>${money(Math.max(r.total - r.pago, 0))}</b></div>
  </div>${taxa}${bloco}`;
}

const TIPO_MOV = { entrada: 'Entrada', venda: 'Venda', estorno: 'Estorno', ajuste: 'Ajuste' };
const fmtQtd = n => Number(n || 0).toLocaleString('pt-BR', { maximumFractionDigits: 3 });

function listaItens(itens, editavel, devolvidas = {}) {
  if (!itens.length) return '<p class="hint">Nenhum item lançado ainda.</p>';
  return itens.map(i => {
    const dev = devolvidas[i.id] || 0;
    const restantes = i.qtd - dev;
    const podeDevolver = editavel && i.status === 'ativo' && i.categoria === 'ficha' && restantes > 0;
    return `
    <div class="item ${i.status === 'cancelado' ? 'canc' : ''}">
      <div class="grow">
        <b>${i.qtd}x ${h(i.nome)}</b>${i.obs ? ` <i>${h(i.obs)}</i>` : ''}
        <small>${i.destino === 'nenhum' ? 'ficha' : DEST_LABEL[i.destino]} · ${hora(i.lancado_em)}
          ${dev ? ` · devolvidas: ${dev}` : ''}
          ${i.status === 'cancelado' ? ` · CANCELADO: ${h(i.motivo_cancelamento)}` : ''}</small>
      </div>
      <div class="dir">
        <span>${money((i.qtd - dev) * i.preco_unit)}</span>
        ${podeDevolver ? `<button class="btn mini sec" data-act="devolver" data-id="${i.id}">Devolver fichas</button>` : ''}
        ${editavel && i.status === 'ativo' && !dev ? `<button class="btn mini perigo" data-act="cancelar" data-id="${i.id}">Cancelar</button>` : ''}
      </div>
    </div>`;
  }).join('');
}

async function devolverFichas(itemId) {
  const it = state.ctx.itens.find(i => i.id === itemId);
  if (!it) return;
  const disponiveis = it.qtd - (state.ctx.devolvidas[itemId] || 0);
  const admin = isAdmin();
  const r = await abrirModal({
    titulo: `Devolver fichas (${it.nome})`,
    textoOk: 'Confirmar devolução',
    campos: [
      { name: 'qtd', label: `Quantidade a devolver (disponível: ${disponiveis})`, value: String(disponiveis), required: true, inputmode: 'numeric' },
      { name: 'motivo', label: 'Motivo', required: true, value: 'Fichas não utilizadas', placeholder: 'ex.: sobrou 3 fichas' },
      { name: 'pin', label: 'Senha do administrador', type: 'password', required: !admin, inputmode: 'numeric',
        placeholder: admin ? 'Opcional: você é administrador' : 'Peça a senha ao administrador' },
    ],
    onOk: async v => {
      const qtd = parseInt(v.qtd, 10);
      if (!(qtd > 0)) throw new Error('Quantidade inválida.');
      verificarResposta(await rpc('devolver_fichas', { p_item: itemId, p_qtd: qtd, p_motivo: v.motivo.trim(), p_admin_pin: v.pin || null }));
    },
  });
  if (r) { toast('Devolução registrada e descontada do total.'); await route(); }
}

async function vConta(id) {
  await carregarBase();
  state.ctx = await carregarContaCompleta(id);
  desenharConta();
}

function desenharConta() {
  const { resumo, itens } = state.ctx;
  const aberta = resumo.status === 'aberta';
  const doCat = state.produtos.filter(p => p.categoria === state.catAtiva);
  const cart = state.cart.conta === resumo.id ? state.cart.itens : {};
  const ids = Object.keys(cart);
  const cartHtml = ids.length ? ids.map(pid => {
    const p = state.produtos.find(x => x.id === pid);
    const v = cart[pid];
    return `<div class="item">
      <div class="grow"><b>${h(p ? p.nome : 'Produto')}</b>
        <input class="obs" data-obs="${pid}" placeholder="Observação (opcional)" value="${h(v.obs)}"></div>
      <div class="dir">
        <button class="btn mini sec" data-act="dec" data-id="${pid}">−</button>
        <input type="number" class="qtd" min="1" max="99" inputmode="numeric" data-qtd="${pid}" value="${v.qtd}">
        <button class="btn mini" data-act="inc" data-id="${pid}">+</button>
      </div></div>`;
  }).join('') : '<p class="hint">Toque nos produtos para montar o pedido.</p>';

  view().innerHTML = `
    <a href="#mesa/${resumo.mesa_id ?? 'balcao'}">← ${h(lugar(resumo.mesa_id))}</a>
    <h2>${h(lugar(resumo.mesa_id))} · ${h(resumo.identificacao)}</h2>
    ${resumoHtml(resumo)}
    ${aberta ? '' : '<p class="erro">Conta fechada: somente consulta.</p>'}
    <h3>Consumo</h3>
    <div class="lista">${listaItens(itens, aberta, state.ctx.devolvidas)}</div>
    ${aberta ? `
      <h3>Lançar pedido</h3>
      <div class="seg">${CATS.map(([k, l]) => `<button class="${k === state.catAtiva ? 'on' : ''}" data-act="cat" data-v="${k}">${l}</button>`).join('')}</div>
      <div class="produtos">${doCat.map(p => `
        <button class="prod" data-act="add" data-id="${p.id}"><b>${h(p.nome)}</b><span>${money(p.preco)}</span></button>`).join('')
        || '<p class="hint">Nenhum produto nesta categoria.</p>'}</div>
      <h3>Pedido em montagem</h3>
      <div class="lista">${cartHtml}</div>
      <button class="btn grande" data-act="enviar" ${ids.length ? '' : 'disabled'}>Lançar</button>
      <a class="btn sec" href="#caixa/${resumo.id}" style="width:100%">Ir para o caixa</a>` : ''}
    <div style="margin-top:10px"><button class="btn mini sec" data-act="recibo">Imprimir conta</button></div>`;
}

function addCart(pid) {
  const id = state.ctx.resumo.id;
  if (state.cart.conta !== id) state.cart = { conta: id, itens: {} };
  const c = state.cart.itens[pid] || (state.cart.itens[pid] = { qtd: 0, obs: '' });
  c.qtd = Math.min(c.qtd + 1, 99);
  desenharConta();
}

async function enviarPedido() {
  const { resumo } = state.ctx;
  const cart = state.cart.conta === resumo.id ? state.cart.itens : {};
  const itens = Object.entries(cart).map(([produto_id, v]) => ({ produto_id, qtd: v.qtd, obs: v.obs || null }));
  if (!itens.length) throw new Error('Monte o pedido primeiro.');
  const r = await rpc('enviar_pedido', { p_conta: resumo.id, p_itens: itens });
  state.cart = { conta: null, itens: {} };
  const destinos = Object.keys(r || {});
  toast(destinos.length
    ? `Pedido enviado para ${destinos.map(d => (d === 'cozinha' ? 'cozinha' : 'bar')).join(' e ')}. Imprima no painel Cozinha/Bar.`
    : 'Lançado (fichas não são impressas).');
  await route();
}

async function cancelarItem(itemId) {
  const it = state.ctx.itens.find(i => i.id === itemId);
  if (!it) return;
  const admin = isAdmin();
  const r = await abrirModal({
    titulo: `Cancelar: ${it.qtd}x ${it.nome}`,
    textoOk: 'Cancelar item',
    campos: [
      { name: 'motivo', label: 'Motivo (obrigatório)', required: true, placeholder: 'ex.: lançado por engano' },
      { name: 'pin', label: 'Senha do administrador', type: 'password', required: !admin,
        inputmode: 'numeric',
        placeholder: admin ? 'Opcional: você é administrador' : 'Peça a senha ao administrador' },
    ],
    onOk: async v => {
      verificarResposta(await rpc('cancelar_item', { p_item: itemId, p_motivo: v.motivo.trim(), p_admin_pin: v.pin || null }));
    },
  });
  if (r) { toast('Item cancelado e registrado no log.'); await route(); }
}

/* ---------- CAIXA ---------- */
async function vCaixa() {
  const contas = (await contasAbertas()).sort((a, b) => (b.total - b.pago) - (a.total - a.pago));
  view().innerHTML = `
    <h2>Caixa</h2>
    <p class="hint">Contas abertas. Toque em uma conta para receber.</p>
    <div class="lista">${contas.map(c => {
      const saldo = Math.max(c.total - c.pago, 0);
      return `<a class="item" href="#caixa/${c.id}">
        <div class="grow"><b>${h(c.identificacao)}</b><small>${h(lugar(c.mesa_id))} · aberta ${hora(c.aberta_em)}</small></div>
        <div class="dir"><span>Saldo <b>${money(saldo)}</b></span></div></a>`;
    }).join('') || '<p class="hint">Nenhuma conta aberta.</p>'}</div>`;
}

async function vCaixaConta(id) {
  await carregarBase();
  state.ctx = await carregarContaCompleta(id);
  const { resumo, itens } = state.ctx;
  const saldo = Math.max(resumo.total - resumo.pago, 0);
  const aberta = resumo.status === 'aberta';
  view().innerHTML = `
    <a href="#caixa">← Caixa</a>
    <h2>${h(lugar(resumo.mesa_id))} · ${h(resumo.identificacao)}</h2>
    ${resumoHtml(resumo)}
    <h3>Consumo</h3>
    <div class="lista">${listaItens(itens, aberta, state.ctx.devolvidas)}</div>
    ${aberta ? `
    <form id="fCaixa" class="box">
      <h3 style="margin-top:0">Receber</h3>
      <label>Forma de pagamento
        <select name="forma">${FORMAS.map(([v, l]) => `<option value="${v}">${l}</option>`).join('')}</select></label>
      <label>Valor (R$)
        <input name="valor" inputmode="decimal" value="${saldo.toFixed(2).replace('.', ',')}" required></label>
      <button class="btn grande">Dar baixa como recebido</button>
      <p class="hint">Pagamento parcial é aceito: a conta só fecha quando o saldo zerar.</p>
    </form>` : '<p class="ok">Conta fechada e paga.</p>'}
    <div style="margin-top:10px"><button class="btn mini sec" data-act="recibo">Imprimir conta</button></div>`;

  const form = $('#fCaixa');
  if (form) form.onsubmit = acao(async ev => {
    ev.preventDefault();
    const valor = parseMoeda(form.valor.value);
    if (!(valor > 0)) throw new Error('Informe um valor válido.');
    const r = await rpc('receber_pagamento', { p_conta: id, p_forma: form.forma.value, p_valor: valor });
    if (r.fechada) {
      toast('Conta fechada e paga!');
      if (r.troco > 0) alert(`Troco: ${money(r.troco)}`);
      location.hash = '#caixa';
    } else {
      toast(`Recebido. Saldo restante: ${money(r.saldo)}`);
      await route();
    }
  });
}

/* ---------- COZINHA / BAR ---------- */
function cardPedido(p) {
  const itens = p.itens || [];
  return `<div class="card pedido ${p.destino} ${p.status === 'novo' ? 'novo' : ''} ${p.status === 'pronto' ? 'pronto' : ''}">
    <div><b>${h(lugar(p.conta.mesa_id))}</b> · ${h(p.conta.identificacao)} <small>${hora(p.criado_em)}</small></div>
    <div class="tag">${p.destino === 'cozinha' ? 'COZINHA' : 'BAR'} · ${p.status}${p.impresso_em ? ' · impresso' : ''}</div>
    <ul>${itens.map(i => `<li class="${i.status === 'cancelado' ? 'cancelado' : ''}">${i.qtd}x ${h(i.nome)}${i.obs ? ` <i>(${h(i.obs)})</i>` : ''}${i.status === 'cancelado' ? ' — CANCELADO' : ''}</li>`).join('')}</ul>
    <div class="acoes">
      <button class="btn mini" data-act="imprimir" data-id="${p.id}">🖨 Imprimir</button>
      ${p.status === 'novo' ? `<button class="btn mini sec" data-act="pstatus" data-id="${p.id}" data-v="preparando">Preparando</button>` : ''}
      ${p.status !== 'pronto' ? `<button class="btn mini sec" data-act="pstatus" data-id="${p.id}" data-v="pronto">Pronto</button>` : ''}
      <button class="btn mini sec" data-act="pstatus" data-id="${p.id}" data-v="entregue">Entregue</button>
    </div></div>`;
}

async function vCozinha() {
  const { data, error } = await sb.from('pedidos')
    .select('id, destino, status, criado_em, impresso_em, conta:contas(id, identificacao, mesa_id), itens:itens_conta(id, nome, qtd, obs, status, motivo_cancelamento)')
    .in('status', ['novo', 'preparando', 'pronto'])
    .order('criado_em');
  if (error) throw error;
  const filtro = state.filtroDestino;
  const lista = data.filter(p => filtro === 'todos' || p.destino === filtro);
  const modo = localStorage.getItem('bilhar.autoPrint') || 'nenhum';
  view().innerHTML = `
    <h2>Cozinha / Bar</h2>
    <div class="seg">
      ${[['todos', 'Todos'], ['cozinha', 'Cozinha'], ['bar', 'Bar']].map(([k, l]) =>
        `<button class="${k === filtro ? 'on' : ''}" data-act="filtro" data-v="${k}">${l}</button>`).join('')}
    </div>
    <label class="check" style="margin:6px 0 12px">Imprimir sozinho neste aparelho:
      <select id="autoPrint" style="margin-left:6px">
        ${[['nenhum', 'Não'], ['cozinha', 'Só cozinha'], ['bar', 'Só bar'], ['todos', 'Cozinha e bar']].map(([v, l]) =>
          `<option value="${v}" ${v === modo ? 'selected' : ''}>${l}</option>`).join('')}
      </select></label>
    <p class="hint">Impressão automática funciona com a tela aberta neste aparelho. Para imprimir sem caixa de diálogo, veja o README.</p>
    <div class="cards">${lista.map(cardPedido).join('') || '<p class="hint">Nenhum pedido pendente.</p>'}</div>`;
}

/* ---------- RELATÓRIOS ---------- */
async function vRelatorios() {
  const hoje = new Date();
  const ini = new Date(hoje.getFullYear(), hoje.getMonth(), 1);
  view().innerHTML = `
    <h2>Relatórios</h2>
    <form id="fRel" class="linha">
      <label>De <input type="date" name="ini" value="${dataLocal(ini)}"></label>
      <label>Até <input type="date" name="fim" value="${dataLocal(hoje)}"></label>
      <button class="btn">Gerar</button>
    </form>
    <div id="relRes"><p class="hint">Carregando…</p></div>`;
  $('#fRel').onsubmit = acao(async ev => {
    ev.preventDefault();
    await gerarRelatorio(ev.target.ini.value, ev.target.fim.value);
  });
  await gerarRelatorio(dataLocal(ini), dataLocal(hoje));
}

async function gerarRelatorio(ini, fim) {
  const dIni = new Date(ini + 'T00:00:00');
  const dFim = new Date(fim + 'T00:00:00');
  dFim.setDate(dFim.getDate() + 1);
  const intervalo = (q, col) => q.gte(col, dIni.toISOString()).lt(col, dFim.toISOString());

  const [cr, cn, ca] = await Promise.all([
    intervalo(sb.from('contas')
      .select('id, identificacao, mesa_id, fechada_em, taxa_servico, itens:itens_conta(nome, categoria, qtd, preco_unit, custo_unit, status), pagamentos(forma, valor), devolucoes(nome, qtd, preco_unit, custo_unit, motivo)')
      .eq('status', 'fechada'), 'fechada_em').order('fechada_em'),
    intervalo(sb.from('itens_conta')
      .select('nome, qtd, preco_unit, motivo_cancelamento, cancelado_em, autorizado_por')
      .eq('status', 'cancelado'), 'cancelado_em').order('cancelado_em'),
    intervalo(sb.from('estoque_movimentos')
      .select('qtd, custo_unit, observacao, criado_em, produto:produtos(nome)')
      .eq('tipo', 'ajuste'), 'criado_em').order('criado_em'),
  ]);
  if (cr.error) throw cr.error;
  if (cn.error) throw cn.error;
  if (ca.error) throw ca.error;

  const dias = {}, prods = {}, formas = {};
  const tot = { contas: 0, fat: 0, custo: 0, margem: 0, taxa: 0 };
  const contasLista = [];
  const devolucoesLista = [];
  for (const c of cr.data) {
    const dia = dataLocal(c.fechada_em);
    const d = (dias[dia] = dias[dia] || { dia, contas: 0, fat: 0, custo: 0, margem: 0 });
    let fatConta = 0;
    d.contas++; tot.contas++;
    for (const it of c.itens) {
      if (it.status !== 'ativo') continue;
      const v = it.qtd * it.preco_unit, cs = it.qtd * it.custo_unit;
      fatConta += v;
      tot.fat += v; tot.custo += cs;
      d.fat += v; d.custo += cs;
      const k = it.categoria + '|' + it.nome;
      const p = (prods[k] = prods[k] || { nome: it.nome, categoria: it.categoria, qtd: 0, fat: 0, custo: 0 });
      p.qtd += it.qtd; p.fat += v; p.custo += cs;
    }
    // devoluções de fichas reduzem o faturamento
    for (const dv of c.devolucoes || []) {
      const v = dv.qtd * dv.preco_unit, cs = dv.qtd * dv.custo_unit;
      fatConta -= v;
      tot.fat -= v; tot.custo -= cs;
      d.fat -= v; d.custo -= cs;
      const k = 'ficha|' + dv.nome;
      const p = (prods[k] = prods[k] || { nome: dv.nome, categoria: 'ficha', qtd: 0, fat: 0, custo: 0 });
      p.qtd -= dv.qtd; p.fat -= v; p.custo -= cs;
      devolucoesLista.push({ data: c.fechada_em, nome: dv.nome, qtd: dv.qtd, valor: v, motivo: dv.motivo });
    }
    // taxa de serviço: não entra no faturamento; é repassada à equipe
    const taxaPct = Number(c.taxa_servico || 0);
    const taxaVal = taxaPct ? Math.round(fatConta * taxaPct) / 100 : 0;
    tot.taxa += taxaVal;
    const formasConta = [];
    for (const pg of c.pagamentos) {
      formas[pg.forma] = (formas[pg.forma] || 0) + Number(pg.valor);
      formasConta.push(pg.forma);
    }
    contasLista.push({ data: c.fechada_em, identificacao: c.identificacao, lugar: lugar(c.mesa_id), total: fatConta, formas: [...new Set(formasConta)].join(', ') });
  }
  tot.margem = tot.fat - tot.custo;
  for (const d of Object.values(dias)) d.margem = d.fat - d.custo;

  const cancelados = cn.data.map(i => ({ data: i.cancelado_em, nome: i.nome, qtd: i.qtd, valor: i.qtd * i.preco_unit, motivo: i.motivo_cancelamento }));
  const valorCanc = cancelados.reduce((s, x) => s + x.valor, 0);

  const diasArr = Object.values(dias).sort((a, b) => a.dia.localeCompare(b.dia));
  const prodArr = Object.values(prods).sort((a, b) => b.fat - a.fat);
  state.rel = { ini, fim, tot, diasArr, prodArr, formas, contasLista, cancelados };

  const pct = (a, b) => (b ? (a / b) * 100 : 0).toFixed(1).replace('.', ',') + '%';
  const ticket = tot.contas ? tot.fat / tot.contas : 0;

  $('#relRes').innerHTML = `
    <p class="hint">Período: ${dataBR(ini)} a ${dataBR(fim)} · contas por data de pagamento</p>
    <div class="resumo">
      <div><small>Contas fechadas</small><b>${tot.contas}</b></div>
      <div><small>Faturamento</small><b>${money(tot.fat)}</b></div>
      <div><small>Margem</small><b>${money(tot.margem)} (${pct(tot.margem, tot.fat)})</b></div>
      <div><small>Custo</small><b>${money(tot.custo)}</b></div>
      <div><small>Ticket médio</small><b>${money(ticket)}</b></div>
      <div><small>Taxa de serviço (repassada)</small><b>${money(tot.taxa)}</b></div>
      <div><small>Cancelamentos</small><b>${cancelados.length} · ${money(valorCanc)}</b></div>
    </div>

    <h3>Por dia</h3>
    <div class="tabela-wrap"><table>
      <tr><th>Data</th><th class="num">Contas</th><th class="num">Faturamento</th><th class="num">Custo</th><th class="num">Margem</th><th class="num">Margem %</th></tr>
      ${diasArr.map(d => `<tr><td>${dataBR(d.dia)}</td><td class="num">${d.contas}</td><td class="num">${money(d.fat)}</td>
        <td class="num">${money(d.custo)}</td><td class="num">${money(d.margem)}</td><td class="num">${pct(d.margem, d.fat)}</td></tr>`).join('')
        || '<tr><td colspan="6">Sem vendas no período.</td></tr>'}
    </table></div>

    <h3>Por produto (contribuição)</h3>
    <div class="tabela-wrap"><table>
      <tr><th>Produto</th><th>Tipo</th><th class="num">Qtd</th><th class="num">Faturamento</th><th class="num">Custo</th>
        <th class="num">Margem</th><th class="num">Margem %</th><th class="num">% da receita</th><th class="num">% do lucro</th></tr>
      ${prodArr.map(p => { const m = p.fat - p.custo; return `<tr>
        <td>${h(p.nome)}</td><td>${CAT_LABEL[p.categoria] || p.categoria}</td><td class="num">${p.qtd}</td>
        <td class="num">${money(p.fat)}</td><td class="num">${money(p.custo)}</td><td class="num">${money(m)}</td>
        <td class="num">${pct(m, p.fat)}</td><td class="num">${pct(p.fat, tot.fat)}</td><td class="num">${pct(m, tot.margem)}</td></tr>`; }).join('')
        || '<tr><td colspan="9">Sem vendas no período.</td></tr>'}
    </table></div>

    <h3>Formas de recebimento</h3>
    <div class="tabela-wrap"><table>
      <tr><th>Forma</th><th class="num">Valor</th></tr>
      ${Object.entries(formas).map(([f, v]) => `<tr><td>${FORMAS.find(x => x[0] === f)?.[1] || f}</td><td class="num">${money(v)}</td></tr>`).join('')
        || '<tr><td colspan="2">Sem recebimentos.</td></tr>'}
    </table></div>

    <h3>Contas fechadas</h3>
    <div class="tabela-wrap"><table>
      <tr><th>Data / hora</th><th>Local</th><th>Cliente / ficha</th><th class="num">Total</th><th>Formas</th></tr>
      ${contasLista.map(c => `<tr><td>${dataBR(dataLocal(c.data))} ${hora(c.data)}</td><td>${h(c.lugar)}</td>
        <td>${h(c.identificacao)}</td><td class="num">${money(c.total)}</td><td>${h(c.formas)}</td></tr>`).join('')
        || '<tr><td colspan="5">Nenhuma conta fechada.</td></tr>'}
    </table></div>

    <h3>Devoluções de fichas</h3>
    <div class="tabela-wrap"><table>
      <tr><th>Data / hora</th><th>Ficha</th><th class="num">Qtd</th><th class="num">Valor devolvido</th><th>Motivo</th></tr>
      ${devolucoesLista.map(c => `<tr><td>${dataBR(dataLocal(c.data))} ${hora(c.data)}</td><td>${h(c.nome)}</td>
        <td class="num">${c.qtd}</td><td class="num">${money(c.valor)}</td><td>${h(c.motivo)}</td></tr>`).join('')
        || '<tr><td colspan="5">Nenhuma devolução.</td></tr>'}
    </table></div>

    <h3>Ajustes de estoque (contagem e quebras)</h3>
    <div class="tabela-wrap"><table>
      <tr><th>Data / hora</th><th>Produto</th><th class="num">Qtd ajustada</th><th class="num">Valor (custo)</th><th>Motivo</th></tr>
      ${ca.data.map(x => `<tr><td>${dataBR(dataLocal(x.criado_em))} ${hora(x.criado_em)}</td><td>${h(x.produto?.nome)}</td>
        <td class="num">${fmtQtd(x.qtd)}</td><td class="num">${money(x.qtd * x.custo_unit)}</td><td>${h(x.observacao)}</td></tr>`).join('')
        || '<tr><td colspan="5">Nenhum ajuste no período.</td></tr>'}
    </table></div>

    <h3>Cancelamentos (auditoria)</h3>
    <div class="tabela-wrap"><table>
      <tr><th>Data / hora</th><th>Item</th><th class="num">Qtd</th><th class="num">Valor</th><th>Motivo</th></tr>
      ${cancelados.map(c => `<tr><td>${dataBR(dataLocal(c.data))} ${hora(c.data)}</td><td>${h(c.nome)}</td>
        <td class="num">${c.qtd}</td><td class="num">${money(c.valor)}</td><td>${h(c.motivo)}</td></tr>`).join('')
        || '<tr><td colspan="5">Nenhum cancelamento.</td></tr>'}
    </table></div>

    <div class="linha">
      <button class="btn sec" data-act="csv-produtos">Exportar produtos (CSV)</button>
      <button class="btn sec" data-act="csv-dias">Exportar dias (CSV)</button>
      <button class="btn sec" data-act="csv-contas">Exportar contas (CSV)</button>
    </div>`;
}

function exportarCsv(nome, cabecalho, linhas) {
  const fmt = v => (typeof v === 'number' ? v.toFixed(2).replace('.', ',') : String(v ?? ''));
  const texto = [cabecalho, ...linhas].map(l => l.map(c => `"${fmt(c).replace(/"/g, '""')}"`).join(';')).join('\r\n');
  const blob = new Blob(['﻿' + texto], { type: 'text/csv;charset=utf-8' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = nome;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}

function exportarRelatorio(qual) {
  const r = state.rel;
  if (!r) throw new Error('Gere o relatório primeiro.');
  const sufixo = `${r.ini}_a_${r.fim}`;
  if (qual === 'produtos') {
    exportarCsv(`produtos_${sufixo}.csv`, ['Produto', 'Tipo', 'Qtd', 'Faturamento', 'Custo', 'Margem', 'Margem %', '% receita', '% lucro'],
      r.prodArr.map(p => { const m = p.fat - p.custo; return [p.nome, CAT_LABEL[p.categoria], p.qtd, p.fat, p.custo, m,
        p.fat ? (m / p.fat) * 100 : 0, r.tot.fat ? (p.fat / r.tot.fat) * 100 : 0, r.tot.margem ? (m / r.tot.margem) * 100 : 0]; }));
  } else if (qual === 'dias') {
    exportarCsv(`dias_${sufixo}.csv`, ['Data', 'Contas', 'Faturamento', 'Custo', 'Margem'],
      r.diasArr.map(d => [dataBR(d.dia), d.contas, d.fat, d.custo, d.margem]));
  } else {
    exportarCsv(`contas_${sufixo}.csv`, ['Data/hora', 'Local', 'Cliente/ficha', 'Total', 'Formas'],
      r.contasLista.map(c => [`${dataBR(dataLocal(c.data))} ${hora(c.data)}`, c.lugar, c.identificacao, c.total, c.formas]));
  }
}

/* ---------- ESTOQUE ---------- */
async function vEstoque(arg) {
  const aba = arg === 'insumos' ? 'insumos' : 'bebidas';
  const abas = `<div class="seg">
    <a class="${aba === 'bebidas' ? 'on' : ''}" href="#estoque/bebidas">Bebidas (revenda)</a>
    <a class="${aba === 'insumos' ? 'on' : ''}" href="#estoque/insumos">Insumos (cozinha)</a></div>`;
  if (aba === 'insumos') return vEstoqueInsumos(abas);
  const [p, m] = await Promise.all([
    sb.from('produtos').select('id, nome, custo, preco, estoque_atual, estoque_minimo')
      .eq('controla_estoque', true).eq('ativo', true).order('nome'),
    sb.from('estoque_movimentos').select('id, tipo, qtd, observacao, criado_em, produto:produtos(nome)')
      .order('criado_em', { ascending: false }).limit(40),
  ]);
  if (p.error) throw p.error;
  if (m.error) throw m.error;
  const lista = p.data;
  const precisaRepor = x => x.estoque_atual < 0 || (x.estoque_minimo > 0 && x.estoque_atual <= x.estoque_minimo);
  const repor = lista.filter(precisaRepor).length;
  const valorEstoque = lista.reduce((s, x) => s + Math.max(x.estoque_atual, 0) * x.custo, 0);
  view().innerHTML = `
    <h2>Estoque</h2>${abas}
    <div class="resumo">
      <div><small>Produtos controlados</small><b>${lista.length}</b></div>
      <div><small>Repor agora</small><b style="color:${repor ? 'var(--vermelho)' : 'inherit'}">${repor}</b></div>
      <div><small>Valor em estoque (custo)</small><b>${money(valorEstoque)}</b></div>
    </div>
    <p class="hint">Para registrar uma compra, toque em <b>+ Entrada</b> e informe a quantidade, o preço de compra e o preço de venda.
      O saldo baixa sozinho quando um pedido é lançado. <b>Ajustar</b> serve para contagem e quebra e pede a senha do administrador.</p>
    ${isAdmin() ? '<div style="margin-bottom:8px"><button class="btn" data-act="novo-bebida">+ Nova bebida</button></div>' : ''}
    <div class="tabela-wrap"><table>
      <tr><th>Produto</th><th class="num">Saldo</th><th class="num">Mínimo</th><th class="num">Compra</th><th class="num">Venda</th><th class="num">Margem</th><th></th></tr>
      ${lista.map(x => {
        const baixo = precisaRepor(x);
        const margem = x.preco > 0 ? Math.round(((x.preco - x.custo) / x.preco) * 100) : null;
        return `<tr class="${baixo ? 'alerta' : ''}">
          <td><b>${h(x.nome)}</b>${baixo ? `<br><small class="erro">${x.estoque_atual < 0 ? 'saldo negativo: lance a entrada' : 'repor estoque'}</small>` : ''}</td>
          <td class="num"><b>${fmtQtd(x.estoque_atual)}</b></td>
          <td class="num">${fmtQtd(x.estoque_minimo)}</td>
          <td class="num">${money(x.custo)}</td>
          <td class="num">${money(x.preco)}</td>
          <td class="num">${margem === null ? '-' : margem + '%'}</td>
          <td class="acoes-linha"><button class="btn mini" data-act="est-entrada" data-id="${x.id}">+ Entrada</button>
              <button class="btn mini sec" data-act="est-ajuste" data-id="${x.id}">Ajustar</button></td></tr>`;
      }).join('') || '<tr><td colspan="7">Nenhum produto com controle de estoque. Ative em Cadastros → Produtos.</td></tr>'}
    </table></div>
    <h3>Últimos movimentos</h3>
    <div class="tabela-wrap"><table>
      <tr><th>Data / hora</th><th>Produto</th><th>Tipo</th><th class="num">Qtd</th><th>Obs.</th></tr>
      ${m.data.map(x => `<tr><td>${dataBR(dataLocal(x.criado_em))} ${hora(x.criado_em)}</td>
        <td>${h(x.produto?.nome)}</td><td>${TIPO_MOV[x.tipo] || x.tipo}</td>
        <td class="num">${fmtQtd(x.qtd)}</td><td>${h(x.observacao || '')}</td></tr>`).join('')
        || '<tr><td colspan="5">Nenhum movimento.</td></tr>'}
    </table></div>`;
}

async function entradaEstoque(id) {
  const { data: p, error } = await sb.from('produtos').select('nome, custo, preco').eq('id', id).single();
  if (error) throw error;
  const r = await abrirModal({
    titulo: `Entrada: ${p.nome}`,
    textoOk: 'Registrar entrada',
    campos: [
      { name: 'qtd', label: 'Quantos chegaram', required: true, inputmode: 'decimal', placeholder: 'ex.: 24' },
      { name: 'custo', label: `Preço de COMPRA por unidade (R$) — atual ${money(p.custo)}`, inputmode: 'decimal',
        value: String(p.custo).replace('.', ','), required: true },
      { name: 'preco', label: `Preço de VENDA por unidade (R$) — atual ${money(p.preco)}`, inputmode: 'decimal',
        value: String(p.preco).replace('.', ','), required: true },
      { name: 'obs', label: 'Observação (ex.: nota, fornecedor)' },
    ],
    onOk: async v => {
      const qtd = parseMoeda(v.qtd);
      const custo = parseMoeda(v.custo);
      const preco = parseMoeda(v.preco);
      if (!(qtd > 0)) throw new Error('Informe a quantidade que chegou.');
      if (!(custo >= 0)) throw new Error('Preço de compra inválido.');
      if (!(preco > 0)) throw new Error('Preço de venda inválido.');
      if (custo > 0 && preco < custo) {
        throw new Error(`A venda (${money(preco)}) está menor que a compra (${money(custo)}). Confira os valores.`);
      }
      await rpc('registrar_entrada_estoque', {
        p_produto: id, p_qtd: qtd, p_custo_unit: custo, p_obs: v.obs || null, p_preco: preco,
      });
    },
  });
  if (r) {
    const margem = Math.round(((parseMoeda(r.preco) - parseMoeda(r.custo)) / parseMoeda(r.preco)) * 100);
    toast(`Entrada registrada. Venda ${money(parseMoeda(r.preco))}, margem ${margem}%.`);
    await route();
  }
}

async function ajusteEstoque(id) {
  const { data: p, error } = await sb.from('produtos').select('nome, estoque_atual').eq('id', id).single();
  if (error) throw error;
  const r = await abrirModal({
    titulo: `Ajustar saldo: ${p.nome}`,
    textoOk: 'Confirmar ajuste',
    campos: [
      { name: 'contado', label: `Saldo contado (no sistema: ${fmtQtd(p.estoque_atual)})`, required: true, inputmode: 'decimal',
        value: String(p.estoque_atual).replace('.', ',') },
      { name: 'motivo', label: 'Motivo (ex.: contagem, quebra, vencido)', required: true },
      { name: 'pin', label: 'Senha do administrador', type: 'password', required: !isAdmin(), inputmode: 'numeric',
        placeholder: isAdmin() ? 'Opcional: você é administrador' : 'Peça a senha ao administrador' },
    ],
    onOk: async v => {
      verificarResposta(await rpc('ajustar_estoque', {
        p_produto: id, p_contado: parseMoeda(v.contado), p_motivo: v.motivo.trim(), p_admin_pin: v.pin || null,
      }));
    },
  });
  if (r) { toast('Saldo ajustado e registrado.'); await route(); }
}

/* ---------- ESTOQUE: INSUMOS (matéria-prima das porções) ---------- */
async function vEstoqueInsumos(abas) {
  const [i, m] = await Promise.all([
    sb.from('insumos').select('id, nome, unidade, custo, estoque_atual, estoque_minimo')
      .eq('ativo', true).order('nome'),
    sb.from('insumo_movimentos').select('id, tipo, qtd, observacao, criado_em, insumo:insumos(nome, unidade)')
      .order('criado_em', { ascending: false }).limit(40),
  ]);
  if (i.error) throw i.error;
  if (m.error) throw m.error;
  const lista = i.data;
  const precisaRepor = x => x.estoque_atual < 0 || (x.estoque_minimo > 0 && x.estoque_atual <= x.estoque_minimo);
  const repor = lista.filter(precisaRepor).length;
  const valor = lista.reduce((s, x) => s + Math.max(x.estoque_atual, 0) * x.custo, 0);
  view().innerHTML = `
    <h2>Estoque</h2>${abas}
    <div class="resumo">
      <div><small>Insumos cadastrados</small><b>${lista.length}</b></div>
      <div><small>Repor agora</small><b style="color:${repor ? 'var(--vermelho)' : 'inherit'}">${repor}</b></div>
      <div><small>Valor em estoque</small><b>${money(valor)}</b></div>
    </div>
    <p class="hint">Insumos são as matérias-primas (carne, farinha, sal...). Eles não são vendidos direto:
      cada porção desconta do estoque o que a sua <b>ficha técnica</b> pede. Na compra, informe o valor total pago:
      o sistema calcula o custo por unidade sozinho.</p>
    ${isAdmin() ? '<div style="margin-bottom:8px"><button class="btn" data-act="ins-novo">+ Novo insumo</button></div>' : ''}
    <div class="tabela-wrap"><table>
      <tr><th>Insumo</th><th class="num">Saldo</th><th class="num">Mínimo</th><th class="num">Custo</th><th class="num">Valor parado</th><th></th></tr>
      ${lista.map(x => {
        const baixo = precisaRepor(x);
        return `<tr class="${baixo ? 'alerta' : ''}">
          <td><b>${h(x.nome)}</b>${baixo ? `<br><small class="erro">${x.estoque_atual < 0 ? 'saldo negativo: lance a entrada' : 'repor estoque'}</small>` : ''}</td>
          <td class="num"><b>${fmtQtd(x.estoque_atual)}</b> ${h(x.unidade)}</td>
          <td class="num">${fmtQtd(x.estoque_minimo)} ${h(x.unidade)}</td>
          <td class="num">${money(x.custo)} / ${h(x.unidade)}</td>
          <td class="num">${money(Math.max(x.estoque_atual, 0) * x.custo)}</td>
          <td class="acoes-linha"><button class="btn mini" data-act="ins-entrada" data-id="${x.id}">+ Entrada</button>
              <button class="btn mini sec" data-act="ins-ajuste" data-id="${x.id}">Ajustar</button>
              ${isAdmin() ? `<button class="btn mini sec" data-act="ins-editar" data-id="${x.id}">Editar</button>` : ''}</td></tr>`;
      }).join('') || '<tr><td colspan="6">Nenhum insumo. Cadastre em Cadastros → Insumos.</td></tr>'}
    </table></div>
    <h3>Últimas movimentações</h3>
    <div class="tabela-wrap"><table>
      <tr><th>Data / hora</th><th>Insumo</th><th>Tipo</th><th class="num">Qtd</th><th>Obs.</th></tr>
      ${m.data.map(x => `<tr><td>${dataBR(dataLocal(x.criado_em))} ${hora(x.criado_em)}</td>
        <td>${h(x.insumo?.nome)}</td><td>${TIPO_MOV[x.tipo] || x.tipo}</td>
        <td class="num">${fmtQtd(x.qtd)} ${h(x.insumo?.unidade || '')}</td><td>${h(x.observacao || '')}</td></tr>`).join('')
        || '<tr><td colspan="5">Nenhuma movimentação.</td></tr>'}
    </table></div>`;
}

async function insumoModal(id) {
  let i = null;
  if (id) {
    const { data, error } = await sb.from('insumos').select('*').eq('id', id).single();
    if (error) throw error;
    i = data;
  }
  const r = await abrirModal({
    titulo: i ? 'Editar insumo' : 'Novo insumo',
    campos: [
      { name: 'nome', label: 'Nome (ex.: Carne, Farinha, Sal)', value: i?.nome ?? '', required: true },
      { name: 'unidade', type: 'select', label: 'Medido em (use sempre a mesma nas receitas)', value: i?.unidade ?? 'kg',
        options: [['kg', 'Quilo (kg)'], ['g', 'Grama (g)'], ['l', 'Litro (l)'], ['ml', 'Mililitro (ml)'], ['un', 'Unidade (un)']] },
      { name: 'minimo', label: 'Estoque mínimo (aviso de reposição)', value: i ? String(i.estoque_minimo).replace('.', ',') : '0', inputmode: 'decimal' },
      { name: 'ativo', type: 'checkbox', label: 'Ativo', value: i ? i.ativo : true },
    ],
    onOk: async v => {
      const minimo = parseMoeda(v.minimo || '0') || 0;
      if (!(minimo >= 0)) throw new Error('Mínimo inválido.');
      const dados = { nome: v.nome.trim(), unidade: v.unidade, estoque_minimo: minimo, ativo: v.ativo };
      const res = i
        ? await sb.from('insumos').update(dados).eq('id', i.id)
        : await sb.from('insumos').insert(dados);
      if (res.error) throw res.error;
    },
  });
  if (r) { toast('Insumo salvo.'); await route(); }
}

async function entradaInsumo(id) {
  const { data: i, error } = await sb.from('insumos').select('nome, unidade, custo').eq('id', id).single();
  if (error) throw error;
  const r = await abrirModal({
    titulo: `Compra: ${i.nome}`,
    textoOk: 'Registrar compra',
    campos: [
      { name: 'qtd', label: `Quantos ${i.unidade} chegaram`, required: true, inputmode: 'decimal', placeholder: 'ex.: 5' },
      { name: 'total', label: `Quanto pagou no total (R$) — vazio mantém o custo atual (${money(i.custo)} / ${i.unidade})`,
        inputmode: 'decimal', placeholder: 'ex.: 200,00' },
      { name: 'obs', label: 'Observação (ex.: nota, fornecedor)' },
    ],
    onOk: async v => {
      const qtd = parseMoeda(v.qtd);
      const total = parseMoeda(v.total || '0') || 0;
      if (!(qtd > 0)) throw new Error('Informe a quantidade que chegou.');
      if (!(total >= 0)) throw new Error('Valor pago inválido.');
      const custoUnit = total > 0 ? Math.round((total / qtd) * 10000) / 10000 : 0;
      await rpc('registrar_entrada_insumo', { p_insumo: id, p_qtd: qtd, p_custo_unit: custoUnit, p_obs: v.obs || null });
    },
  });
  if (r) {
    const qtd = parseMoeda(r.qtd);
    const total = parseMoeda(r.total || '0') || 0;
    const unit = total > 0 ? total / qtd : null;
    toast(`Compra registrada: +${fmtQtd(qtd)} ${i.unidade}${unit ? `, custo ${money(unit)} por ${i.unidade}` : ''}.`);
    await route();
  }
}

async function ajusteInsumo(id) {
  const { data: i, error } = await sb.from('insumos').select('nome, unidade, estoque_atual').eq('id', id).single();
  if (error) throw error;
  const r = await abrirModal({
    titulo: `Ajustar saldo: ${i.nome}`,
    textoOk: 'Confirmar ajuste',
    campos: [
      { name: 'contado', label: `Saldo contado em ${i.unidade} (no sistema: ${fmtQtd(i.estoque_atual)})`, required: true,
        inputmode: 'decimal', value: String(i.estoque_atual).replace('.', ',') },
      { name: 'motivo', label: 'Motivo (ex.: contagem, quebra, vencido)', required: true },
      { name: 'pin', label: 'Senha do administrador', type: 'password', required: !isAdmin(), inputmode: 'numeric',
        placeholder: isAdmin() ? 'Opcional: você é administrador' : 'Peça a senha ao administrador' },
    ],
    onOk: async v => {
      verificarResposta(await rpc('ajustar_insumo', {
        p_insumo: id, p_contado: parseMoeda(v.contado), p_motivo: v.motivo.trim(), p_admin_pin: v.pin || null,
      }));
    },
  });
  if (r) { toast('Saldo ajustado e registrado.'); await route(); }
}

/* ---------- FICHA TÉCNICA (quanto de cada insumo sai de uma porção) ---------- */
async function vFicha(id) {
  const [p, ins, rec] = await Promise.all([
    sb.from('produtos').select('id, nome, controla_estoque').eq('id', id).single(),
    sb.from('insumos').select('id, nome, unidade, custo').eq('ativo', true).order('nome'),
    sb.from('receitas').select('insumo_id, qtd').eq('produto_id', id),
  ]);
  if (p.error) throw p.error;
  if (ins.error) throw ins.error;
  if (rec.error) throw rec.error;
  if (p.data.controla_estoque) {
    view().innerHTML = `<h2>Ficha técnica</h2><p class="erro">${h(p.data.nome)} é bebida pronta: ela controla o próprio estoque, não usa ficha.</p>
      <a class="btn sec" href="#cadastros/produtos">Voltar</a>`;
    return;
  }
  const atual = new Map(rec.data.map(r => [r.insumo_id, Number(r.qtd)]));
  view().innerHTML = `
    <h2>Ficha técnica: ${h(p.data.nome)}</h2>
    <p class="hint">Diga quanto de cada insumo sai para <b>1</b> porção. Ao vender, o sistema desconta do estoque sozinho.
      Deixe em branco o que não entra.</p>
    <form id="fFicha" class="box">
      <div class="tabela-wrap"><table>
        <tr><th>Insumo</th><th>Quantidade por porção</th><th class="num">Custo desta linha</th></tr>
        ${ins.data.map(x => `<tr>
          <td>${h(x.nome)}</td>
          <td><input class="qtd-ficha" name="ins_${x.id}" data-custo="${x.custo}" inputmode="decimal" placeholder="0"
               value="${atual.has(x.id) ? String(atual.get(x.id)).replace('.', ',') : ''}"> ${h(x.unidade)}</td>
          <td class="num" data-linha>${money((atual.get(x.id) || 0) * x.custo)}</td></tr>`).join('')
          || '<tr><td colspan="3">Cadastre insumos primeiro, em Cadastros → Insumos.</td></tr>'}
      </table></div>
      <p><b>Custo da porção: <span id="custoFicha">${money(0)}</span></b></p>
      <div class="linha">
        <a class="btn sec" href="#cadastros/produtos">Voltar</a>
        <button class="btn">Salvar ficha técnica</button>
      </div>
    </form>`;

  const atualizar = () => {
    let total = 0;
    document.querySelectorAll('.qtd-ficha').forEach(inp => {
      const q = parseMoeda(inp.value) || 0;
      const c = Number(inp.dataset.custo) || 0;
      inp.closest('tr').querySelector('[data-linha]').textContent = money(q * c);
      total += q * c;
    });
    $('#custoFicha').textContent = money(total);
  };
  document.querySelectorAll('.qtd-ficha').forEach(inp => inp.addEventListener('input', atualizar));
  atualizar();

  $('#fFicha').onsubmit = acao(async ev => {
    ev.preventDefault();
    const itens = ins.data.map(x => ({
      insumo_id: x.id,
      qtd: parseMoeda(ev.target.elements['ins_' + x.id].value) || 0,
    }));
    await rpc('salvar_ficha_tecnica', { p_produto: id, p_itens: itens });
    toast('Ficha técnica salva. Custo da porção atualizado.');
    location.hash = '#cadastros/produtos';
  });
}

/* ---------- CADASTROS (somente admin) ---------- */
async function vCadastros(arg) {
  const aba = arg || 'produtos';
  const abas = [['produtos', 'Produtos'], ['insumos', 'Insumos'], ['mesas', 'Mesas'], ['funcionarios', 'Funcionários'], ['senha', 'Minha senha de admin']];
  view().innerHTML = `
    <h2>Cadastros</h2>
    <div class="seg">${abas.map(([k, l]) => `<a class="${k === aba ? 'on' : ''}" href="#cadastros/${k}">${l}</a>`).join('')}</div>
    <div id="cad"></div>`;
  const box = $('#cad');

  if (aba === 'produtos') {
    const { data, error } = await sb.from('produtos').select('*').order('categoria').order('nome');
    if (error) throw error;
    state.cad = data;
    box.innerHTML = `
      <button class="btn" data-act="novo-produto">+ Novo produto</button>
      <div class="lista" style="margin-top:10px">${data.map(p => {
        const margem = p.preco > 0 ? Math.round(((p.preco - p.custo) / p.preco) * 100) : 0;
        return `<div class="item ${p.ativo ? '' : 'canc'}">
          <div class="grow"><b>${h(p.nome)}</b>
            <small>${CAT_LABEL[p.categoria]} · imprime: ${DEST_LABEL[p.destino]} · custo ${money(p.custo)} · margem ${margem}%${p.ativo ? '' : ' · INATIVO'}</small></div>
          <div class="dir"><span>${money(p.preco)}</span>
            ${p.controla_estoque ? '' : `<button class="btn mini sec" data-act="ficha" data-id="${p.id}">Ficha técnica</button>`}
            <button class="btn mini sec" data-act="editar-produto" data-id="${p.id}">Editar</button></div></div>`;
      }).join('')}</div>
      <p class="hint">Para tirar um item do cardápio, desative-o. Não existe exclusão, para preservar o histórico.</p>`;
  }

  if (aba === 'insumos') {
    const { data, error } = await sb.from('insumos').select('*').order('nome');
    if (error) throw error;
    state.cad = data;
    box.innerHTML = `
      <button class="btn" data-act="ins-novo">+ Novo insumo</button>
      <div class="lista" style="margin-top:10px">${data.map(i => `
        <div class="item ${i.ativo ? '' : 'canc'}">
          <div class="grow"><b>${h(i.nome)}</b>
            <small>medido em ${h(i.unidade)} · mínimo ${fmtQtd(i.estoque_minimo)}${i.ativo ? '' : ' · INATIVO'}</small></div>
          <div class="dir"><span>${money(i.custo)} / ${h(i.unidade)}</span>
            <button class="btn mini sec" data-act="ins-editar" data-id="${i.id}">Editar</button></div></div>`).join('')
        || '<p class="hint">Nenhum insumo ainda.</p>'}</div>
      <p class="hint">Insumo é a matéria-prima que a cozinha usa (carne, farinha, sal...).
        O custo é atualizado sozinho quando você registra uma compra em Estoque → Insumos.
        Para ligar um insumo a uma porção, use <b>Ficha técnica</b> em Produtos.</p>`;
  }

  if (aba === 'mesas') {
    await carregarBase();
    state.cad = state.todasMesas;
    box.innerHTML = `
      <button class="btn" data-act="nova-mesa">+ Nova mesa</button>
      <div class="lista" style="margin-top:10px">${state.todasMesas.map(m => `
        <div class="item ${m.ativa ? '' : 'canc'}">
          <div class="grow"><b>${h(m.nome)}</b><small>nº ${m.numero} · ${m.tipo === 'sinuca' ? 'Sinuca (joga)' : 'Consumo (come e bebe)'}${m.ativa ? '' : ' · INATIVA'}</small></div>
          <div class="dir"><button class="btn mini sec" data-act="editar-mesa" data-id="${m.id}">Editar</button></div></div>`).join('')}</div>`;
  }

  if (aba === 'funcionarios') {
    const { data, error } = await sb.from('profiles').select('id, nome, role, ativo').order('nome');
    if (error) throw error;
    state.cad = data;
    box.innerHTML = `
      <button class="btn" data-act="novo-func">+ Novo funcionário</button>
      <div class="lista" style="margin-top:10px">${data.map(f => `
        <div class="item ${f.ativo ? '' : 'canc'}">
          <div class="grow"><b>${h(f.nome)}</b><small>${f.role === 'admin' ? 'Administrador' : 'Operador'}${f.ativo ? '' : ' · DESATIVADO'}</small></div>
          <div class="dir"><button class="btn mini sec" data-act="editar-func" data-id="${f.id}">Editar</button></div></div>`).join('')}</div>
      <p class="hint">Para cadastrar um funcionário novo: Supabase > Authentication > Users > "Invite user" (ou "Add user"). O perfil é criado sozinho; depois edite aqui o nome e o papel.</p>`;
  }

  if (aba === 'senha') {
    box.innerHTML = `
      <form id="fPin" class="box" style="max-width:420px">
        <p>Esta senha autoriza cancelamentos quando um operador pede. Use de 4 a 8 números. Cada administrador tem a sua.</p>
        <label>Nova senha de administrador<input name="pin" type="password" inputmode="numeric" maxlength="8" required></label>
        <button class="btn">Salvar senha</button>
      </form>`;
    $('#fPin').onsubmit = acao(async ev => {
      ev.preventDefault();
      await rpc('definir_meu_pin', { p_pin: ev.target.pin.value.trim() });
      ev.target.reset();
      toast('Senha de administrador salva.');
    });
  }
}

function produtoModal(id, padrao = {}) {
  const p = id ? state.cad.find(x => x.id === id) : null;
  return abrirModal({
    titulo: p ? 'Editar produto' : 'Novo produto',
    campos: [
      { name: 'nome', label: 'Nome', value: p?.nome ?? '', required: true },
      { name: 'categoria', type: 'select', label: 'Tipo', value: p?.categoria ?? 'bebida', options: CATS.map(([k, l]) => [k, CAT_LABEL[k]]) },
      { name: 'destino', type: 'select', label: 'Imprime em', value: p?.destino ?? 'bar',
        options: [['bar', 'Bar'], ['cozinha', 'Cozinha'], ['nenhum', 'Não imprime (fichas)']] },
      { name: 'preco', label: 'Preço de venda (R$)', value: p ? String(p.preco).replace('.', ',') : '', required: true, inputmode: 'decimal' },
      { name: 'custo', label: 'Custo (R$)', value: p ? String(p.custo).replace('.', ',') : '0', inputmode: 'decimal' },
      { name: 'controla', type: 'checkbox', label: 'Bebida pronta: controla o próprio estoque (dá baixa ao vender). Porção usa Ficha técnica.', value: p ? p.controla_estoque : !!padrao.controla },
      { name: 'minimo', label: 'Estoque mínimo (aviso de reposição)', value: p ? String(p.estoque_minimo).replace('.', ',') : '0', inputmode: 'decimal' },
      { name: 'ativo', type: 'checkbox', label: 'Ativo (aparece no lançamento)', value: p ? p.ativo : true },
    ],
    onOk: async v => {
      const preco = parseMoeda(v.preco), custo = parseMoeda(v.custo || '0');
      if (!(preco >= 0)) throw new Error('Preço inválido.');
      if (!(custo >= 0)) throw new Error('Custo inválido.');
      const minimo = parseMoeda(v.minimo || '0') || 0;
      const dados = {
        nome: v.nome.trim(), categoria: v.categoria, destino: v.destino, preco, custo, ativo: v.ativo,
        controla_estoque: v.controla, estoque_minimo: minimo,
      };
      const r = p
        ? await sb.from('produtos').update(dados).eq('id', p.id)
        : await sb.from('produtos').insert(dados);
      if (r.error) throw r.error;
    },
  }).then(r => { if (r) { toast('Produto salvo.'); return route(); } });
}

function mesaModal(id) {
  const m = id ? state.cad.find(x => String(x.id) === String(id)) : null;
  return abrirModal({
    titulo: m ? 'Editar mesa' : 'Nova mesa',
    campos: [
      { name: 'numero', label: 'Número', value: m?.numero ?? '', required: true, inputmode: 'numeric' },
      { name: 'nome', label: 'Nome exibido', value: m?.nome ?? '', required: true, placeholder: 'ex.: Mesa 9' },
      { name: 'tipo', type: 'select', label: 'Tipo', value: m?.tipo ?? 'sinuca',
        options: [['sinuca', 'Sinuca (joga, cobra por ficha)'], ['consumo', 'Consumo (só come e bebe)']] },
      { name: 'ativa', type: 'checkbox', label: 'Ativa', value: m ? m.ativa : true },
    ],
    onOk: async v => {
      const numero = parseInt(v.numero, 10);
      if (!(numero > 0)) throw new Error('Número inválido.');
      const dados = { numero, nome: v.nome.trim(), tipo: v.tipo, ativa: v.ativa };
      const r = m
        ? await sb.from('mesas').update(dados).eq('id', m.id)
        : await sb.from('mesas').insert(dados);
      if (r.error) throw r.error;
    },
  }).then(r => { if (r) { toast('Mesa salva.'); return route(); } });
}

// Cria o login e o perfil. A criação passa pela Edge Function "criar-funcionario",
// que usa a chave secreta no servidor (ela nunca fica no navegador).
async function novoFuncionario() {
  const r = await abrirModal({
    titulo: 'Novo funcionário',
    textoOk: 'Criar acesso',
    campos: [
      { name: 'nome', label: 'Nome', required: true },
      { name: 'usuario', label: 'Usuário (é com ele que a pessoa entra)', required: true, placeholder: 'ex.: rafael' },
      { name: 'senha', label: 'Senha inicial (mínimo 6 caracteres)', type: 'password', required: true },
      { name: 'role', type: 'select', label: 'Papel', value: 'operador',
        options: [['operador', 'Operador (lança e recebe)'], ['admin', 'Administrador']] },
    ],
    onOk: async v => {
      const { data, error } = await sb.functions.invoke('criar-funcionario', {
        body: { nome: v.nome.trim(), usuario: v.usuario.trim().toLowerCase(), senha: v.senha, role: v.role },
      });
      if (error) throw new Error('Não foi possível criar: ' + error.message);
      verificarResposta(data);
    },
  });
  if (r) { toast('Funcionário criado. Ele já pode entrar com o usuário e a senha.'); await route(); }
}

function funcionarioModal(id) {
  const f = state.cad.find(x => x.id === id);
  if (!f) return;
  return abrirModal({
    titulo: 'Funcionário',
    campos: [
      { name: 'nome', label: 'Nome', value: f.nome, required: true },
      { name: 'role', type: 'select', label: 'Papel', value: f.role,
        options: [['operador', 'Operador (lança e recebe)'], ['admin', 'Administrador (cadastros, cancela, relatórios)']] },
      { name: 'ativo', type: 'checkbox', label: 'Acesso ativo', value: f.ativo },
    ],
    onOk: async v => {
      await rpc('admin_atualizar_funcionario', { p_id: id, p_nome: v.nome, p_role: v.role, p_ativo: v.ativo });
    },
  }).then(r => { if (r) { toast('Funcionário atualizado.'); return route(); } });
}

/* ---------- ações (cliques com data-act) ---------- */
async function executar(act, el) {
  const id = el.dataset.id;
  const v = el.dataset.v;
  switch (act) {
    case 'enviar': return enviarPedido();
    case 'cancelar': return cancelarItem(id);
    case 'devolver': return devolverFichas(id);
    case 'taxa':
      await rpc('definir_taxa_servico', { p_conta: state.ctx.resumo.id, p_percent: Number(v) });
      toast(Number(v) ? 'Taxa de 10% aplicada.' : 'Taxa removida.');
      return route();
    case 'est-entrada': return entradaEstoque(id);
    case 'est-ajuste': return ajusteEstoque(id);
    case 'imprimir': await imprimirPedidoId(id); return toast('Enviado para a impressora.');
    case 'pstatus':
      await rpc('atualizar_pedido', { p_pedido: id, p_status: v, p_impresso: false });
      return route();
    case 'recibo': return imprimirRecibo();
    case 'sair': return sb.auth.signOut();
    case 'novo-produto': return produtoModal(null);
    case 'novo-bebida': return produtoModal(null, { controla: true });
    case 'editar-produto': return produtoModal(id);
    case 'nova-mesa': return mesaModal(null);
    case 'editar-mesa': return mesaModal(id);
    case 'editar-func': return funcionarioModal(id);
    case 'novo-func': return novoFuncionario();
    case 'ins-novo': return insumoModal(null);
    case 'ins-editar': return insumoModal(id);
    case 'ins-entrada': return entradaInsumo(id);
    case 'ins-ajuste': return ajusteInsumo(id);
    case 'ficha': location.hash = '#ficha/' + id; return;
    case 'csv-produtos': return exportarRelatorio('produtos');
    case 'csv-dias': return exportarRelatorio('dias');
    case 'csv-contas': return exportarRelatorio('contas');
  }
}

document.addEventListener('click', ev => {
  const el = ev.target.closest('[data-act]');
  if (!el) return;
  const act = el.dataset.act;
  if (act === 'cat') { state.catAtiva = el.dataset.v; return desenharConta(); }
  if (act === 'add') return addCart(el.dataset.id);
  if (act === 'inc' || act === 'dec') {
    const c = state.cart.itens[el.dataset.id];
    if (c) { c.qtd = act === 'inc' ? Math.min(c.qtd + 1, 99) : c.qtd - 1; if (c.qtd <= 0) delete state.cart.itens[el.dataset.id]; }
    return desenharConta();
  }
  if (act === 'filtro') { state.filtroDestino = el.dataset.v; return route(); }
  acao(() => executar(act, el))(ev);
});

document.addEventListener('input', ev => {
  const pid = ev.target.dataset && ev.target.dataset.obs;
  if (pid && state.cart.itens[pid]) state.cart.itens[pid].obs = ev.target.value;
  const qid = ev.target.dataset && ev.target.dataset.qtd;
  if (qid && state.cart.itens[qid]) {
    const n = parseInt(ev.target.value, 10);
    if (n >= 1 && n <= 99) state.cart.itens[qid].qtd = n;
  }
});

document.addEventListener('change', ev => {
  if (ev.target.id === 'autoPrint') {
    localStorage.setItem('bilhar.autoPrint', ev.target.value);
    toast('Impressão automática neste aparelho: ' + ev.target.options[ev.target.selectedIndex].text);
  }
});

/* ---------- inicialização ---------- */
$('#fLogin').onsubmit = async ev => {
  ev.preventDefault();
  const f = ev.target;
  $('#loginErro').textContent = '';
  // Aceita nome de usuário (ex.: rafael) ou e-mail completo (contas antigas).
  const entrada = f.usuario.value.trim();
  const email = entrada.includes('@') ? entrada : `${entrada.toLowerCase()}@bilhar.app`;
  const { error } = await sb.auth.signInWithPassword({ email, password: f.senha.value });
  if (error) $('#loginErro').textContent = 'Não entrou: ' + (error.message || 'erro desconhecido');
};

sb.auth.onAuthStateChange((_evento, session) => {
  if (session?.user && !state.user) entrar(session.user).catch(e => toast(e.message, 'erro'));
  if (!session) mostrarLogin();
});

window.addEventListener('hashchange', route);

/* ---------- instalar como app no celular ---------- */
if ('serviceWorker' in navigator) {
  navigator.serviceWorker.register('sw.js').catch(() => { /* sem service worker: o app funciona normal */ });
}

const jaInstalado = window.matchMedia('(display-mode: standalone)').matches || navigator.standalone === true;
const ehIphone = /iphone|ipad|ipod/i.test(navigator.userAgent);
let promptInstalacao = null;

window.addEventListener('beforeinstallprompt', ev => {
  ev.preventDefault();          // guarda o convite para mostrar quando o usuário clicar
  promptInstalacao = ev;
  if (!jaInstalado) $('#btnInstalar').hidden = false;
});
window.addEventListener('appinstalled', () => { promptInstalacao = null; $('#btnInstalar').hidden = true; });

// No iPhone não existe o convite automático: mostramos o passo a passo.
if (ehIphone && !jaInstalado) $('#btnInstalar').hidden = false;

$('#btnInstalar').onclick = async () => {
  if (promptInstalacao) {
    promptInstalacao.prompt();
    await promptInstalacao.userChoice;
    promptInstalacao = null;
    return;
  }
  if (ehIphone) {
    alert('No iPhone: toque no botão Compartilhar (quadrado com seta) do Safari e depois em "Adicionar à Tela de Início".');
    return;
  }
  alert('No Android: abra o menu do Chrome (⋮) e toque em "Instalar app" ou "Adicionar à tela inicial".');
};
