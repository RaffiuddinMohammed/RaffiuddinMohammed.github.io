// Phone menu: the burger in the bottom bar opens a sheet. <dialog> gives us the focus trap and Esc to close.
(() => {
  const sheet = document.getElementById('menu-sheet');
  const open = document.querySelector('[data-menu-open]');
  if (!sheet || !open) return;
  if (!sheet.showModal) { open.hidden = true; return; } // very old browsers: the footer has the same links
  open.addEventListener('click', () => sheet.showModal());
  // Tapping the backdrop, the X or any item closes it. Capture phase, so the sheet is gone before
  // "Email me" opens its own pop-up and that pop-up keeps the focus.
  sheet.addEventListener('click', (e) => { if (e.target === sheet || e.target.closest('a, button')) sheet.close(); }, true);
  matchMedia('(min-width: 641px)').addEventListener('change', (m) => { if (m.matches && sheet.open) sheet.close(); });
})();
