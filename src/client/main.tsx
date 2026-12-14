import React from 'react';
import ReactDOM from 'react-dom/client';
import { App } from './app';
import './styles.css';
import { installTooltips, setCardProvider } from './tooltip';
import { startPwa } from './pwa';
import { buildFolderCard } from './folder-card';
import { buildLinkPreview, buildNoteCard } from './note-card';

setCardProvider((key) => (key.startsWith('n:') ? buildNoteCard(key) : key.startsWith('p:') ? buildLinkPreview(key) : buildFolderCard(key)));
installTooltips();
startPwa();

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>,
);