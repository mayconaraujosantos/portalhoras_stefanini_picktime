'use strict';

const http = require('node:http');
const { readFile } = require('node:fs/promises');
const path = require('node:path');

const HOST = '127.0.0.1';
const PORT = Number(process.env.DASHBOARD_PORT ?? 4173);
const DASHBOARD_FILE = path.join(__dirname, 'dashboard.html');
const PUNCH_STATE_FILE = path.join(__dirname, '.punch-state.json');

if (!Number.isInteger(PORT) || PORT < 1 || PORT > 65_535) {
  console.error('DASHBOARD_PORT deve ser uma porta entre 1 e 65535.');
  process.exit(1);
}

function respond(response, status, contentType, body) {
  response.writeHead(status, {
    'Cache-Control': 'no-store',
    'Content-Security-Policy':
      "default-src 'self'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; connect-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'",
    'Content-Type': contentType,
    'Referrer-Policy': 'no-referrer',
    'X-Content-Type-Options': 'nosniff',
  });
  response.end(body);
}

const server = http.createServer(async (request, response) => {
  const allowedHosts = new Set([`${HOST}:${PORT}`, `localhost:${PORT}`]);
  if (!allowedHosts.has(request.headers.host)) {
    respond(response, 403, 'text/plain; charset=utf-8', 'Forbidden');
    return;
  }

  if (request.method !== 'GET' && request.method !== 'HEAD') {
    respond(response, 405, 'text/plain; charset=utf-8', 'Method not allowed');
    return;
  }

  const pathname = new URL(request.url ?? '/', `http://${HOST}`).pathname;
  const isHead = request.method === 'HEAD';

  if (pathname === '/api/punch-state') {
    try {
      const state = await readFile(PUNCH_STATE_FILE, 'utf8');
      respond(response, 200, 'application/json; charset=utf-8', isHead ? '' : state);
    } catch (error) {
      if (error && typeof error === 'object' && 'code' in error && error.code === 'ENOENT') {
        respond(
          response,
          404,
          'application/json; charset=utf-8',
          JSON.stringify({ error: '.punch-state.json ainda não foi criado pelo agendador.' }),
        );
        return;
      }

      console.error('Falha ao ler .punch-state.json:', error);
      respond(
        response,
        500,
        'application/json; charset=utf-8',
        JSON.stringify({ error: 'Não foi possível ler o arquivo de apontamentos.' }),
      );
    }
    return;
  }

  if (pathname === '/' || pathname === '/dashboard.html') {
    try {
      const html = await readFile(DASHBOARD_FILE, 'utf8');
      respond(response, 200, 'text/html; charset=utf-8', isHead ? '' : html);
    } catch (error) {
      console.error('Falha ao ler dashboard.html:', error);
      respond(response, 500, 'text/plain; charset=utf-8', 'Não foi possível abrir o dashboard.');
    }
    return;
  }

  respond(response, 404, 'text/plain; charset=utf-8', 'Not found');
});

server.on('error', (error) => {
  console.error(`Não foi possível iniciar o dashboard em http://${HOST}:${PORT}:`, error);
  process.exitCode = 1;
});

server.listen(PORT, HOST, () => {
  console.log(`Dashboard local: http://${HOST}:${PORT}`);
  console.log('Somente dashboard.html e o estado local de apontamentos são servidos.');
  console.log('Pressione Ctrl+C para encerrar.');
});
