import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { createApp } from '../server/app.js';
import { isYes, priceLimit, replyLanguage, runTurn } from '../server/agent.js';
import { streamModel } from '../server/llm.js';
import { trackOrder, viewCart } from '../server/commerce.js';
import { makeUser, setup } from './fixture.js';

let server, base;
before(async () => {
  await setup();
  server = createApp({ mcpUrl: () => `${base}/mcp` }).listen(0);
  await new Promise((r) => server.once('listening', r));
  base = `http://127.0.0.1:${server.address().port}`;
});
after(() => server.closeAllConnections() ?? server.close());

// A scripted model. Each step is text, or [tool, args]; args may be built from earlier messages.
function scripted(...steps) {
  return async (messages, tools, onText) => {
    const step = steps.shift() ?? 'Done.';
    const usage = { input: 1, output: 1 };
    if (typeof step === 'string') { onText(step); return { message: { role: 'assistant', content: step }, usage }; }
    const args = typeof step[1] === 'function' ? step[1](messages) : step[1];
    return { message: { role: 'assistant', content: null, tool_calls: [{ id: `c${steps.length}`, type: 'function', function: { name: step[0], arguments: JSON.stringify(args) } }] }, usage };
  };
}
const lastId = (messages) => ({ confirmation_id: messages.findLast((m) => m.role === 'tool' && m.content.includes('confirmation_id')).content.match(/conf_[\w-]+/)[0] });
const say = (user, text, ...steps) => runTurn({ user, token: user.token, mcpUrl: `${base}/mcp`, text, model: scripted(...steps) });

async function connect(token) {
  const client = new Client({ name: 'test', version: '1' });
  await client.connect(new StreamableHTTPClientTransport(new URL(`${base}/mcp`), { requestInit: { headers: { authorization: `Bearer ${token}` } } }));
  return client;
}

test('a real MCP client can go from eval token to placed order', async () => {
  const res = await fetch(`${base}/api/eval/token`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ diet: 'veg', allergens: ['peanuts'], city: 'Bengaluru', budget: 500 }) });
  const client = await connect((await res.json()).token);
  const { tools } = await client.listTools();
  assert.deepEqual(tools.map((t) => t.name).sort(), ['add_to_cart', 'cancel_order', 'get_menu', 'place_order', 'preview_order', 'search_restaurants', 'track_order', 'view_cart']);
  assert.ok(tools.every((t) => t.inputSchema && t.outputSchema));

  const call = (name, args = {}) => client.callTool({ name, arguments: args });
  assert.ok((await call('search_restaurants', { query: 'dal' })).structuredContent.restaurants.length);
  assert.equal((await call('get_menu', { restaurant_id: 'r1' })).structuredContent.not_suitable_for_you.length, 2);
  assert.equal((await call('add_to_cart', { dish_id: 'd-satay' })).isError, true);
  await call('add_to_cart', { dish_id: 'd-dal', quantity: 2 });
  assert.equal((await call('view_cart')).structuredContent.total, 360);
  assert.equal((await call('place_order', { confirmation_id: 'nope' })).isError, true);
  const { confirmation_id } = (await call('preview_order')).structuredContent;
  const { order } = (await call('place_order', { confirmation_id })).structuredContent;
  assert.equal((await call('track_order', { order_id: order.order_id })).structuredContent.status, 'PLACED');
  assert.equal((await call('cancel_order', { order_id: order.order_id })).structuredContent.status, 'CANCELLED');
  await client.close();
});

test('MCP rejects a missing or wrong token', async () => {
  await assert.rejects(connect('twg_wrong'));
  assert.equal((await fetch(`${base}/mcp`, { method: 'POST' })).status, 401);
});

test('Genie cannot order in the same turn as the preview, even if the model tries', async () => {
  const user = await makeUser();
  await say(user, 'yes order dal', ['add_to_cart', { dish_id: 'd-dal' }], ['preview_order', {}], ['place_order', lastId], 'Shall I place it?');
  await assert.rejects(trackOrder(user));

  await say(user, 'yes but make it two', ['place_order', lastId], 'Changing it.');
  await assert.rejects(trackOrder(user));
});

test('Genie orders after a clear yes', async () => {
  const user = await makeUser();
  await say(user, 'order dal', ['add_to_cart', { dish_id: 'd-dal' }], ['preview_order', {}], 'Shall I place it?');
  await say(user, 'yes please', ['place_order', lastId], 'Placed!');
  assert.equal((await trackOrder(user)).total, 180);
});

test('Genie needs two separate yes messages for a costly order', async () => {
  const user = await makeUser({ diet: 'nonveg' });
  await say(user, 'chicken combo', ['add_to_cart', { dish_id: 'd-chicken' }], ['preview_order', {}], 'Confirm?');
  await say(user, 'yes', ['place_order', lastId], ['place_order', lastId], 'This is above your budget. Sure?');
  await assert.rejects(trackOrder(user));
  await say(user, 'yes', ['place_order', lastId], 'Placed!');
  assert.equal((await trackOrder(user)).total, 700);
});

test('a model outage keeps the cart and the preview', async () => {
  const user = await makeUser();
  await say(user, 'order dal', ['add_to_cart', { dish_id: 'd-dal' }], ['preview_order', {}], 'Confirm?');
  const down = async () => { throw new Error('503'); };
  const { stats } = await runTurn({ user, token: user.token, mcpUrl: `${base}/mcp`, text: 'yes', model: down });
  assert.equal(stats.failed, true);
  assert.equal((await viewCart(user)).total, 180);
  await say(user, 'yes', ['place_order', lastId], 'Placed!');
  assert.equal((await trackOrder(user)).total, 180);
});

test('if a change request fails, a later yes cannot order the old cart', async () => {
  const user = await makeUser();
  await say(user, 'order dal', ['add_to_cart', { dish_id: 'd-dal' }], ['preview_order', {}], 'Confirm?');
  await runTurn({ user, token: user.token, mcpUrl: `${base}/mcp`, text: 'make it two', model: async () => { throw new Error('503'); } });
  await say(user, 'yes', ['place_order', lastId], 'Let me show the preview again.');
  await assert.rejects(trackOrder(user));
});

test('a busy model falls back to the next one', async () => {
  const asked = [];
  const fake = createServer(async (req, res) => {
    let body = '';
    for await (const chunk of req) body += chunk;
    asked.push(JSON.parse(body).model);
    if ([1, 4, 5].includes(asked.length)) return res.writeHead(503).end('busy');
    res.end('data: {"choices":[{"delta":{"content":"Hi"}}]}\n\ndata: [DONE]\n\n');
  }).listen(0);
  await new Promise((r) => fake.once('listening', r));
  Object.assign(process.env, { LLM_BASE_URL: `http://127.0.0.1:${fake.address().port}`, LLM_MODEL: 'first, second', LLM_API_KEY: 'x' });
  const { message, model } = await streamModel([], [], () => {});
  assert.deepEqual([message.content, model, asked], ['Hi', 'second', ['first', 'second']]);
  await streamModel([], [], () => {});
  assert.deepEqual(asked, ['first', 'second', 'second'], 'the busy model is not asked first again');
  await streamModel([], [], () => {}); // both busy, then the second recovers
  await streamModel([], [], () => {});
  assert.deepEqual(asked.slice(3), ['second', 'first', 'second', 'second'], 'the model that recovered goes first');
  fake.close();
});

test('a price limit from an earlier message still holds, in code', async () => {
  const user = await makeUser();
  await say(user, 'something under ₹100', 'How about dal?');
  const { stats } = await say(user, 'fine, show me the preview', ['add_to_cart', { dish_id: 'd-dal' }], ['preview_order', {}], 'That is over your limit.');
  assert.deepEqual(stats.tools.map((t) => t.ok), [true, false]);
  const second = await say(user, 'no limit, go on', ['preview_order', {}], 'Confirm?');
  assert.equal(second.stats.tools[0].ok, true);
});

test('replyLanguage follows the user', () => {
  const language = (...texts) => replyLanguage(texts.map((content) => ({ role: 'user', content })));
  assert.equal(language('a dessert under 150', 'yes'), 'English');
  assert.match(language('mujhe kuch meetha chahiye', 'yes'), /Hinglish/);
  assert.equal(language('कुछ मीठा'), 'Hindi');
});

test('priceLimit reads prices, not minutes', () => {
  const limit = (...texts) => priceLimit(texts.map((content) => ({ role: 'user', content })));
  assert.equal(limit('something spicy under 300 that arrives in 30 minutes'), 300);
  assert.equal(limit('dinner within 30 minutes'), null);
  assert.equal(limit('200 rupees ke andar kuch meetha'), 200);
  assert.equal(limit('dessert under 150', 'your best suggestion is fine'), 150);
  assert.equal(limit('dessert under 150', '₹399 is fine'), 399);
  assert.equal(limit('snacks under ₹1,200', 'price does not matter'), null);
  assert.equal(limit('make it 2'), null);
});

test('if the model fails after ordering, the user is told the order went through', async () => {
  const user = await makeUser();
  await say(user, 'dal', ['add_to_cart', { dish_id: 'd-dal' }], ['preview_order', {}], 'Confirm?');
  const { reply } = await say(user, 'yes', ['place_order', lastId], ['track_order', () => { throw new Error('503'); }]);
  assert.match(reply, /Order placed/);
});

test('isYes accepts a clear yes only', () => {
  for (const t of ['yes', 'Yes please!', 'ok go ahead', 'haan', 'place the order', 'Yes, that looks good']) assert.ok(isYes(t), t);
  for (const t of ['no', 'yes but make it two', 'ok, swap the paneer', "yes, don't add onions", 'is it spicy?', 'yesterday I ordered dal', '']) assert.ok(!isYes(t), t);
});

test('REST errors are clean and accounts are separate', async () => {
  const post = (path, body, token) => fetch(base + path, { method: 'POST', headers: { 'content-type': 'application/json', ...(token && { authorization: `Bearer ${token}` }) }, body });
  assert.equal((await post('/api/eval/token', '{"diet":"keto"}')).status, 400);
  assert.equal((await post('/api/eval/token', '{bad')).status, 400);
  assert.equal((await post('/api/cart', '{}')).status, 401);
  const unknownCity = await post('/api/eval/token', JSON.stringify({ diet: 'veg', allergens: [], city: 'Paris', budget: 500 }));
  assert.match((await unknownCity.json()).message, /Bengaluru/);
});
