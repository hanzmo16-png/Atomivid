-- Verificación LOCAL (Postgres desechable) de 20261209170000_whatsapp_webhook_inbox.sql. Ejecutar como service_role
-- dentro de una transacción que se revierte. Sin red, sin datos reales. Cubre los hallazgos F1–F5/F7 de Codex (#429).
do $$
declare
  r jsonb; id1 bigint; id2 bigint; id3 bigint; k text; s text; n integer; ok boolean; m text;
  ev jsonb;
begin
  -- Máquina de estados: claimed con arrendamiento → sending → accepted
  r := public.notification_claim(repeat('1', 24), 'whatsapp', 'customer_failure', 'issue', 1, 'atomivid_falla_cliente', 0.0085, 10, 100, 1, 'America/Cancun', 120, null, false);
  id1 := (r->>'id')::bigint; k := r->>'idempotency_key';
  select status into s from public.notification_deliveries where id = id1;
  assert s = 'claimed', 'WhatsApp se reclama como claimed (aún no se llamó a Meta)';
  assert public.notification_begin_send(id1, 120), 'claimed → sending';
  assert not public.notification_begin_send(id1, 120), 'begin_send solo una vez';

  -- F4 carrera: el webhook (con biz_opaque) llega ANTES de mark → se enlaza por idempotency_key; mark no retrocede
  ev := jsonb_build_array(jsonb_build_object('message_id', 'wamid.RACE00001', 'status', 'delivered', 'idempotency_key', k, 'at', '2026-12-09T15:00:00Z'));
  r := public.whatsapp_webhook_ingest(ev, repeat('a', 64));
  assert (r->>'stored')::int = 1 and (r->>'applied')::int = 1, 'F4: evento guardado y aplicado antes de mark: ' || r::text;
  m := public.notification_mark(id1, 'accepted', 'wamid.RACE00001', null, 1);
  assert m = 'ok', 'F4: mark tras el webhook = ok (mismo wamid)';
  select status into s from public.notification_deliveries where id = id1;
  assert s = 'delivered', 'F4: sin regresión a accepted (quedó ' || s || ')';
  -- F1 reentrega idempotente de Meta
  r := public.whatsapp_webhook_ingest(ev, repeat('a', 64));
  assert (r->>'stored')::int = 0 and (r->>'duplicates')::int = 1, 'F1: la reentrega no duplica: ' || r::text;
  select count(*) into n from public.whatsapp_webhook_events; assert n = 1, 'una sola fila en la bandeja';

  -- F4 sin biz_opaque: evento huérfano guardado; mark lo aplica al guardar el wamid
  r := public.notification_claim(repeat('2', 24), 'whatsapp', 'customer_failure', 'issue', 2, 'atomivid_falla_cliente', 0.0085, 10, 100, 1, 'America/Cancun', 120, null, false);
  id2 := (r->>'id')::bigint; perform public.notification_begin_send(id2, 120);
  r := public.whatsapp_webhook_ingest(jsonb_build_array(jsonb_build_object('message_id', 'wamid.ORPHAN0001', 'status', 'read')), null);
  assert (r->>'orphan')::int = 1, 'F4: sin registro aún → huérfano guardado: ' || r::text;
  m := public.notification_mark(id2, 'accepted', 'wamid.ORPHAN0001', null, 1);
  select status into s from public.notification_deliveries where id = id2;
  assert m = 'ok' and s = 'read', 'F4: mark aplica el huérfano (quedó ' || s || ')';
  select count(*) into n from public.whatsapp_webhook_events where applied_at is null; assert n = 0, 'nada pendiente';

  -- F5 callback con idempotency_key de un registro ya enlazado a OTRO wamid → conflicto, sin cambios
  r := public.whatsapp_webhook_ingest(jsonb_build_array(jsonb_build_object('message_id', 'wamid.FORGED0001', 'status', 'failed', 'idempotency_key', k, 'error_code', 'META_131026')), null);
  assert (r->>'conflict')::int = 1, 'F5: conflicto: ' || r::text;
  select status into s from public.notification_deliveries where id = id1;
  assert s = 'delivered', 'F5: el registro enlazado no cambia';
  -- F5 wamid conocido con idempotency_key de OTRO registro → conflicto
  r := public.whatsapp_webhook_ingest(jsonb_build_array(jsonb_build_object('message_id', 'wamid.ORPHAN0001', 'status', 'failed', 'idempotency_key', k)), null);
  assert (r->>'conflict')::int = 1, 'F5: wamid e idempotency_key de registros distintos = conflicto';
  -- mark con un wamid ya usado por otro registro → conflict
  r := public.notification_claim(repeat('3', 24), 'whatsapp', 'customer_failure', 'issue', 3, 'atomivid_falla_cliente', 0.0085, 10, 100, 1, 'America/Cancun', 120, null, false);
  id3 := (r->>'id')::bigint; perform public.notification_begin_send(id3, 120);
  assert public.notification_mark(id3, 'accepted', 'wamid.ORPHAN0001', null, 1) = 'conflict', 'wamid ajeno = conflict';
  select status into s from public.notification_deliveries where id = id3; assert s = 'sending', 'sigue sending';

  -- F1 recuperación: un error al aplicar no pierde el evento; replay lo aplica después
  update public.whatsapp_webhook_events set applied_at = null, outcome = 'error' where message_id = 'wamid.RACE00001';
  update public.notification_deliveries set status = 'accepted' where id = id1;
  n := public.whatsapp_inbox_replay(100);
  select status into s from public.notification_deliveries where id = id1;
  assert s = 'delivered', 'F1: replay aplica lo pendiente tras la caída (quedó ' || s || ')';

  -- F3 arrendamientos vencidos: claimed → failed (no salió); sending → uncertain (pudo salir). Nunca vuelve a claimed.
  update public.notification_deliveries set lease_expires_at = now() - interval '1 second' where id = id3;
  r := public.notification_claim(repeat('4', 24), 'whatsapp', 'customer_failure', 'issue', 4, 'atomivid_falla_cliente', 0.0085, 10, 100, 1, 'America/Cancun', 120, null, false);
  update public.notification_deliveries set lease_expires_at = now() - interval '1 second' where id = (r->>'id')::bigint;
  assert not public.notification_begin_send((r->>'id')::bigint, 120), 'arrendamiento vencido: ya no se llama a Meta';
  n := public.notification_reap(); assert n = 2, 'reap = 2, fue ' || n;
  select status into s from public.notification_deliveries where id = id3; assert s = 'uncertain', 'sending vencido → uncertain';
  select status into s from public.notification_deliveries where id = (r->>'id')::bigint; assert s = 'failed', 'claimed vencido → failed';
  -- F7 un mark tardío (Meta sí lo aceptó) solo enlaza el wamid; el webhook lo confirma después
  assert public.notification_mark(id3, 'accepted', 'wamid.LATE000001', null, 1) = 'ok', 'mark tardío enlaza';
  select status into s from public.notification_deliveries where id = id3; assert s = 'uncertain', 'sigue uncertain hasta confirmación';

  -- unconfirmed: failed de inmediato; uncertain solo tras la ventana
  select count(*) into n from public.notification_unconfirmed(now() - interval '20 minutes', 50); assert n = 1, 'solo el failed de inmediato, fue ' || n;
  select count(*) into n from public.notification_unconfirmed(now() + interval '1 second', 50); assert n = 2, 'tras la ventana: failed + uncertain, fue ' || n;
  perform public.whatsapp_webhook_ingest(jsonb_build_array(jsonb_build_object('message_id', 'wamid.LATE000001', 'status', 'delivered')), null);
  select count(*) into n from public.notification_unconfirmed(now() + interval '1 second', 50); assert n = 1, 'el confirmado sale de la lista';

  -- F2/F3 correo: fila queued con motivo antes de publicar; duplicado bloqueado; suppressed no se entrega
  r := public.notification_claim(repeat('4', 24), 'email', 'customer_failure', 'issue', 4, null, 0, 10, 100, 1, 'America/Cancun', 120, 'send_failed', false);
  assert (r->>'claimed')::boolean and r->>'idempotency_key' = 'atv-' || left(md5(repeat('4', 24) || ':email:customer_failure'), 24), 'correo reclamado con su clave';
  r := public.notification_claim(repeat('4', 24), 'email', 'customer_failure', 'issue', 4, null, 0, 10, 100, 1, 'America/Cancun', 120, 'send_failed', false);
  assert r->>'reason' = 'duplicate', 'un solo correo por incidente';
  perform public.notification_claim(repeat('5', 24), 'email', 'critical_balance', 'issue', 5, null, 0, 10, 100, 1, 'America/Cancun', 120, 'notify_failed', true);
  select count(*) into n from public.notification_email_pending(now() - interval '24 hours', 50); assert n = 1, 'pendiente solo el queued';
  select fallback_reason into s from public.notification_email_pending(now() - interval '24 hours', 50); assert s = 'send_failed', 'motivo guardado';

  -- r1: rotación de pendientes (lote grande) y confirmación durable 'posted'
  for n in 10..14 loop
    perform public.notification_claim(lpad(to_hex(n), 24, '0'), 'email', 'customer_failure', 'issue', n, null, 0, 10, 100, 1, 'America/Cancun', 120, 'not_confirmed', false);
  end loop;
  select count(*) into n from public.notification_email_pending(now() - interval '7 days', 2); assert n = 2, 'lote 1';
  select string_agg(idempotency_key, ',') into s from public.notification_email_pending(now() - interval '7 days', 2);
  select count(*) into n from public.notification_deliveries where channel = 'email' and status = 'queued' and emit_count = 0; assert n = 1, 'la rotación avanza: queda 1 sin entregar, fueron ' || n;
  select count(*) into n from public.notification_email_pending(now() - interval '7 days', 2);
  select count(*) into n from public.notification_deliveries where channel = 'email' and status = 'queued' and emit_count = 0; assert n = 0, 'todos entregados al menos una vez';
  n := public.notification_email_posted(string_to_array(s, ','));
  assert n = 2, 'posted = 2';
  assert public.notification_email_posted(string_to_array(s, ',')) = 0, 'posted idempotente';
  select count(*) into n from public.notification_deliveries where channel = 'email' and status = 'queued'; assert n = 4, 'los publicados salen de la cola, quedan ' || n;
  begin perform public.notification_email_posted(array['x']); ok := false; exception when others then ok := true; end;
  assert ok, 'claves inválidas rechazadas';
  -- r1: huérfanos sin registro no monopolizan el replay
  for n in 1..5 loop
    perform public.whatsapp_webhook_ingest(jsonb_build_array(jsonb_build_object('message_id', 'wamid.NOISE' || lpad(n::text, 5, '0'), 'status', 'sent')), null);
  end loop;
  r := public.notification_claim(repeat('7', 24), 'whatsapp', 'customer_failure', 'issue', 7, null, 0.0085, 10, 100, 1, 'America/Cancun', 120, null, false);
  perform public.notification_begin_send((r->>'id')::bigint, 120);
  perform public.notification_mark((r->>'id')::bigint, 'accepted', 'wamid.LATE700001', null, 1);
  perform public.whatsapp_webhook_ingest(jsonb_build_array(jsonb_build_object('message_id', 'wamid.LATE700001', 'status', 'delivered')), null);
  update public.whatsapp_webhook_events set applied_at = null, outcome = 'error' where message_id = 'wamid.LATE700001';
  update public.notification_deliveries set status = 'accepted' where id = (r->>'id')::bigint;
  n := public.whatsapp_inbox_replay(1);
  select status into s from public.notification_deliveries where id = (r->>'id')::bigint;
  assert s = 'delivered', 'replay con lote 1 no queda bloqueado por 5 huérfanos (quedó ' || s || ')';

  -- Topes intactos: claimed cuenta para el tope; validación de entradas
  begin perform public.notification_claim(repeat('6', 24), 'whatsapp', 'customer_failure', 'issue', 6, null, 0.0085, 10, 100, 1, 'America/Cancun', 5, null, false); ok := false;
  exception when others then ok := true; end;
  assert ok, 'arrendamiento fuera de rango rechazado';
  r := public.whatsapp_webhook_ingest(jsonb_build_array(jsonb_build_object('message_id', 'x', 'status', 'read'), jsonb_build_object('message_id', 'wamid.OKAY000001', 'status', 'deleted')), null);
  assert (r->>'invalid')::int = 2 and (r->>'stored')::int = 0, 'entradas inválidas descartadas';
  begin perform public.notification_mark(id1, 'delivered', null, null, 1); ok := false; exception when others then ok := true; end;
  assert ok, 'mark solo acepta accepted/failed/uncertain';
  raise notice 'OK verify whatsapp_webhook_inbox';
end;
$$;
