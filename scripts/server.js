import {createServer} from 'node:http';
import {readFile} from 'node:fs/promises';
import path from 'node:path';
import {fileURLToPath} from 'node:url';

const docs = new URL('../docs/', import.meta.url);
const providers = {
  openai: 'https://api.openai.com/v1/responses',
  gemini: 'https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent',
  parley: 'https://parley.api.mit.edu/v1/chat/completions',
};
const MAX_BODY = 2_000_000;
const TYPES = {
  '.html':'text/html; charset=utf-8', '.js':'text/javascript; charset=utf-8',
  '.css':'text/css; charset=utf-8', '.json':'application/json', '.svg':'image/svg+xml',
  '.png':'image/png', '.ico':'image/x-icon',
};
const root = fileURLToPath(docs);

export function createAppServer({fetcher = fetch, localOnly = true} = {}) {
  return createServer(async (request, response) => {
    const send = (status, body, type = 'application/json') => {
      response.writeHead(status, {'Content-Type':type, 'Cache-Control':'no-store', 'X-Content-Type-Options':'nosniff',
        'X-Frame-Options':'DENY', 'Content-Security-Policy':"frame-ancestors 'none'"});
      response.end(request.method === 'HEAD' ? undefined : type === 'application/json' ? JSON.stringify(body) : body);
    };
    try {
      const host = request.headers.host;
      if (localOnly && !/^127\.0\.0\.1:\d+$/.test(host || '')) return send(403,{error:{message:'Use the loopback address printed by the server.'}});
      const origin = (localOnly ? 'http://' : 'https://') + host;
      if (request.headers.origin && request.headers.origin !== origin) return send(403,{error:{message:'Only this app may use this connection.'}});
      const url = new URL(request.url, 'http://' + host);
      if (url.pathname.startsWith('/api/model/')) {
        const provider = url.pathname.slice('/api/model/'.length);
        if (request.method !== 'POST' || !Object.hasOwn(providers,provider)) return send(404,{error:{message:'Unknown API route.'}});
        if (request.headers['content-type'] !== 'application/json') return send(415,{error:{message:'Send JSON.'}});
        const key = request.headers.authorization;
        if (!key?.startsWith('Bearer ') || key.length > 2048) return send(401,{error:{message:'Set a provider API key in Configuration.'}});
        let size = 0, body = '';
        for await (const chunk of request) {
          size += chunk.length;
          if (size > MAX_BODY) return send(413,{error:{message:'Request is too large.'}});
          body += chunk;
        }
        try { JSON.parse(body); } catch { return send(400,{error:{message:'Invalid request JSON.'}}); }
        const headers = {'Content-Type':'application/json'};
        if (provider === 'gemini') headers['x-goog-api-key'] = key.slice(7);
        else headers.Authorization = key;
        let upstream;
        try {
          upstream = await fetcher(providers[provider], {method:'POST',headers,body,signal:AbortSignal.timeout(90000),redirect:'error'});
        } catch (error) {
          const reason = error.cause?.code || error.code || error.name;
          const message = reason === 'ENOTFOUND' || reason === 'EAI_AGAIN'
            ? 'The computer could not resolve the provider address. Check its internet or VPN connection.'
            : reason === 'TimeoutError' ? 'The provider timed out. Try again.'
            : 'The computer could not connect to the provider. Check its internet or VPN connection.';
          return send(502,{error:{message,code:reason}});
        }
        let data;
        try { data = await upstream.json(); }
        catch { return send(502,{error:{message:'The provider returned an unexpected response. Check its service status.'}}); }
        return send(upstream.status,data);
      }
      if (request.method !== 'GET' && request.method !== 'HEAD') return send(405,{error:{message:'Method not allowed.'}});
      if (url.pathname === '/health') return send(200,{ok:true});
      let pathname;
      try { pathname = decodeURIComponent(url.pathname); }
      catch { return send(400,{error:{message:'Invalid URL.'}}); }
      const file = path.resolve(root,'.' + (pathname.endsWith('/') ? pathname + 'index.html' : pathname));
      const ext = path.extname(file), type = TYPES[ext];
      if (!file.startsWith(root) || !type) return send(404,{error:{message:'Page not found.'}});
      let content;
      try { content = await readFile(file); }
      catch { return send(404,{error:{message:'Page not found. Build the app with npm run build first.'}}); }
      if (ext === '.html') content = content.toString('utf8').replace('</head>','<script>globalThis.__CARD_COMPASS_LOCAL_API__=true</script></head>');
      send(200,content,type);
    } catch {
      if (!response.headersSent) send(500,{error:{message:'The local server could not process the request.'}});
      else response.end();
    }
  });
}
