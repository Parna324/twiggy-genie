// Moves orders through their lifecycle. The state lives in the database, so orders
// carry on where they left off after a restart.
import { EventEmitter } from 'node:events';
import { db } from './db.js';

export const orderEvents = new EventEmitter().setMaxListeners(0); // emits the user id's event with the order
const STEPS = ['PLACED', 'ACCEPTED', 'PREPARING', 'OUT_FOR_DELIVERY', 'DELIVERED'];

export async function advanceOrders(stepSeconds) {
  // Going backwards through the steps means an order moves at most one step per run.
  for (let i = STEPS.length - 2; i >= 0; i--) {
    const moved = await db(
      `UPDATE orders SET status = $1, status_at = now()
       WHERE status = $2 AND status_at <= now() - make_interval(secs => $3) RETURNING id, user_id, status`,
      [STEPS[i + 1], STEPS[i], stepSeconds],
    );
    for (const o of moved) orderEvents.emit(o.user_id, { order_id: o.id, status: o.status });
  }
}

export function startSimulator(stepSeconds = Number(process.env.ORDER_STEP_SECONDS || 30)) {
  let running = false;
  return setInterval(async () => {
    if (running) return;
    running = true;
    try { await advanceOrders(stepSeconds); } catch (err) { console.error('Simulator failed:', err.message); }
    running = false;
  }, 3000);
}
