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

function badge(label, tone = '') {
  return node('span', { class: 'pill ' + tone }, label);
}

function brand() {
  return node('div', { class: 'brand' }, node('span', { class: 'mark', 'aria-hidden': 'true' }, 'AN'), 'AudioNet Admin');
}

function heading(title, description) {
  return node('header', { class: 'heading' }, node('h1', {}, title), description ? node('p', {}, description) : null);
}

function date(value) {
  return value ? dates.format(new Date(value)) : '—';
}

function showMessage(element, message = '', error = false) {
  element.className = 'message' + (error ? ' error' : '');
  element.textContent = message;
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

function login(note = '') {
  revision++;
  actor = null;
  const feedback = node('div', { class: 'message', role: 'status' });
  showMessage(feedback, note, !!note);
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

const sections = { report: 'Resumen', users: 'Usuarios', payments: 'Pagos', packages: 'Recargas', audit: 'Auditoría' };

function shell() {
  const nav = node('nav', { 'aria-label': 'Secciones' }, Object.entries(sections)
    .filter(([key]) => !['audit','packages'].includes(key) || ['owner','admin'].includes(actor.role))
    .map(([key, label]) => button(label, () => navigate(key), '', { 'data-section': key })));
  view = node('section', { class: 'view' });
  globalMessage = node('div', { class: 'message', role: 'status' });
  app.replaceChildren(node('div', { class: 'shell' },
    node('aside', { class: 'sidebar' }, brand(), nav, button('Cerrar sesión', async () => {
      try { await api('logout', 'POST'); login(); }
      catch (error) { showMessage(globalMessage, error.message, true); }
    }, 'logout')),
    node('div', { class: 'content' }, node('header', { class: 'topline' },
      node('strong', {}, 'Frankodev.online'), node('span', {}, actor.email, ' · ', roles[actor.role])),
    globalMessage, view)));
}

async function navigate(page, params = {}, feedback = '') {
  if (!actor) return;
  current = page;
  const version = ++revision;
  for (const item of app.querySelectorAll('[data-section]')) {
    if (item.dataset.section === (page === 'user' ? 'users' : page)) item.setAttribute('aria-current', 'page');
    else item.removeAttribute('aria-current');
  }
  showMessage(globalMessage, feedback);
  view.setAttribute('aria-busy', 'true');
  view.replaceChildren(node('p', {}, 'Cargando…'));
  try {
    const content = await pages[page](params);
    if (version === revision) view.replaceChildren(...content);
  } catch (error) {
    if (version === revision) view.replaceChildren(heading(sections[page] ?? 'Cuenta'), node('div', {
      class: 'message error', role: 'alert',
    }, error.message), button('Reintentar', () => navigate(page, params)));
  } finally {
    if (version === revision) view.removeAttribute('aria-busy');
  }
}

function table(headers, rows, empty = 'Sin registros.') {
  if (!rows.length) return node('p', { class: 'notice' }, empty);
  return node('div', { class: 'table-wrap', tabindex: '0', role: 'region', 'aria-label': 'Tabla de resultados' },
    node('table', {}, node('thead', {}, node('tr', {}, headers.map(h => node('th', { scope: 'col' }, h)))),
      node('tbody', {}, rows.map(row => node('tr', {}, row.map(cell => node('td', {}, cell)))))));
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
    node('div', { class: 'cards' }, metrics.map(([label, value]) =>
      node('article', { class: 'card' }, node('span', {}, label), node('strong', {}, value)))),
    panel('Pagos acreditados', node('p', {}, 'El informe suma recargas reales acreditadas en AudioNet. Los importes son brutos y excluyen comisiones y ajustes por reembolso.'),
      node('div', {}, button('Ver historial de pagos', () => navigate('payments'))))];
}

async function usersPage({ offset = 0 }) {
  const result = await api('users?' + new URLSearchParams({ q: userSearch, offset }));
  const search = form([field('Nombre, correo o ID', 'q', {
    type: 'search', value: userSearch, maxlength: 150, placeholder: 'Buscar usuario', class: 'grow',
  })], 'Buscar', data => {
    userSearch = String(data.get('q')).trim();
    return navigate('users');
  }, 'toolbar');
  return [heading('Usuarios'), panel(null, search, table(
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

async function userPage({ id, after }) {
  const user = await api('users/' + id);
  const viewer = actor.role === 'viewer';
  const staff = !!user.role;
  const canEdit = !viewer && (!staff || (actor.role === 'owner' && user.role !== 'owner'));
  const canSettings = !staff && ['owner','admin'].includes(actor.role);
  const messages = node('div', { class: 'message', role: 'status' });
  const mutate = async (payload, success) => {
    try {
      await api('users/' + id, 'PATCH', payload);
      if (current === 'user' && messages.isConnected) await navigate('user', { id }, success);
    } catch (error) { showMessage(messages, error.message, true); }
  };
  const detail = panel('Perfil',
    node('p', {}, user.email ?? 'Sin correo'),
    node('span', { class: 'code' }, user.id),
    node('p', {}, 'Registro · ', date(user.created_at), ' / Último acceso · ', date(user.last_sign_in_at)),
    canEdit ? form([field('Nombre completo', 'full_name', { value: user.full_name ?? '', maxlength: 150 })],
      'Guardar nombre', data => mutate({ action: 'name', full_name: data.get('full_name') }, 'Nombre actualizado.')) : null,
    canEdit && user.email && !user.blocked ? node('div', {},
      button('Enviar enlace de recuperación', () => {
        if (confirm('¿Enviar un enlace de recuperación al correo de esta cuenta?')) {
          mutate({ action: 'recover' }, 'Supabase aceptó el envío del enlace.');
        }
      })) : null);
  const conditions = panel('Plan y créditos',
    node('div', {}, badge(user.plan === 'premium' ? 'Premium' : 'Básico'), ' ',
      badge(user.blocked ? 'Bloqueado' : 'Activo', user.blocked ? 'bad' : 'good')),
    node('p', {}, 'Saldo real · ', number.format(user.live_seconds / 60), ' min / Pruebas · ',
      number.format(user.test_seconds / 60), ' min'),
    user.unlimited ? node('p', {}, 'Créditos ilimitados activos.') : null,
    user.blocked && !user.panel_blocked ? node('p', {}, 'La cuenta tiene un bloqueo en Supabase Auth.') : null,
    canSettings ? form(customerSettings(user), 'Guardar condiciones', data => {
      const payload = { action: 'settings' };
      if (data.get('plan') !== user.plan) payload.plan = data.get('plan');
      for (const [key, original] of [['unlimited',user.unlimited],['blocked',user.panel_blocked]]) {
        if (data.has(key) !== original) payload[key] = data.has(key);
      }
      if (Object.keys(payload).length === 1) return;
      if (Object.hasOwn(payload,'blocked') && !confirm('¿Aplicar el cambio de bloqueo de esta cuenta?')) return;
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
    })], 'Guardar vínculo', data => {
      const stripeId = String(data.get('customer')).trim() || null;
      if (stripeId === user.stripe_customer_id) return;
      if (confirm('¿Actualizar el vínculo de Stripe para esta cuenta?')) {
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
      ], user.role ?? '')], 'Guardar rol', data => {
        const role = data.get('role') || null;
        if (role === user.role) return;
        if (confirm('¿Cambiar los permisos administrativos de esta cuenta?')) {
          return mutate({ action: 'role', role }, 'Rol actualizado.');
        }
      }) : null),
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
          button('Editar', () => navigate('packages', { offset, editing: row.id }), 'link'),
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
    recovery_requested: 'Recuperación solicitada', recovery_sent: 'Envío aceptado' };
  return [heading('Auditoría', 'Registro de cambios del equipo administrativo.'),
    panel(null, table(['Fecha', 'Acción', 'Operador', 'Registro', 'Cambio'], result.rows.map(row => [
      date(row.created_at), labels[row.action] ?? row.action,
      node('span', { class: 'code' }, row.actor),
      row.action === 'recharge_package' ? node('span', { class: 'code' }, row.target)
        : button(row.target, () => navigate('user', { id: row.target }), 'link code'),
      node('span', { class: 'code' }, JSON.stringify(row.details.change ?? {})),
    ])), pager(offset, result.next, value => navigate('audit', { offset: value })))];
}

const pages = { report: reportPage, users: usersPage, user: userPage, payments: paymentsPage, packages: packagesPage, audit: auditPage };
try {
  actor = await api('session');
  shell();
  navigate('report');
} catch (error) {
  login(error.message === 'Inicia sesión en el panel.' ? '' : error.message);
} finally {
  app.removeAttribute('aria-busy');
}
