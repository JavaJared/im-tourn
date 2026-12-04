import React from 'react';
import { act, create } from 'react-test-renderer';
import { afterEach, expect, test, vi } from 'vitest';
import MessagesPage from '../src/pages/MessagesPage';

const send = vi.hoisted(() => vi.fn());
vi.mock('../src/services/server', () => ({ callServer: send }));
vi.mock('../src/firebase', () => ({ db:{} }));
vi.mock('firebase/firestore', () => ({
  collection:vi.fn(), doc:vi.fn(), query:vi.fn(), limit:vi.fn(), orderBy:vi.fn(), where:vi.fn(),
  onSnapshot:(_source, next) => { next({docs:[]}); return () => {}; }
}));
vi.mock('../src/lib/usePagedCatalog', () => ({
  usePagedCatalog:() => ({ items:['bob','cara'].map(friendId => ({friendId,status:'accepted'})) })
}));
vi.mock('../src/components/layout/UsernameText', () => ({ default:({userId}) => userId }));
let tree;
afterEach(() => { if (tree) act(() => tree.unmount()); send.mockReset(); });

test('new chat supports one friend or a named group and retains a failed draft for retry', async () => {
  const navigate = vi.fn();
  await act(async () => { tree = create(<MessagesPage uid="alice" onNavigate={navigate}/>); });
  const root = tree.root;
  act(() => root.findAllByType('button').find(node => node.children.includes('New chat')).props.onClick());
  const friends = root.findAllByProps({type:'checkbox'});
  act(() => friends[0].props.onChange({target:{checked:true}}));
  expect(root.findAllByProps({maxLength:80})).toHaveLength(0);
  act(() => friends[1].props.onChange({target:{checked:true}}));
  act(() => root.findByProps({maxLength:80}).props.onChange({target:{value:'Final four'}}));
  act(() => root.findByType('textarea').props.onChange({target:{value:'Who advances?'}}));
  send.mockRejectedValueOnce(Error('Offline')).mockResolvedValueOnce({chatId:'group-1'});
  const submit = () => root.findByType('form').props.onSubmit({preventDefault:vi.fn()});
  await act(submit);
  expect(root.findByProps({role:'alert'}).children).toContain('Offline');
  await act(submit);
  expect(send.mock.calls[0]).toEqual(send.mock.calls[1]);
  expect(send).toHaveBeenCalledWith('sendChatMessage',expect.objectContaining({recipients:['bob','cara'],title:'Final four',text:'Who advances?'}));
  expect(navigate).toHaveBeenCalledWith('chat-group-1');
});
