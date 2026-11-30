# AudioNet Admin

Panel privado en español para **frankodev.online**. El sitio público **AudioNet.site** conserva el registro, las recargas y las transcripciones. El panel funciona con Netlify Functions y el mismo Supabase. Usa Stripe directamente para consultar suscripciones vinculadas. La API pública de AudioNet sigue usando su infraestructura actual para procesar audio.

## Qué incluye

| Perfil del equipo | Permisos |
| --- | --- |
| Propietario | Acceso administrativo completo, alta de usuarios y asignación de roles. El propietario inicial se crea desde el SQL Editor. |
| Administrador | Alta de clientes, consulta, edición del nombre, recuperación de contraseña, planes, créditos ilimitados, bloqueo, vínculo con Stripe y auditoría. |
| Soporte | Consulta de cuentas y pagos, edición de nombre y envío de recuperación a clientes. |
| Consulta | Lectura de cuentas, pagos, suscripciones e indicadores. |

Básico y Premium se guardan en la cuenta del cliente. El cambio de plan es administrativo y no crea un cobro, una suscripción o un beneficio de consumo. El interruptor **Créditos ilimitados** concede transcripciones sin descontar el saldo, conserva los minutos acumulados y registra el uso. Las reservas que ya existían conservan las condiciones con las que fueron creadas.

El historial de pagos muestra las recargas que el webhook de AudioNet ya acreditó. Separa producción y pruebas. El reporte suma importes brutos acreditados. Las solicitudes de reembolso de Square se gestionan desde **Soporte**. Aplica primero la migración `20261130010000_square_refund_tracking.sql` del repositorio AudioNet en el Supabase compartido. El reembolso se ejecuta desde Square y su confirmación se concilia mediante el webhook de AudioNet.

Las suscripciones se consultan en el Stripe de producción. Un administrador vincula el ID `cus_…` de la cuenta correcta en la ficha del usuario. Comprueba la identidad en Stripe antes de vincularlo. Checkout de recargas es de pago único y puede generar sesiones sin un cliente persistente. El panel muestra el estado y el catálogo de precios de las suscripciones que Stripe devuelve para el ID vinculado.

En la ficha puede editarse el nombre de `public.profiles` y consultarse el correo de Supabase Auth. El restablecimiento envía un enlace al correo registrado para que el titular elija su nueva contraseña. El correo de inicio de sesión se sigue gestionando en Supabase Auth.

## Preparar Supabase y el primer propietario

1. Usa una instancia de pruebas con el esquema de AudioNet. Verifica que tenga las migraciones existentes de Fase 3, saldos separados y Stripe producción si vas a consultar recargas reales. Aplica [supabase/admin.sql](supabase/admin.sql) una vez. El SQL está envuelto en una transacción.
2. Crea o elige en **Authentication → Users** una cuenta verificada para el equipo y copia su UUID. En SQL Editor, ejecuta lo siguiente con ese UUID. Usa una cuenta dedicada al panel para el propietario.

```sql
INSERT INTO public.audionet_staff (user_id, role)
VALUES ('UUID-DE-LA-CUENTA', 'owner');
```

3. Para exigir el bloqueo también en peticiones autenticadas del backend público, aplica el parche incluido desde la raíz del repositorio de AudioNet, después de la migración. El parche se basa en la versión de FastAPI incluida en AudioNet_API_Runpod. Si el bloque de autenticación cambió, integra la misma llamada en `get_current_user` antes de devolver la cuenta verificada. La migración ya protege la creación de transcripciones, incluso cuando las recargas están pausadas. Los trabajos enviados antes de bloquear una cuenta pueden terminar.

```bash
git apply --ignore-space-change /ruta/al/panel/integration/audio-net-blocked-accounts.patch
```

4. Para la recuperación, usa una pantalla existente que reciba el enlace de Supabase o copia `integration/frontend/src/app/reset-password/page.tsx` al proyecto público Next.js de AudioNet. Configura en el frontend público `NEXT_PUBLIC_SUPABASE_URL` y `NEXT_PUBLIC_SUPABASE_ANON_KEY`, ambos públicos. La página incluida usa el enlace de recuperación predeterminado de Supabase y redirige al enlace de login `/login` una vez actualizado el password. En **Authentication → URL Configuration**, autoriza la URL exacta de la página (por ejemplo, `https://audionet.site/reset-password`). Configura el correo saliente de Supabase y prueba el flujo real con una cuenta de pruebas.

## Alta de usuarios desde el panel

Aplica primero la migración de AudioNet `20261129120000_user_profiles.sql` si aún no está instalada. Luego ejecuta [la migración de alta de usuarios](supabase/migrations/20261129130000_admin_create_users.sql) en la misma base de datos que usa el panel. En una instalación existente, se aplica solo la migración nueva.

En **Usuarios → Nuevo usuario**, un administrador puede crear clientes y un propietario puede crear también cuentas de equipo. El operador verifica el correo antes de confirmarlo y elige una contraseña inicial. Se registran el perfil, las condiciones aplicables y la auditoría. El registro público de AudioNet sigue su flujo habitual.

## Seguridad y fotografía de usuarios

Después de la migración de alta, ejecuta [la migración de gestión de usuarios](supabase/migrations/20261129140000_admin_manage_users.sql). El propietario puede cambiar la contraseña de otras cuentas y eliminar su acceso mediante el borrado lógico de Supabase Auth. Los historiales de AudioNet se conservan. Las cuentas propietarias cambian su propia contraseña desde **Mi cuenta**, con la contraseña actual. Desde la ficha, los roles autorizados pueden guardar o quitar una fotografía.

## Arranque local

Requiere Node 22 o posterior. El panel no necesita paquetes npm de terceros. Copia `.env.example` a `.env` y completa los valores.

```bash
npm start
```

Abre `http://localhost:8888`. Usa una copia de la base de datos para las primeras pruebas. La sesión del panel usa una cookie HttpOnly del mismo sitio y solicita un nuevo inicio de sesión al expirar. El servidor verifica el rol en Supabase para cada petición.

## Netlify y dominio

1. Sube la carpeta como un repositorio privado e impórtalo como un sitio nuevo en Netlify. `netlify.toml` declara la carpeta pública y la función administrativa.
2. Agrega las variables con alcance para Functions. Usa un conjunto distinto de credenciales para las pruebas.

| Variable | Valor |
| --- | --- |
| `ADMIN_ORIGIN` | `https://frankodev.online`. Usa el dominio canónico exacto de la aplicación. |
| `SUPABASE_URL` | URL del proyecto Supabase de AudioNet. |
| `SUPABASE_ANON_KEY` | Clave pública `anon` de Supabase. |
| `SUPABASE_SERVICE_ROLE_KEY` | Clave privada JWT `service_role` del mismo proyecto. Solo se usa en el servidor. |
| `AUDIONET_RECOVERY_URL` | URL HTTPS de recuperación del sitio público, autorizada en Supabase. |
| `AUDIONET_STRIPE_READ_KEY` | Opcional. Clave restringida de Stripe producción, `rk_live_…`, con lectura de Customers y Subscriptions. |

3. Publica y configura **Domain management → Add a domain**. Usa los registros DNS que Netlify muestre para `frankodev.online` y espera el HTTPS. Si eliges `www.frankodev.online` como dominio principal, cambia `ADMIN_ORIGIN` a ese origen. Para pruebas con `*.netlify.app`, usa temporalmente el origen exacto de ese sitio y las credenciales del entorno de pruebas.
4. Verifica con cuentas de cada rol que los permisos coincidan. Prueba un cliente de muestra, un cambio de plan, un bloqueo reversible, un enlace de recuperación y una transcripción ilimitada. En producción, prueba la consulta de Stripe con una cuenta que ya tenga un ID de cliente y suscripción.

## Estructura

- `public/` contiene el frontend y el login.
- `server/` contiene los endpoints y el servidor local.
- `netlify/functions/` conecta los endpoints con Netlify.
- `supabase/` contiene la migración de administración.
- `integration/` contiene los cambios que se incorporan al sitio público.

### Bandeja de soporte

Aplica primero en el Supabase compartido la migración `20261129160000_support_threads.sql` del repositorio AudioNet. Después, en **Soporte**, los roles Propietario, Administrador y Soporte pueden abrir formularios, responder al cliente, ver los adjuntos y actualizar el estado. Las respuestas se muestran en **Mis solicitudes** del cliente.
