import { useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { api } from './api.js';
import { Account } from './Account.jsx';
import { Chat } from './Chat.jsx';
import './style.css';

function App() {
  const [user, setUser] = useState(undefined); // undefined: loading, null: logged out
  const [showProfile, setShowProfile] = useState(false);
  const [error, setError] = useState('');

  const load = () => api('/me').then(setUser).catch((e) => {
    if (e.code !== 'LOGIN_REQUIRED') setError(e.message);
    setUser(null);
  });
  useEffect(() => { load(); }, []);

  async function logOut() {
    await api('/logout', { method: 'POST' }).catch(() => {});
    setShowProfile(false);
    setUser(null);
  }

  if (user === undefined) return <p className="notice">Loading…</p>;
  return (
    <>
      <header>
        <h1>Twiggy Genie</h1>
        {user && (
          <nav>
            <button onClick={() => setShowProfile(!showProfile)}>{showProfile ? 'Back to chat' : 'Profile'}</button>
            <button onClick={logOut}>Log out</button>
          </nav>
        )}
      </header>
      {error && <p className="error" role="alert">{error}</p>}
      {!user || showProfile
        ? <Account user={user} onSaved={() => { setShowProfile(false); load(); }} />
        : <Chat user={user} />}
    </>
  );
}

createRoot(document.getElementById('root')).render(<App />);
