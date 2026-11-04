import { createRoot } from 'react-dom/client';
import { Editor } from './Editor';
import { Hub } from './Hub';
import './editor.css';
import { connect, useStore } from './store';
import { ModalLayer, PopupLayer } from './ui/overlay';

function Root() {
  const ready = useStore((s) => s.project !== null);
  const dir = useStore((s) => s.dir);
  const connected = useStore((s) => s.connected);
  return (
    <>
      {!ready ? <div className="boot">{connected ? 'Loading…' : 'Starting engine…'}</div> : dir ? <Editor key={dir} /> : <Hub />}
      <PopupLayer />
      <ModalLayer />
    </>
  );
}

// Context menus belong to the app, not the browser.
window.addEventListener('contextmenu', (e) => {
  if (!(e.target as HTMLElement).closest('input, textarea, .selectable')) e.preventDefault();
});

connect();
createRoot(document.getElementById('root')!).render(<Root />);
