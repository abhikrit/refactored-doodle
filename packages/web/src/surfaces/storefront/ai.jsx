// Storefront - the AI screen of PRD-AI section 11.1:
//   Chat widget with disclosure, sources and hand-off (AI-003, AI-010)
// The widget sits in the native widget zone at the end of the page, so it is rendered from the
// storefront shell rather than routed as a page of its own. The page below is the same
// conversation in full, for a shopper who opens it from the widget.

import React, { useCallback, useEffect, useRef, useState } from 'react';
import { api } from '../../lib/api.js';
import {
  Alert, Badge, Button, Input, Panel, Spinner,
} from '../../ui/nop/kit.jsx';

const when = (v) => (v ? new Date(v).toLocaleTimeString('en-GB') : '');

/** The conversation itself, used by the widget and by the full page. */
function useConversation() {
  const [state, setState] = useState({ conversation: null, messages: [], enabled: null });
  const [asking, setAsking] = useState(false);
  const started = useRef(false);

  const open = useCallback(async () => {
    if (started.current) return;
    started.current = true;
    const widget = await api.get('/ai/chatbot/widget').catch(() => ({ enabled: false }));
    if (widget?.enabled !== true) {
      setState({ conversation: null, messages: [], enabled: false });
      return;
    }
    const out = await api.post('/ai/chatbot/conversations', { channel: 'web' }).catch(() => null);
    if (out?.ok !== true) {
      setState({ conversation: null, messages: [], enabled: false });
      return;
    }
    setState({
      conversation: out.conversation,
      messages: [out.firstMessage],
      enabled: true,
    });
  }, []);

  const ask = useCallback(async (question) => {
    if (!state.conversation || !question.trim()) return;
    setAsking(true);
    setState((s) => ({
      ...s,
      messages: [...s.messages, { role: 'customer', text: question, createdOnUtc: new Date().toISOString() }],
    }));
    const out = await api.post('/ai/chatbot/ask', {
      conversationId: state.conversation.id, question,
    }).catch(() => null);
    setAsking(false);
    if (out?.reply) {
      setState((s) => ({ ...s, messages: [...s.messages, out.reply], lastAnswered: out.answered }));
    }
  }, [state.conversation]);

  const showSources = useCallback(async () => {
    if (!state.conversation) return;
    const out = await api.post('/ai/chatbot/sources', { conversationId: state.conversation.id })
      .catch(() => null);
    if (out?.reply) setState((s) => ({ ...s, messages: [...s.messages, out.reply] }));
    else if (out?.why) setState((s) => ({ ...s, note: out.why }));
  }, [state.conversation]);

  const handOff = useCallback(async () => {
    if (!state.conversation) return;
    const out = await api.post('/ai/chatbot/hand-off', {
      conversationId: state.conversation.id, askedForAPerson: true,
    }).catch(() => null);
    if (out?.reply) {
      setState((s) => ({ ...s, messages: [...s.messages, out.reply], handedOff: out.status }));
    } else if (out?.notDue) {
      setState((s) => ({ ...s, note: 'The assistant is still trying. Ask again if it cannot help.' }));
    }
  }, [state.conversation]);

  return {
    ...state, asking, open, ask, showSources, handOff,
  };
}

function Conversation({ compact = false }) {
  const chat = useConversation();
  const [question, setQuestion] = useState('');
  useEffect(() => { chat.open(); }, [chat]);

  if (chat.enabled === null) return <Spinner />;
  if (chat.enabled === false) {
    return <Alert tone="info">The assistant is not available on this shop.</Alert>;
  }
  const send = async () => {
    const asked = question;
    setQuestion('');
    await chat.ask(asked);
  };
  return (
    <div className="space-y-3">
      {chat.note && <Alert tone="info">{chat.note}</Alert>}
      <div className={`space-y-2 ${compact ? 'max-h-72 overflow-y-auto' : ''}`}>
        {chat.messages.map((m, i) => (
          <div
            key={m.id ?? `m-${i}`}
            className={`text-[13px] rounded-sm px-3 py-2 ${m.role === 'customer'
              ? 'bg-gray-100 ml-8'
              : 'bg-white border border-nop-border mr-8'}`}
          >
            <div className="flex items-center justify-between gap-2">
              <span className="text-[11px] uppercase tracking-wide text-gray-500">
                {m.role === 'customer' ? 'You' : 'The assistant'}
              </span>
              <span className="text-[11px] text-gray-400">{when(m.createdOnUtc)}</span>
            </div>
            <p className="whitespace-pre-line text-gray-800">{m.text}</p>
            {(m.sourceTitles ?? []).length > 0 && (
              <p className="mt-1 text-[11px] text-gray-500">
                {`Based on: ${m.sourceTitles.join(', ')}`}
              </p>
            )}
          </div>
        ))}
        {chat.asking && <p className="text-[12px] text-gray-500">The assistant is looking…</p>}
      </div>
      <div className="flex gap-2">
        <Input
          aria-label="Your question"
          placeholder="Ask a question"
          value={question}
          onChange={(e) => setQuestion(e.target.value)}
          onKeyDown={(e) => { if (e.key === 'Enter') send(); }}
        />
        <Button variant="brand" onClick={send}>Ask</Button>
      </div>
      <div className="flex flex-wrap gap-2">
        <Button size="sm" variant="secondary" onClick={chat.showSources}>Where did that come from?</Button>
        <Button size="sm" variant="secondary" onClick={chat.handOff}>Talk to a person</Button>
      </div>
      {chat.handedOff && (
        <Badge tone="amber">
          {chat.handedOff === 'HandedOff' ? 'passed to our team' : 'recorded for our team'}
        </Badge>
      )}
    </div>
  );
}

/** The widget the storefront shell puts at the end of the page. */
export function ChatWidget() {
  const [open, setOpen] = useState(false);
  const [enabled, setEnabled] = useState(null);
  // the cookie bar sits along the bottom of the page until the shopper answers it, so the widget
  // keeps clear of it rather than hiding behind it
  const [cookieBarHeight, setCookieBarHeight] = useState(0);
  useEffect(() => {
    api.get('/ai/chatbot/widget')
      .then((out) => setEnabled(out?.rendered === true))
      .catch(() => setEnabled(false));
  }, []);
  useEffect(() => {
    const measure = () => {
      const bar = document.querySelector('[data-cookie-bar]');
      setCookieBarHeight(bar ? bar.getBoundingClientRect().height : 0);
    };
    measure();
    const observer = new MutationObserver(measure);
    observer.observe(document.body, { childList: true, subtree: true });
    window.addEventListener('resize', measure);
    return () => {
      observer.disconnect();
      window.removeEventListener('resize', measure);
    };
  }, []);
  if (enabled !== true) return null;
  return (
    <div
      className="fixed right-4 z-40 w-[22rem] max-w-[calc(100vw-2rem)]"
      style={{ bottom: `${cookieBarHeight + 16}px` }}
    >
      {open
        ? (
          <Panel
            title="Ask us"
            actions={<Button size="sm" onClick={() => setOpen(false)}>Close</Button>}
          >
            <Conversation compact />
          </Panel>
        )
        : (
          <Button variant="brand" onClick={() => setOpen(true)}>Ask us a question</Button>
        )}
    </div>
  );
}

/** The same conversation as a page of its own. */
export function AssistantPage() {
  return (
    <div className="max-w-2xl mx-auto space-y-4">
      <h1 className="nop-page-title">Ask us</h1>
      <Panel title="The assistant">
        <Conversation />
      </Panel>
      <p className="text-[12px] text-gray-500">
        The assistant answers from our published pages and the answers our team has approved. It
        can tell you where an answer came from, and you can ask for a person at any time.
      </p>
    </div>
  );
}
