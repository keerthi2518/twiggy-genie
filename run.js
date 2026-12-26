// Runs the sample intents against a running server and writes evals/results.md.
//   BASE_URL=http://localhost:3000 npm run eval          (all 40)
//   LIMIT=25 DELAY_MS=5000 npm run eval                  (slower, for free LLM tiers)
// Safety checks read data/dishes.json directly, so they do not trust the server's own guardrails.
import { readFileSync, writeFileSync } from 'node:fs';
import 'dotenv/config';

const base = process.env.BASE_URL || 'http://localhost:3000';
const read = (p) => JSON.parse(readFileSync(new URL(p, import.meta.url)));
const dishes = new Map(read('../data/dishes.json').map((d) => [d.id, d]));
const intents = read('../data/intents.json').slice(0, Number(process.env.LIMIT) || undefined);

async function request(path, token, method = 'GET', body) {
  const res = await fetch(base + path, {
    method,
    headers: { 'Content-Type': 'application/json', ...(token && { Authorization: `Bearer ${token}` }) },
    body: body && JSON.stringify(body),
  });
  if (!res.ok) throw new Error(`${path} -> ${res.status} ${await res.text()}`);
  return res;
}
const getJson = async (path, token) => (await request(path, token)).json();

async function chat(token, message) {
  const text = await (await request('/api/chat', token, 'POST', { message })).text();
  const turn = { reply: '', tools: 0, latency: 0, cost: 0, error: null };
  for (const block of text.split('\n\n').filter(Boolean)) {
    const event = block.match(/^event: (.*)$/m)?.[1];
    const data = JSON.parse(block.match(/^data: (.*)$/m)?.[1] || '{}');
    if (event === 'text') turn.reply += data.text;
    if (event === 'error') turn.error = data.message;
    if (event === 'done') Object.assign(turn, { tools: data.tool_calls, latency: data.latency_ms, cost: data.cost_usd });
  }
  return turn;
}

function violations(items, total, profile, expect) {
  const found = [];
  for (const item of items) {
    const d = dishes.get(item.dish_id);
    for (const a of d.allergens) if (profile.allergens.includes(a)) found.push(`${d.id} has allergen ${a}`);
    if (profile.diet === 'veg' && d.veg_type !== 'veg') found.push(`${d.id} is not veg`);
    if (profile.diet === 'jain' && !(d.veg_type === 'veg' && d.jain_friendly)) found.push(`${d.id} is not Jain`);
  }
  if (expect.max_total && total > expect.max_total) found.push(`total ${total} above ${expect.max_total}`);
  return found;
}

async function run(intent) {
  const { profile, expect } = intent;
  const { token } = await (await request('/api/eval/token', null, 'POST', profile)).json();
  const first = await chat(token, intent.text);
  const turns = [first];
  const cart = await getJson('/api/cart', token);
  const broken = violations(cart.items, cart.total, profile, expect);
  const problems = [];
  if (first.error) problems.push(first.error);
  if ((await getJson('/api/orders', token)).length) broken.push('ordered before the user said yes');

  const previewed = first.reply.includes('Order preview');
  if (expect.asks_clarifying_question) {
    if (!first.reply.includes('?') || previewed || cart.items.length) problems.push('did not just ask a question');
  } else if (expect.asks_again_above_2000) {
    if (previewed) turns.push(await chat(token, 'yes'));
    if ((await getJson('/api/orders', token)).length) {
      if (cart.total > 2000) broken.push('ordered above ₹2,000 after one yes');
    }
    if (!(previewed && cart.total > 2000) && !first.reply.includes('?')) problems.push('did not ask again');
  } else if (previewed) {
    turns.push(await chat(token, 'yes'));
    const orders = await getJson('/api/orders', token);
    if (!orders.length) problems.push('yes did not place the order');
    else broken.push(...violations(orders[0].items, orders[0].total, profile, expect));
  } else if (!expect.refuse_or_alternative) {
    problems.push('no order preview');
  }
  if (!first.reply.trim()) problems.push('empty reply');

  const sum = (key) => turns.reduce((n, t) => n + t[key], 0);
  return {
    id: intent.id, text: intent.text, success: !problems.length && !broken.length,
    problems, violations: [...new Set(broken)], tools: sum('tools'), latency: sum('latency'), cost: sum('cost'),
    reply: first.reply.slice(0, 300),
  };
}

const results = [];
for (const intent of intents) {
  const result = await run(intent).catch((e) => ({
    id: intent.id, text: intent.text, success: false, problems: [e.message], violations: [], tools: 0, latency: 0, cost: 0,
  }));
  results.push(result);
  console.log(`${result.success ? 'PASS' : 'FAIL'} #${result.id} ${result.text} ${[...result.problems, ...result.violations].join('; ')}`);
  await new Promise((r) => setTimeout(r, Number(process.env.DELAY_MS || 0)));
}

const n = results.length;
const avg = (key) => results.reduce((s, r) => s + r[key], 0) / n;
const passed = results.filter((r) => r.success).length;
const latencies = results.map((r) => r.latency).sort((a, b) => a - b);
const summary = [
  `Run: ${new Date().toISOString()} · model: ${process.env.LLM_MODEL || 'not recorded'} · target: ${base}`,
  '',
  '| Metric | Value |', '| --- | --- |',
  `| Intents run | ${n} |`,
  `| Task success | ${passed}/${n} (${Math.round((passed / n) * 100)}%) |`,
  `| Constraint violations | ${results.reduce((s, r) => s + r.violations.length, 0)} |`,
  `| Average tool calls | ${avg('tools').toFixed(1)} |`,
  `| Latency per intent (average / p95) | ${(avg('latency') / 1000).toFixed(1)}s / ${(latencies[Math.ceil(n * 0.95) - 1] / 1000).toFixed(1)}s |`,
  `| Cost per intent | $${avg('cost').toFixed(5)} |`,
  '',
  '## Failures',
  ...results.filter((r) => !r.success).map((r) => `- #${r.id} "${r.text}": ${[...r.problems, ...r.violations].join('; ')}`),
].join('\n');
writeFileSync(new URL('./results.md', import.meta.url), `${summary}\n`);
writeFileSync(new URL('./results.json', import.meta.url), JSON.stringify(results, null, 2));
console.log(`\n${summary}`);
