import React from 'react';
import ReactDOM from 'react-dom/client';
import './index.css';
import { AppConsole } from './components/AppConsole';
import { OutputWindow } from './components/OutputWindow';

const hash = window.location.hash;
const outputMatch = hash.match(/^#output\/(.+)$/);

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    {outputMatch ? <OutputWindow screenId={decodeURIComponent(outputMatch[1])} /> : <AppConsole />}
  </React.StrictMode>
);
