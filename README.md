# El Quincho

Carta de bebidas y entradas con QR de El Quincho, Villa Ascasubi.

- Carta: https://elquincho.github.io/
- Entradas: https://elquincho.github.io/entrada/

`carta.json` se actualiza automáticamente desde la app de mesas.

- Eventos y entradas anticipadas: https://elquincho.github.io/eventos/

`eventos/eventos.json` y `eventos/flyers/` se publican desde la app (tarea "Sincronizar entradas online", con `tools/entradas.mjs`). `eventos/pagos.json` lo escribe el servicio de cobro de Mercado Pago; no se edita a mano. Ningún archivo guarda nombres de invitados.
