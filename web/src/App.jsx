import { useCallback, useEffect, useState } from 'react';
import { api } from './api.js';
import Auth from './Auth.jsx';
import Chat from './Chat.jsx';
import SidePanel from './SidePanel.jsx';
import ProfileForm from './ProfileForm.jsx';

function Home({ user, onUser }) {
  const [messages, setMessages] = useState([]);
  const [cart, setCart] = useState(null);
  const [orders, setOrders] = useState([]);
  const [editing, setEditing] = useState(false);
  const [token, setToken] = useState('');

  const refreshCart = useCallback(async (next) => setCart(next?.items ? next : await api('/api/cart')), []);
  const refreshOrders = useCallback(async () => setOrders(await api('/api/orders')), []);

  useEffect(() => {
    refreshCart();
    refreshOrders();
    const stream = new EventSource('/api/orders/stream');
    stream.addEventListener('order', (e) => {
      const { order_id, status } = JSON.parse(e.data);
      setMessages((all) => [...all, { role: 'update', text: `Order #${order_id} is now ${status.replaceAll('_', ' ').toLowerCase()}.` }]);
      refreshOrders();
    });
    return () => stream.close();
  }, [refreshCart, refreshOrders]);

  const logout = async () => {
    await api('/api/auth/logout', 'POST');
    onUser(null);
  };

  return (
    <div className="app">
      <header>
        <h1>Twiggy Genie</h1>
        <span className="who">{user.name} · {user.city} · {user.diet}{user.allergens.length ? ` · no ${user.allergens.join(', ')}` : ''}</span>
        <button onClick={() => setEditing(!editing)}>{editing ? 'Back to chat' : 'Profile'}</button>
        <button onClick={logout}>Log out</button>
      </header>
      {editing ? (
        <main className="profile">
          <ProfileForm initial={user} submitLabel="Save profile" onSubmit={async (form) => {
            await api('/api/me', 'PUT', form);
            onUser((await api('/api/me')).user);
            setMessages([]);
            setEditing(false);
          }} />
          <h2>Use Twiggy from another AI assistant</h2>
          <p>Server URL: <code>{location.origin}/mcp</code></p>
          <button onClick={async () => setToken((await api('/api/mcp-token', 'POST')).token)}>Create MCP token</button>
          {token && <p>Bearer token (shown once, valid 30 days):<br /><code>{token}</code></p>}
        </main>
      ) : (
        <div className="columns">
          <Chat messages={messages} setMessages={setMessages} onCart={refreshCart} onOrderPlaced={refreshOrders} />
          <SidePanel cart={cart} orders={orders} onCart={setCart} onOrders={refreshOrders} />
        </div>
      )}
    </div>
  );
}

export default function App() {
  const [user, setUser] = useState(undefined);
  useEffect(() => { api('/api/me').then((r) => setUser(r.user)).catch(() => setUser(null)); }, []);
  if (user === undefined) return <p className="hint">Loading…</p>;
  return user ? <Home user={user} onUser={setUser} /> : <Auth onUser={setUser} />;
}
