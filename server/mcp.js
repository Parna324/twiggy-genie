// Twiggy MCP server: Streamable HTTP, stateless, one bearer token per user.
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { z } from 'zod';
import * as shop from './commerce.js';
import { userForToken } from './auth.js';
import { AppError } from './errors.js';
import { DIETS } from './rules.js';

const dish = z.object({
  dish_id: z.string(), name: z.string(), type: z.enum(['veg', 'egg', 'nonveg']), jain_friendly: z.boolean(),
  spice_level: z.number(), allergens: z.array(z.string()), price: z.number(), prep_minutes: z.number(), rating: z.number(), eta_minutes: z.number(),
});
const cart = z.object({
  restaurant: z.object({ restaurant_id: z.string(), name: z.string(), open: z.boolean() }).nullable(),
  items: z.array(z.object({ dish_id: z.string(), name: z.string(), quantity: z.number(), price: z.number(), line_total: z.number() })),
  total: z.number(), eta_minutes: z.number(), warnings: z.array(z.string()),
});
const order = z.object({
  order_id: z.string(), restaurant: z.string(), items: cart.shape.items, total: z.number(), address: z.string(),
  status: z.enum(['PLACED', 'ACCEPTED', 'PREPARING', 'OUT_FOR_DELIVERY', 'DELIVERED', 'CANCELLED']), eta_minutes: z.number(), placed_at: z.string(),
});
const oneOff = {
  diet: z.enum(DIETS).optional().describe('Stricter diet for this order only. It cannot loosen the profile.'),
  avoid_allergens: z.array(z.string().max(30)).max(20).optional().describe('Extra things to avoid for this order, for example ["peanut"]'),
};

const TOOLS = {
  search_restaurants: {
    description: "Find restaurants and matching dishes in the user's city. Prices are in rupees. The user's diet and allergens are always applied. Only open restaurants are returned unless include_closed is true.",
    input: {
      query: z.string().max(100).optional().describe('Dish, ingredient or restaurant name, for example "paneer". Leave out words like spicy or cheap and use the filters.'),
      cuisine: z.string().max(40).optional().describe('One of: Biryani, Chinese, Desserts, Healthy, North Indian, Seafood, South Indian, Street Food'),
      veg_only: z.boolean().optional(),
      max_price: z.number().int().positive().optional().describe('Highest price for one dish'),
      min_rating: z.number().min(0).max(5).optional(),
      max_eta_minutes: z.number().int().positive().optional().describe('Longest delivery time'),
      min_spice: z.number().int().optional().describe('0 to 5. Use 4 for "spicy".'),
      max_spice: z.number().int().optional().describe('0 to 5. Use 1 for "mild".'),
      include_closed: z.boolean().optional(),
      limit: z.number().int().min(1).max(10).optional(),
      ...oneOff,
    },
    output: {
      restaurants: z.array(z.object({
        restaurant_id: z.string(), name: z.string(), cuisine: z.string(), rating: z.number(), open: z.boolean(), open_hours: z.string(), matching_dishes: z.array(dish),
      })),
      applied: z.object({ city: z.string(), diet: z.string(), allergens: z.array(z.string()), not_labelled: z.array(z.string()).describe('Allergens our data cannot check') }),
    },
    readOnly: true,
    run: (user, args) => shop.searchRestaurants(user, args),
  },
  get_menu: {
    description: 'Get one restaurant\'s menu. Dishes that break the user\'s diet or allergens are listed separately with the reason and cannot be ordered.',
    input: { restaurant_id: z.string() },
    output: {
      restaurant_id: z.string(), name: z.string(), city: z.string(), cuisine: z.string(), rating: z.number(), open: z.boolean(), open_hours: z.string(),
      dishes: z.array(dish), not_suitable_for_you: z.array(z.object({ name: z.string(), reason: z.string() })),
    },
    readOnly: true,
    run: (user, args) => shop.getMenu(user, args.restaurant_id),
  },
  add_to_cart: {
    description: 'Add a dish, or change its quantity. mode "add" adds to the current quantity. mode "set" sets it exactly, and quantity 0 removes the dish. A cart holds one restaurant at a time.',
    input: {
      dish_id: z.string(),
      quantity: z.number().int().min(0).max(20).optional().describe('Default 1'),
      mode: z.enum(['add', 'set']).optional().describe('Default "add"'),
      replace_cart: z.boolean().optional().describe('Empty the cart first. Use only when the user agrees.'),
      ...oneOff,
    },
    output: cart.shape,
    run: (user, args) => shop.addToCart(user, args),
  },
  view_cart: { description: 'Show the current cart.', input: {}, output: cart.shape, readOnly: true, run: (user) => shop.viewCart(user) },
  preview_order: {
    description: 'Check the cart and get a confirmation_id, valid for 10 minutes. Show the user the items, total, address and ETA, then wait for a clear yes before calling place_order.',
    input: { max_total: z.number().positive().optional().describe('The most the user said they want to pay for this order, in ₹') },
    output: { ...cart.shape, address: z.string(), confirmation_id: z.string(), expires_at: z.string(), needs_second_confirmation: z.boolean() },
    run: (user, args) => shop.previewOrder(user, args),
  },
  place_order: {
    description: 'Place the order the user has just confirmed. Needs the confirmation_id from preview_order. If "placed" is false, the order is NOT placed: ask the user again, then use the new confirmation_id.',
    input: { confirmation_id: z.string() },
    output: { placed: z.boolean(), message: z.string(), order: order.optional(), confirmation_id: z.string().optional(), expires_at: z.string().optional() },
    run: (user, args) => shop.placeOrder(user, args.confirmation_id),
  },
  track_order: {
    description: 'Get the status of an order. Without order_id, returns the latest order.',
    input: { order_id: z.string().optional() },
    output: order.shape,
    readOnly: true,
    run: (user, args) => shop.trackOrder(user, args.order_id),
  },
  cancel_order: {
    description: 'Cancel an order. Works only while it is PLACED or ACCEPTED. Call only when the user asks to cancel.',
    input: { order_id: z.string() },
    output: order.shape,
    run: (user, args) => shop.cancelOrder(user, args.order_id),
  },
};

function buildServer(user) {
  const server = new McpServer({ name: 'twiggy', version: '1.0.0' });
  for (const [name, tool] of Object.entries(TOOLS)) {
    server.registerTool(
      name,
      { description: tool.description, inputSchema: tool.input, outputSchema: tool.output, annotations: { readOnlyHint: Boolean(tool.readOnly) } },
      async (args) => {
        try {
          const result = await tool.run(user, args);
          return { content: [{ type: 'text', text: JSON.stringify(result) }], structuredContent: result };
        } catch (err) {
          if (!(err instanceof AppError)) console.error(`${name} failed:`, err);
          const message = err instanceof AppError ? `${err.code}: ${err.message}` : 'Something went wrong. Try again.';
          return { isError: true, content: [{ type: 'text', text: message }] };
        }
      },
    );
  }
  return server;
}

export async function handleMcp(req, res) {
  const user = await userForToken(req.get('authorization')?.match(/^Bearer (.+)$/i)?.[1]);
  if (!user) {
    return res.status(401).set('WWW-Authenticate', 'Bearer').json({ jsonrpc: '2.0', id: null, error: { code: -32001, message: 'Missing or invalid bearer token.' } });
  }
  if (req.method !== 'POST') {
    return res.status(405).set('Allow', 'POST').json({ jsonrpc: '2.0', id: null, error: { code: -32000, message: 'Use POST.' } });
  }
  const server = buildServer(user);
  const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
  res.on('close', () => { transport.close(); server.close(); });
  await server.connect(transport);
  await transport.handleRequest(req, res, req.body);
}
