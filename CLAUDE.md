# Workbench

A personal local work console modelled on Bebop (github.com/jbehjohn-sd/bebop), built fresh feature by
feature. When adapting a Bebop feature, read its README section and code for reference, then build only
what the README's phase list asks for, without Bebop's cube- or Jack-specific parts.

- TypeScript everywhere; the server runs `.ts` directly under Node 24+ (type stripping: no enums,
  namespaces or parameter properties).
- Pure logic goes in `shared/` with tests in `shared/test/`; API tests use `app.inject` in `server/test/`.
- Before calling work done: `npm run typecheck`, `npm test`, `npm run build`.
- Keep the security guards in `server/src/security.ts` on every route; secrets only via `SecretStore`.
- Update the README when behaviour changes.
