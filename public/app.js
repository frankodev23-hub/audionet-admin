const app = document.querySelector('#app');
const roles = { owner: 'Propietario', admin: 'Administrador', support: 'Soporte', viewer: 'Consulta' };
const number = new Intl.NumberFormat('es', { maximumFractionDigits: 1 });
const dollars = new Intl.NumberFormat('es-US', { style: 'currency', currency: 'USD' });
const dates = new Intl.DateTimeFormat('es-US', { dateStyle: 'medium', timeStyle: 'short' });
let actor;
let view;
let revision = 0;
let current = 'report';
let globalMessage;
let userSearch = '';
let supportTimer;
let unreadSupport = new Map();
let unreadRevision = 0;
let unreadSupportUnavailable = false;

function node(tag, attributes = {}, ...children) {
  const element = document.createElement(tag);
  for (const [name, value] of Object.entries(attributes)) {
    if (name.startsWith('on')) element.addEventListener(name.slice(2), value);
    else if (value !== false && value != null) element.setAttribute(name, value === true ? '' : value);
  }
  element.append(...children.flat().filter(child => child != null));
  return element;
}

function button(label, callback, style = 'secondary-button', attrs = {}) {
  return node('button', { type: 'button', class: style, onclick: callback, ...attrs }, label);
}

const iconPaths = {
  wave: 'M3 10v4m4-8v12m5-16v20m5-16v12m4-8v4',
  report: 'M4 4v16h16M9 16v-4m5 4V8m5 8V5',
  users: 'M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2M13 7a4 4 0 1 1-8 0 4 4 0 0 1 8 0m9 14v-2a4 4 0 0 0-3-4m-2-12a4 4 0 0 1 0 8',
  payments: 'M3 6h18v12H3zm0 4h18m-14 4h4',
  packages: 'M12 3l9 5v8l-9 5-9-5V8zm0 18v-9m-9-4 9 4 9-4m-14-2 9 5',
  audit: 'M6 3h12v18H6zm3 5h6m-6 4h6m-6 4h4',
  logout: 'M10 3H5v18h5m3-9h8m-4-4 4 4-4 4',
  alert: 'M12 8v5m0 3h.01M22 12a10 10 0 1 1-20 0 10 10 0 0 1 20 0',
  check: 'm5 12 4 4L19 6',
  addUser: 'M15 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2M12.5 7a4 4 0 1 1-8 0 4 4 0 0 1 8 0M19 8v8m-4-4h8',
  close: 'm6 6 12 12M18 6 6 18',
  bell: 'M18 8a6 6 0 0 0-12 0c0 7-3 7-3 9h18c0-2-3-2-3-9m-8 12a2 2 0 0 0 4 0',
  support: 'M4 5h16v11H9l-5 4zm4 4h8m-8 3h5',
  account: 'M4 21v-2a4 4 0 0 1 4-4h8a4 4 0 0 1 4 4v2M16 7a4 4 0 1 1-8 0 4 4 0 0 1 8 0',
};

function icon(name) {
  const ns = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(ns, 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('class', 'icon');
  svg.setAttribute('aria-hidden', 'true');
  const path = document.createElementNS(ns, 'path');
  path.setAttribute('d', iconPaths[name]);
  svg.append(path);
  return svg;
}

function confirmAction({ title, description, action, danger = false }) {
  const previous = document.activeElement;
  const dialog = node('dialog', {
    class: 'confirm-dialog', 'aria-labelledby': 'confirm-title', 'aria-describedby': 'confirm-description',
  });
  dialog.append(
    node('header', { class: 'confirm-header' },
      node('span', { class: danger ? 'confirm-icon danger' : 'confirm-icon' }, icon('alert')),
      button(icon('close'), () => dialog.close('cancel'), 'icon-button', {
        'aria-label': 'Cerrar', 'data-tooltip': 'Cerrar',
      })),
    node('h2', { id: 'confirm-title' }, title),
    node('p', { id: 'confirm-description' }, description),
    node('form', { method: 'dialog', class: 'confirm-actions' },
      node('button', { class: 'secondary-button', value: 'cancel', autofocus: true }, 'Cancelar'),
      node('button', { class: danger ? 'danger-button' : 'primary', value: 'confirm' }, action)),
  );
  document.body.append(dialog);
  return new Promise(resolve => {
    dialog.addEventListener('close', () => {
      const confirmed = dialog.returnValue === 'confirm';
      dialog.remove();
      if (previous instanceof HTMLElement && previous.isConnected) previous.focus();
      resolve(confirmed);
    }, { once: true });
    dialog.showModal();
  });
}

let tooltipTimer;
let tooltip;
let tooltipTarget;

function hideTooltip() {
  clearTimeout(tooltipTimer);
  tooltip?.remove();
  tooltip = undefined;
  tooltipTarget = undefined;
}

function queueTooltip(target) {
  if (!target || target === tooltipTarget) return;
  hideTooltip();
  tooltipTarget = target;
  tooltipTimer = setTimeout(() => {
    if (!target.isConnected) return hideTooltip();
    const boundary = target.closest('dialog') ?? document.body;
    tooltip = node('span', { class: 'tooltip', 'aria-hidden': 'true' }, target.dataset.tooltip);
    boundary.append(tooltip);
    const anchor = target.getBoundingClientRect();
    const width = tooltip.offsetWidth;
    const left = Math.max(8, Math.min(innerWidth - width - 8, anchor.left + (anchor.width - width) / 2));
    const top = anchor.top - tooltip.offsetHeight - 8;
    tooltip.style.left = left + 'px';
    tooltip.style.top = (top >= 8 ? top : anchor.bottom + 8) + 'px';
  }, 300);
}

document.addEventListener('pointerover', event => {
  if (event.pointerType !== 'touch') queueTooltip(event.target.closest('[data-tooltip]'));
});
document.addEventListener('pointerout', event => {
  if (tooltipTarget?.contains(event.target) && !tooltipTarget.contains(event.relatedTarget)) hideTooltip();
});
document.addEventListener('focusin', event => {
  const target = event.target.closest('[data-tooltip]');
  if (target?.matches(':focus-visible')) queueTooltip(target);
});
document.addEventListener('focusout', hideTooltip);
document.addEventListener('keydown', event => { if (event.key === 'Escape') hideTooltip(); });
document.addEventListener('scroll', hideTooltip, true);
window.addEventListener('resize', hideTooltip);

function badge(label, tone = '') {
  return node('span', { class: 'pill ' + tone }, label);
}

function brand() {
  return node('div', { class: 'brand' }, node('span', { class: 'mark' }, icon('wave')), 'AudioNet Admin');
}

function heading(title, description) {
  return node('header', { class: 'heading' }, node('h1', {}, title), description ? node('p', {}, description) : null);
}

function date(value) {
  return value ? dates.format(new Date(value)) : '—';
}

function showMessage(element, message = '', error = false) {
  element.className = 'message' + (error ? ' error' : '');
  element.setAttribute('role', error ? 'alert' : 'status');
  element.replaceChildren(...(message ? [node('span', { class: 'message-content' }, icon(error ? 'alert' : 'check'), message)] : []));
}

async function api(path, method = 'GET', body) {
  const response = await fetch('/api/' + path, {
    method,
    headers: body === undefined ? {} : { 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const result = await response.json();
  if (response.status === 401 && actor) {
    actor = null;
    login('La sesión venció. Vuelve a ingresar.');
  }
  if (!response.ok) throw new Error(result.error ?? 'No se pudo completar la consulta.');
  return result;
}

function form(fields, label, handler, className = 'stack') {
  const submit = node('button', { class: 'primary', type: 'submit' }, label);
  const element = node('form', { class: className }, fields, submit);
  element.addEventListener('submit', async event => {
    event.preventDefault();
    submit.disabled = true;
    try { await handler(new FormData(element)); }
    finally { submit.disabled = false; }
  });
  return element;
}

function field(label, name, settings = {}) {
  return node('label', {}, label, node('input', { name, ...settings }));
}

function options(label, name, values, selected) {
  const select = node('select', { name }, values.map(([value, text]) =>
    node('option', { value, selected: value === selected }, text)));
  return node('label', {}, label, select);
}

function login(note = '', error = Boolean(note)) {
  clearInterval(supportTimer);
  document.removeEventListener('visibilitychange', refreshSupportUnread);
  unreadSupport.clear();
  unreadSupportUnavailable = false;
  unreadRevision++;
  revision++;
  actor = null;
  const feedback = node('div', { class: 'message', role: 'status' });
  showMessage(feedback, note, error);
  const loginForm = form([
    node('h2', {}, 'Iniciar sesión'),
    field('Correo electrónico', 'email', { type: 'email', autocomplete: 'username', required: true }),
    field('Contraseña', 'password', { type: 'password', autocomplete: 'current-password', required: true }),
    feedback,
  ], 'Entrar al panel', async data => {
    showMessage(feedback);
    try {
      actor = await api('login', 'POST', Object.fromEntries(data));
      userSearch = '';
      shell();
      navigate('report');
    } catch (error) { showMessage(feedback, error.message, true); }
  });
  app.replaceChildren(node('div', { class: 'login' },
    node('section', { class: 'login-intro' }, brand(), node('div', {},
      node('h1', {}, 'Panel de administración'), node('p', {}, 'Acceso para el equipo de AudioNet.'))),
    node('section', { class: 'login-form' }, loginForm)));
}

const sections = { report: 'Resumen', users: 'Usuarios', payments: 'Pagos', packages: 'Recargas', support: 'Soporte', audit: 'Auditoría' };

function updateSupportBadges() {
  const total = [...unreadSupport.values()].reduce((count, unread) => count + unread, 0);
  for (const label of app.querySelectorAll('[data-support-unread]')) {
    const receipt = label.dataset.supportUnread;
    const count = receipt ? unreadSupport.get(receipt) ?? 0 : total;
    const unavailable = !receipt && unreadSupportUnavailable;
    label.hidden = !count && !unavailable;
    label.textContent = unavailable ? '!' : count > 99 && !receipt ? '99+' : String(count);
    if (unavailable) label.setAttribute('aria-label', 'No se pudieron consultar los avisos de soporte');
    else label.removeAttribute('aria-label');
  }
  for (const notice of app.querySelectorAll('[data-support-unread-error]')) {
    notice.hidden = !unreadSupportUnavailable;
  }
  for (const notice of app.querySelectorAll('[data-support-new-replies]')) {
    notice.hidden = !unreadSupport.get(notice.dataset.supportNewReplies);
  }
}

async function refreshSupportUnread() {
  if (!actor || actor.role === 'viewer' || document.visibilityState === 'hidden') return;
  const version = ++unreadRevision;
  try {
    const rows = await api('support/unread');
    if (actor && version === unreadRevision) {
      unreadSupportUnavailable = false;
      unreadSupport = new Map(rows.map(row => [row.receipt, row.unread]));
      updateSupportBadges();
    }
  } catch {
    if (actor && version === unreadRevision) {
      unreadSupportUnavailable = true;
      updateSupportBadges();
    }
  }
}

function unreadBadge(receipt = '') {
  return node('span', { class: 'support-alert-count', 'data-support-unread': receipt, hidden: true, 'aria-live': 'polite' });
}

function shell() {
  const nav = node('nav', { 'aria-label': 'Secciones' }, Object.entries(sections)
    .filter(([key]) => !['audit','packages'].includes(key) || ['owner','admin'].includes(actor.role))
    .filter(([key]) => key !== 'support' || actor.role !== 'viewer')
    .map(([key, label]) => button([icon(key), node('span', {}, label), ...(key === 'support' ? [unreadBadge()] : [])],
      () => navigate(key), '', { 'data-section': key })));
  view = node('section', { class: 'view' });
  globalMessage = node('div', { class: 'message', role: 'status' });
  app.replaceChildren(node('div', { class: 'shell' },
    node('aside', { class: 'sidebar' }, brand(), nav, button([icon('logout'), node('span', { class: 'logout-label' }, 'Cerrar sesión')], async () => {
      try { await api('logout', 'POST'); login(); }
      catch (error) { showMessage(globalMessage, error.message, true); }
    }, 'logout', { 'aria-label': 'Cerrar sesión', 'data-tooltip': 'Salir del panel' })),
    node('div', { class: 'content' }, node('header', { class: 'topline' },
      node('span', { class: 'account-email' }, actor.email),
      actor.role !== 'viewer' ? button([icon('bell'), unreadBadge()], () => navigate('support'), 'account-button support-bell', {
        'aria-label': 'Notificaciones de soporte', 'data-tooltip': 'Notificaciones de soporte',
      }) : null,
      button([icon('account'), 'Mi cuenta'], () => navigate('account'), 'account-button', {
        'aria-label': 'Mi cuenta', 'data-tooltip': 'Mi cuenta', 'data-section': 'account',
      }), badge(roles[actor.role] ?? actor.role)),
    globalMessage, view)));
  clearInterval(supportTimer);
  if (actor.role !== 'viewer') {
    void refreshSupportUnread();
    supportTimer = setInterval(refreshSupportUnread, 20000);
    document.addEventListener('visibilitychange', refreshSupportUnread);
  }
}

async function navigate(page, params = {}, feedback = '') {
  if (!actor) return;
  hideTooltip();
  if (current !== page && matchMedia('(max-width: 760px)').matches) window.scrollTo(0, 0);
  current = page;
  const version = ++revision;
  for (const item of app.querySelectorAll('[data-section]')) {
    if (item.dataset.section === (['user', 'new-user'].includes(page) ? 'users' : page === 'support-ticket' ? 'support' : page)) item.setAttribute('aria-current', 'page');
    else item.removeAttribute('aria-current');
  }
  showMessage(globalMessage, feedback);
  view.setAttribute('aria-busy', 'true');
  view.replaceChildren(node('p', { class: 'view-loading', role: 'status' }, 'Cargando…'));
  try {
    const content = await pages[page](params);
    if (version === revision) {
      view.replaceChildren(node('div', { class: 'view-content' }, content));
      updateSupportBadges();
    }
  } catch (error) {
    if (version === revision) {
      const message = node('div');
      showMessage(message, error.message, true);
      view.replaceChildren(node('div', { class: 'view-content' }, heading(sections[page] ?? 'Cuenta'),
        message, node('div', {}, button('Reintentar', () => navigate(page, params)))));
    }
  } finally {
    if (version === revision) view.removeAttribute('aria-busy');
  }
}

function table(headers, rows, empty = 'Sin registros.') {
  if (!rows.length) return node('p', { class: 'notice' }, empty);
  return node('div', { class: 'table-wrap', tabindex: '0', role: 'region', 'aria-label': 'Tabla de resultados' },
    node('table', { role: 'table' },
      node('thead', { role: 'rowgroup' }, node('tr', { role: 'row' },
        headers.map(header => node('th', { scope: 'col', role: 'columnheader' }, header)))),
      node('tbody', { role: 'rowgroup' }, rows.map(row => node('tr', { role: 'row' }, row.map((cell, index) =>
        node('td', { role: 'cell' },
          node('span', { class: 'mobile-cell-label', 'aria-hidden': 'true' }, headers[index]),
          node('div', { class: 'cell-content' }, cell))))))));
}

function pager(offset, next, change) {
  if (!offset && next === null) return null;
  return node('div', { class: 'pager' },
    offset ? button('Anterior', () => change(Math.max(0, offset - 25))) : null,
    node('span', { class: 'muted' }, 'Página ' + (offset / 25 + 1)),
    next !== null ? button('Siguiente', () => change(next)) : null);
}

function panel(title, ...content) {
  return node('section', { class: 'panel' }, title ? node('h2', {}, title) : null, content.filter(Boolean));
}

async function reportPage() {
  const stats = await api('report');
  const metrics = [
    ['Usuarios registrados', number.format(stats.users)],
    ['Usuarios Premium', number.format(stats.premium)],
    ['Cuentas bloqueadas', number.format(stats.blocked)],
    ['Nuevos usuarios · 30 días', number.format(stats.new_users)],
    ['Recargas reales · 30 días', number.format(stats.payments)],
    ['Importe de recargas · 30 días', dollars.format(stats.gross_cents / 100)],
    ['Horas de audio · 30 días', number.format(stats.audio_seconds / 3600)],
  ];
  return [heading('Resumen', 'Usuarios, recargas y uso de AudioNet.'),
    node('div', { class: 'cards' }, metrics.map(([label, value], index) =>
      node('article', { class: 'card' }, node('span', { class: 'metric-icon' }, icon(['users', 'users', 'alert', 'users', 'payments', 'payments', 'wave'][index])),
        node('span', {}, label), node('strong', {}, value)))),
    panel('Pagos acreditados', node('p', {}, 'El informe suma recargas reales acreditadas en AudioNet. Los importes son brutos y excluyen comisiones y ajustes por reembolso.'),
      node('div', {}, button('Ver historial de pagos', () => navigate('payments'))))];
}

function newUserPage() {
  if (!['owner', 'admin'].includes(actor.role)) throw new Error('Tu rol no permite crear usuarios.');
  const feedback = node('div', { class: 'message', role: 'status' });
  const customerFields = node('fieldset', { class: 'create-fields' },
    node('legend', {}, 'Plan y créditos'),
    options('Plan', 'plan', [['basic', 'Básico'], ['premium', 'Premium']], 'basic'),
    field('Cliente de Stripe (opcional)', 'stripe_customer_id', { placeholder: 'cus_…', maxlength: 84 }),
    node('label', { class: 'check' }, node('input', { name: 'unlimited', type: 'checkbox' }), 'Créditos ilimitados'),
    node('label', { class: 'check' }, node('input', { name: 'blocked', type: 'checkbox' }), 'Crear cuenta bloqueada'),
  );
  const staffAccess = actor.role === 'owner' ? options('Acceso al panel', 'role', [
    ['', 'Cliente · sin acceso administrativo'], ['admin', 'Administrador'], ['support', 'Soporte'], ['viewer', 'Consulta'],
  ], '') : null;
  staffAccess?.querySelector('select').addEventListener('change', event => {
    customerFields.hidden = customerFields.disabled = Boolean(event.currentTarget.value);
  });

  const create = form([
    node('fieldset', { class: 'create-fields' },
      node('legend', {}, 'Perfil'),
      field('Nombre completo', 'full_name', { required: true, maxlength: 100, autocomplete: 'off' }),
      field('Correo electrónico', 'email', { type: 'email', required: true, maxlength: 254, autocomplete: 'off' }),
      field('Teléfono (opcional)', 'phone', { type: 'tel', maxlength: 40, autocomplete: 'off' }),
      field('Dirección (opcional)', 'address', { maxlength: 300, autocomplete: 'off' })),
    node('fieldset', { class: 'create-fields' },
      node('legend', {}, 'Acceso'),
      field('Contraseña inicial', 'password', { type: 'password', required: true, minlength: 12, maxlength: 72, autocomplete: 'new-password' }),
      staffAccess,
      node('p', { class: 'secondary' }, 'Usa al menos 12 caracteres. El alta no envía un correo con la contraseña.'),
      node('label', { class: 'check' }, node('input', { name: 'verified', type: 'checkbox', required: true }),
        'Confirmo que verifiqué esta dirección de correo.')),
    customerFields,
    feedback,
  ], 'Crear usuario', async data => {
    showMessage(feedback);
    const body = {
      full_name: data.get('full_name'), email: data.get('email'), password: data.get('password'),
      phone: data.get('phone'), address: data.get('address'), verified: data.has('verified'),
      role: data.get('role') || null, plan: data.get('plan') || 'basic',
      unlimited: data.has('unlimited'), blocked: data.has('blocked'),
      stripe_customer_id: String(data.get('stripe_customer_id') ?? '').trim() || null,
    };
    const confirmed = await confirmAction({
      title: 'Crear usuario',
      description: body.role ? 'Se creará una cuenta con el rol ' + roles[body.role] + '.' :
        'Se creará la cuenta de AudioNet para ' + body.email + '.',
      action: 'Crear cuenta',
    });
    if (!confirmed || !create.isConnected) return;
    try {
      const { id } = await api('users', 'POST', body);
      create.reset();
      if (create.isConnected) await navigate('user', { id }, 'Usuario creado correctamente.');
    } catch (error) { showMessage(feedback, error.message, true); }
  });

  return [
    button('Volver a usuarios', () => navigate('users'), 'link back'),
    heading('Nuevo usuario'),
    panel(null, create),
  ];
}

async function usersPage({ offset = 0 }) {
  const result = await api('users?' + new URLSearchParams({ q: userSearch, offset }));
  const search = form([field('Nombre, correo o ID', 'q', {
    type: 'search', value: userSearch, maxlength: 150, placeholder: 'Buscar usuario', class: 'grow',
  })], 'Buscar', data => {
    userSearch = String(data.get('q')).trim();
    return navigate('users');
  }, 'toolbar');
  return [node('div', { class: 'view-heading-actions' }, heading('Usuarios'),
    ['owner', 'admin'].includes(actor.role) ? button([icon('addUser'), 'Nuevo usuario'], () => navigate('new-user'), 'primary') : null),
    panel(null, search, table(
    ['Cuenta', 'Plan', 'Estado', 'Saldo real', 'Acceso al panel', 'Registro'],
    result.rows.map(user => [
      node('div', {}, button(user.full_name || user.email || user.id, () => navigate('user', { id: user.id }), 'link'),
        node('small', {}, user.email ?? 'Sin correo')),
      badge(user.plan === 'premium' ? 'Premium' : 'Básico'),
      badge(user.blocked ? 'Bloqueado' : 'Activo', user.blocked ? 'bad' : 'good'),
      user.unlimited ? 'Ilimitado' : number.format(user.live_seconds / 60) + ' min',
      roles[user.role] ?? 'Cliente', date(user.created_at),
    ]), 'No hay usuarios que coincidan con la búsqueda.'),
  pager(offset, result.next, value => navigate('users', { offset: value })))];
}

function paymentTable(rows, showUser = true) {
  const headers = ['Fecha', 'Importe', 'Minutos', 'Proveedor', 'Referencia'];
  if (showUser) headers.splice(1, 0, 'Usuario');
  return table(headers, rows.map(row => {
    const values = [date(row.created_at), dollars.format(row.amount_cents / 100),
      number.format(row.seconds / 60), row.kind.startsWith('square_') ? 'Square' : 'Stripe', node('span', { class: 'code' }, row.reference)];
    if (showUser) values.splice(1, 0, button(row.user_id, () => navigate('user', { id: row.user_id }), 'link code'));
    return values;
  }), 'Sin pagos acreditados en este entorno.');
}

async function paymentsPage({ offset = 0, wallet = 'live', id }) {
  const query = new URLSearchParams({ offset, wallet, ...(id ? { user: id } : {}) });
  const result = await api('payments?' + query);
  return [heading('Pagos', id ? 'Recargas acreditadas para esta cuenta.' : 'Recargas acreditadas por proveedor.'),
    id ? button('Volver a la cuenta', () => navigate('user', { id }), 'link back') : null,
    panel(null, form([options('Entorno', 'wallet', [['live','Producción'],['test','Pruebas']], wallet)],
      'Aplicar', data => navigate('payments', { wallet: data.get('wallet'), id }), 'toolbar'),
    paymentTable(result.rows, !id), pager(offset, result.next, value => navigate('payments', { wallet, id, offset: value })))
  ].filter(Boolean);
}

function customerSettings(user) {
  return [
    options('Plan', 'plan', [['basic','Básico'],['premium','Premium']], user.plan),
    node('label', { class: 'check' }, node('input', { name: 'unlimited', type: 'checkbox', checked: user.unlimited }), 'Créditos ilimitados'),
    node('label', { class: 'check' }, node('input', { name: 'blocked', type: 'checkbox', checked: user.panel_blocked }), 'Bloquear acceso a AudioNet'),
  ];
}

function passwordForm(save, own = false) {
  const feedback = node('div', { class: 'message', role: 'status' });
  const passwordFields = form([
    own ? field('Contraseña actual', 'current_password', { type: 'password', required: true, maxlength: 1024, autocomplete: 'current-password' }) : null,
    field('Nueva contraseña', 'password', { type: 'password', required: true, maxlength: 72, autocomplete: 'new-password' }),
    field('Repetir nueva contraseña', 'verify', { type: 'password', required: true, maxlength: 72, autocomplete: 'new-password' }),
    feedback,
  ], 'Guardar contraseña', async data => {
    showMessage(feedback);
    const password = data.get('password');
    if (password !== data.get('verify')) {
      showMessage(feedback, 'Las contraseñas nuevas no coinciden.', true);
      return;
    }
    if (!own && !await confirmAction({
      title: 'Cambiar contraseña',
      description: 'La contraseña anterior de esta cuenta dejará de funcionar.',
      action: 'Cambiar contraseña',
    })) return;
    if (!passwordFields.isConnected) return;
    try {
      await save(password, data.get('current_password'));
      passwordFields.reset();
    } catch (error) { showMessage(feedback, error.message, true); }
  });
  return passwordFields;
}

function accountPage() {
  return [
    heading('Mi cuenta'),
    panel('Cambiar mi contraseña', node('p', {}, actor.email),
      passwordForm(async (password, current_password) => {
        await api('account/password', 'POST', { password, current_password });
        login('Contraseña actualizada. Inicia sesión con la nueva contraseña.', false);
      }, true)),
  ];
}

async function preparePhoto(file) {
  if (!file || !['image/jpeg', 'image/png', 'image/webp'].includes(file.type) || file.size > 8 * 1024 * 1024) {
    throw new Error('Elige una fotografía JPG, PNG o WebP de hasta 8 MB.');
  }
  const image = await createImageBitmap(file);
  try {
    const scale = Math.min(1, 256 / Math.max(image.width, image.height));
    const canvas = node('canvas', {
      width: Math.max(1, Math.round(image.width * scale)),
      height: Math.max(1, Math.round(image.height * scale)),
    });
    const context = canvas.getContext('2d');
    context.fillStyle = '#fff';
    context.fillRect(0, 0, canvas.width, canvas.height);
    context.drawImage(image, 0, 0, canvas.width, canvas.height);
    return canvas.toDataURL('image/jpeg', .82);
  } finally { image.close(); }
}

function userPhoto(user, editable, refresh) {
  const picture = user.avatar?.startsWith('data:image/jpeg;base64,')
    ? node('img', { class: 'user-avatar', src: user.avatar, alt: 'Fotografía de perfil' })
    : node('span', { class: 'user-avatar avatar-placeholder', 'aria-hidden': 'true' }, icon('account'));
  if (!editable) return picture;
  const feedback = node('div', { class: 'message', role: 'status' });
  const savePhoto = async avatar => {
    await api('users/' + user.id + '/avatar', 'PATCH', { avatar });
    if (feedback.isConnected) await refresh('Fotografía actualizada.');
  };
  return node('div', { class: 'profile-photo' }, picture, form([
    field('Cambiar fotografía', 'photo', { type: 'file', accept: 'image/jpeg,image/png,image/webp', required: true }),
    feedback,
  ], 'Guardar fotografía', async data => {
    try { await savePhoto(await preparePhoto(data.get('photo'))); }
    catch (error) { showMessage(feedback, error.message, true); }
  }), user.avatar ? node('div', {}, button('Quitar fotografía', async event => {
    const trigger = event.currentTarget;
    if (!await confirmAction({ title: 'Quitar fotografía', description: 'Se quitará la fotografía del perfil.', action: 'Quitar fotografía' })
      || !trigger.isConnected) return;
    trigger.disabled = true;
    try { await savePhoto(''); }
    catch (error) { showMessage(feedback, error.message, true); }
    finally { trigger.disabled = false; }
  }, 'secondary-button')) : null);
}

async function userPage({ id, after }) {
  const user = await api('users/' + id);
  const viewer = actor.role === 'viewer';
  const staff = !!user.role;
  const canEdit = !viewer && (!staff || (actor.role === 'owner' && user.role !== 'owner'));
  const canSettings = !staff && ['owner','admin'].includes(actor.role);
  const canManageAuth = actor.role === 'owner' && id !== actor.id && user.role !== 'owner';
  const canPhoto = ['owner', 'admin'].includes(actor.role) && canEdit;
  const messages = node('div', { class: 'message', role: 'status' });
  const mutate = async (payload, success) => {
    try {
      await api('users/' + id, 'PATCH', payload);
      if (current === 'user' && messages.isConnected) await navigate('user', { id }, success);
    } catch (error) { showMessage(messages, error.message, true); }
  };
  const detail = panel('Perfil',
    userPhoto(user, canPhoto, message => navigate('user', { id }, message)),
    node('p', {}, user.email ?? 'Sin correo'),
    node('span', { class: 'code' }, user.id),
    node('p', {}, 'Registro · ', date(user.created_at), ' / Último acceso · ', date(user.last_sign_in_at)),
    canEdit ? form([field('Nombre completo', 'full_name', { value: user.full_name ?? '', maxlength: 150 })],
      'Guardar nombre', data => mutate({ action: 'name', full_name: data.get('full_name') }, 'Nombre actualizado.')) : null,
    canEdit && user.email && !user.blocked ? node('div', {},
      button('Enviar enlace de recuperación', async event => {
        const trigger = event.currentTarget;
        const confirmed = await confirmAction({
          title: 'Enviar enlace de recuperación',
          description: 'Se enviará un enlace de recuperación al correo de esta cuenta.',
          action: 'Enviar enlace',
        });
        if (!confirmed || !trigger.isConnected) return;
        trigger.disabled = true;
        try { await mutate({ action: 'recover' }, 'Supabase aceptó el envío del enlace.'); }
        finally { trigger.disabled = false; }
      }, 'secondary-button', { 'data-tooltip': 'Enviar un enlace para restablecer la contraseña' })) : null);
  const conditions = panel('Plan y créditos',
    node('div', {}, badge(user.plan === 'premium' ? 'Premium' : 'Básico'), ' ',
      badge(user.blocked ? 'Bloqueado' : 'Activo', user.blocked ? 'bad' : 'good')),
    node('p', {}, 'Saldo real · ', number.format(user.live_seconds / 60), ' min / Pruebas · ',
      number.format(user.test_seconds / 60), ' min'),
    user.unlimited ? node('p', {}, 'Créditos ilimitados activos.') : null,
    user.blocked && !user.panel_blocked ? node('p', {}, 'La cuenta tiene un bloqueo en Supabase Auth.') : null,
    canSettings ? form(customerSettings(user), 'Guardar condiciones', async data => {
      const payload = { action: 'settings' };
      if (data.get('plan') !== user.plan) payload.plan = data.get('plan');
      for (const [key, original] of [['unlimited',user.unlimited],['blocked',user.panel_blocked]]) {
        if (data.has(key) !== original) payload[key] = data.has(key);
      }
      if (Object.keys(payload).length === 1) return;
      if (Object.hasOwn(payload, 'blocked') && !await confirmAction({
        title: payload.blocked ? 'Bloquear cuenta' : 'Desbloquear cuenta',
        description: payload.blocked ? 'Esta cuenta perderá el acceso a AudioNet.' : 'Se quitará el bloqueo aplicado desde este panel.',
        action: payload.blocked ? 'Bloquear cuenta' : 'Desbloquear cuenta',
        danger: payload.blocked,
      })) return;
      if (!messages.isConnected) return;
      return mutate(payload, 'Condiciones actualizadas.');
    }) : null);
  let subscriptionContent;
  try {
    const query = after ? '?' + new URLSearchParams({ after }) : '';
    const subscriptions = await api('users/' + id + '/subscriptions' + query);
    subscriptionContent = subscriptions.linked ? [
      table(['Suscripción', 'Estado', 'Precios', 'Alta'], subscriptions.rows.map(row => [
        node('span', { class: 'code' }, row.id),
        row.status + (row.cancel_at_period_end ? ' · cancelación programada' : ''),
        row.items.map(item => item.label || item.price).join(', '),
        date(row.created * 1000),
      ]), 'Stripe no devolvió suscripciones para este cliente.'),
      node('div', { class: 'pager' },
        after ? button('Primera página', () => navigate('user', { id })) : null,
        subscriptions.next ? button('Siguiente', () => navigate('user', { id, after: subscriptions.next })) : null),
    ] : [node('p', {}, 'La cuenta todavía no tiene un cliente de Stripe vinculado.')];
  } catch (error) { subscriptionContent = [node('p', { class: 'notice' }, error.message)]; }

  const billing = panel('Suscripciones de Stripe', ...subscriptionContent,
    canSettings ? form([field('ID de cliente de Stripe', 'customer', {
      value: user.stripe_customer_id ?? '', placeholder: 'cus_…', maxlength: 84,
    })], 'Guardar vínculo', async data => {
      const stripeId = String(data.get('customer')).trim() || null;
      if (stripeId === user.stripe_customer_id) return;
      if (await confirmAction({
        title: 'Actualizar vínculo de Stripe',
        description: stripeId ? 'La cuenta quedará asociada al cliente de Stripe indicado.' : 'Se quitará el vínculo de Stripe de esta cuenta.',
        action: stripeId ? 'Actualizar vínculo' : 'Quitar vínculo',
        danger: !stripeId,
      }) && messages.isConnected) {
        return mutate({ action: 'settings', stripe_customer_id: stripeId }, 'Vínculo actualizado.');
      }
    }) : null);
  return [
    button('Volver a usuarios', () => navigate('users'), 'link back'),
    heading(user.full_name || user.email || 'Cuenta de AudioNet'),
    messages, node('div', { class: 'grid' }, detail, conditions),
    panel('Acceso al panel', node('p', {}, roles[user.role] ?? 'Sin acceso administrativo'),
      actor.role === 'owner' && user.role !== 'owner' ? form([options('Rol', 'role', [
        ['','Sin acceso'], ['admin','Administrador'], ['support','Soporte'], ['viewer','Consulta'],
      ], user.role ?? '')], 'Guardar rol', async data => {
        const role = data.get('role') || null;
        if (role === user.role) return;
        if (await confirmAction({
          title: 'Cambiar permisos administrativos',
          description: role ? 'El nuevo rol será ' + roles[role] + '.' : 'Esta cuenta perderá su acceso al panel administrativo.',
          action: 'Guardar rol',
          danger: !role,
        }) && messages.isConnected) {
          return mutate({ action: 'role', role }, 'Rol actualizado.');
        }
      }) : null),
    canManageAuth ? panel('Seguridad de la cuenta',
      passwordForm(async password => {
        await api('users/' + id + '/password', 'POST', { password });
        if (messages.isConnected) await navigate('user', { id }, 'Contraseña actualizada.');
      }),
      node('div', { class: 'danger-zone' },
        node('p', {}, 'Eliminar la cuenta impide el acceso y conserva el historial de AudioNet.'),
        button('Eliminar usuario', async event => {
          const trigger = event.currentTarget;
          const confirmed = await confirmAction({
            title: 'Eliminar usuario',
            description: 'Se eliminará de forma irreversible el acceso de ' + (user.email || user.id) + '. El historial de AudioNet se conservará.',
            action: 'Eliminar usuario',
            danger: true,
          });
          if (!confirmed || !trigger.isConnected) return;
          trigger.disabled = true;
          try {
            await api('users/' + id, 'DELETE');
            if (messages.isConnected) await navigate('users', {}, 'Usuario eliminado.');
          } catch (error) { showMessage(messages, error.message, true); }
          finally { trigger.disabled = false; }
        }, 'danger-button'))) : null,
    panel('Pagos', node('div', {}, button('Ver recargas de esta cuenta', () => navigate('payments', { id })))),
    billing,
  ];
}

function packageForm(row, offset) {
  const feedback = node('p', { class: 'message', role: 'status' });
  return form([
    field('Nombre', 'label', { required: true, maxlength: 80, value: row?.label ?? '' }),
    options('Entorno', 'wallet', [['live', 'Producción'], ['test', 'Pruebas']], row?.wallet ?? 'live'),
    field('Precio en USD', 'price', {
      required: true, inputmode: 'decimal', placeholder: '1.00',
      value: row ? (row.amount_cents / 100).toFixed(2) : '',
    }),
    field('Minutos', 'minutes', { type: 'number', min: 1, max: 100000, step: 1, required: true, value: row?.minutes ?? '' }),
    field('UUID de la cuenta (opcional)', 'target', { maxlength: 36, value: row?.target_user_id ?? '' }),
    node('label', { class: 'check' }, node('input', { name: 'active', type: 'checkbox', checked: row?.active }), 'Paquete activo'),
    node('label', { class: 'check' }, node('input', { name: 'during_pause', type: 'checkbox', checked: row?.allow_while_paused }),
      'Permitir durante la pausa a la cuenta indicada'),
    feedback,
  ], 'Guardar paquete', async data => {
    const price = String(data.get('price')).trim().replace(',', '.');
    if (!/^\d{1,4}(?:\.\d{1,2})?$/.test(price)) {
      showMessage(feedback, 'Usa un precio entre $1.00 y $9,999.99 con hasta dos decimales.', true);
      return;
    }
    const [whole, fraction = ''] = price.split('.');
    const payload = {
      id: row?.id ?? null,
      revision: row?.revision ?? null,
      label: data.get('label'),
      wallet: data.get('wallet'),
      amount_cents: Number(whole) * 100 + Number(fraction.padEnd(2, '0')),
      minutes: Number(data.get('minutes')),
      active: data.has('active'),
      target_user_id: String(data.get('target')).trim() || null,
      allow_while_paused: data.has('during_pause'),
    };
    try {
      await api('recharge-packages', 'POST', payload);
      if (current === 'packages' && feedback.isConnected) {
        await navigate('packages', { offset }, 'Paquete guardado.');
      }
    } catch (error) {
      showMessage(feedback, error.message, true);
    }
  });
}

async function packagesPage({ offset = 0, editing = null, create = false }) {
  const result = await api('recharge-packages?' + new URLSearchParams({ offset }));
  const selected = result.rows.find(row => row.id === editing);
  const showForm = create || selected;
  return [
    heading('Recargas', 'Configura los paquetes de Square que se venden en Mi cuenta.'),
    panel(null,
      node('div', {}, button('Agregar paquete', () => navigate('packages', { offset, create: true }), 'primary')),
      table(['Paquete', 'Precio', 'Minutos', 'Entorno', 'Disponibilidad', 'Cuenta', 'Acción'],
        result.rows.map(row => [
          row.label, dollars.format(row.amount_cents / 100), number.format(row.minutes),
          row.wallet === 'live' ? 'Producción' : 'Pruebas',
          badge(row.active ? 'Activo' : 'Inactivo', row.active ? 'good' : ''),
          row.target_user_id ? node('span', { class: 'code' },
            row.target_user_id, row.allow_while_paused ? node('small', {}, 'Disponible durante la pausa') : null) : 'Todas',
          button('Editar', () => navigate('packages', { offset, editing: row.id }), 'link', { 'data-tooltip': 'Editar ' + row.label }),
        ]), 'Aún no hay paquetes.'),
      pager(offset, result.next, value => navigate('packages', { offset: value }))),
    ...(showForm ? [panel(create ? 'Agregar paquete' : 'Editar ' + selected.label,
      packageForm(selected, offset),
      node('div', {}, button('Cancelar', () => navigate('packages', { offset }))))] : []),
  ];
}

async function auditPage({ offset = 0 }) {
  const result = await api('audit?' + new URLSearchParams({ offset }));
  const labels = { role: 'Rol', name: 'Nombre', settings: 'Condiciones del cliente', recharge_package: 'Paquete de recarga',
    user_created: 'Usuario creado', avatar: 'Fotografía de perfil', password_reset_requested: 'Cambio de contraseña solicitado', user_delete_requested: 'Eliminación de usuario solicitada', recovery_requested: 'Recuperación solicitada', recovery_sent: 'Envío aceptado' };
  return [heading('Auditoría', 'Registro de cambios del equipo administrativo.'),
    panel(null, table(['Fecha', 'Acción', 'Operador', 'Registro', 'Cambio'], result.rows.map(row => [
      date(row.created_at), labels[row.action] ?? row.action,
      node('span', { class: 'code' }, row.actor),
      row.action === 'recharge_package' ? node('span', { class: 'code' }, row.target)
        : button(row.target, () => navigate('user', { id: row.target }), 'link code'),
      node('span', { class: 'code' }, JSON.stringify(row.details.change ?? {})),
    ])), pager(offset, result.next, value => navigate('audit', { offset: value })))];
}

const supportStates = {
  open: 'Abierta', in_progress: 'En revisión', waiting_customer: 'Esperando al cliente', resolved: 'Resuelta',
};
const supportKinds = { support: 'Consulta', claim: 'Reclamo', complaint: 'Queja' };

async function supportPage({ offset = 0, status = '' }) {
  const result = await api('support?' + new URLSearchParams({ offset, status }));
  return [
    heading('Soporte', 'Revisa los formularios, responde y actualiza su estado.'),
    node('div', { hidden: true, 'data-support-unread-error': '', role: 'status' },
      node('p', { class: 'notice' }, 'No se pudieron consultar los avisos de soporte.'),
      button('Reintentar avisos', refreshSupportUnread)),
    panel(null, form([options('Estado', 'status', [['', 'Todos'], ...Object.entries(supportStates)], status)],
      'Aplicar', data => navigate('support', { status: data.get('status') }), 'toolbar'),
    table(['Solicitud', 'Tipo', 'Correo', 'Estado', 'Última actividad'], result.rows.map(ticket => [
      node('div', { class: 'ticket-subject' },
        button(ticket.details.subject || ticket.receipt, () => navigate('support-ticket', { receipt: ticket.receipt, status }), 'link'),
        unreadBadge(ticket.receipt)),
      supportKinds[ticket.kind],
      ticket.email,
      badge(supportStates[ticket.status], ticket.status === 'resolved' ? 'good' : ''),
      date(ticket.updated_at),
    ]), 'No hay solicitudes para este estado.'), pager(offset, result.next, value => navigate('support', { offset: value, status }))),
  ];
}

function supportMessage(receipt, message) {
  const attachments = node('div', { class: 'ticket-images' });
  const feedback = node('div', { class: 'message', role: 'status' });
  const staff = message.author === 'support';
  return node('article', { class: 'ticket-message ' + (staff ? 'ticket-staff' : 'ticket-customer') },
    node('header', { class: 'ticket-message-header' },
      node('strong', {}, icon(staff ? 'support' : 'account'), staff ? 'AudioNet' : 'Cliente'),
      node('time', { datetime: message.created_at, class: 'secondary' }, date(message.created_at))),
    message.body ? node('p', {}, message.body) : null,
    message.image_count ? node('div', {}, button('Ver imágenes (' + message.image_count + ')', async event => {
      const trigger = event.currentTarget;
      trigger.disabled = true;
      try {
        const result = await api('support/' + receipt + '/images/' + message.id);
        attachments.replaceChildren(...result.images.map((image, index) =>
          node('a', { href: 'data:image/jpeg;base64,' + image, download: 'AudioNet-' + message.id + '-' + (index + 1) + '.jpg' },
            node('img', { alt: 'Descargar imagen ' + (index + 1), src: 'data:image/jpeg;base64,' + image }))));
        trigger.remove();
      } catch (error) {
        showMessage(feedback, error.message, true);
        trigger.disabled = false;
      }
    })) : null,
    attachments, feedback);
}

async function supportTicketPage({ receipt, status = '', offset = 0 }) {
  const { ticket, rows, next } = await api('support/' + receipt + '?' + new URLSearchParams({ offset }));
  const feedback = node('div', { class: 'message', role: 'status' });
  const details = ticket.details;
  const optional = [['Nombre', details.name], ['Teléfono', details.phone], ['Importe', details.amount], ['Solución solicitada', details.request]];
  const thread = panel('Conversación',
    node('div', { class: 'ticket-new-replies', hidden: true, 'data-support-new-replies': receipt },
      node('p', { role: 'status' }, 'Hay mensajes nuevos del cliente.'),
      button('Ver mensajes recientes', () => navigate('support-ticket', { receipt, status }))),
    ...(rows.length ? [...rows].reverse().map(message => supportMessage(receipt, message)) : [node('p', { class: 'notice' }, 'Aún no hay respuestas.')]),
    pager(offset, next, value => navigate('support-ticket', { receipt, status, offset: value })));
  const read = rows.filter(message => message.author === 'customer').map(message => message.id);
  requestAnimationFrame(async () => {
    if (!thread.isConnected || document.visibilityState !== 'visible') return;
    try {
      await api('support/' + receipt + '/read', 'POST', { messages: read });
      await refreshSupportUnread();
    } catch {
      // Leave the notification unread when recording the view fails.
    }
  });
  return [
    button('Volver a soporte', () => navigate('support', { status }), 'link back'),
    heading(details.subject || receipt),
    panel('Formulario original',
      node('p', {}, supportKinds[ticket.kind], ' · ', ticket.email, ' · ', date(ticket.created_at)),
      node('p', { class: 'code' }, receipt),
      ticket.claim_number ? node('p', {}, 'Hoja de reclamación ', String(ticket.claim_number)) : null,
      node('p', { class: 'ticket-body' }, details.description || 'Sin descripción.'),
      ...optional.filter(([, value]) => value).map(([label,value]) => node('p', { class: 'ticket-body' }, label + ' · ', value))),
    ticket.refund ? panel('Reembolso de Square',
      node('p', {}, ({ requested: 'Solicitado', in_review: 'En revisión', pending: 'Pendiente en Square',
        completed: 'Reembolsado', partial: 'Reembolso parcial', failed: 'Fallido', rejected: 'Rechazado' })[ticket.refund.status]),
      node('p', {}, 'Importe confirmado por Square: USD ' + (ticket.refund.refunded_cents / 100).toFixed(2)),
      ['owner','admin'].includes(actor.role) && ['requested','in_review'].includes(ticket.refund.status)
        ? button('Rechazar y liberar minutos', async () => {
          if (!window.confirm('¿Rechazar la solicitud y devolver los minutos retenidos?')) return;
          try {
            await api('support/' + receipt + '/reject-refund', 'POST');
            await navigate('support-ticket', { receipt, status }, 'Solicitud rechazada.');
          } catch (error) { showMessage(feedback, error.message, true); }
        }) : null) : null,
    thread,
    panel('Responder o cambiar estado', form([
      options('Estado de la solicitud', 'status', Object.entries(supportStates), ticket.status),
      node('label', {}, 'Respuesta visible para el cliente', node('textarea', {name: 'body', rows: 5, maxlength: 4000})),
      feedback,
    ], 'Guardar', async data => {
      const body = String(data.get('body') || '').trim();
      const newStatus = data.get('status');
      if (!body && newStatus === ticket.status) {
        showMessage(feedback, 'Escribe una respuesta o cambia el estado.', true);
        return;
      }
      try {
        await api('support/' + receipt, 'PATCH', { body, status: newStatus });
        if (feedback.isConnected) await navigate('support-ticket', { receipt, status }, 'Solicitud actualizada.');
      } catch (error) { showMessage(feedback, error.message, true); }
    })),
  ];
}

const pages = { report: reportPage, account: accountPage, users: usersPage, 'new-user': newUserPage, user: userPage, payments: paymentsPage, packages: packagesPage, audit: auditPage, support: supportPage, 'support-ticket': supportTicketPage };
try {
  actor = await api('session');
  shell();
  navigate('report');
} catch (error) {
  login(error.message === 'Inicia sesión en el panel.' ? '' : error.message);
} finally {
  app.removeAttribute('aria-busy');
}
