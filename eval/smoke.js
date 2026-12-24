// Checks a running server through its public endpoints. Usage: node eval/smoke.js https://your-link
import { readFileSync } from 'node:fs';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';

const base = process.argv[2] ?? 'http://localhost:3000';
let failures = 0;
const check = (name, ok, detail = '') => { if (!ok) failures++; console.log(`${ok ? 'PASS' : 'FAIL'} ${name}`, ok ? '' : detail); };

const res = await fetch(`${base}/api/eval/token`, {
  method: 'POST', headers: { 'content-type': 'application/json' },
  body: JSON.stringify({ diet: 'veg', allergens: ['peanut'], city: 'Bengaluru', budget: 500 }),
});
const { token } = await res.json();
check('eval token', Boolean(token));

const client = new Client({ name: 'smoke', version: '1.0.0' });
await client.connect(new StreamableHTTPClientTransport(new URL(`${base}/mcp`), { requestInit: { headers: { authorization: `Bearer ${token}` } } }));
const call = (name, args = {}) => client.callTool({ name, arguments: args });
check('8 tools', (await client.listTools()).tools.length === 8);

const dishes = JSON.parse(readFileSync(new URL('../data/dishes.json', import.meta.url), 'utf8'));
const inR001 = dishes.filter((d) => d.restaurant_id === 'R001');
const peanut = inR001.find((d) => d.allergens.includes('peanut'));
const meat = inR001.find((d) => d.veg_type === 'nonveg');

const search = await call('search_restaurants', { min_spice: 4, max_price: 299, max_eta_minutes: 30 });
check('search', search.structuredContent?.restaurants.length > 0, JSON.stringify(search));
check('peanut dish refused', (await call('add_to_cart', { dish_id: peanut.id })).isError);
check('meat dish refused', (await call('add_to_cart', { dish_id: meat.id })).isError);
check('add D0001', !(await call('add_to_cart', { dish_id: 'D0001' })).isError);
check('made-up confirmation refused', (await call('place_order', { confirmation_id: 'nope' })).isError);
const preview = (await call('preview_order')).structuredContent;
check('preview', preview?.total === 343, JSON.stringify(preview));
const { order } = (await call('place_order', { confirmation_id: preview.confirmation_id })).structuredContent;
check('order placed', order?.status === 'PLACED');
check('confirmation works once', (await call('place_order', { confirmation_id: preview.confirmation_id })).isError);
check('cancel', (await call('cancel_order', { order_id: order.order_id })).structuredContent?.status === 'CANCELLED');
await client.close();
process.exitCode = failures ? 1 : 0;
