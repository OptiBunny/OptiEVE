import {createRoot} from 'react-dom/client';
import ConnectionPanel from '../app/connection-panel';
import Demo from '../app/demo/page';
import { prepareWorkspaces } from './dynamic.jsx';
import '../app/globals.css';

// Chromium omits Origin on some custom-protocol requests. Bind local
// requests to this launch and never forward the capability off the app.
const session = document.querySelector('meta[name="desktop-session"]');
const capability = session.content;
session.remove();
const request = globalThis.fetch.bind(globalThis);
globalThis.fetch = (input, init) => {
  const local = new Request(input, init);
  if (!local.url.startsWith('optieve://app/')) return Promise.reject(new Error('Invalid desktop URL.'));
  local.headers.set('X-OptiEVE-Session', capability);
  return request(local, { redirect: 'error' });
};

async function signIn(action, url = '') {
  const response = await fetch('/session/' + action, {
    method: 'POST', headers: {'Content-Type': 'text/plain'}, body: url,
  }).catch(() => null);
  if (!response?.ok) throw new Error('Could not open EVE sign-in. Check your default browser and whether port 46731 is available, then try again.');
}
const desktop = { start: url => signIn('start', url), cancel: () => signIn('cancel') };

await prepareWorkspaces();
createRoot(document.getElementById('root')).render(
  location.pathname === '/demo' ? <Demo/> : <ConnectionPanel desktop={desktop}/>
);
