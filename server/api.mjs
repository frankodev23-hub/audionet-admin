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

async function readBody(request) {
  if (request.headers.get('content-type')?.split(';')[0] !== 'application/json') throw new ApiError(415, 'Se requiere JSON.');
  if (Number(request.headers.get('content-length')) > 8192) throw new ApiError(413, 'Solicitud demasiado grande.');
  const raw = await request.text();
  if (raw.length > 8192) throw new ApiError(413, 'Solicitud demasiado grande.');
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

export async function handle(request) {
  try {
    const config = settings();
    const url = new URL(request.url);
    const path = url.pathname.replace(/^\/(?:api|\.netlify\/functions\/admin)(?:\/|$)/, '');
    if (!['GET','POST','PATCH'].includes(request.method)) throw new ApiError(405, 'Método no permitido.');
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
    if (path === 'recharge-packages') return await rechargePackages(config, actor, request, url);
    const [, target, section] = /^users\/([^/]+)(?:\/(subscriptions))?$/.exec(path) ?? [];
    if (target && !VALID_ID.test(target)) throw new ApiError(400, 'Usuario inválido.');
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
