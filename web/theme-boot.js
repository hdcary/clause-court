'use strict';

(() => {
  const KEY = 'clause-court-theme';
  const CHOICES = ['light', 'dark', 'system'];
  const media = window.matchMedia('(prefers-color-scheme: dark)');
  let choice = 'system';

  try {
    const saved = window.localStorage.getItem(KEY);
    if (CHOICES.includes(saved)) choice = saved;
  } catch (error) {
    /* localStorage may be unavailable in private contexts */
  }

  const resolve = () => (choice === 'system' ? (media.matches ? 'dark' : 'light') : choice);

  function apply() {
    const resolved = resolve();
    const root = document.documentElement;
    root.dataset.theme = resolved;
    root.dataset.themeChoice = choice;
    root.style.colorScheme = resolved;
    root.style.backgroundColor = resolved === 'dark' ? '#06080c' : '#f4efe5';
    window.dispatchEvent(new CustomEvent('clause-theme-change', { detail: { choice, resolved } }));
  }

  function setChoice(next) {
    if (!CHOICES.includes(next)) return;
    choice = next;
    try {
      window.localStorage.setItem(KEY, next);
    } catch (error) {
      /* keep the in-memory preference when storage is unavailable */
    }
    apply();
  }

  const onSystemChange = () => {
    if (choice === 'system') apply();
  };

  const syncSystem = () => {
    if (choice === 'system' && resolve() !== document.documentElement.dataset.theme) apply();
  };

  if (media.addEventListener) media.addEventListener('change', onSystemChange);
  else if (media.addListener) media.addListener(onSystemChange);

  document.addEventListener('visibilitychange', syncSystem);
  window.addEventListener('focus', syncSystem);
  window.setInterval(syncSystem, 1000);

  apply();

  window.ClauseCourtTheme = {
    get choice() {
      return choice;
    },
    get resolved() {
      return resolve();
    },
    setChoice,
  };
})();
