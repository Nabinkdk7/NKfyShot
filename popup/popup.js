const ICONS = globalThis.NKfyShotIcons || {};
const status = document.getElementById('status');
const areaButton = document.getElementById('areaMode');
const fullButton = document.getElementById('fullMode');
let closeTimer = null;

function hydrateIcons() {
  document.querySelectorAll('[data-icon]').forEach((node) => {
    const icon = ICONS[node.dataset.icon];
    if (icon) node.insertAdjacentHTML('afterbegin', icon);
  });
}

function setStatus(message, { busy = false, error = false } = {}) {
  status.textContent = message;
  status.hidden = false;
  status.classList.toggle('error', error);
  status.classList.toggle('busy', busy);
}

function scheduleClose() {
  clearTimeout(closeTimer);
  closeTimer = setTimeout(() => window.close(), 350);
}

function setButtonsDisabled(disabled) {
  areaButton.disabled = disabled;
  fullButton.disabled = disabled;
}

async function run(type) {
  clearTimeout(closeTimer);
  setButtonsDisabled(true);
  setStatus(type === 'NKFY_CAPTURE_FULL' ? 'Preparing full-page capture…' : 'Starting area capture…', { busy: true });

  try {
    const response = await chrome.runtime.sendMessage({ type });
    if (!response?.ok) throw new Error(response?.error || 'Capture failed.');
    setStatus('Capture ready — opening editor…');
    scheduleClose();
  } catch (error) {
    const detail = error?.message || String(error);
    clearTimeout(closeTimer);
    setStatus(detail, { error: true });
    setButtonsDisabled(false);
  }
}

areaButton.addEventListener('click', () => run('NKFY_CAPTURE_AREA'));
fullButton.addEventListener('click', () => run('NKFY_CAPTURE_FULL'));

chrome.runtime.onMessage.addListener((message) => {
  if (message?.type !== 'NKFY_FULLPAGE_PROGRESS') return;
  if (message.done) {
    if (!status.hidden && !status.classList.contains('error')) {
      setStatus('Capture ready — opening editor…');
      scheduleClose();
    }
    return;
  }
  if (message.message) setStatus(message.message, { busy: true });
});

hydrateIcons();
