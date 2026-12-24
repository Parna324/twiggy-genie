import { useEffect, useRef, useState } from 'react';
import { api, streamChat } from './api.js';

const EXAMPLES = ['Something spicy under ₹300 in 30 minutes', 'Mujhe paneer khana hai', 'Order my usual'];
const TOOL_LABELS = {
  search_restaurants: 'Searched restaurants', get_menu: 'Read a menu', add_to_cart: 'Updated the cart', view_cart: 'Checked the cart',
  preview_order: 'Prepared a preview', place_order: 'Tried to place the order', track_order: 'Checked the order', cancel_order: 'Asked to cancel',
};
const STATUS = {
  PLACED: 'Placed', ACCEPTED: 'Accepted', PREPARING: 'Being prepared', OUT_FOR_DELIVERY: 'Out for delivery', DELIVERED: 'Delivered', CANCELLED: 'Cancelled',
};
const Recognition = window.SpeechRecognition ?? window.webkitSpeechRecognition;

// The model marks names with **stars**. React escapes everything else.
const bold = (text) => text && text.split('**').map((part, i) => (i % 2 ? <strong key={i}>{part}</strong> : part));

function Preview({ data }) {
  if (!data.items) return null; // the second confirmation has no item list
  return (
    <div className="preview">
      <strong>{data.restaurant.name}</strong>
      <ul>{data.items.map((i) => <li key={i.dish_id}>{i.quantity} × {i.name} <span>₹{i.line_total}</span></li>)}</ul>
      <p><strong>Total ₹{data.total}</strong> · about {data.eta_minutes} min · {data.address}</p>
      {data.warnings.map((w) => <p className="warn" key={w}>{w}</p>)}
    </div>
  );
}

function Message({ m }) {
  if (m.role === 'status') return <p className="status">{m.text}</p>;
  return (
    <div className={`bubble ${m.role}`}>
      {m.tools?.length > 0 && (
        <details>
          <summary>{m.tools.length} step{m.tools.length > 1 && 's'}: {m.tools.at(-1).done ? TOOL_LABELS[m.tools.at(-1).name] : 'Working…'}</summary>
          <ol>
            {m.tools.map((t, i) => (
              <li key={i}>
                {TOOL_LABELS[t.name] ?? t.name} {t.done && !t.ok && <span className="warn">(refused)</span>}
                {t.args && Object.keys(t.args).length > 0 && <code>{JSON.stringify(t.args)}</code>}
                {t.error && <code>{t.error}</code>}
              </li>
            ))}
          </ol>
        </details>
      )}
      {m.preview && <Preview data={m.preview} />}
      {bold(m.text) || (!m.tools?.length && m.role === 'assistant' && 'Thinking…')}
    </div>
  );
}

function Cart({ cart, order }) {
  return (
    <aside>
      <h2>Your cart</h2>
      {!cart?.items.length ? <p>Your cart is empty.</p> : (
        <>
          <p>{cart.restaurant.name}</p>
          <ul>{cart.items.map((i) => <li key={i.dish_id}>{i.quantity} × {i.name} <span>₹{i.line_total}</span></li>)}</ul>
          <p><strong>Total ₹{cart.total}</strong> · about {cart.eta_minutes} min</p>
          {cart.warnings.map((w) => <p className="warn" key={w}>{w}</p>)}
        </>
      )}
      {order && (
        <section>
          <h2>Latest order</h2>
          <p>{order.restaurant} · ₹{order.total}</p>
          <p><strong>{STATUS[order.status]}</strong></p>
        </section>
      )}
    </aside>
  );
}

export function Chat({ user }) {
  const [messages, setMessages] = useState([]);
  const [cart, setCart] = useState(null);
  const [order, setOrder] = useState(null);
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const [listening, setListening] = useState(false);
  const [error, setError] = useState('');
  const log = useRef(null);

  const refresh = () => {
    api('/cart').then(setCart).catch((e) => setError(e.message));
    api('/orders/latest').then(setOrder).catch(() => setOrder(null)); // no orders yet
  };

  useEffect(() => {
    api('/chat').then(setMessages).catch((e) => setError(e.message));
    refresh();
    const events = new EventSource('/api/events');
    events.onmessage = (e) => {
      const update = JSON.parse(e.data);
      setMessages((all) => [...all, { role: 'status', text: `Order update: ${STATUS[update.status]}` }]);
      refresh();
    };
    return () => events.close();
  }, []);

  useEffect(() => { log.current.scrollTop = log.current.scrollHeight; }, [messages]);

  // Changes the reply that is being streamed. Status updates may arrive after it, so find it by role.
  const updateReply = (change) => setMessages((all) => {
    const i = all.findLastIndex((m) => m.role === 'assistant');
    return all.with(i, change(all[i]));
  });

  async function send(message, spoken = false) {
    if (!message.trim() || busy) return;
    setBusy(true);
    setText('');
    setError('');
    setMessages((all) => [...all, { role: 'user', text: message }, { role: 'assistant', text: '', tools: [] }]);
    let reply = '';
    try {
      await streamChat(message, (e) => {
        if (e.type === 'text') { reply += e.delta; updateReply((m) => ({ ...m, text: m.text + e.delta })); }
        if (e.type === 'tool_start') updateReply((m) => ({ ...m, tools: [...m.tools, { id: e.id, name: e.name }] }));
        if (e.type === 'tool_end') {
          updateReply((m) => {
            const i = m.tools.findIndex((t) => t.id === e.id && !t.done);
            return { ...m, tools: m.tools.with(i, { ...m.tools[i], done: true, ok: e.ok, args: e.args, error: e.result }) };
          });
          refresh();
        }
        if (e.type === 'preview') updateReply((m) => ({ ...m, preview: e }));
        if (e.type === 'error') throw new Error(e.message);
      });
      if (spoken && reply) speechSynthesis.speak(Object.assign(new SpeechSynthesisUtterance(reply.replaceAll('**', '').replace(/₹/g, 'rupees ')), { lang: 'en-IN' }));
    } catch (err) {
      updateReply((m) => ({ ...m, text: m.text || err.message }));
    } finally {
      setBusy(false);
      refresh();
    }
  }

  function listen() {
    speechSynthesis.cancel();
    const mic = new Recognition();
    mic.lang = 'en-IN';
    mic.onresult = (e) => send(e.results[0][0].transcript, true);
    mic.onerror = (e) => setError(e.error === 'not-allowed' ? 'Allow the microphone to use voice.' : "I didn't catch that. Try again.");
    mic.onend = () => setListening(false);
    setListening(true);
    mic.start();
  }

  async function newChat() {
    try {
      await api('/chat', { method: 'DELETE' });
      setMessages([]);
    } catch (e) { setError(e.message); }
  }

  return (
    <main className="shop">
      <section className="chat">
        <div className="log" ref={log} aria-live="polite">
          {messages.length === 0 && (
            <div className="bubble assistant">Hi {user.name}! What would you like to eat? I'll stick to your diet and allergies, and I won't order until you say yes.</div>
          )}
          {messages.map((m, i) => <Message key={i} m={m} />)}
        </div>
        {error && <p className="error" role="alert">{error}</p>}
        <div className="examples">
          {messages.length === 0
            ? EXAMPLES.map((x) => <button key={x} disabled={busy} onClick={() => send(x)}>{x}</button>)
            : <button disabled={busy} onClick={newChat}>New chat</button>}
        </div>
        <form onSubmit={(e) => { e.preventDefault(); send(text); }}>
          <input aria-label="Message" value={text} onChange={(e) => setText(e.target.value)} maxLength="500" placeholder="Paneer under ₹300…" />
          {Recognition && <button type="button" disabled={busy || listening} onClick={listen}>{listening ? 'Listening…' : 'Speak'}</button>}
          <button className="primary" disabled={busy}>Send</button>
        </form>
      </section>
      <Cart cart={cart} order={order} />
    </main>
  );
}
