try {
  const theme = localStorage.getItem('canon_vault_theme_v1');
  if (['ember', 'midnight', 'evergreen'].includes(theme)) document.documentElement.dataset.theme = theme;
} catch {
  // The default theme still loads before the stylesheet if storage is blocked.
}

if (location.protocol === 'file:') {
  document.addEventListener('DOMContentLoaded', () => {
    document.getElementById('load-title').textContent = 'Open Canon Vault over HTTP';
    document.getElementById('load-message').textContent = 'In the extracted repository folder, run npm run preview and open the address it prints. On a static host, open the deployed site URL.';
  });
}
