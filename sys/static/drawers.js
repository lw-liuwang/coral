(() => {
  const root = document.documentElement;
  root.dataset.coralClient = 'loading';
  const clientFailed = () => {
    if (root.dataset.coralClient !== 'ready') root.dataset.coralClient = 'failed';
  };
  addEventListener('error', event => {
    const target = event.target;
    if (target instanceof HTMLScriptElement && target.src.endsWith('/static/client.js')
      || event instanceof ErrorEvent && event.filename.endsWith('/static/client.js')) clientFailed();
  }, true);
  addEventListener('unhandledrejection', clientFailed);
  const prefix = 'coral:drawer:v2:';
  const attribute = name => 'data-' + name + '-drawer';
  for (const name of ['folders', 'notes', 'chapters']) {
    let closed = false;
    try { closed = localStorage.getItem(prefix + name) === 'closed'; }
    catch { /* The default layout works when browser storage is unavailable. */ }
    root.setAttribute(attribute(name), closed ? 'closed' : 'open');
  }
  window.coralDrawers = {
    isClosed(name) {
      return root.getAttribute(attribute(name)) === 'closed';
    },
    setClosed(name, closed) {
      root.setAttribute(attribute(name), closed ? 'closed' : 'open');
      try { localStorage.setItem(prefix + name, closed ? 'closed' : 'open'); }
      catch { /* A storage failure cannot prevent opening or closing a panel. */ }
    },
  };
})();
