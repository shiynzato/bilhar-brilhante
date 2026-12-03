// Edge Function: criar-funcionario
// Cria o login (Auth) e o perfil de um funcionário. Só administradores ativos podem chamar.
// Roda no servidor do Supabase: a chave SUPABASE_SERVICE_ROLE_KEY nunca vai para o navegador.
//
// Como publicar: Supabase > Edge Functions > Deploy a new function > nome "criar-funcionario"
// > cole este arquivo > Deploy. (Ou via CLI: supabase functions deploy criar-funcionario)

import { createClient } from 'jsr:@supabase/supabase-js@2';

const cors = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
};

// Respostas de regra de negócio voltam com status 200 e { ok: false, erro },
// para o app mostrar a mensagem exata. Só falhas inesperadas usam 500.
const responder = (corpo: unknown, status = 200) =>
  new Response(JSON.stringify(corpo), {
    status,
    headers: { ...cors, 'Content-Type': 'application/json' },
  });

const PAPEIS = ['admin', 'operador'];
// Domínio usado só para o login interno (não recebe e-mails). Deve ser o mesmo do app.js.
const DOMINIO_INTERNO = 'bilhar.app';

Deno.serve(async req => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: cors });
  if (req.method !== 'POST') return responder({ ok: false, erro: 'Método não permitido.' }, 405);

  try {
    const url = Deno.env.get('SUPABASE_URL')!;
    const anon = Deno.env.get('SUPABASE_ANON_KEY')!;
    const service = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!;

    // 1. Quem está chamando? (usa o token do usuário que chegou na requisição)
    const token = req.headers.get('Authorization') ?? '';
    const quem = createClient(url, anon, { global: { headers: { Authorization: token } } });
    const { data: { user } } = await quem.auth.getUser();
    if (!user) return responder({ ok: false, erro: 'Faça login novamente.' });

    const { data: perfil } = await quem.from('profiles').select('role, ativo').eq('id', user.id).single();
    if (!perfil || perfil.role !== 'admin' || !perfil.ativo) {
      return responder({ ok: false, erro: 'Apenas administradores podem criar funcionários.' });
    }

    // 2. Dados informados
    const corpo = await req.json();
    const nome = String(corpo.nome ?? '').trim();
    const usuario = String(corpo.usuario ?? '').trim().toLowerCase();
    const senha = String(corpo.senha ?? '');
    const role = String(corpo.role ?? 'operador');

    if (!nome) return responder({ ok: false, erro: 'Informe o nome.' });
    if (!/^[a-z0-9._-]{3,30}$/.test(usuario)) {
      return responder({ ok: false, erro: 'Usuário: use de 3 a 30 letras minúsculas, números, ponto, traço ou _ (sem espaços).' });
    }
    // O login do funcionário é o nome de usuário; o e-mail interno é criado a partir dele.
    const email = `${usuario}@${DOMINIO_INTERNO}`;
    if (senha.length < 6) return responder({ ok: false, erro: 'A senha precisa ter pelo menos 6 caracteres.' });
    if (!PAPEIS.includes(role)) return responder({ ok: false, erro: 'Papel inválido.' });

    // 3. Cria o login (já confirmado) com a chave secreta
    const admin = createClient(url, service, { auth: { persistSession: false, autoRefreshToken: false } });
    const { data: novo, error } = await admin.auth.admin.createUser({
      email,
      password: senha,
      email_confirm: true,
      user_metadata: { nome },
    });
    if (error) {
      const msg = /already|registered|exists/i.test(error.message)
        ? 'Já existe um funcionário com este usuário.'
        : 'Não foi possível criar o usuário: ' + error.message;
      return responder({ ok: false, erro: msg });
    }

    // 4. O trigger do banco já criou o perfil; aqui definimos o nome e o papel
    const { error: erroPerfil } = await admin
      .from('profiles')
      .update({ nome, role, ativo: true })
      .eq('id', novo.user.id);
    if (erroPerfil) return responder({ ok: false, erro: 'Usuário criado, mas o perfil falhou: ' + erroPerfil.message });

    await admin.from('audit_log').insert({
      acao: 'criar_funcionario',
      detalhe: { alvo: novo.user.id, email, role },
      usuario: user.id,
    });

    return responder({ ok: true, id: novo.user.id });
  } catch (e) {
    return responder({ ok: false, erro: 'Erro inesperado: ' + String(e) }, 500);
  }
});
