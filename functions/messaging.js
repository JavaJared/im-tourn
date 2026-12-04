const { onCall, HttpsError } = require('firebase-functions/v2/https');
const { getFirestore, FieldValue } = require('firebase-admin/firestore');
const { createHash } = require('node:crypto');
const { pairRef } = require('./friends').internal;

const db = getFirestore();
const validId = value => typeof value === 'string' && /^[\w-]{1,200}$/.test(value);
const digest = parts => createHash('sha256').update(JSON.stringify(parts)).digest('hex');
const stamp = () => FieldValue.serverTimestamp();
function requireUser(req) {
  if (!req.auth) throw new HttpsError('unauthenticated', 'Sign in to use messages.');
  return req.auth.uid;
}

exports.sendChatMessage = onCall(async req => {
  const uid = requireUser(req);
  const { chatId, recipients, title = '', text, requestId } = req.data || {};
  if (!validId(requestId) || typeof text !== 'string' || !text.trim() || text.length > 2000)
    throw new HttpsError('invalid-argument', 'Enter a message of up to 2,000 characters.');

  let id = chatId, members, groupTitle;
  if (chatId === undefined) {
    if (!Array.isArray(recipients) || recipients.length < 1 || recipients.length > 19 ||
        !recipients.every(validId) || recipients.includes(uid) || new Set(recipients).size !== recipients.length)
      throw new HttpsError('invalid-argument', 'Choose 1 to 19 different friends.');
    members = [...recipients, uid].sort();
    const group = recipients.length > 1;
    if (group && (typeof title !== 'string' || !title.trim() || title.trim().length > 80))
      throw new HttpsError('invalid-argument', 'Give the group a name of up to 80 characters.');
    groupTitle = group ? title.trim() : '';
    id = group ? 'group-' + digest([uid, requestId]) : 'dm-' + digest(members);
  } else if (!validId(chatId)) {
    throw new HttpsError('invalid-argument', 'Choose a conversation.');
  }

  const chat = db.doc('chats/' + id);
  const message = chat.collection('messages').doc(digest([uid, requestId]));
  return db.runTransaction(async tx => {
    const snapshot = await tx.get(chat);
    if (snapshot.exists) {
      const data = snapshot.data();
      members = data.members;
      groupTitle = data.title;
    }
    if (!members?.includes(uid))
      throw new HttpsError('permission-denied', 'This conversation is unavailable.');
    if ((await tx.get(message)).exists) return { chatId: id };
    if (!snapshot.exists || !groupTitle) {
      const links = await Promise.all(members.filter(member => member !== uid).map(member => tx.get(pairRef(uid, member))));
      if (links.some(link => link.data()?.status !== 'accepted'))
        throw new HttpsError('permission-denied', 'You can start chats and send direct messages to accepted friends.');
    }
    const body = text.trim();
    tx.set(chat, { members, title: groupTitle, updatedAt: stamp(), preview: body.slice(0,120), lastSenderId: uid });
    tx.create(message, { senderId: uid, text: body, createdAt: stamp() });
    for (const member of members) {
      if (member === uid) continue;
      tx.set(db.doc('notificationInboxes/' + member + '/items/chat-' + id), {
        kind: 'chat-message', chatId: id, messageId: message.id, senderId: uid,
        title: groupTitle, read: false, createdAt: stamp()
      });
    }
    return { chatId: id };
  });
});

exports.leaveGroupChat = onCall(async req => {
  const uid = requireUser(req), id = req.data?.chatId;
  if (!validId(id)) throw new HttpsError('invalid-argument', 'Choose a group chat.');
  const chat = db.doc('chats/' + id);
  await db.runTransaction(async tx => {
    const data = (await tx.get(chat)).data();
    if (!data?.title || !data.members.includes(uid))
      throw new HttpsError('permission-denied', 'This group is unavailable.');
    tx.update(chat, { members: FieldValue.arrayRemove(uid) });
    tx.delete(db.doc('notificationInboxes/' + uid + '/items/chat-' + id));
  });
  return { left: true };
});
