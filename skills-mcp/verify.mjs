// 起動したサーバーに MCP のクライアントとしてつなぎ、配れているかを確かめる（ADR 0030 の build-and-verify）。
// 1. skills/list の一覧が、イメージに焼き込んだ skill のディレクトリの一覧と一致する
// 2. すべての skill の SKILL.md が読め、サイズと digest の検証が通る
// 使い方: node verify.mjs <MCP の URL> <選び出した skill のディレクトリ>
import { readdirSync } from 'node:fs';
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import { SkillsClient } from '@modelcontextprotocol/client/ext/skills';

const [url, skillsDir] = process.argv.slice(2);
if (!url || !skillsDir) {
  console.error('usage: node verify.mjs <url> <skills-dir>');
  process.exit(2);
}

const expected = readdirSync(skillsDir, { withFileTypes: true })
  .filter((d) => d.isDirectory())
  .map((d) => d.name)
  .sort();

const client = new Client({ name: 'skills-mcp-verify', version: '0.0.0' });
await client.connect(new StreamableHTTPClientTransport(new URL(url)));
const sc = new SkillsClient(client);
if (!sc.supported) throw new Error('サーバーが skills 拡張を宣言していない');

const skills = [];
let cursor;
do {
  const page = await sc.list(cursor ? { cursor } : undefined);
  skills.push(...page.skills);
  cursor = page.nextCursor;
} while (cursor);

const listed = skills.map((s) => s.frontmatter?.name).sort();
if (JSON.stringify(listed) !== JSON.stringify(expected)) {
  console.error('expected:', expected);
  console.error('listed:  ', listed);
  throw new Error('skills/list の一覧が、焼き込んだ skill と一致しない');
}

for (const skill of skills) {
  const file = await sc.read(skill);
  if (!file.verified) throw new Error(`${skill.uri}: サイズと digest を検証できなかった`);
}

console.log(`ok: ${skills.length} skills listed and verified`);
await client.close();
