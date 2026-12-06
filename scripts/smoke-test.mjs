// Smoke test: call every tool, read every resource, get every prompt through the real MCP server (dist/index.js).
// Run against an API you may hit freely (e.g. inside the platform network: OSINT_API_URL=http://api:8000).
// Usage: OSINT_API_URL=... node scripts/smoke-test.mjs   → one line per item, exit 1 if anything failed.
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';

const API = (process.env.OSINT_API_URL || '').replace(/\/$/, '');
if (!API) throw new Error('set OSINT_API_URL');

async function api(path) {
  const r = await fetch(API + path);
  return r.ok ? r.json() : null;
}
const first = (d) => (Array.isArray(d) ? d[0] : d && (d.items || d.results || d.messages || d.channels || d.events || d.models || d.data || [])[0]);

// Real ids to feed the tools, discovered from the API itself.
const msg = first(await api('/api/messages?page_size=1&has_media=true')) || first(await api('/api/messages?page_size=1'));
const chan = first(await api('/api/channels?limit=1'));
// an entity with many mentions (curated "T-72"), so get_entity_mentions has something to return
const ents = await api('/api/entities/search?q=T-72&limit=10');
const ent = (Array.isArray(ents) ? ents : ents?.results || ents?.items || []).find((e) => e.source === 'curated') || first(ents);
const evt = first(await api('/api/events?limit=1'));
const model = first(await api('/api/models/registry'));
const ARGS = {
  message_id: msg?.id,
  channel_id: chan?.id,
  entity_id: ent?.id ?? ent?.entity_id,
  source: ent?.source,
  event_id: evt?.id,
  model_id: model?.id ?? model?.model_id,
  query: 'drone attack',
  tags: ['military'],
  lat: 50.45,
  lng: 30.52,
};
console.log('ids:', JSON.stringify({ m: ARGS.message_id, c: ARGS.channel_id, e: `${ARGS.source}/${ARGS.entity_id}`, ev: ARGS.event_id, model: ARGS.model_id }));

const client = new Client({ name: 'smoke-test', version: '1' });
await client.connect(new StdioClientTransport({ command: 'node', args: ['dist/index.js'], env: { ...process.env }, stderr: 'ignore' }));

let failed = 0;
const report = (kind, name, ok, detail) => {
  if (!ok) failed++;
  console.log(`${ok ? 'OK  ' : 'FAIL'} ${kind.padEnd(8)} ${name.padEnd(30)} ${detail.replace(/\s+/g, ' ').slice(0, 160)}`);
};

const { tools } = await client.listTools();
for (const t of tools) {
  const args = {};
  for (const k of t.inputSchema.required || []) args[k] = ARGS[k];
  if ((t.inputSchema.required || []).some((k) => args[k] === undefined)) {
    report('tool', t.name, false, `no sample value for ${t.inputSchema.required}`);
    continue;
  }
  const t0 = Date.now();
  try {
    const res = await client.callTool({ name: t.name, arguments: args }, undefined, { timeout: 60000 });
    const text = (res.content || []).map((c) => c.text || '').join(' ');
    const empty = !text.trim() || /^\s*(\[\]|\{\}|null)\s*$/.test(text);
    report('tool', t.name, !res.isError && !empty, `${Date.now() - t0}ms ${res.isError ? 'ERROR ' : empty ? 'EMPTY ' : ''}${text}`);
  } catch (e) {
    report('tool', t.name, false, `throw ${e.message}`);
  }
}
const { resources } = await client.listResources();
for (const r of resources) {
  try {
    const res = await client.readResource({ uri: r.uri });
    report('resource', r.uri, (res.contents?.[0]?.text || '').length > 0, `${res.contents?.[0]?.text?.length || 0} chars`);
  } catch (e) {
    report('resource', r.uri, false, `throw ${e.message}`);
  }
}
const { prompts } = await client.listPrompts();
for (const p of prompts) {
  const args = Object.fromEntries((p.arguments || []).filter((a) => a.required).map((a) => [a.name, String(ARGS[a.name] ?? ARGS.query)]));
  try {
    const res = await client.getPrompt({ name: p.name, arguments: args });
    report('prompt', p.name, (res.messages || []).length > 0, `${res.messages?.length || 0} messages`);
  } catch (e) {
    report('prompt', p.name, false, `throw ${e.message}`);
  }
}
await client.close();
console.log(`\n${tools.length} tools, ${resources.length} resources, ${prompts.length} prompts: ${failed} failed`);
process.exit(failed ? 1 : 0);
