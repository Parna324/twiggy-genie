import { useState } from 'react';
import { api } from './api.js';

const DIETS = { veg: 'Vegetarian', jain: 'Jain', eggetarian: 'Eggetarian', nonveg: 'Non-vegetarian' };

// Log in, sign up, and edit profile share one form.
export function Account({ user, onSaved }) {
  const [mode, setMode] = useState(user ? 'profile' : 'login');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [token, setToken] = useState('');

  async function submit(e) {
    e.preventDefault();
    setBusy(true);
    setError('');
    const form = Object.fromEntries(new FormData(e.target));
    if (mode !== 'login') {
      form.budget = Number(form.budget);
      form.allergens = form.allergens.split(',').map((s) => s.trim()).filter(Boolean);
    }
    try {
      if (mode === 'profile') await api('/me', { method: 'PUT', body: form });
      else await api(`/${mode}`, { method: 'POST', body: form });
      onSaved();
    } catch (err) {
      setError(err.message);
      setBusy(false);
    }
  }

  return (
    <main className="account">
      <h2>{{ login: 'Log in', signup: 'Create your account', profile: 'Your profile' }[mode]}</h2>
      <form onSubmit={submit}>
        {mode === 'signup' && <label>Name<input name="name" required maxLength="60" autoComplete="name" /></label>}
        {mode !== 'profile' && (
          <>
            <label>Email<input name="email" type="email" required autoComplete="email" /></label>
            <label>Password<input name="password" type="password" required minLength={mode === 'signup' ? 8 : undefined} autoComplete={mode === 'signup' ? 'new-password' : 'current-password'} /></label>
          </>
        )}
        {mode !== 'login' && (
          <>
            <label>City<input name="city" required defaultValue={user?.city ?? 'Bengaluru'} /></label>
            <label>Delivery address<input name="address" required minLength="5" defaultValue={user?.address} autoComplete="street-address" /></label>
            <label>Diet
              <select name="diet" defaultValue={user?.diet ?? 'veg'}>
                {Object.entries(DIETS).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
              </select>
            </label>
            <label>Allergies, separated by commas<input name="allergens" placeholder="peanut, dairy" defaultValue={user?.allergens.join(', ')} /></label>
            <label>Usual budget per order (₹)<input name="budget" type="number" min="1" max="100000" required defaultValue={user?.budget ?? 500} /></label>
          </>
        )}
        {error && <p className="error" role="alert">{error}</p>}
        <button className="primary" disabled={busy}>{{ login: 'Log in', signup: 'Sign up', profile: 'Save' }[mode]}</button>
      </form>
      {mode === 'login' && <button className="link" onClick={() => setMode('signup')}>New here? Create an account</button>}
      {mode === 'signup' && <button className="link" onClick={() => setMode('login')}>Have an account? Log in</button>}
      {mode === 'profile' && (
        <section>
          <h3>Use Twiggy in another AI assistant</h3>
          <p>MCP address: <code>{location.origin}/mcp</code></p>
          {token
            ? <p>Your token. Keep it private, because it can place orders for you: <code>{token}</code></p>
            : <button onClick={() => api('/mcp-token', { method: 'POST' }).then((r) => setToken(r.token)).catch((e) => setError(e.message))}>Create an access token</button>}
        </section>
      )}
    </main>
  );
}
