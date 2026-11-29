#!/usr/bin/env node
/**
 * CEAK Digital: smoke test HTTP externo sem login, cookies ou segredos.
 * Uso: node scripts/verificar-urls-publicas.mjs
 * URLs alternativas: CEAK_SITE_URL, CEAK_APP_URL, CEAK_GESTAO_URL.
 * Isto nao comprova autenticacao, integracoes ou instalacao do PWA.
 */
const destinos = [
  ['Site institucional', process.env.CEAK_SITE_URL || 'https://ceak-site-git-preview.vercel.app/'],
  ['CEAK App (PWA)', process.env.CEAK_APP_URL || 'https://ceak-app-git-preview.vercel.app/'],
  [
    'CEAK Gestão (login)',
    process.env.CEAK_GESTAO_URL || 'https://ceak-gestao-git-preview.vercel.app/login',
  ],
];

async function verificar(nome, endereco) {
  let url;
  try {
    url = new URL(endereco);
    if (url.protocol !== 'https:') throw new Error('HTTPS obrigatório');
  } catch {
    console.error(`FALHA: ${nome}: URL HTTPS inválida`);
    return false;
  }

  try {
    const resposta = await fetch(url, {
      redirect: 'follow',
      signal: AbortSignal.timeout(15000),
      headers: { 'user-agent': 'CEAK-Digital-Smoke-Check/1.0' },
    });
    const tipo = resposta.headers.get('content-type') || '';
    const destino = new URL(resposta.url);
    const ok =
      resposta.ok &&
      tipo.includes('text/html') &&
      destino.protocol === 'https:' &&
      destino.origin === url.origin;
    console.log(
      `${ok ? 'OK' : 'FALHA'}: ${nome} — HTTP ${resposta.status}, ${tipo.split(';')[0] || 'sem content-type'}`,
    );
    if (!ok)
      console.log(
        `  Verifique publicação, proteção de acesso ou redirecionamento: ${destino.origin}`,
      );
    return ok;
  } catch (erro) {
    console.error(
      `FALHA: ${nome} — ${erro?.name === 'TimeoutError' ? 'tempo limite excedido' : 'falha de conexão/TLS'}`,
    );
    return false;
  }
}

/** Saúde do aplicativo: HTTP 200 não basta quando o banco está indisponível. */
async function verificarSaude(nome, endereco) {
  try {
    const url = new URL('/api/health', endereco);
    if (url.protocol !== 'https:') throw new Error('HTTPS obrigatório');
    if (url.origin !== new URL(endereco).origin) throw new Error('Origem divergente');
    const resposta = await fetch(url, {
      redirect: 'manual',
      signal: AbortSignal.timeout(15000),
      headers: { 'user-agent': 'CEAK-Digital-Smoke-Check/1.0' },
    });
    const tipo = resposta.headers.get('content-type') || '';
    const dados = tipo.includes('application/json') ? await resposta.json() : null;
    const ok = resposta.status === 200 && dados?.status === 'ok' && dados?.banco === 'ok';
    console.log(`${ok ? 'OK' : 'FALHA'}: ${nome} — saúde da aplicação e do banco`);
    return ok;
  } catch {
    console.error(`FALHA: ${nome} — não foi possível verificar a saúde da aplicação`);
    return false;
  }
}

/** O endpoint do agendador não deve aceitar chamadas públicas sem credencial. */
async function verificarCronProtegido(endereco) {
  try {
    const url = new URL('/api/cron/notificacoes', endereco);
    const resposta = await fetch(url, {
      redirect: 'manual',
      signal: AbortSignal.timeout(15000),
      headers: { 'user-agent': 'CEAK-Digital-Smoke-Check/1.0' },
    });
    const ok = resposta.status === 401;
    console.log(
      `${ok ? 'OK' : 'FALHA'}: Cron de notificações — acesso anônimo HTTP ${resposta.status}`,
    );
    return ok;
  } catch {
    console.error('FALHA: Cron de notificações — consulta indisponível');
    return false;
  }
}

const resultados = await Promise.all([
  ...destinos.map(([nome, url]) => verificar(nome, url)),
  verificarSaude('CEAK App', destinos[1][1]),
  verificarSaude('CEAK Gestão', destinos[2][1]),
  verificarCronProtegido(destinos[2][1]),
]);
if (resultados.every(Boolean)) {
  console.log('Smoke HTTP público aprovado. Homologação funcional e mobile ainda necessária.');
} else {
  console.error('Uma ou mais plataformas não passaram na checagem HTTP pública.');
  process.exitCode = 1;
}
