// Moves orders along their lifecycle. The next step time is stored in the database,
// so orders carry on correctly after a server restart.
import { EventEmitter } from 'node:events';
import { config } from './config.js';

export const orderEvents = new EventEmitter().setMaxListeners(0);
export const LIFECYCLE = ['PLACED', 'ACCEPTED', 'PREPARING', 'OUT_FOR_DELIVERY', 'DELIVERED'];

export async function advanceDueOrders(db, now = new Date()) {
  const due = await db.query('SELECT id, status FROM orders WHERE next_step_at <= $1', [now]);
  for (const order of due) {
    const next = LIFECYCLE[LIFECYCLE.indexOf(order.status) + 1];
    const nextAt = next === 'DELIVERED' ? null : new Date(now.getTime() + config.simStepSeconds * 1000);
    // "AND status = old" means a cancel that happened in between wins.
    const [updated] = await db.query(
      'UPDATE orders SET status = $1, next_step_at = $2 WHERE id = $3 AND status = $4 RETURNING user_id',
      [next, nextAt, order.id, order.status]);
    if (updated) orderEvents.emit('update', { userId: updated.user_id, order_id: order.id, status: next });
  }
}

export function startSimulator(db) {
  const timer = setInterval(() => advanceDueOrders(db).catch((e) => console.error('simulator', e.message)), 2000);
  timer.unref();
  return () => clearInterval(timer);
}
