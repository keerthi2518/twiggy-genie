import { useState } from 'react';
import { api } from './api.js';
import ProfileForm from './ProfileForm.jsx';

export default function Auth({ onUser }) {
  const [mode, setMode] = useState('login');
  const [login, setLogin] = useState({ email: '', password: '' });
  const [error, setError] = useState('');

  const submitLogin = async (e) => {
    e.preventDefault();
    try {
      onUser((await api('/api/auth/login', 'POST', login)).user);
    } catch (err) {
      setError(err.message);
    }
  };

  return (
    <main className="auth">
      <h1>Twiggy Genie</h1>
      <p>Order food by asking for it.</p>
      {mode === 'login' ? (
        <form onSubmit={submitLogin} className="form">
          <label>Email<input type="email" required value={login.email} onChange={(e) => setLogin({ ...login, email: e.target.value })} /></label>
          <label>Password<input type="password" required value={login.password} onChange={(e) => setLogin({ ...login, password: e.target.value })} /></label>
          {error && <p className="error" role="alert">{error}</p>}
          <button>Log in</button>
        </form>
      ) : (
        <ProfileForm withLogin submitLabel="Create account"
          onSubmit={async (form) => onUser((await api('/api/auth/signup', 'POST', form)).user)} />
      )}
      <button className="link" onClick={() => setMode(mode === 'login' ? 'signup' : 'login')}>
        {mode === 'login' ? 'New here? Create an account' : 'I already have an account'}
      </button>
    </main>
  );
}
