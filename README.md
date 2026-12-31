# Alba Finance · Alba Fitness

Aplicación independiente de **fiados inteligentes (estilo Cashea)** y **control financiero privado (estilo Treinta)** exclusiva para **Alba Fitness**.

## Rutas y Roles (RBAC)
- `/` — Inicio y acceso con Google Sign-In.
- `/registro` — Registro KYC de clientes (correo, nombre completo, teléfono WhatsApp, cédula, selfie con cámara y aceptación de condiciones).
- `/mi-cuenta` — Vista exclusiva del cliente (saldo pendiente, límite, crédito disponible, vencimiento, reputación Bronce/Plata/Oro/Platino, historial y solicitud de prórroga).
- `/staff/caja` — Panel operativo para encargados autorizados (registrar fiados con validación atómica de límites individuales y límite global del 10%, registrar pagos/abonos con recibo, validar KYC y enviar recordatorios por WhatsApp).
- `/admin/finance` — **Alba Finance** (privado solo para `owner`): caja real separada de fiados, ingresos y gastos, distribución automática (personal / gimnasio / reserva), mora progresiva, aprobación de prórrogas, condonaciones auditadas, cobranza inteligente, calendario financiero, reportes y auditoría.

## Desarrollo local
```bash
npm install
npm run dev
```

## Producción
```bash
npm run build
npm start
```
