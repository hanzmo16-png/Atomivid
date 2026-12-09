-- Verificación LOCAL (Postgres desechable) de 20261209150000_notification_deliveries.sql.
-- Ejecutar como service_role. Sin red, sin datos reales. Lo corre scripts/qa/notification-deliveries-db.sh.
do $$
declare r jsonb; r2 jsonb; k1 text := repeat('a', 24); n integer; ok boolean;
begin
  -- 1) reclamo y duplicado
  r := public.notification_claim(k1, 'whatsapp', 'customer_failure', 'issue', 427, 'atomivid_falla_cliente', 0.0085, 2, 3, 0.02, 'America/Cancun');
  assert (r->>'claimed')::boolean, 'primer reclamo debe pasar';
  assert r->>'idempotency_key' = 'atv-' || left(md5(k1 || ':whatsapp:customer_failure'), 24), 'idempotency_key = fórmula compartida con TS';
  r2 := public.notification_claim(k1, 'whatsapp', 'customer_failure', 'issue', 427, 'atomivid_falla_cliente', 0.0085, 2, 3, 0.02, 'America/Cancun');
  assert not (r2->>'claimed')::boolean and r2->>'reason' = 'duplicate', 'segundo reclamo = duplicate';
  -- 2) tope diario (2): el segundo pasa, el tercero queda blocked y NO cuenta
  r := public.notification_claim(repeat('b', 24), 'whatsapp', 'customer_failure', 'issue', 428, 'atomivid_falla_cliente', 0.0085, 2, 3, 0.02, 'America/Cancun');
  assert (r->>'claimed')::boolean, 'segundo incidente dentro del tope';
  r := public.notification_claim(repeat('c', 24), 'whatsapp', 'customer_failure', 'issue', 429, 'atomivid_falla_cliente', 0.0085, 2, 3, 0.02, 'America/Cancun');
  assert not (r->>'claimed')::boolean and r->>'reason' = 'day_cap', 'tercero = day_cap';
  select count(*) into n from public.notification_deliveries where status = 'blocked';
  assert n = 1, 'fila blocked registrada (evita reintentar mañana)';
  r := public.notification_claim(repeat('c', 24), 'whatsapp', 'customer_failure', 'issue', 429, 'atomivid_falla_cliente', 0.0085, 2, 3, 0.02, 'America/Cancun');
  assert r->>'reason' = 'duplicate', 'un bloqueado tampoco se vuelve a reclamar';
  -- 3) presupuesto: 2 × 0.0085 = 0.017; con presupuesto 0.02 el tercero (0.0255) excede
  r := public.notification_claim(repeat('d', 24), 'whatsapp', 'critical_balance', 'issue', 430, 'atomivid_saldo_critico', 0.0085, 10, 10, 0.02, 'America/Cancun');
  assert r->>'reason' = 'budget', 'presupuesto mensual aplicado en la BD';
  -- 4) tope mensual
  r := public.notification_claim(repeat('e', 24), 'whatsapp', 'critical_balance', 'issue', 431, 'atomivid_saldo_critico', 0.0085, 10, 2, 1, 'America/Cancun');
  assert r->>'reason' = 'month_cap', 'tope mensual aplicado en la BD';
  -- 5) topes inválidos → error (falla cerrado)
  begin
    perform public.notification_claim(repeat('f', 24), 'whatsapp', 'customer_failure', 'issue', 1, null, 0.0085, null, 3, 1, 'America/Cancun');
    raise exception 'debió fallar';
  exception when others then assert sqlerrm = 'NOTIFICATION_CLAIM_INVALID_CAPS', sqlerrm; end;
  -- 6) mark solo desde sending; webhook monótono
  ok := public.notification_mark((select id from public.notification_deliveries where incident_key = k1 and channel = 'whatsapp'), 'accepted', 'wamid.TEST0000001', null, 1);
  assert ok, 'mark accepted';
  ok := public.notification_mark((select id from public.notification_deliveries where incident_key = k1 and channel = 'whatsapp'), 'failed', null, 'X', 1);
  assert not ok, 'no se re-marca un registro ya aceptado';
  assert public.notification_webhook_status('wamid.TEST0000001', null, 'delivered', now(), null), 'delivered aplica';
  assert not public.notification_webhook_status('wamid.TEST0000001', null, 'sent', now(), null), 'sent no retrocede';
  assert not public.notification_webhook_status('wamid.TEST0000001', null, 'failed', now(), 'META_1'), 'failed no revive tras delivered';
  assert public.notification_webhook_status('wamid.TEST0000001', null, 'read', now(), null), 'read aplica';
  assert not public.notification_webhook_status('wamid.UNKNOWN0001', null, 'read', now(), null), 'desconocido no aplica';
  -- por biz_opaque_callback_data cuando el id de Meta no se guardó (proceso murió tras enviar)
  assert public.notification_webhook_status('wamid.TEST0000002', (select idempotency_key from public.notification_deliveries where incident_key = repeat('b', 24) and channel = 'whatsapp'), 'failed', now(), 'META_131026'), 'failed por idempotency_key';
  -- 7) pendientes de respaldo: 'b' falló (webhook) → aparece; 'a' leído → no
  select count(*) into n from public.notification_unconfirmed(now() + interval '1 hour', 50) u where u.incident_key = repeat('b', 24);
  assert n = 1, 'fallido aparece para respaldo';
  select count(*) into n from public.notification_unconfirmed(now() + interval '1 hour', 50) u where u.incident_key = k1;
  assert n = 0, 'leído no necesita respaldo';
  r := public.notification_claim(repeat('b', 24), 'email', 'customer_failure', 'issue', 428, null, 0, 2, 3, 0.02, 'America/Cancun');
  assert (r->>'claimed')::boolean, 'correo de respaldo reclamado';
  select count(*) into n from public.notification_unconfirmed(now() + interval '1 hour', 50) u where u.incident_key = repeat('b', 24);
  assert n = 0, 'con correo ya registrado no se repite el respaldo';
  r := public.notification_claim(repeat('b', 24), 'email', 'customer_failure', 'issue', 428, null, 0, 2, 3, 0.02, 'America/Cancun');
  assert r->>'reason' = 'duplicate', 'correo de respaldo una sola vez';
  raise notice 'notification_deliveries: verificación OK';
end;
$$;
