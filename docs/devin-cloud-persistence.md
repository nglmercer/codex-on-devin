# Devin Cloud: qué estado se puede escribir y reutilizar

Comprobado el 11 de diciembre de 2026 contra la ayuda y documentación del CLI
local 3000.17.16 y las páginas oficiales. No se ejecutaron builds, se abrieron
VMs ni se leyeron, crearon o reemplazaron secretos reales.

## Resultado

Devin permite escribir configuración persistente con los permisos adecuados.
No se ha demostrado un almacén nativo que sustituya directamente al vault para
actualizar credenciales personales de Codex, releerlas desde otra VM y mantener
exclusión entre consumidores. El vault externo es la implementación actual,
no una imposibilidad demostrada de cualquier diseño alternativo.

| Mecanismo | Escritura documentada | Consecuencia para este plugin |
| --- | --- | --- |
| Snapshot de una VM de sesión | Los cambios de sesión no vuelven al snapshot; cada sesión recibe una copia nueva | Renovar auth.json dentro de la VM no actualiza la imagen de la siguiente sesión |
| Blueprint y build | El CLI permite reemplazar YAML y construir otra imagen desde los blueprints | Sirve para instalar Codex; no equivale a guardar el filesystem de una sesión activa |
| `devin cloud drs secret-create` | Crea un secreto de organización; requiere permisos y falla si el nombre ya existe | No es un upsert de la última credencial personal renovada |
| Secretos personales | Persisten con alcance personal; la UI permite gestionar secretos | Falta confirmar una API de escritura utilizable por el worker y control de concurrencia |
| `${PLUGIN_DATA}` | Directorio escribible persistente por identidad de plugin, conservado entre actualizaciones | La documentación local no garantiza que dos VMs Cloud distintas compartan esos mismos bytes |

La documentación pública indexada de API v3 enumera crear, listar y borrar
secretos de organización. No se encontró un contrato publicado para reemplazo
atómico de un secreto personal con control de revisión y un lease. La existencia
de edición en la UI no prueba ese contrato programático. No se verificaron
endpoints privados ni permisos de la cuenta.

## Evidencia local reproducible, sin credenciales

```bash
devin cloud drs --help
devin cloud drs secret-create --help
devin cloud drs blueprint-write --help
devin cloud drs build --help
```

Documentos incluidos en la instalación inspeccionada:

- `share/devin/docs/reference/commands.mdx`, sección `devin cloud drs`:
  secret-create, alcance organización, permiso requerido y rechazo de duplicados.
- `share/devin/docs/extensibility/plugins/overview.mdx`, convenciones de Agent
  Plugins: directorio PLUGIN_DATA escribible y supervivencia entre actualizaciones.

No se usó `secret-create` para comprobarlo contra una cuenta real: la ayuda y el
contrato publicado bastan para distinguir creación de actualización.

## Requisitos de una alternativa nativa

Antes de implementar un adaptador de almacenamiento de Devin, comprobar:

1. Que la sesión puede guardar un valor actualizado con alcance exclusivamente
   personal, sin poner la suscripción a disposición de toda la organización.
2. Que otra VM nueva puede obtener la última revisión, incluyendo después de una
   renovación real de Codex, sin usar una copia anterior del snapshot.
3. Que existe un mecanismo efectivo de exclusión y rechazo de escrituras
   antiguas entre consumidores. Un valor persistido sin coordinación no basta.
4. Que hay una recuperación definida si la VM cae después de renovar el token
   pero antes de sincronizarlo, y que nunca se recupera un lease activo por defecto.
5. Que el mecanismo está soportado en la cuenta y permisos del usuario, y puede
   probarse con dos VMs reales antes de anunciar compatibilidad.

Crear secretos nuevos con nombres versionados podría guardar valores, pero no
resuelve por sí solo la selección de revisión, el alcance personal o los leases.
Recrear secretos mediante borrado/creación tampoco aporta atomicidad. No se
recomienda convertir esas posibilidades en un backend anunciado sin verificarlas.

## Decisión de implementación

Actualización v0.2.0: se implementó una vía adicional usando la identidad de
sesión OIDC documentada por Devin y su CLI oficial devin-oidc. Permite autenticar
VMs sin copiar un token del vault. El backend fija organización y usuario, y
sigue guardando credenciales renovadas y leases en el vault persistente; OIDC
no convierte snapshots o secretos de Devin en almacenamiento mutable del login.
La nueva vía tiene pruebas con identidades simuladas, no aceptación en Cloud.
El despliegue previo y el primer login oficial se explican en
[hybrid-onboarding.md](hybrid-onboarding.md).

Mantener el vault actual para Cloud hasta verificar un contrato nativo equivalente.
Usar blueprints para preinstalar el CLI y secretos personales para los parámetros
de conexión. No guardar auth.json en Git ni dar por persistida una renovación
solo porque una VM o un directorio se describa como persistente.

Referencias oficiales:

- https://docs.devin.ai/cli/reference/commands
- https://docs.devin.ai/cli/extensibility/plugins/overview
- https://docs.devin.ai/onboard-devin/environment/blueprints
- https://docs.devin.ai/onboard-devin/environment/blueprint-reference
- https://docs.devin.ai/product-guides/secrets
- https://docs.devin.ai/product-guides/oidc
- https://docs.devin.ai/_llms/en/api.txt
