import { api } from './api.js';

const STEPS = ['PLACED', 'ACCEPTED', 'PREPARING', 'OUT_FOR_DELIVERY', 'DELIVERED'];

export default function SidePanel({ cart, orders, onCart, onOrders }) {
  const setQuantity = async (dish_id, quantity) => {
    onCart(await api('/api/cart', 'POST', { dish_id, quantity, mode: 'set' }));
  };
  return (
    <aside>
      <h2>Cart</h2>
      {cart?.items?.length ? <>
        <p><strong>{cart.restaurant_name}</strong></p>
        {cart.items.map((i) => (
          <div key={i.dish_id} className="row">
            <span>{i.name}</span>
            <span className="qty">
              <button onClick={() => setQuantity(i.dish_id, i.quantity - 1)} aria-label={`One less ${i.name}`}>−</button>
              {i.quantity}
              <button onClick={() => setQuantity(i.dish_id, i.quantity + 1)} aria-label={`One more ${i.name}`}>+</button>
              <span>₹{i.line_total}</span>
            </span>
          </div>
        ))}
        <div className="row total"><span>Total</span><span>₹{cart.total} · ~{cart.eta_minutes} min</span></div>
        <p className="hint">Ask Genie to “preview my order” to place it.</p>
      </> : <p className="hint">Your cart is empty.</p>}

      <h2>Orders</h2>
      {orders.length ? orders.map((o) => (
        <div key={o.order_id} className="order">
          <div className="row"><strong>#{o.order_id} {o.restaurant_name}</strong><span>₹{o.total}</span></div>
          <div>{o.items.map((i) => `${i.quantity} × ${i.name}`).join(', ')}</div>
          <div className="row">
            <span className="status">{o.status.replaceAll('_', ' ')}{STEPS.includes(o.status) && ` (${STEPS.indexOf(o.status) + 1}/5)`}</span>
            {['PLACED', 'ACCEPTED'].includes(o.status) && (
              <button onClick={async () => { await api(`/api/orders/${o.order_id}/cancel`, 'POST').catch((e) => alert(e.message)); onOrders(); }}>Cancel</button>
            )}
          </div>
        </div>
      )) : <p className="hint">No orders yet.</p>}
    </aside>
  );
}
