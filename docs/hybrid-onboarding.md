# Instalación automática y un solo login

## Experiencia del usuario

El objetivo es instalar el plugin y autorizar Codex en el navegador una vez.
Las VMs recuperan y actualizan la misma autorización; no crean un login propio
por snapshot. El almacenamiento, la red y la identidad son responsabilidad de
la instalación. El usuario no debe copiar claves del vault a cada sesión.

Hay dos rutas implementadas:

| Ruta | Inicio | Autenticación del worker | Persistencia |
| --- | --- | --- | --- |
| Local/Desktop | `npm run onboard -- --local` prepara todo; el usuario autoriza el dispositivo si falta la cuenta | Archivo privado seleccionado automáticamente por la configuración MCP | Un vault en el mismo PC |
| Cloud preparado por el operador | Devin ejecuta `bin/onboard.mjs` del bundle y muestra el login oficial si falta la cuenta | Identidad OIDC de la sesión; no se copia CODEX_VAULT_TOKEN | El mismo vault persistente HTTPS |

La ruta Cloud está implementada y probada con firmas/identidades simuladas,
pero necesita despliegue y validación real. No hay un servicio alojado por este
proyecto ni una URL de producción predeterminada. Instalar el ZIP estándar no
crea infraestructura remota por sí solo. La configuración de operador que sigue
no es parte del flujo cotidiano del usuario.

## Desktop: creación y arranque automáticos

Desde el checkout instalado:

```bash
npm run onboard -- --local --project /ruta/al/proyecto
```

El comando crea el par de archivos privados si falta, arranca el vault local,
consulta el estado, ejecuta el login oficial solo cuando no hay una cuenta y
guarda la entrada MCP del proyecto. Su directorio predeterminado es
`~/.local/share/codex-on-devin/vault`. No hace inferencias de OpenAI.

Para una instalación existente, el agente debe elegir su directorio en lugar de
crear otra autoridad. Por ejemplo, esta instalación de pruebas usó:

```bash
npm run onboard -- --local --dir .local/desktop-test --project /ruta/al/proyecto --replace
```

Aquí `--replace` actualiza únicamente la entrada MCP existente; nunca reemplaza
la cuenta de ChatGPT. Se conservan los demás servidores y sus permisos. Abrir
una sesión nueva carga los cambios. Mantener el checkout y los archivos privados
en las rutas guardadas; no se copian al ZIP de publicación.

El worker local recuerda dónde está su vault y lo vuelve a arrancar si está
apagado, incluso después de reiniciar el PC. Comprueba que worker y vault usan
la misma conexión. Si responde otro vault, hay un lease ocupado, o un cierre
abrupto dejó un writer.lock, no crea una autoridad alternativa ni elimina locks.
El log privado de arranque es `vault.log` dentro del directorio del vault.

## Cloud: preparación única del operador

Devin documenta identidades de sesión OIDC renovables y la herramienta
`devin-oidc token --audience ...`. Esto autentica al worker ante nuestro servicio;
no sustituye el login de ChatGPT ni almacena sus tokens renovados.

1. Desplegar **un** vault con volumen persistente y HTTPS. Puede seguir en un
   PC con un túnel estable, pero ese PC debe estar encendido. Un servicio siempre
   disponible permite que el PC esté apagado. No crear un segundo vault vacío
   ni reiniciar un login existente para añadir Cloud.
2. Configurar en el entorno **del servidor**, junto con sus claves privadas:

   ```dotenv
   VAULT_OIDC_ENABLED=true
   VAULT_OIDC_ISSUER=https://app.devin.ai
   VAULT_OIDC_AUDIENCE=https://vault.dominio-real.com
   VAULT_OIDC_ORG_ID=id-de-la-organizacion-autorizada
   VAULT_OIDC_USER_ID=id-del-usuario-que-inicia-las-sesiones
   ```

   No usar emails, comodines ni una organización completa como autorización
   para una suscripción personal. El operador obtiene los IDs de una fuente
   autenticada de Devin; no confía en un JWT sin verificar. Con un dominio
   empresarial usar su issuer HTTPS real. Reiniciar el mismo vault de forma
   controlada tras guardar cambios; conservar su clave, volumen y cuenta.
3. Incorporar `deploy/devin-blueprint.yaml` al blueprint elegido. Preinstala
   Node 24, el CLI oficial de identidad de Cognition y Codex 0.177.1 en un
   directorio dedicado. No incluye secretos ni login en el snapshot.
4. Crear una distribución para **esa** instalación personal:

   ```bash
   python3 bin/package.py --cloud-url https://vault.dominio-real.com --output /ruta/codex-on-devin-cloud.zip
   ```

   El empaquetador fija el origen público y el modo OIDC en el ZIP; no modifica
   el checkout ni añade tokens, IDs personales o claves. Instalarlo con alcance
   personal. El mismo nombre de plugin sustituye a su distribución estándar:
   se elige una distribución por instalación, no dos servidores simultáneos.
5. En una VM nueva el agente comprueba `codex_auth_status`. Si falta la cuenta,
   ejecuta el `bin/onboard.mjs` incluido y presenta al usuario el flujo oficial
   de dispositivo. Si la cuenta ya existe, onboarding termina sin otro login.

El vault verifica firma RS256/ES256 contra el JWKS del issuer configurado,
audience, expiración, organización y requesting_user_id. No usa URLs del JWT
para descargar claves. Si la identidad no está disponible, falla y no vuelve
al login independiente. Se solicita una identidad nueva en cada llamada.

La identidad autorizada puede inicializar una cuenta vacía, adquirir un lease,
sincronizar y liberar. No puede reemplazar una cuenta existente ni recuperar un
lease. La creación inicial es atómica; un expected_revision no permite evadirla.
No es un backend multiusuario: otra persona necesita su vault y su configuración.

## Operación y migración

La vía manual `npm run connect -- --from /privado/worker.env --url https://vault.dominio-real.com --output /privado/cloud.env`
queda disponible para instalaciones sin OIDC. Reutiliza el token existente,
excluye las claves de administrador/cifrado y no modifica el vault ni su cuenta.
Es una herramienta del operador, no un requisito del flujo Cloud OIDC.

`npm run doctor -- --env /privado/worker.env` consulta solo estado autenticado.
En el bundle Cloud basta `npm run doctor`: obtiene la identidad de Devin. No
descarga auth.json, adquiere leases ni consume inferencia. Sale con código 0 si
está listo, 2 si no está listo y 1 si falla la configuración o el transporte.

Para mover el vault, pausar workers, detener el anterior, copiar el estado
cifrado y la misma clave por un canal privado, arrancar únicamente el destino
y mantener o actualizar el endpoint de la distribución. No es un failover
automático. Un snapshot de credenciales antiguo no resuelve una renovación que
solo alcanzó al worker perdido. Conservar su caché de recuperación cuando exista.

## Verificación antes de anunciar «solo login» en Cloud

- Despliegue HTTPS, OIDC real y claims del usuario correcto en el plan de Devin.
- Rechazo de otra identidad y de sesiones sin requesting_user_id.
- Una primera VM que autoriza, trabaja y guarda una renovación real.
- Una segunda VM nueva que trabaja sin otro login y recibe BUSY si la primera
  aún tiene un job. Desktop debe usar el mismo vault, no un clon de sus tokens.
- La cuenta preexistente no se reemplaza; la recuperación sigue siendo explícita.
- CI de Node 22/24 pendiente si Actions continúa bloqueado por billing.

Referencias oficiales consultadas el 11 de diciembre de 2026:

- https://docs.devin.ai/product-guides/oidc
- https://github.com/CognitionAI/actions/tree/962affd4b68d6c7e605227a296f56c7a98989e22/setup-devin-oidc
- https://docs.devin.ai/product-guides/plugin-mcp-setups
- https://docs.devin.ai/onboard-devin/environment/blueprint-reference
- https://learn.chatgpt.com/docs/auth
