import { createApp } from './app.js';
import { signUp, signupInput } from './auth.js';
import { connect } from './db.js';
import { seedFromDataset } from './seed.js';
import { startSimulator } from './simulator.js';

if (process.env.NODE_ENV === 'production' && !process.env.DATABASE_URL) {
  console.error('Set DATABASE_URL in production. The local database would be lost on restart.');
  process.exit(1);
}
await connect(process.env.DATABASE_URL, '.data');
await seedFromDataset();
startSimulator();

// A shared account for reviewers. The login is public in the README.
const demo = { name: 'Demo', email: 'demo@example.com', password: 'twiggy-demo', diet: 'veg', allergens: ['peanut'], budget: 500, city: 'Bengaluru', address: '12 MG Road, Bengaluru' };
await signUp(signupInput.parse(demo)).catch((err) => { if (err.code !== 'EMAIL_TAKEN') throw err; });

const port = process.env.PORT || 3000;
createApp({ mcpUrl: () => `http://127.0.0.1:${port}/mcp` }).listen(port, () => console.log(`Twiggy is running on http://localhost:${port}`));
