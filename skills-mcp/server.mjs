// 1 つのディレクトリの skill を読み、MCP の Streamable HTTP で配る（dotagents の ADR 0030）。
// dotagents に固有の知識は持たない。何を配るかは、イメージのビルド時に select_skills.py が決める。
import { createServer } from 'node:http';
import { Readable } from 'node:stream';
import { McpServer, createMcpHandler } from '@modelcontextprotocol/server';
import { loadSkills } from '@modelcontextprotocol/server/ext/skills/node';

const SKILLS_DIR = process.env.SKILLS_DIR ?? '/skills';
const PORT = Number(process.env.PORT ?? 8080);
const VERSION = process.env.SERVER_VERSION ?? '0.0.0';

// strict: 読めない skill が 1 つでもあれば起動しない。黙って配る skill が減るのを防ぐ
const skills = await loadSkills(SKILLS_DIR, { prefix: 'dotagents', strict: true });
console.log(`[skills-mcp] ${skills.entries.length} skills: ${skills.entries.map((s) => s.uri).join(', ')}`);

const handler = createMcpHandler(() => {
  const mcp = new McpServer({ name: 'dotagents-skills', version: VERSION });
  skills.attach(mcp);
  return mcp;
});

// node:http と Web 標準の Request / Response の間を橋渡しする。SDK の @modelcontextprotocol/node は
// hono を引き込むので使わない
async function toRequest(req) {
  const chunks = [];
  for await (const chunk of req) chunks.push(chunk);
  const headers = new Headers();
  for (const [key, value] of Object.entries(req.headers)) {
    if (Array.isArray(value)) value.forEach((v) => headers.append(key, v));
    else if (value !== undefined) headers.set(key, value);
  }
  const body = ['GET', 'HEAD'].includes(req.method) ? undefined : Buffer.concat(chunks);
  return new Request(`http://${req.headers.host ?? 'localhost'}${req.url}`, { method: req.method, headers, body });
}

const server = createServer(async (req, res) => {
  try {
    const path = new URL(req.url, 'http://localhost').pathname;
    if (path === '/healthz') {
      res.writeHead(200, { 'content-type': 'text/plain' }).end('ok');
      return;
    }
    if (path !== '/mcp') {
      res.writeHead(404).end();
      return;
    }
    const response = await handler.fetch(await toRequest(req));
    res.writeHead(response.status, Object.fromEntries(response.headers));
    if (response.body) Readable.fromWeb(response.body).pipe(res);
    else res.end();
  } catch (err) {
    console.error('[skills-mcp]', err);
    if (!res.headersSent) res.writeHead(500);
    res.end();
  }
});

server.listen(PORT, () => console.log(`[skills-mcp] listening on :${PORT}`));

for (const signal of ['SIGTERM', 'SIGINT']) {
  process.on(signal, () => {
    server.close();
    handler.close?.();
    process.exit(0);
  });
}
