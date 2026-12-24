import { createRoot } from 'react-dom/client';
import App from './App.tsx';
import './index.css';
import { initPwaAutoUpdater } from './lib/pwaUpdater';

initPwaAutoUpdater();

createRoot(document.getElementById('root')!).render(<App />);
