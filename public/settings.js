const $ = selector => document.querySelector(selector);

function read(key) { try { return localStorage.getItem(key) || ''; } catch { return ''; } }
function write(key, value) { try { localStorage.setItem(key, value); } catch { /* preference not saved */ } }

const themeToggle = $('#theme-toggle');
const systemTheme = window.matchMedia('(prefers-color-scheme: dark)');
let savedTheme = read('prdesk.theme');
if (savedTheme !== 'dark' && savedTheme !== 'light') savedTheme = '';
function applyTheme(theme) {
  document.documentElement.dataset.theme = theme;
  themeToggle.textContent = theme === 'dark' ? 'Light mode' : 'Dark mode';
}
applyTheme(savedTheme || (systemTheme.matches ? 'dark' : 'light'));
themeToggle.addEventListener('click', () => {
  savedTheme = document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark';
  applyTheme(savedTheme);
  write('prdesk.theme', savedTheme);
});

function message(text) {
  $('#notice').textContent = text;
  $('#notice').hidden = !text;
}

async function request(path, options) {
  const response = await fetch(path, { ...options, headers: { Origin: location.origin, ...options?.headers } });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(data.error || `Request failed (${response.status}).`);
  return data;
}

const supported = 'Notification' in window;
let enabled = read('prdesk.notifications') === 'on';

function updateNotificationControl() {
  const button = $('#notification-toggle');
  const active = enabled && supported && Notification.permission === 'granted';
  button.disabled = !supported || Notification.permission === 'denied';
  button.setAttribute('aria-pressed', String(active));
  button.textContent = active ? 'Disable notifications' : 'Enable notifications';
  $('#notification-status').textContent = !supported ? 'Notifications are not supported by this browser.' :
    Notification.permission === 'denied' ? 'Notifications are blocked in browser settings.' : '';
}

$('#notification-toggle').addEventListener('click', async () => {
  message('');
  if (enabled && Notification.permission === 'granted') {
    enabled = false;
    write('prdesk.notifications', 'off');
  } else {
    try {
      const permission = await Notification.requestPermission();
      enabled = permission === 'granted';
      write('prdesk.notifications', enabled ? 'on' : 'off');
      if (permission === 'default') message('Notification permission was not granted.');
    } catch (error) {
      message(`Could not enable notifications: ${error.message}`);
    }
  }
  updateNotificationControl();
});

$('#logout').addEventListener('click', async () => {
  try {
    await request('/api/logout', { method: 'POST' });
    location.href = '/';
  } catch (error) { message(error.message); }
});

$('#chrome-form').addEventListener('submit', async event => {
  event.preventDefault();
  const status = $('#chrome-status');
  try {
    const saved = await request('/api/settings', { method: 'POST', body: JSON.stringify({ chromeAppId: $('#chrome-app-id').value }) });
    status.textContent = saved.chromeAppId ? 'Saved. PRs open in the Chrome app.' : 'Saved. PRs open in the default browser.';
  } catch (error) { status.textContent = error.message; }
});

request('/api/settings').then(saved => { $('#chrome-app-id').value = saved.chromeAppId; }).catch(() => {});

updateNotificationControl();
