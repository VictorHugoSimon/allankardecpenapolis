import { describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';

const source = readFileSync(new URL('../public/sw.js', import.meta.url), 'utf8');

function carregarWorker(options?: {
  falharCache?: boolean;
  falharAberturaCache?: boolean;
  falharRede?: boolean;
}) {
  const handlers = new Map<string, (event: unknown) => void>();
  const openWindow = vi.fn(async () => undefined);
  const add = options?.falharCache
    ? vi.fn(async () => {
        throw new Error('rede indisponível');
      })
    : vi.fn(async () => undefined);
  const caches = {
    open: vi.fn(async () => {
      if (options?.falharAberturaCache) throw new Error('armazenamento indisponível');
      return { add };
    }),
    keys: vi.fn(async () => []),
    delete: vi.fn(async () => true),
    match: vi.fn(async () => null),
  };
  const self = {
    location: { origin: 'https://app.ceak.example' },
    addEventListener: (event: string, handler: (event: unknown) => void) =>
      handlers.set(event, handler),
    clients: {
      matchAll: vi.fn(async () => []),
      openWindow,
      claim: vi.fn(async () => undefined),
    },
    registration: { showNotification: vi.fn(async () => undefined) },
    skipWaiting: vi.fn(async () => undefined),
  };
  runInNewContext(source, {
    self,
    caches,
    Request,
    Response,
    URL,
    console: { warn: vi.fn() },
    fetch: options?.falharRede
      ? vi.fn(async () => {
          throw new Error('sem rede');
        })
      : vi.fn(),
  });
  return { handlers, self, caches, add, openWindow };
}

describe('CEAK PWA: worker estático', () => {
  it('permite registrar o worker mesmo se o cache offline falhar', async () => {
    const { handlers, self } = carregarWorker({ falharCache: true });
    let tarefa: Promise<unknown> | undefined;
    handlers.get('install')!({
      waitUntil: (p: Promise<unknown>) => {
        tarefa = p;
      },
    });
    await expect(tarefa).resolves.toBeUndefined();
    expect(self.skipWaiting).toHaveBeenCalledOnce();
  });

  it('registra o worker quando o CacheStorage não pode ser aberto', async () => {
    const { handlers, self } = carregarWorker({ falharAberturaCache: true });
    let tarefa: Promise<unknown> | undefined;
    handlers.get('install')!({
      waitUntil: (p: Promise<unknown>) => {
        tarefa = p;
      },
    });
    await expect(tarefa).resolves.toBeUndefined();
    expect(self.skipWaiting).toHaveBeenCalledOnce();
  });

  it.each([
    ['/agenda', 'https://app.ceak.example/agenda'],
    ['//evil.example/roubo', 'https://app.ceak.example/notificacoes'],
    ['/\\\\evil.example/roubo', 'https://app.ceak.example/notificacoes'],
    ['https://evil.example', 'https://app.ceak.example/notificacoes'],
    ['javascript:alert(1)', 'https://app.ceak.example/notificacoes'],
  ])('nunca abre outro domínio pelo clique da notificação (%s)', async (path, expected) => {
    const { handlers, openWindow } = carregarWorker();
    let tarefa: Promise<unknown> | undefined;
    handlers.get('notificationclick')!({
      notification: { data: { path }, close: vi.fn() },
      waitUntil: (p: Promise<unknown>) => {
        tarefa = p;
      },
    });
    await tarefa;
    expect(openWindow).toHaveBeenCalledWith(expected);
  });
});

describe('abertura de notificações com PWA já aberto', () => {
  it('abre nova janela se a aba existente falhar ao navegar', async () => {
    const { handlers, self, openWindow } = carregarWorker();
    const focus = vi.fn(async () => undefined);
    const navigate = vi.fn(async () => {
      throw new Error('aba encerrada');
    });
    self.clients.matchAll.mockResolvedValue([
      { url: 'https://app.ceak.example/', focus, navigate },
    ]);
    let tarefa: Promise<unknown> | undefined;
    handlers.get('notificationclick')!({
      notification: { data: { path: '/agenda' }, close: vi.fn() },
      waitUntil: (p: Promise<unknown>) => {
        tarefa = p;
      },
    });
    await tarefa;
    expect(focus).toHaveBeenCalledOnce();
    expect(navigate).toHaveBeenCalledWith('https://app.ceak.example/agenda');
    expect(openWindow).toHaveBeenCalledWith('https://app.ceak.example/agenda');
  });

  it('não reutiliza aba cujo domínio apenas começa com o domínio do CEAK', async () => {
    const { handlers, self, openWindow } = carregarWorker();
    const focus = vi.fn(async () => undefined);
    const navigate = vi.fn(async () => undefined);
    self.clients.matchAll.mockResolvedValue([
      { url: 'https://app.ceak.example.evil.example/', focus, navigate },
    ]);
    let tarefa: Promise<unknown> | undefined;
    handlers.get('notificationclick')!({
      notification: { data: { path: '/agenda' }, close: vi.fn() },
      waitUntil: (p: Promise<unknown>) => {
        tarefa = p;
      },
    });
    await tarefa;
    expect(focus).not.toHaveBeenCalled();
    expect(navigate).not.toHaveBeenCalled();
    expect(openWindow).toHaveBeenCalledWith('https://app.ceak.example/agenda');
  });
});

describe('recebimento de notificações push', () => {
  it('mostra título e mensagem e mantém o destino dentro do aplicativo', async () => {
    const { handlers, self } = carregarWorker();
    let tarefa: Promise<unknown> | undefined;
    handlers.get('push')!({
      data: {
        json: () => ({
          titulo: 'Próxima palestra',
          corpo: 'Confira a programação desta semana.',
          url: '/agenda',
        }),
      },
      waitUntil: (p: Promise<unknown>) => {
        tarefa = p;
      },
    });
    await tarefa;
    expect(self.registration.showNotification).toHaveBeenCalledWith(
      'Próxima palestra',
      expect.objectContaining({
        body: 'Confira a programação desta semana.',
        data: { path: '/agenda' },
      }),
    );
  });

  it.each(['//evil.example/roubo', '/\\\\evil.example/roubo', 'https://evil.example'])(
    'não aceita destino externo na mensagem recebida (%s)',
    async (url) => {
      const { handlers, self } = carregarWorker();
      let tarefa: Promise<unknown> | undefined;
      handlers.get('push')!({
        data: { json: () => ({ titulo: 'CEAK', corpo: 'Mensagem', url }) },
        waitUntil: (p: Promise<unknown>) => {
          tarefa = p;
        },
      });
      await tarefa;
      expect(self.registration.showNotification).toHaveBeenCalledWith(
        'CEAK',
        expect.objectContaining({ data: { path: '/notificacoes' } }),
      );
    },
  );

  it.each([null, [], 'mensagem sem objeto'])(
    'não interrompe o recebimento quando o JSON não é um objeto (%s)',
    async (payload) => {
      const { handlers, self } = carregarWorker();
      let tarefa: Promise<unknown> | undefined;
      handlers.get('push')!({
        data: { json: () => payload },
        waitUntil: (p: Promise<unknown>) => {
          tarefa = p;
        },
      });
      await tarefa;
      expect(self.registration.showNotification).toHaveBeenCalledWith(
        'CEAK',
        expect.objectContaining({ body: '', data: { path: '/notificacoes' } }),
      );
    },
  );

  it('recebe texto simples quando o payload não é JSON', async () => {
    const { handlers, self } = carregarWorker();
    let tarefa: Promise<unknown> | undefined;
    handlers.get('push')!({
      data: {
        json: () => {
          throw new SyntaxError('JSON inválido');
        },
        text: () => 'Comunicado do Centro',
      },
      waitUntil: (p: Promise<unknown>) => {
        tarefa = p;
      },
    });
    await tarefa;
    expect(self.registration.showNotification).toHaveBeenCalledWith(
      'CEAK',
      expect.objectContaining({
        body: 'Comunicado do Centro',
        data: { path: '/notificacoes' },
      }),
    );
  });
});

describe('isolamento de navegações externas', () => {
  it.each([
    'https://outro-dominio.example/pagina',
    'http://app.ceak.example/agenda',
    'mailto:contato@example.org',
    'url-invalida',
  ])('não intercepta links fora da origem do PWA (%s)', (url) => {
    const { handlers } = carregarWorker({ falharRede: true });
    const respondWith = vi.fn();
    handlers.get('fetch')!({
      request: { mode: 'navigate', method: 'GET', url },
      respondWith,
    });
    expect(respondWith).not.toHaveBeenCalled();
  });

  it('não intercepta pedidos que não sejam navegação GET', () => {
    const { handlers } = carregarWorker();
    const respondWith = vi.fn();
    for (const request of [
      { mode: 'cors', method: 'GET', url: 'https://app.ceak.example/api/me' },
      { mode: 'navigate', method: 'POST', url: 'https://app.ceak.example/agenda' },
    ]) {
      handlers.get('fetch')!({ request, respondWith });
    }
    expect(respondWith).not.toHaveBeenCalled();
  });
});

describe('fallback de navegação offline seguro', () => {
  it('responde HTML independente sem scripts e sem dados do membro', async () => {
    const { handlers } = carregarWorker({ falharRede: true });
    let resultado: Promise<Response> | undefined;
    handlers.get('fetch')!({
      request: { mode: 'navigate', method: 'GET', url: 'https://app.ceak.example/agenda' },
      respondWith: (p: Promise<Response>) => {
        resultado = p;
      },
    });
    expect(resultado).toBeDefined();
    const resposta = await resultado!;
    expect(resposta.status).toBe(200);
    expect(resposta.headers.get('content-type')).toContain('text/html');
    const html = await resposta.text();
    expect(html).toContain('Você está sem conexão');
    expect(html).toContain('Tentar novamente');
    expect(html).not.toContain('<script');
    expect(html).not.toContain('Dados pessoais</');
  });
});
