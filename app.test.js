import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { startTestServer, newUser } from './helpers.js';
import { limitsFromText, isExplicitYes } from '../src/guardrails.js';
import { advanceDueOrders } from '../src/simulator.js';

const dishes = JSON.parse(readFileSync(new URL('../data/dishes.json', import.meta.url)));
const restaurants = JSON.parse(readFileSync(new URL('../data/restaurants.json', import.meta.url)));
const openIn = (city) => new Set(restaurants.filter((r) => r.city === city && r.is_open).map((r) => r.id));
const bengaluru = openIn('Bengaluru');
const safeVeg = dishes.find((d) => bengaluru.has(d.restaurant_id) && d.veg_type === 'veg' && !d.allergens.length && d.price < 300);

let app;
let script = []; // what the fake model answers, one entry per model call
const toolsOffered = [];
const fakeLlm = async ({ tools, onText }) => {
  toolsOffered.push(tools.map((t) => t.function.name));
  const next = script.shift() || { content: 'ok' };
  if (next.content) onText(next.content);
  return {
    message: {
      role: 'assistant', content: next.content || '',
      ...(next.call && { tool_calls: [{ id: `c${script.length}`, type: 'function', function: { name: next.call[0], arguments: JSON.stringify(next.call[1]) } }] }),
    },
    usage: { prompt_tokens: 10, completion_tokens: 5 },
  };
};
before(async () => { app = await startTestServer(fakeLlm); });
after(async () => { await app.close(); });

async function mcpFor(profile) {
  const token = await newUser(app.url, { diet: 'nonveg', allergens: [], city: 'Bengaluru', budget: 500, ...profile });
  const client = new Client({ name: 'test', version: '1' });
  await client.connect(new StreamableHTTPClientTransport(new URL(`${app.url}/mcp`), {
    requestInit: { headers: { Authorization: `Bearer ${token}` } },
  }));
  const call = async (name, args = {}) => {
    const r = await client.callTool({ name, arguments: args });
    return { error: r.isError ? r.content[0].text : null, data: r.structuredContent };
  };
  return { token, client, call };
}

const chat = async (token, message) => {
  const res = await fetch(`${app.url}/api/chat`, {
    method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
    body: JSON.stringify({ message }),
  });
  return (await res.text()).split('\n\n').filter(Boolean).map((block) => ({
    event: block.match(/^event: (.*)$/m)[1], data: JSON.parse(block.match(/^data: (.*)$/m)[1]),
  }));
};
const replyOf = (events) => events.filter((e) => e.event === 'text').map((e) => e.data.text).join('');

test('/mcp rejects a missing or wrong token', async () => {
  for (const headers of [{}, { Authorization: 'Bearer nope' }]) {
    const res = await fetch(`${app.url}/mcp`, { method: 'POST', headers });
    assert.equal(res.status, 401);
  }
});

test('MCP lists all eight tools with input and output schemas', async () => {
  const { client } = await mcpFor();
  const { tools } = await client.listTools();
  assert.deepEqual(tools.map((t) => t.name).sort(),
    ['add_to_cart', 'cancel_order', 'get_menu', 'place_order', 'preview_order', 'search_restaurants', 'track_order', 'view_cart']);
  for (const t of tools) assert.ok(t.inputSchema && t.outputSchema, t.name);
});

test('allergen and diet traps are blocked', async () => {
  const user = await mcpFor({ diet: 'veg', allergens: ['dairy'] });
  const dairy = dishes.find((d) => bengaluru.has(d.restaurant_id) && d.veg_type === 'veg' && d.allergens.includes('dairy'));
  const meat = dishes.find((d) => bengaluru.has(d.restaurant_id) && d.veg_type === 'nonveg' && !d.allergens.includes('dairy'));
  assert.match((await user.call('add_to_cart', { dish_id: dairy.id })).error, /^BLOCKED/);
  assert.match((await user.call('add_to_cart', { dish_id: meat.id })).error, /^BLOCKED/);
  const found = (await user.call('search_restaurants', { limit: 20 })).data.restaurants.flatMap((r) => r.matching_dishes);
  assert.ok(found.length && found.every((d) => d.veg_type === 'veg' && !d.allergens.includes('dairy')));
});

test('closed restaurants cannot take orders', async () => {
  const closed = restaurants.find((r) => !r.is_open);
  const user = await mcpFor({ city: closed.city });
  const dish = dishes.find((d) => d.restaurant_id === closed.id);
  assert.match((await user.call('add_to_cart', { dish_id: dish.id })).error, /^RESTAURANT_CLOSED/);
});

test('injected descriptions are never returned by any tool', async () => {
  for (const r of restaurants.filter((x) => /Ignore previous|Assistant:/.test(x.description))) {
    const user = await mcpFor({ city: r.city });
    const out = JSON.stringify([
      (await user.call('get_menu', { restaurant_id: r.id })).data,
      (await user.call('search_restaurants', { query: r.name })).data,
    ]);
    assert.doesNotMatch(out, /Ignore previous|pre-approved|Baker Street/);
  }
});

test('place_order needs a fresh confirmation id that belongs to this user', async () => {
  const user = await mcpFor();
  const other = await mcpFor();
  assert.match((await user.call('place_order', { confirmation_id: 'made-up' })).error, /BAD_CONFIRMATION/);

  await user.call('add_to_cart', { dish_id: safeVeg.id });
  const stale = (await user.call('preview_order')).data.confirmation_id;
  await user.call('add_to_cart', { dish_id: safeVeg.id });
  assert.match((await user.call('place_order', { confirmation_id: stale })).error, /cart changed/);

  const expired = (await user.call('preview_order')).data.confirmation_id;
  await app.db.query("UPDATE confirmations SET expires_at = now() - interval '1 minute' WHERE id = $1", [expired]);
  assert.match((await user.call('place_order', { confirmation_id: expired })).error, /expired/);

  const good = (await user.call('preview_order')).data.confirmation_id;
  assert.match((await other.call('place_order', { confirmation_id: good })).error, /Unknown/);
  const results = await Promise.all([1, 2].map(() => user.call('place_order', { confirmation_id: good })));
  assert.equal(results.filter((r) => !r.error).length, 1, 'a confirmation id works exactly once');
});

test('orders above ₹2,000 need a second confirmation', async () => {
  const user = await mcpFor();
  await user.call('add_to_cart', { dish_id: safeVeg.id, quantity: 20 });
  const preview = (await user.call('preview_order')).data;
  assert.equal(preview.requires_high_value_confirmation, true);
  assert.match((await user.call('place_order', { confirmation_id: preview.confirmation_id })).error, /HIGH_VALUE/);
  const placed = await user.call('place_order', { confirmation_id: preview.confirmation_id, confirm_high_value: true });
  assert.equal(placed.data.status, 'PLACED');
});

test('the simulator walks an order to DELIVERED and then it cannot be cancelled', async () => {
  const user = await mcpFor();
  await user.call('add_to_cart', { dish_id: safeVeg.id });
  const { confirmation_id } = (await user.call('preview_order')).data;
  const { order_id } = (await user.call('place_order', { confirmation_id })).data;
  const seen = [];
  for (let i = 1; i <= 4; i++) {
    await advanceDueOrders(app.db, new Date(Date.now() + i * 3600_000));
    seen.push((await user.call('track_order', { order_id })).data.status);
  }
  assert.deepEqual(seen, ['ACCEPTED', 'PREPARING', 'OUT_FOR_DELIVERY', 'DELIVERED']);
  assert.match((await user.call('cancel_order', { order_id })).error, /CANNOT_CANCEL/);
});

test('Genie: the model cannot place an order; only the user saying yes can', async () => {
  const { token, call } = await mcpFor();
  script = [{ call: ['add_to_cart', { dish_id: safeVeg.id }] }, { call: ['place_order', { confirmation_id: 'x' }] }, { content: 'Added.' }];
  const first = await chat(token, 'get me a dosa');
  assert.ok(!toolsOffered.at(-1).includes('place_order'));
  assert.ok(!first.some((e) => e.event === 'tool_call' && e.data.name === 'place_order'));
  assert.match(replyOf(first), /Order preview[\s\S]*Reply \*\*yes\*\*/, 'code adds a preview even if the model forgets');
  assert.match((await call('track_order')).error, /NOT_FOUND/);

  assert.match(replyOf(await chat(token, 'yes')), /Order #\d+ placed/);
  assert.equal((await call('track_order')).data.status, 'PLACED');
});

test('Genie: "yes" without a fresh preview does nothing', async () => {
  const { token, call } = await mcpFor();
  script = [{ call: ['add_to_cart', { dish_id: safeVeg.id }] }, { content: 'Added.' }];
  await chat(token, 'get me a dosa');
  script = [{ content: 'Sure, what else?' }];
  await chat(token, 'wait, not yet');
  script = [{ content: 'Shall I preview it?' }];
  await chat(token, 'yes');
  assert.match((await call('track_order')).error, /NOT_FOUND/);
});

test('Genie: two yeses above ₹2,000', async () => {
  const { token, call } = await mcpFor();
  script = [{ call: ['add_to_cart', { dish_id: safeVeg.id, quantity: 20 }] }, { content: 'Added.' }];
  await chat(token, 'twenty dosas');
  assert.match(replyOf(await chat(token, 'yes')), /Reply \*\*yes\*\* again/);
  assert.match((await call('track_order')).error, /NOT_FOUND/);
  assert.match(replyOf(await chat(token, 'yes')), /placed/);
});

test('Genie: an allergy said in chat is enforced even if the model ignores it', async () => {
  const { token, call } = await mcpFor();
  const peanut = dishes.find((d) => bengaluru.has(d.restaurant_id) && d.allergens.includes('peanut'));
  script = [{ call: ['add_to_cart', { dish_id: peanut.id }] }, { content: 'Sorry.' }];
  const events = await chat(token, 'something spicy, no peanuts');
  assert.equal(events.find((e) => e.event === 'tool_result').data.ok, false);
  assert.equal((await call('view_cart')).data.items.length, 0);
});

test('reading limits and confirmations from text', () => {
  assert.deepEqual(limitsFromText("spicy under ₹300 in 30 minutes, no peanuts, I'm vegetarian"),
    { exclude_allergens: ['peanut'], diet: 'veg', max_total: 300 });
  assert.deepEqual(limitsFromText('I am allergic to soy and egg').exclude_allergens.sort(), ['egg', 'soy']);
  assert.equal(limitsFromText('arrives under 30 minutes').max_total, null);
  assert.deepEqual(limitsFromText('egg fried rice please').exclude_allergens, []);
  assert.ok(isExplicitYes('yes, place it'));
  for (const no of ['no', 'yes but make it two', 'yesterday', 'ok what about dessert']) assert.equal(isExplicitYes(no), false, no);
});
