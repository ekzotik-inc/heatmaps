// Apply the saved choice before first paint, including pages opened in a new tab.
(() => {
  const key = 'hm_theme';
  const root = document.documentElement;
  const apply = value => {
    root.dataset.theme = value === 'light' ? 'light' : 'dark';
    document.querySelectorAll('hm-theme').forEach(el => el.render());
  };
  try { apply(localStorage.getItem(key)); } catch { apply('dark'); }
  window.addEventListener('storage', e => { if (e.key === key || !e.key) apply(e.newValue); });
  customElements.define('hm-theme', class extends HTMLElement {
    connectedCallback() {
      this.innerHTML = '<button type="button" class="theme-button"><svg aria-hidden="true" viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"></svg><span></span></button>';
      this.firstChild.onclick = () => {
        apply(root.dataset.theme === 'dark' ? 'light' : 'dark');
        try { localStorage.setItem(key, root.dataset.theme); } catch { /* Session only. */ }
      };
      this.render();
    }
    render() {
      const dark = root.dataset.theme === 'dark';
      const btn = this.firstChild;
      btn.title = dark ? 'Включить светлую тему' : 'Включить тёмную тему';
      btn.setAttribute('aria-label', btn.title);
      btn.lastChild.textContent = dark ? 'Светлая тема' : 'Тёмная тема';
      btn.firstChild.innerHTML = dark
        ? '<circle cx="12" cy="12" r="4"/><path d="M12 2v2m0 16v2M2 12h2m16 0h2M5 5l1.4 1.4m11.2 11.2L19 19M5 19l1.4-1.4M17.6 6.4L19 5"/>'
        : '<path d="M20.5 14A9 9 0 0 1 10 3.5 9 9 0 1 0 20.5 14Z"/>';
    }
  });
})();
