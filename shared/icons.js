/** Minimal, crisp 24px stroke icons shared by every NKfyShot button. */
(function () {
  const svg = (body, width) =>
    `<svg viewBox="0 0 24 24" width="${width || 19}" height="${width || 19}" fill="none" ` +
    `stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${body}</svg>`;

  globalThis.NKfyShotIcons = {
    pen: svg('<path d="M12 20h9"/><path d="M16.6 3.4a2.1 2.1 0 0 1 3 3L7.2 18.8 3 20l1.2-4.2Z"/>'),
    line: svg('<path d="M4.5 19.5 19.5 4.5"/><circle cx="4.5" cy="19.5" r="1.6"/><circle cx="19.5" cy="4.5" r="1.6"/>'),
    arrow: svg('<path d="M5 19 19 5"/><path d="M12.5 5H19v6.5"/>'),
    rect: svg('<rect x="3.5" y="5.5" width="17" height="13" rx="2"/>'),
    highlighter: svg('<path d="m9 11-6 6v3h3l6-6"/><path d="m15 5 4-4 4 4-4 4"/><path d="M6.5 16.5 16 7"/>'),
    mark: svg('<rect x="3.5" y="5.5" width="17" height="13" rx="3"/><path d="M8 12h8" stroke-width="3.4" opacity="0.65"/>'),
    text: svg('<path d="M4 7V4h16v3"/><path d="M12 4v16"/><path d="M8.5 20h7"/>'),
    blur: svg('<rect x="3.5" y="5.5" width="17" height="13" rx="2"/><path d="M8 10h.01M12 10h.01M16 10h.01M8 14h.01M12 14h.01M16 14h.01" stroke-width="3.4"/>'),
    palette: svg('<path d="M12 3a9 9 0 1 0 0 18h1.2a2 2 0 0 0 1.5-3.3 1.9 1.9 0 0 1 1.4-3.2H18a3 3 0 0 0 3-3A9 9 0 0 0 12 3Z"/><circle cx="7.5" cy="11.5" r="1.1" fill="currentColor" stroke="none"/><circle cx="10" cy="7.5" r="1.1" fill="currentColor" stroke="none"/><circle cx="15" cy="7.5" r="1.1" fill="currentColor" stroke="none"/>'),
    stroke: svg('<path d="M4 8h16"/><path d="M4 16h16" stroke-width="3.2"/>'),
    undo: svg('<path d="M3.5 8.5h10a5 5 0 0 1 0 10H9"/><path d="m7.5 4.5-4 4 4 4"/>'),
    trash: svg('<path d="M4 7h16"/><path d="M9.5 7V4h5v3"/><path d="m6.5 7 1 13h9l1-13"/>'),
    upload: svg('<path d="M17.5 19a4.5 4.5 0 0 0 .4-8.98A6.2 6.2 0 0 0 6.3 9.6 4.7 4.7 0 0 0 7 19h10.5Z"/><path d="M12 16v-5.5"/><path d="m9.7 13 2.3-2.3L14.3 13"/>'),
    copy: svg('<rect x="9" y="9" width="11" height="11" rx="2"/><path d="M5 15V5a2 2 0 0 1 2-2h10"/>'),
    download: svg('<path d="M12 3.5v12"/><path d="m7 11 5 5 5-5"/><path d="M4.5 20.5h15"/>'),
    close: svg('<path d="m6 6 12 12M18 6 6 18"/>'),
    check: svg('<path d="m5 12.5 4.5 4.5L19 7"/>'),
    link: svg('<path d="M10 13.5a5 5 0 0 0 7.1 0l2-2a5 5 0 0 0-7.1-7.1L11 5.4"/><path d="M14 10.5a5 5 0 0 0-7.1 0l-2 2a5 5 0 0 0 7.1 7.1l1-1"/>'),
    fullpage: svg('<rect x="3.5" y="3.5" width="17" height="17" rx="2.5"/><path d="M7 8h10M7 12h10M7 16h6"/>'),
    fit: svg('<path d="M8 3.5H3.5V8M16 3.5h4.5V8M8 20.5H3.5V16M16 20.5h4.5V16"/>')
  };
})();
