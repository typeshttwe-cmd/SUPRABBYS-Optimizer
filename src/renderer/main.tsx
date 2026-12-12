import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import './styles.css';
import App from './App';
import { getApi } from './bridge';
import { useStore } from './store';

const root = createRoot(document.getElementById('root')!);

getApi()
  .then(() => useStore.getState().init())
  .then(() =>
    root.render(
      <StrictMode>
        <App />
      </StrictMode>,
    ),
  )
  .catch((e: Error) => {
    root.render(
      <div style={{ padding: 40, color: '#ff6464', fontFamily: 'system-ui' }}>
        <h1 style={{ fontSize: 18 }}>SUPRABBYS failed to start</h1>
        <pre style={{ whiteSpace: 'pre-wrap' }}>{e.stack ?? e.message}</pre>
      </div>,
    );
  });
