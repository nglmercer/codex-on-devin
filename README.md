# Codex on Devin

Ejecuta **Codex CLI en la máquina de tu sesión de Devin** con tu cuenta de
ChatGPT. Configuras la cuenta una vez; las sesiones nuevas recuperan las
credenciales actualizadas automáticamente.

Proyecto independiente. No está creado ni respaldado por OpenAI o Cognition.

## Qué incluye

- Plugin de Devin con cinco herramientas MCP: estado de autenticación, iniciar,
  consultar, continuar y cancelar tareas.
- Uso del CLI oficial sin modificar, fijado a `@openai/codex@0.177.1`.
- Almacén privado de credenciales cifradas con AES-256-GCM y almacenamiento
  persistente; sincroniza las renovaciones realizadas por Codex.
- Exclusión por cuenta para evitar carreras entre tokens de distintas máquinas.
- Sandbox `workspace-write` o `read-only`, límites de tiempo y cancelación del
  grupo de procesos. No cambia silenciosamente a facturación por API.
- Docker Compose, pruebas y workflow de GitHub Actions.

No sustituye el modelo principal del chat de Devin. Devin delega tareas a Codex
en su misma máquina y recibe el resultado.

El uso diario ya está cubierto por la regla always-on. Se incluyen dos skills
para operaciones específicas:

| Skill | Propósito |
| --- | --- |
| `codex-on-devin-smoke` | Validar instalación, smoke, continuación, cancelación y reutilización del login; solicita autorización antes de consumir la suscripción real |
| `codex-vault-operator` | Guiar setup, backup, rotación, recuperación y reconexión; exige confirmar que el worker anterior está detenido antes de recuperar un lease |

Ambas se encuentran en `skills/` y se distribuyen dentro del plugin. No añaden
preaprobaciones de herramientas ni convierten una actualización en autorización
para ejecutar pruebas con tu cuenta real.

## Inicio automático

En Desktop, el instalador prepara el almacenamiento y el MCP; solo necesitas
completar el login oficial si todavía no guardaste tu cuenta:

```bash
npm run onboard -- --local --project /ruta/al/proyecto
```

Reutiliza una instalación existente con `--dir /ruta/privada/del/vault`. El
worker puede volver a arrancar ese vault al abrir otra sesión. No se han cambiado
las credenciales ni los procesos reales de tu instalación durante el desarrollo.

Para Cloud se incluye una distribución preconfigurable con **identidad OIDC de
Devin**, sin pedir al usuario que copie tokens del vault. El agente presenta el
login de Codex una vez y las VMs siguientes reutilizan la cuenta. El operador
debe desplegar el backend HTTPS y preparar el blueprint previamente; ese servicio
todavía no está desplegado ni validado con dos VMs reales.

Consulta [instalación automática y Cloud](docs/hybrid-onboarding.md) para el flujo
completo y sus comprobaciones pendientes. Los pasos manuales de abajo sirven
para operar el servicio o conectar entornos que no dispongan de OIDC.

## Configuración manual del operador

Necesitas Node.js 22+, acceso de tu cuenta a Codex y un equipo persistente para
el almacén: tu servidor o PC accesible desde Devin. Las máquinas efímeras de
Devin no son el lugar para alojar ese almacén.

### 1. Preparar el almacén privado

En el equipo de confianza donde guardarás la configuración:

```bash
npm run configure -- --url https://codex-vault.tudominio.com
```

Se crean `vault.env` y `worker.env`, con permisos privados. El comando no imprime
claves y se niega a sobrescribir archivos existentes. No necesitas instalar
dependencias npm para ejecutar el proyecto.

En el servidor persistente, conserva `vault.env` junto al proyecto y ejecuta:

```bash
docker compose --env-file vault.env up -d --build
```

El puerto queda publicado únicamente en `127.0.0.1:8787`. Configura un proxy
HTTPS en ese servidor; tienes un ejemplo para Caddy en `Caddyfile.example`.
Sustituye el dominio del ejemplo por el mismo de la configuración. El DNS y el
certificado deben funcionar antes del siguiente paso. No publiques el puerto
8787 directamente en Internet.

### 2. Autorizar tu cuenta una vez

En tu equipo de confianza, con Node.js 22+ y el archivo `vault.env` privado:

```bash
node --env-file=vault.env bin/setup.mjs
```

El comando inicia el flujo oficial de dispositivo de Codex. Abre el enlace en
tu navegador y autoriza **tu cuenta**. Si OpenAI lo requiere, habilita primero
el inicio por código de dispositivo en los ajustes de seguridad de ChatGPT.
El login temporal se elimina después de guardar la cuenta en el almacén.

Si ya autorizaste un perfil de Codex y prefieres importarlo explícitamente:

```bash
node --env-file=vault.env bin/setup.mjs --auth-file /ruta/privada/auth.json
```

El proyecto nunca busca ni importa por su cuenta tus credenciales personales.
No pegues `auth.json`, claves ni tokens en el chat.

### 3. Instalar en Devin

1. Abre **Customize → Plugins → Add plugin → Upload .zip** y selecciona el
   paquete de este proyecto. También puedes instalar desde tu repositorio una
   vez publicado, indicando su raíz como directorio del plugin.
2. En la conexión personal del plugin, guarda **solo** `CODEX_VAULT_URL` y
   `CODEX_VAULT_TOKEN`, usando los valores de tu `worker.env`.
3. Abre una sesión nueva de Devin. Pídele que use `codex_auth_status` y luego
   delegue una tarea con `codex_start`.

No copies `VAULT_ADMIN_TOKEN` ni `VAULT_ENCRYPTION_KEY` a Devin. Guarda el plugin
y su conexión en el ámbito personal cuando uses tu propia suscripción.

Para Devin CLI en un checkout local:

```bash
devin plugins install --local .
```

Las credenciales configuradas en Devin Cloud no se transfieren necesariamente
a tu CLI. Para probar directamente el MCP en local:

```bash
node --env-file=worker.env server/server.mjs
```

### Conexión en Devin Desktop

La prueba real de v0.1.0 confirmó que una sesión nueva del CLI carga el plugin al heredar
los valores de `worker.env`. Un proceso de Desktop que ya estaba iniciado no
recibió esas variables automáticamente. Si aparece `CONFIG` al llamar a
`codex_auth_status`, completa la conexión del plugin y abre una sesión nueva.

El nuevo configurador conserva los otros servidores y escribe solo rutas:

```bash
npm run desktop:configure -- --project /ruta/al/proyecto --worker-env /ruta/privada/worker.env
```

Si existe una entrada diferente del mismo servidor, revisarla y pasar `--replace`
para actualizar únicamente esa entrada. El arranque automático del vault se
prepara con `onboard --local`; este configurador independiente conecta uno que
ya está disponible. La entrada tiene esta forma:

```json
{
  "mcpServers": {
    "codex-on-devin": {
      "command": "/ruta/absoluta/a/node",
      "args": [
        "/ruta/al/proyecto/bin/worker.mjs",
        "--env",
        "/ruta/privada/worker.env"
      ]
    }
  }
}
```

El wrapper selecciona el archivo explícitamente, aunque Desktop haya heredado
variables antiguas. No depende de la prioridad de `node --env-file`. En la prueba de Devin,
esa entrada sustituyó la del plugin sin duplicarla. El JSON no necesita contener
el token. Mantén el archivo como configuración local y fuera de Git. Esta opción
prueba el MCP de proyecto; la conexión nativa del plugin es una comprobación
separada. El almacén de loopback usado con Desktop no es accesible desde una VM
de Devin Cloud.

## Uso

Ejemplo de argumentos para `codex_start`:

```json
{
  "cwd": "/home/devin/project",
  "prompt": "Corrige el error de validación y ejecuta las pruebas pertinentes",
  "sandbox": "workspace-write",
  "timeout_seconds": 1800,
  "wait_seconds": 10
}
```

| Herramienta | Argumentos principales | Resultado |
| --- | --- | --- |
| `codex_auth_status` | Ninguno | Cuenta configurada, ocupación y necesidad de recuperación; sin tokens |
| `codex_start` | `cwd`, `prompt`, opcional `model` | `job_id`, estado y resultado disponible |
| `codex_get` | `job_id`, opcional `wait_seconds` | Progreso o resultado final |
| `codex_resume` | `job_id`, `prompt`, opcional `model` | Nueva tarea en el mismo hilo, directorio y sandbox |
| `codex_cancel` | `job_id` | Cancelación y sincronización final de credenciales |

Cada llamada espera como máximo 45 segundos; las tareas largas continúan en
segundo plano y se consultan con `codex_get`. Un código de salida cero sin un
evento de turno completado **no** se considera éxito.

`model` es opcional: usa un identificador disponible para la cuenta autorizada.
El plugin no fija una lista de modelos ni presupone acceso ilimitado, incluso
si tu cuenta recibe beneficios de Codex for OSS.

## Cómo conserva el login

Cada tarea adquiere un bloqueo exclusivo de la cuenta, recupera el `auth.json`
actual y lo escribe con permisos `0600` en un directorio dedicado de la máquina
de Devin. El CLI oficial renueva los tokens. El worker guarda periódicamente
esas renovaciones y hace una sincronización final antes de liberar la cuenta.
Antes de liberar la cuenta mueve el último caché a una copia privada de
recuperación y la elimina cuando la sincronización tuvo éxito.

Las sesiones siguientes usan el último estado guardado. No hay que hacer login
en cada sesión. La revocación de la autorización, cambios de cuenta o la pérdida
de una renovación durante un fallo brusco pueden exigir reconectar la cuenta.

La comparación con secretos, snapshots y `${PLUGIN_DATA}` de Devin está en
[docs/devin-cloud-persistence.md](docs/devin-cloud-persistence.md). No se ha
verificado aún un backend nativo equivalente con escritura personal y control
de concurrencia entre VMs; el vault es la implementación usada por este plugin.

**Esta primera versión ejecuta una tarea a la vez por cuenta**, aunque tengas
varias sesiones de Devin abiertas. La segunda recibe `BUSY` y debe reintentar.
Las tareas de cuentas distintas necesitan almacenes separados.

Los hilos y cambios de código permanecen en la máquina de cada sesión. La
autenticación se comparte; el historial de una tarea no se migra a otra VM.

## Desconexiones y recuperación

Si el worker no puede renovar su bloqueo, detiene Codex. Si una máquina
desaparece, el almacén mantiene la cuenta bloqueada: no entrega automáticamente
un token potencialmente antiguo a otra máquina.

1. Confirma que el proceso y la máquina anteriores ya no pueden seguir usando
   la cuenta. No recuperes el bloqueo mientras ese worker pueda estar activo.
2. Si falló la sincronización final y conservas la VM, guarda su copia privada
   `~/.codex-on-devin/codex/recovery/<lease-id>.json` mediante un canal seguro.
   Si el fallo ocurrió antes de crearla, revisa el `auth.json` del mismo directorio.
   No la pongas en
   un repositorio ni en el chat.
3. En el equipo de confianza, libera el bloqueo:

   ```bash
   node --env-file=vault.env bin/setup.mjs --recover --confirm-worker-stopped
   ```

4. Si rescataste un caché más reciente, impórtalo con `--replace --auth-file`.
   Si ya no tienes un token válido, reconecta mediante el flujo de dispositivo:

   ```bash
   node --env-file=vault.env bin/setup.mjs --replace
   ```

Un cierre abrupto del propio almacén puede dejar `writer.lock`. Detén todas sus
instancias antes de eliminar **solo** ese archivo del volumen. No borres el
archivo cifrado ni cambies la clave de cifrado para recuperarlo. Las instrucciones
de operación y el modelo de confianza están en [docs/architecture.md](docs/architecture.md).

## Opciones del worker

| Variable | Uso |
| --- | --- |
| `CODEX_VAULT_URL` | Origen HTTPS del almacén; HTTP solo para loopback en pruebas locales |
| `CODEX_VAULT_TOKEN` | Clave del worker; guardada una vez en la conexión personal de Devin |
| `CODEX_VAULT_AUTH` | `token` por defecto; `devin-oidc` en una distribución Cloud preparada |
| `CODEX_PLUGIN_HOME` | Directorio privado de caché e historial; predeterminado `~/.codex-on-devin` |
| `CODEX_BINARY` | Ruta explícita de CLI; si falta, detecta la preinstalación dedicada y finalmente usa npx con versión fijada |
| `CODEX_WORKSPACE_ROOT` | Límite opcional para los directorios de proyecto permitidos |

Para preinstalar el CLI en tu blueprint y evitar la descarga en cada máquina:

```bash
npm install --global --prefix "$HOME/.local/share/codex-on-devin/cli-0.177.1" @openai/codex@0.177.1
```

El worker detecta esa instalación si su versión coincide. `deploy/devin-blueprint.yaml`
incluye la preinstalación y la identidad OIDC. Una instalación global distinta
requiere `CODEX_BINARY` explícito; nunca se selecciona una versión arbitraria del PATH.

Los comandos de Codex usan `-a never`: las acciones que necesiten una aprobación
no disponible fallarán. El plugin mantiene el sandbox; no activa automáticamente
`--dangerously-bypass-approvals-and-sandbox` para resolver incompatibilidades.

## Desarrollo y verificación

```bash
npm run check
npm test
npm run test:integration
```

Las pruebas predeterminadas usan credenciales ficticias, transporte HTTP en
memoria y un doble de procesos. Las pruebas de integración abren un listener TCP
y procesos reales con un CLI simulado: prueban HTTP, stdio MCP, continuación y
cancelación. Ninguna llama a OpenAI ni consume tu suscripción. El workflow de
GitHub Actions está preparado para Node 22 y 24; su ejecución sigue pendiente.

En entornos que impidan los pipes del runner, las pruebas sin procesos reales
también pueden ejecutarse con `node --test --test-isolation=none`.

La prueba local con una cuenta real ya confirmó las cinco herramientas, la
continuación, la cancelación y la reutilización del login entre procesos MCP.
El cargador nativo se verificó en una sesión nueva del CLI; Desktop se probó
mediante la configuración MCP local descrita arriba. Consulta los detalles y
las comprobaciones pendientes en [docs/validation.md](docs/validation.md).

Falta verificar dos VMs reales de Devin Cloud contra un almacén HTTPS. El paquete
distribuido no incluye credenciales ni configuración privada de las pruebas.

Para generar un ZIP de publicación que excluya el estado y la configuración
privada de tu instalación local, usa:

```bash
python3 bin/package.py --output /ruta/de/salida/codex-on-devin-v0.2.0.zip
```

El empaquetador usa una lista explícita de archivos y directorios del proyecto;
no recorre `.local/`, `.devin/` ni `data/`. Python solo se necesita para preparar
el ZIP, no para ejecutar el plugin o el almacén.

## Referencias

- [Autenticación oficial de Codex](https://learn.chatgpt.com/docs/auth)
- [Plugins de Devin y alcance entre sesiones](https://docs.devin.ai/product-guides/plugins)
- [Formato de plugins de Devin](https://docs.devin.ai/cli/extensibility/plugins/overview)
- [Referencia de Cognition: Claude Code on Devin](https://github.com/CognitionAI/claude-code-on-devin)
- [Marketplace de Devin](https://github.com/CognitionAI/devin-marketplace)

Implementación original bajo licencia MIT; la referencia de Cognition se usa
para entender la arquitectura y no se ha copiado su implementación.
