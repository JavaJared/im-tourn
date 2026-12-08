import { useEffect, useMemo, useRef, useState } from 'react';
import { collection, doc, limit, onSnapshot, orderBy, query, where } from 'firebase/firestore';
import { db } from '../firebase';
import { callServer } from '../services/server';
import { usePagedCatalog } from '../lib/usePagedCatalog';
import UsernameText from '../components/layout/UsernameText';
import CatalogControls from '../components/CatalogControls';
import './messages.css';

function ChatName({ chat, uid }) {
  return chat.title || <UsernameText userId={chat.members.find(member => member !== uid)} />;
}

function useLive(source, single = false) {
  const [state, setState] = useState({});
  const [retry, setRetry] = useState(0);
  useEffect(() => {
    setState({});
    return onSnapshot(source, snapshot => {
      if (single) setState(snapshot.exists() ? { data: snapshot.data() } : { error: 'Conversation unavailable.' });
      else setState({ data: snapshot.docs.map(row => ({ id: row.id, ...row.data() })) });
    }, reason => setState({ error: reason.message }));
  }, [source, single, retry]);
  return { ...state, retry: () => setRetry(value => value + 1) };
}

function LoadState({ result }) {
  if (result.error) return <p className="chat-load-error" role="alert"><span>{result.error}</span> <button className="back-btn" onClick={result.retry}>Retry</button></p>;
  return !result.data && <p role="status">Loading…</p>;
}

function Composer({ chatId, onSent }) {
  const friends = usePagedCatalog(['friends'], { endpoint:'listFriends', enabled:!chatId });
  const [recipients, setRecipients] = useState([]);
  const [title, setTitle] = useState('');
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const attempt = useRef(null), pending = useRef(false);
  const group = recipients.length > 1;
  async function send(event) {
    event.preventDefault();
    if (pending.current) return;
    pending.current = true;
    setBusy(true);
    setError('');
    try {
      const data = chatId ? { chatId, text } : { recipients, title, text };
      const key = JSON.stringify(data);
      if (attempt.current?.key !== key) attempt.current = { key, id:crypto.randomUUID() };
      const result = await callServer('sendChatMessage', { ...data, requestId:attempt.current.id });
      attempt.current = null;
      setText('');
      onSent?.(result.chatId);
    } catch (reason) { setError(reason.message || 'Could not send your message.'); }
    finally { pending.current = false; setBusy(false); }
  }
  return <form className="chat-form" onSubmit={send}><fieldset disabled={busy}>
    {!chatId && <>
      <legend>Choose friends</legend>
      <div className="chat-recipients">{friends.items.filter(friend => friend.status === 'accepted').map(({ friendId }) =>
        <label key={friendId}><input type="checkbox" checked={recipients.includes(friendId)} disabled={recipients.length >= 19 && !recipients.includes(friendId)}
          onChange={e => setRecipients(e.target.checked ? [...recipients, friendId] : recipients.filter(id => id !== friendId))} /><UsernameText userId={friendId}/></label>)}</div>
      {!friends.loading && !friends.items.some(friend => friend.status === 'accepted') && <p>No accepted friends on this page.</p>}
      <CatalogControls catalog={friends}/>
      {group && <label>Group name<input required maxLength={80} value={title} onChange={e => setTitle(e.target.value)}/></label>}
    </>}
    <label>Message<textarea required maxLength={2000} rows={3} value={text} onChange={e => setText(e.target.value)}/></label>
    {error && <p role="alert">{error}</p>}
    <button className="nav-btn" disabled={busy || !text.trim() || (!chatId && !recipients.length) || (group && !title.trim())}>{busy ? 'Sending…' : 'Send message'}</button>
  </fieldset></form>;
}

function Inbox({ uid, onNavigate }) {
  const [compose, setCompose] = useState(false), [size, setSize] = useState(30);
  const source = useMemo(() => query(collection(db,'chats'), where('members','array-contains',uid), orderBy('updatedAt','desc'), limit(size + 1)), [uid, size]);
  const list = useLive(source);
  return <div className="chat-inbox">
    <div className="chat-inbox-header">
      <h1>Messages</h1>
      <button className={compose ? 'back-btn' : 'nav-btn'} aria-expanded={compose} onClick={() => setCompose(!compose)}>
        {compose ? 'Cancel new chat' : 'New chat'}
      </button>
    </div>
    {compose && <section className="chat-panel"><h2>New chat</h2><Composer onSent={id => onNavigate('chat-' + id)}/></section>}
    <section className="chat-panel" aria-labelledby="conversations-heading">
      <h2 id="conversations-heading">Conversations</h2>
      <LoadState result={list}/>
      {list.data?.length === 0 && <div className="chat-empty">
        <strong>No conversations yet</strong>
        <p>Start a chat with one friend, or select several to create a group.</p>
      </div>}
      {list.data?.length > 0 && <ul className="chat-list">{list.data.slice(0,size).map(chat => <li key={chat.id}><button onClick={() => onNavigate('chat-' + chat.id)}>
        <strong><ChatName chat={chat} uid={uid}/></strong><span>{chat.lastSenderId === uid && 'You: '}{chat.preview}</span></button></li>)}</ul>}
      {list.data?.length > size && <button className="back-btn" onClick={() => setSize(size + 30)}>More conversations</button>}
    </section>
  </div>;
}

function Thread({ uid, chatId, onNavigate }) {
  const [size, setSize] = useState(50), [leaveError, setLeaveError] = useState('');
  const chatRef = useMemo(() => doc(db,'chats',chatId), [chatId]);
  const source = useMemo(() => query(collection(chatRef,'messages'), orderBy('createdAt','desc'), limit(size + 1)), [chatRef, size]);
  const chat = useLive(chatRef, true), history = useLive(source);
  const latest = history.data?.find(message => message.senderId !== uid)?.id;
  useEffect(() => {
    if (!latest) return;
    const markRead = () => {
      if (!document.hidden) callServer('readBracketNotification',{notificationId:'chat-' + chatId, messageId:latest})
        .catch(() => {});
    };
    markRead();
    document.addEventListener('visibilitychange',markRead);
    return () => document.removeEventListener('visibilitychange',markRead);
  }, [chatId, latest]);
  async function leave() {
    if (!window.confirm('Leave this group and stop receiving its messages?')) return;
    try { await callServer('leaveGroupChat',{chatId}); onNavigate('messages'); }
    catch (reason) { setLeaveError(reason.message); }
  }
  return <div className="chat-thread"><button className="back-btn" onClick={() => onNavigate('messages')}>All messages</button><LoadState result={chat}/>
    {chat.data && <><header className="chat-thread-header"><h1><ChatName chat={chat.data} uid={uid}/></h1>
      {chat.data.title && <details><summary>{chat.data.members.length} members</summary><ul>{chat.data.members.map(id => <li key={id}><UsernameText userId={id}/></li>)}</ul>
        <button className="back-btn" onClick={leave}>Leave group</button>{leaveError && <p role="alert">{leaveError}</p>}</details>}
      </header>
      <div className="chat-panel"><Composer chatId={chatId}/></div>
      <section className="chat-panel" aria-labelledby="history-heading">
      <h2 id="history-heading">Recent messages</h2><LoadState result={history}/>
      <ol className="chat-history">{history.data?.slice(0,size).map(message => <li key={message.id}>
        <div className="chat-byline"><strong>{message.senderId === uid ? 'You' : <UsernameText userId={message.senderId}/>}</strong>
        <time>{message.createdAt?.toDate().toLocaleString()}</time></div><p>{message.text}</p></li>)}</ol>
      {history.data?.length > size && <button className="back-btn" onClick={() => setSize(size + 50)}>Older messages</button>}
      </section>
    </>}
  </div>;
}

export default function MessagesPage(props) {
  return <div className="home-container messages-page">{!props.uid ? <><h1>Messages</h1><p>Sign in to see your conversations.</p></> :
    props.chatId ? <Thread {...props}/> : <Inbox {...props}/>}</div>;
}
