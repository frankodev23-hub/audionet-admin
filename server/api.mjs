const VALID_ID = /^[a-f\d]{8}-[a-f\d]{4}-[a-f\d]{4}-[a-f\d]{4}-[a-f\d]{12}$/i;
const COOKIE = 'an_admin';
const ALLOWED_ROLES = ['owner', 'admin', 'support', 'viewer'];

class ApiError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

function settings() {
  const env = process.env;
  if (!env.SUPABASE_URL || !env.SUPABASE_ANON_KEY || !env.SUPABASE_SERVICE_ROLE_KEY || !env.ADMIN_ORIGIN) {
    throw new ApiError(503, 'Configura la conexión de Supabase y el origen del panel.');
  }
  return {
    base: new URL(env.SUPABASE_URL).origin,
    origin: new URL(env.ADMIN_ORIGIN).origin,
    anon: env.SUPABASE_ANON_KEY,
    service: env.SUPABASE_SERVICE_ROLE_KEY,
    recovery: env.AUDIONET_RECOVERY_URL,
    stripe: env.AUDIONET_STRIPE_READ_KEY,
  };
}

function json(body, status = 200, headers = {}) {
  return Response.json(body, {
    status,
    headers: { 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', ...headers },
  });
}

function cookie(value, maxAge, config) {
  const secure = config.origin.startsWith('https://') ? '; Secure' : '';
  return { 'Set-Cookie': `${COOKIE}=${value}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${maxAge}${secure}` };
}

async function upstream(url, headers, body, method = body === undefined ? 'GET' : 'POST') {
  let response;
  try {
    response = await fetch(url, {
      method,
      headers: { ...headers, ...(body === undefined ? {} : { 'Content-Type': 'application/json' }) },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(8000),
      redirect: 'error',
    });
  } catch {
    throw new ApiError(502, 'El servicio de datos no está disponible.');
  }
  const content = await response.json().catch(() => null);
  return { response, content };
}

function authHeaders(key, bearer = key) {
  return { apikey: key, Authorization: `Bearer ${bearer}` };
}

async function rest(config, path, body) {
  const { response, content } = await upstream(config.base + '/rest/v1/' + path, authHeaders(config.service), body);
  if (response.ok) return content;
  if (content?.code === 'PGRST202' && path === 'rpc/an_admin_user_creation_ready') {
    throw new ApiError(503, 'Aplica la migración de creación de usuarios de AudioNet Admin.');
  }
  if (content?.message === 'Package changed') throw new ApiError(409, 'Otro cambio actualizó el paquete. Vuelve a cargar Recargas.');
  if (content?.code === '23503') throw new ApiError(400, 'La cuenta indicada no existe.');
  if (content?.message === 'Recovery cooldown') throw new ApiError(429, 'Espera un minuto antes de volver a enviar.');
  if (content?.code === '23505') throw new ApiError(409, 'El cliente de Stripe ya está vinculado a otra cuenta.');
  if (content?.code === '42501' && response.status === 403) throw new ApiError(403, 'Tu rol no permite esta operación.');
  if (content?.code === 'P0002') throw new ApiError(404, 'Usuario no encontrado.');
  console.error('Supabase REST failure', response.status, content?.code);
  throw new ApiError(502, 'Supabase rechazó la consulta. Revisa la configuración y las migraciones.');
}

function rpc(config, name, parameters = {}) {
  return rest(config, 'rpc/' + name, parameters);
}

async function identity(config, token) {
  if (!token || !/^[A-Za-z\d_.-]{20,3800}$/.test(token)) throw new ApiError(401, 'Inicia sesión en el panel.');
  const { response, content } = await upstream(config.base + '/auth/v1/user', authHeaders(config.anon, token));
  if (response.status === 401 || response.status === 403) throw new ApiError(401, 'La sesión venció. Vuelve a ingresar.');
  if (!response.ok || !VALID_ID.test(content?.id ?? '')) throw new ApiError(502, 'Supabase Auth no pudo verificar la sesión.');
  const [actor] = await rpc(config, 'an_admin_users', { p_search: '', p_offset: 0, p_target: content.id });
  if (!actor || !ALLOWED_ROLES.includes(actor.role) || actor.blocked) {
    throw new ApiError(403, 'Esta cuenta no tiene acceso administrativo.');
  }
  return { id: actor.id, email: actor.email, role: actor.role };
}

function select(table, query) {
  return table + '?' + new URLSearchParams(query);
}

function offset(url) {
  const value = Number(url.searchParams.get('offset') ?? 0);
  if (!Number.isSafeInteger(value) || value < 0 || value > 10000000) throw new ApiError(400, 'Página inválida.');
  return value;
}

function paginate(rows, start) {
  return { rows: rows.slice(0, 25), next: rows.length > 25 ? start + 25 : null };
}

async function readBody(request, limit = 8192) {
  if (request.headers.get('content-type')?.split(';')[0] !== 'application/json') throw new ApiError(415, 'Se requiere JSON.');
  if (Number(request.headers.get('content-length')) > limit) throw new ApiError(413, 'Solicitud demasiado grande.');
  const raw = await request.text();
  if (raw.length > limit) throw new ApiError(413, 'Solicitud demasiado grande.');
  let body;
  try { body = JSON.parse(raw); } catch { throw new ApiError(400, 'JSON inválido.'); }
  if (!body || typeof body !== 'object' || Array.isArray(body)) throw new ApiError(400, 'Datos inválidos.');
  return body;
}

async function stripe(config, path, query) {
  if (!/^rk_live_/.test(config.stripe ?? '')) throw new ApiError(503, 'Configura la clave restringida de lectura de Stripe.');
  const url = new URL('https://api.stripe.com/v1/' + path);
  url.search = new URLSearchParams(query);
  const { response, content } = await upstream(url, { Authorization: `Bearer ${config.stripe}` });
  if (response.status === 404) throw new ApiError(400, 'Stripe no encontró ese cliente en producción.');
  if (!response.ok) throw new ApiError(502, 'Stripe no pudo responder a la consulta.');
  return content;
}

async function change(config, actor, target, action, details) {
  return rpc(config, 'an_admin_change', { p_actor: actor.id, p_target: target, p_action: action, p_details: details });
}

async function rechargePackages(config, actor, request, url) {
  if (!['owner','admin'].includes(actor.role)) throw new ApiError(403, 'Tu rol no permite administrar recargas.');
  if (request.method === 'GET') {
    const start = offset(url);
    const rows = await rest(config, select('audionet_recharge_packages', {
      select: 'id,wallet,label,amount_cents,minutes,active,target_user_id,allow_while_paused,revision,updated_at',
      order: 'wallet.asc,amount_cents.asc,id.asc', limit: '26', offset: String(start),
    }));
    return json(paginate(rows, start));
  }
  if (request.method !== 'POST') throw new ApiError(405, 'Método no permitido.');
  const body = await readBody(request);
  const label = typeof body.label === 'string' ? body.label.trim() : '';
  if (!label || label.length > 80 || !['live','test'].includes(body.wallet)
    || !Number.isInteger(body.amount_cents) || body.amount_cents < 100 || body.amount_cents > 999999
    || !Number.isInteger(body.minutes) || body.minutes < 1 || body.minutes > 100000
    || typeof body.active !== 'boolean' || typeof body.allow_while_paused !== 'boolean'
    || (body.target_user_id !== null && !VALID_ID.test(body.target_user_id ?? ''))
    || (body.allow_while_paused && !body.target_user_id)
    || (body.id !== null && (!VALID_ID.test(body.id ?? '') || !Number.isInteger(body.revision)
      || body.revision < 1 || body.revision >= 2147483647))) {
    throw new ApiError(400, 'Revisa el nombre, el precio, los minutos y la cuenta de prueba.');
  }
  const id = await rpc(config, 'an_admin_save_recharge_package', {
    p_actor: actor.id, p_id: body.id, p_revision: body.id ? body.revision : null,
    p_details: { label, wallet: body.wallet, amount_cents: body.amount_cents,
      minutes: body.minutes, active: body.active, target_user_id: body.target_user_id,
      allow_while_paused: body.allow_while_paused },
  });
  return json({ id });
}

async function createUser(config, actor, body) {
  if (!['owner', 'admin'].includes(actor.role)) throw new ApiError(403, 'Tu rol no permite crear usuarios.');
  const full_name = typeof body.full_name === 'string' ? body.full_name.trim() : '';
  const email = typeof body.email === 'string' ? body.email.trim().toLowerCase() : '';
  const phone = typeof body.phone === 'string' ? body.phone.trim() : '';
  const address = typeof body.address === 'string' ? body.address.trim() : '';
  const { password, role, plan, unlimited, blocked, stripe_customer_id } = body;

  if (!full_name || full_name.length > 100 || email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)
    || typeof password !== 'string' || password.length < 12 || password.length > 72
    || new TextEncoder().encode(password).length > 72 || !password.trim() || body.verified !== true) {
    throw new ApiError(400, 'Revisa el nombre y el correo, confirma que lo verificaste y usa una contraseña de 12 a 72 bytes.');
  }
  if (address.length > 300 || phone.length > 40 || (phone && (!/^\+?[0-9(). -]+$/.test(phone) || !/[0-9]/.test(phone)))) {
    throw new ApiError(400, 'Revisa el teléfono y la dirección.');
  }
  if (![null, 'admin', 'support', 'viewer'].includes(role) || (role && actor.role !== 'owner')) {
    throw new ApiError(403, 'Solo el propietario puede asignar un rol administrativo.');
  }
  if (!['basic', 'premium'].includes(plan) || typeof unlimited !== 'boolean' || typeof blocked !== 'boolean'
    || (stripe_customer_id !== null && (typeof stripe_customer_id !== 'string' || !/^cus_[A-Za-z0-9]{1,80}$/.test(stripe_customer_id)))
    || (role && (plan !== 'basic' || unlimited || blocked || stripe_customer_id))) {
    throw new ApiError(400, 'Revisa el plan, las condiciones y el identificador de Stripe.');
  }
  if (!await rpc(config, 'an_admin_user_creation_ready')) {
    throw new ApiError(503, 'Aplica la migración de creación de usuarios de AudioNet Admin.');
  }
  if (stripe_customer_id) {
    const data = await stripe(config, 'customers/' + stripe_customer_id);
    if (data.deleted || data.livemode !== true) throw new ApiError(400, 'El cliente debe estar activo en Stripe producción.');
    const [existing] = await rest(config, select('audionet_customer_settings', {
      select: 'user_id', stripe_customer_id: 'eq.' + stripe_customer_id, limit: '1',
    }));
    if (existing) throw new ApiError(409, 'El cliente de Stripe ya está vinculado a otra cuenta.');
  }

  const { response, content } = await upstream(config.base + '/auth/v1/admin/users', authHeaders(config.service), {
    email, password, email_confirm: true,
    user_metadata: { full_name },
    app_metadata: { audionet_admin_provisioning: {
      actor: actor.id, full_name, phone, address, role, plan, unlimited, blocked, stripe_customer_id,
    } },
  });
  if (['email_exists', 'user_already_exists'].includes(content?.error_code ?? content?.code) || response.status === 409) {
    throw new ApiError(409, 'Ya existe una cuenta con ese correo.');
  }
  if (response.status === 429) throw new ApiError(429, 'Espera un momento antes de volver a intentar.');
  if (['weak_password', 'email_address_invalid', 'validation_failed'].includes(content?.error_code ?? content?.code)) {
    throw new ApiError(400, 'Supabase rechazó el correo o la contraseña. Revisa la política de contraseñas del proyecto.');
  }
  if (!response.ok || !VALID_ID.test(content?.id ?? '')) {
    throw new ApiError(502, 'No se pudo completar el alta. Busca el correo en Usuarios antes de reintentar.');
  }
  return json({ id: content.id }, 201);
}

function validPassword(password) {
  return typeof password === 'string' && password.trim() !== ''
    && new TextEncoder().encode(password).length <= 72;
}

function validateNewPassword(password) {
  if (!validPassword(password)) throw new ApiError(400, 'Escribe una contraseña nueva de hasta 72 bytes.');
}

function checkPasswordUpdate(result) {
  if (result.response.status === 429) throw new ApiError(429, 'Espera un momento y vuelve a intentar.');
  if (result.response.status === 400 || result.response.status === 422) {
    throw new ApiError(400, 'Supabase rechazó la contraseña. Revisa la política de contraseñas del proyecto.');
  }
  if (!result.response.ok) throw new ApiError(502, 'Supabase no pudo actualizar la contraseña.');
}

async function ownPassword(config, actor, body) {
  validateNewPassword(body.password);
  if (typeof body.current_password !== 'string' || !body.current_password || body.current_password.length > 1024) {
    throw new ApiError(400, 'Escribe tu contraseña actual.');
  }
  if (body.password === body.current_password) throw new ApiError(400, 'Elige una contraseña diferente a la actual.');
  const signIn = await upstream(config.base + '/auth/v1/token?grant_type=password',
    authHeaders(config.anon), { email: actor.email, password: body.current_password });
  if (signIn.response.status === 429) throw new ApiError(429, 'Demasiados intentos. Vuelve a intentar más tarde.');
  if (signIn.response.status >= 500) throw new ApiError(502, 'No se pudo verificar la contraseña actual.');
  if (!signIn.response.ok || signIn.content?.user?.id !== actor.id || typeof signIn.content.access_token !== 'string') {
    throw new ApiError(400, 'No se pudo verificar tu contraseña actual.');
  }
  const result = await upstream(config.base + '/auth/v1/user',
    authHeaders(config.anon, signIn.content.access_token), { password: body.password }, 'PUT');
  checkPasswordUpdate(result);
  return json({ ok: true }, 200, cookie('', 0, config));
}

async function sensitiveUserAction(config, actor, target, action, avatar = null) {
  await rpc(config, 'an_admin_sensitive_user_action', {
    p_actor: actor.id, p_target: target, p_action: action, p_avatar: avatar,
  });
}

async function changeUserPhoto(config, actor, target, value) {
  const prefix = 'data:image/jpeg;base64,';
  if (typeof value !== 'string' || (value && (
    !value.startsWith(prefix) || value.length > 174787 || !/^[A-Za-z0-9+/]+={0,2}$/.test(value.slice(prefix.length))
  ))) throw new ApiError(400, 'Selecciona una fotografía válida.');
  if (value) {
    const bytes = Buffer.from(value.slice(prefix.length), 'base64');
    if (bytes.length > 128 * 1024 || bytes.length < 5 || bytes[0] !== 255 || bytes[1] !== 216 || bytes[2] !== 255
      || bytes.at(-2) !== 255 || bytes.at(-1) !== 217) throw new ApiError(400, 'Selecciona una fotografía JPEG válida de hasta 128 KB.');
  }
  await sensitiveUserAction(config, actor, target, 'avatar', value);
  return json({ ok: true });
}

async function manageAuthUser(config, actor, target, body, remove = false) {
  if (actor.role !== 'owner' || actor.id === target) throw new ApiError(403, 'Solo el propietario puede gestionar esta cuenta.');
  if (!remove) validateNewPassword(body.password);
  await sensitiveUserAction(config, actor, target, remove ? 'user_delete_requested' : 'password_reset_requested');
  const result = await upstream(config.base + '/auth/v1/admin/users/' + target, authHeaders(config.service),
    remove ? { should_soft_delete: true } : { password: body.password }, remove ? 'DELETE' : 'PUT');
  if (remove) {
    if (!result.response.ok) throw new ApiError(502, 'Supabase no pudo eliminar la cuenta.');
  } else checkPasswordUpdate(result);
  return json({ ok: true });
}

async function update(config, actor, target, body) {
  if (actor.role === 'viewer') throw new ApiError(403, 'Tu rol es de solo lectura.');
  if (body.action === 'name' && typeof body.full_name === 'string' && body.full_name.trim().length <= 150) {
    await change(config, actor, target, 'name', { full_name: body.full_name.trim() || null });
  } else if (body.action === 'role' && [null, 'admin', 'support', 'viewer'].includes(body.role)) {
    await change(config, actor, target, 'role', { role: body.role });
  } else if (body.action === 'settings') {
    if (!['owner','admin'].includes(actor.role)) throw new ApiError(403, 'Tu rol no puede cambiar las condiciones del cliente.');
    const details = {};
    if (['basic','premium'].includes(body.plan)) details.plan = body.plan;
    for (const name of ['blocked', 'unlimited']) {
      if (typeof body[name] === 'boolean') details[name] = body[name];
    }
    if (Object.hasOwn(body, 'stripe_customer_id')) {
      const id = body.stripe_customer_id;
      if (id !== null && (typeof id !== 'string' || !/^cus_[A-Za-z0-9]{1,80}$/.test(id))) {
        throw new ApiError(400, 'Usa un identificador de cliente válido de Stripe.');
      }
      if (id) {
        const data = await stripe(config, 'customers/' + id);
        if (data.deleted || data.livemode !== true) throw new ApiError(400, 'El cliente debe estar activo en Stripe producción.');
      }
      details.stripe_customer_id = id;
    }
    if (!Object.keys(details).length) throw new ApiError(400, 'Indica qué deseas cambiar.');
    await change(config, actor, target, 'settings', details);
  } else if (body.action === 'recover') {
    let redirect;
    try { redirect = new URL(config.recovery); } catch { throw new ApiError(503, 'Configura la ruta pública de recuperación.'); }
    if (redirect.protocol !== 'https:') throw new ApiError(503, 'La ruta pública de recuperación debe usar HTTPS.');
    const [user] = await rpc(config, 'an_admin_users', { p_search: '', p_offset: 0, p_target: target });
    if (!user?.email || user.blocked) throw new ApiError(409, 'La cuenta debe estar activa y tener correo.');
    await change(config, actor, target, 'recovery_requested', {});
    const result = await upstream(
      config.base + '/auth/v1/recover?' + new URLSearchParams({ redirect_to: redirect.href }),
      authHeaders(config.anon), { email: user.email },
    );
    if (!result.response.ok) throw new ApiError(result.response.status === 429 ? 429 : 502, 'Supabase no aceptó el envío.');
    await change(config, actor, target, 'recovery_sent', {});
  } else {
    throw new ApiError(400, 'Operación inválida.');
  }
  return json({ ok: true });
}

const supportStatuses = ['open', 'in_progress', 'waiting_customer', 'resolved'];
const supportTicketColumns = 'receipt,claim_number,kind,email,status,created_at,updated_at,details';

async function supportTickets(config, actor, request, url, path) {
  if (!['owner', 'admin', 'support'].includes(actor.role)) {
    throw new ApiError(403, 'Tu rol no permite consultar solicitudes de soporte.');
  }
  if (path === 'support/unread' && request.method === 'GET') {
    return json(await rpc(config, 'an_support_unread', { p_user: actor.id, p_staff: true }));
  }
  const [, receipt, action, imageMessage] = /^support(?:\/([^/]+)(?:\/(read|images|reject-refund)(?:\/([^/]+))?)?)?$/.exec(path) ?? [];
  if (path !== 'support' && !VALID_ID.test(receipt ?? '')) throw new ApiError(404, 'Solicitud no encontrada.');
  if (action === 'images' && !VALID_ID.test(imageMessage ?? '')) throw new ApiError(404, 'Adjunto no encontrado.');
  if (action === 'reject-refund' && !imageMessage && request.method === 'POST') {
    if (!['owner', 'admin'].includes(actor.role)) throw new ApiError(403, 'Tu rol no permite rechazar reembolsos.');
    const changed = await rpc(config, 'an_staff_reject_square_refund', { p_actor: actor.id, p_receipt: receipt });
    if (!changed) throw new ApiError(409, 'Esta solicitud ya no se puede rechazar.');
    return json({ ok: true });
  }
  if (action === 'read' && !imageMessage && request.method === 'POST') {
    const { messages } = await readBody(request);
    if (!Array.isArray(messages) || messages.length > 25 || messages.some(message => typeof message !== 'string' || !VALID_ID.test(message))) {
      throw new ApiError(400, 'Identificadores de mensajes inválidos.');
    }
    await rpc(config, 'an_support_mark_read', {
      p_user: actor.id, p_staff: true, p_receipt: receipt, p_messages: messages,
    });
    return json({ ok: true });
  }
  if (action && !(action === 'images' && request.method === 'GET')) throw new ApiError(405, 'Método no permitido.');
  if (request.method === 'PATCH' && receipt && !imageMessage) {
    const body = await readBody(request, 20000);
    const message = typeof body.body === 'string' ? body.body.trim() : '';
    if (!supportStatuses.includes(body.status) || message.length > 4000) throw new ApiError(400, 'Revisa el mensaje y el estado.');
    const found = await rpc(config, 'an_staff_support_reply', {
      p_actor: actor.id, p_receipt: receipt, p_body: message, p_status: body.status,
    });
    if (!found) throw new ApiError(404, 'Solicitud no encontrada.');
    return json({ ok: true });
  }
  if (request.method !== 'GET') throw new ApiError(405, 'Método no permitido.');
  if (imageMessage) {
    const [row] = await rest(config, select('audionet_support_messages', {
      select: 'images', receipt: 'eq.' + receipt, id: 'eq.' + imageMessage, limit: '1',
    }));
    if (!row) throw new ApiError(404, 'Adjunto no encontrado.');
    return json(row);
  }
  const start = offset(url);
  if (receipt) {
    const [ticket] = await rest(config, select('audionet_support_requests', {
      select: supportTicketColumns, receipt: 'eq.' + receipt, limit: '1',
    }));
    if (!ticket) throw new ApiError(404, 'Solicitud no encontrada.');
    if (ticket.details?.refund_movement_id) {
      const [refund] = await rest(config, select('audionet_refund_requests', {
        select: 'status,held_seconds,refunded_cents', receipt: 'eq.' + receipt, limit: '1',
      }));
      ticket.refund = refund;
    }
    const messages = await rest(config, select('audionet_support_messages', {
      select: 'id,author,body,image_count,created_at', receipt: 'eq.' + receipt,
      order: 'created_at.desc,id.asc', limit: '26', offset: String(start),
    }));
    return json({ ticket, ...paginate(messages, start) });
  }
  const status = url.searchParams.get('status') ?? '';
  if (status && !supportStatuses.includes(status)) throw new ApiError(400, 'Estado inválido.');
  const rows = await rest(config, select('audionet_support_requests', {
    select: supportTicketColumns, order: 'updated_at.desc,receipt.asc', limit: '26', offset: String(start),
    ...(status ? { status: 'eq.' + status } : {}),
  }));
  return json(paginate(rows, start));
}

export async function handle(request) {
  try {
    const config = settings();
    const url = new URL(request.url);
    const path = url.pathname.replace(/^\/(?:api|\.netlify\/functions\/admin)(?:\/|$)/, '');
    if (!['GET','POST','PATCH','DELETE'].includes(request.method)) throw new ApiError(405, 'Método no permitido.');
    if (request.method !== 'GET' && request.headers.get('origin') !== config.origin) {
      throw new ApiError(403, 'Origen no autorizado.');
    }
    if (path === 'logout' && request.method === 'POST') return json({ ok: true }, 200, cookie('', 0, config));
    if (path === 'login' && request.method === 'POST') {
      const body = await readBody(request);
      if (typeof body.email !== 'string' || !body.email.includes('@') || body.email.length > 320
        || typeof body.password !== 'string' || !body.password || body.password.length > 1024) {
        throw new ApiError(400, 'Ingresa correo y contraseña.');
      }
      const { response, content } = await upstream(config.base + '/auth/v1/token?grant_type=password',
        authHeaders(config.anon), { email: body.email.trim(), password: body.password });
      if (response.status === 429) throw new ApiError(429, 'Demasiados intentos. Espera y vuelve a intentar.');
      if (!response.ok) throw new ApiError(response.status >= 500 ? 502 : 401, 'No se pudo iniciar sesión.');
      const actor = await identity(config, content.access_token);
      return json(actor, 200, cookie(content.access_token, Math.min(3600, Number(content.expires_in) || 3600), config));
    }

    const token = request.headers.get('cookie')?.split(';').map(item => item.trim())
      .find(item => item.startsWith(COOKIE + '='))?.slice(COOKIE.length + 1);
    const actor = await identity(config, token);
    if (path === 'users' && request.method === 'POST') return await createUser(config, actor, await readBody(request));
    if (path === 'account/password' && request.method === 'POST') return await ownPassword(config, actor, await readBody(request));
    if (path === 'support' || path.startsWith('support/')) return await supportTickets(config, actor, request, url, path);
    if (path === 'recharge-packages') return await rechargePackages(config, actor, request, url);
    const [, target, section] = /^users\/([^/]+)(?:\/(subscriptions|avatar|password))?$/.exec(path) ?? [];
    if (target && !VALID_ID.test(target)) throw new ApiError(400, 'Usuario inválido.');
    if (target && section === 'avatar' && request.method === 'PATCH') {
      if (!['owner', 'admin'].includes(actor.role)) throw new ApiError(403, 'Tu rol no permite modificar fotografías.');
      const body = await readBody(request, 175000);
      return await changeUserPhoto(config, actor, target, body.avatar);
    }
    if (target && section === 'password' && request.method === 'POST') {
      return await manageAuthUser(config, actor, target, await readBody(request));
    }
    if (target && !section && request.method === 'DELETE') return await manageAuthUser(config, actor, target, null, true);
    if (request.method === 'PATCH' && target && !section) return await update(config, actor, target, await readBody(request));
    if (request.method !== 'GET') throw new ApiError(405, 'Método no permitido.');
    if (path === 'session') return json(actor);
    if (path === 'report') return json(await rpc(config, 'an_admin_report'));
    if (path === 'users' || (target && !section)) {
      const start = target ? 0 : offset(url);
      const rows = await rpc(config, 'an_admin_users', {
        p_search: (url.searchParams.get('q') ?? '').trim().slice(0, 150), p_offset: start, p_target: target ?? null,
      });
      if (!target) return json(paginate(rows, start));
      if (!rows.length) throw new ApiError(404, 'Usuario no encontrado.');
      return json(rows[0]);
    }
    if (path === 'payments') {
      const start = offset(url);
      const user = url.searchParams.get('user');
      if (user && !VALID_ID.test(user)) throw new ApiError(400, 'Usuario inválido.');
      const wallet = url.searchParams.get('wallet') ?? 'live';
      if (!['live','test'].includes(wallet)) throw new ApiError(400, 'Saldo inválido.');
      const rows = await rest(config, select('credit_movements', {
        select: 'id,user_id,wallet,kind,reference,seconds,amount_cents,label,created_at',
        kind: `in.(stripe_${wallet},square_${wallet})`, wallet: `eq.${wallet}`, order: 'id.desc', limit: '26', offset: String(start),
        ...(user ? { user_id: 'eq.' + user } : {}),
      }));
      return json(paginate(rows, start));
    }
    if (path === 'audit' && ['owner','admin'].includes(actor.role)) {
      const start = offset(url);
      return json(paginate(await rest(config, select('audionet_admin_audit', {
        select: 'id,actor,target,action,details,created_at', order: 'id.desc', limit: '26', offset: String(start),
      })), start));
    }
    if (section === 'subscriptions') {
      const [user] = await rpc(config, 'an_admin_users', { p_search: '', p_offset: 0, p_target: target });
      if (!user) throw new ApiError(404, 'Usuario no encontrado.');
      if (!user.stripe_customer_id) return json({ rows: [], next: null, linked: false });
      const cursor = url.searchParams.get('after');
      if (cursor && !/^sub_[A-Za-z0-9]{1,80}$/.test(cursor)) throw new ApiError(400, 'Página inválida.');
      const rows = await stripe(config, 'subscriptions', {
        customer: user.stripe_customer_id, status: 'all', limit: '25', ...(cursor ? { starting_after: cursor } : {}),
      });
      return json({
        linked: true,
        rows: rows.data.map(row => ({
          id: row.id, status: row.status, created: row.created, cancel_at_period_end: row.cancel_at_period_end,
          items: row.items.data.map(item => ({
            price: item.price.id, label: item.price.nickname, amount: item.price.unit_amount,
            currency: item.price.currency, interval: item.price.recurring?.interval,
          })),
        })),
        next: rows.has_more ? rows.data.at(-1)?.id ?? null : null,
      });
    }
    throw new ApiError(404, 'Ruta no disponible.');
  } catch (error) {
    if (error instanceof ApiError) return json({ error: error.message }, error.status);
    console.error('Admin request failed', error.name);
    return json({ error: 'Ocurrió un error al procesar la solicitud.' }, 500);
  }
}
