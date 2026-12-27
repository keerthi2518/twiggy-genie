import { useEffect, useRef, useState } from 'react';
import { api, streamChat } from './api.js';

const Speech = window.SpeechRecognition || window.webkitSpeechRecognition;
// Shows **bold** text without injecting HTML.
const rich = (text) => text.split(/\*\*(.+?)\*\*/g).map((part, i) => (i % 2 ? <strong key={i}>{part}</strong> : part));

export default function Chat({ messages, setMessages, onCart, onOrderPlaced }) {
  const [input, setInput] = useState('');
  const [busy, setBusy] = useState(false);
  const [speak, setSpeak] = useState(false);
  const end = useRef(null);
  useEffect(() => {
    end.current?.scrollIntoView({ block: 'end' }); // braces matter: an effect must not return this value
  }, [messages]);

  // Changes only the reply being streamed (the last message).
  const updateReply = (change) => setMessages((all) => {
    const index = all.findLastIndex((m) => m.role === 'genie');
    return all.map((m, i) => (i === index ? change(m) : m));
  });

  const send = async (text) => {
    if (!text.trim() || busy) return;
    setBusy(true);
    setInput('');
    setMessages((all) => [...all, { role: 'user', text }, { role: 'genie', text: '', tools: [] }]);
    let reply = '';
    try {
      await streamChat(text, (event, data) => {
        if (event === 'text') {
          reply += data.text;
          updateReply((m) => ({ ...m, text: m.text + data.text }));
        }
        if (event === 'tool_call') updateReply((m) => ({ ...m, tools: [...m.tools, { ...data }] }));
        if (event === 'tool_result') {
          updateReply((m) => ({ ...m, tools: m.tools.map((t, i) => (i === m.tools.length - 1 ? { ...t, ...data } : t)) }));
          if (data.name === 'place_order' && data.ok) onOrderPlaced();
        }
        if (event === 'cart') onCart(data);
        if (event === 'error') updateReply((m) => ({ ...m, text: data.message }));
      });
      if (speak && reply) speechSynthesis.speak(new SpeechSynthesisUtterance(reply.replace(/[*#]/g, '')));
    } catch (err) {
      updateReply((m) => ({ ...m, text: err.message }));
    }
    setBusy(false);
    onCart();
  };

  const listen = () => {
    const recogniser = new Speech();
    recogniser.lang = 'en-IN';
    recogniser.onresult = (e) => send(e.results[0][0].transcript);
    recogniser.start();
  };

  const newChat = async () => {
    await api('/api/chat', 'DELETE');
    setMessages([]);
  };

  return (
    <section className="chat">
      <div className="messages" aria-live="polite">
        {!messages.length && <p className="hint">Try: “something spicy under ₹300 in 30 minutes, no peanuts”</p>}
        {messages.map((m, i) => (
          <div key={i} className={`msg ${m.role}`}>
            {m.tools?.map((t, j) => (
              <details key={j} className="tool">
                <summary>{t.ok === false ? '✗' : t.ok ? '✓' : '…'} {t.name}({Object.entries(t.args).map(([k, v]) => `${k}: ${v}`).join(', ')})</summary>
                <pre>{t.output}</pre>
              </details>
            ))}
            <div className="text">{m.text ? rich(m.text) : busy && i === messages.length - 1 ? 'Thinking…' : ''}</div>
          </div>
        ))}
        <div ref={end} />
      </div>
      <form className="composer" onSubmit={(e) => { e.preventDefault(); send(input); }}>
        <input value={input} onChange={(e) => setInput(e.target.value)} placeholder="What would you like to eat?" aria-label="Message" maxLength={1000} />
        {Speech && <button type="button" onClick={listen} disabled={busy} title="Speak your order">🎤</button>}
        <button disabled={busy}>Send</button>
      </form>
      <div className="chat-options">
        <label className="check"><input type="checkbox" checked={speak} onChange={(e) => setSpeak(e.target.checked)} /> Read replies aloud</label>
        <button className="link" onClick={newChat} disabled={busy}>New chat</button>
      </div>
    </section>
  );
}
